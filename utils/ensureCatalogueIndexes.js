// utils/ensureCatalogueIndexes.js
// Idempotent catalogue-index repair, run once on server boot (after the DB
// connects) — same pattern as ensureAdmins.
//
// Why this exists: the Service Catalogue was flattened from 3 levels
// (Category → Group → Service) to 2 (Category → Service). Production isn't
// re-seeded on deploy, so the Service collection can still carry the old
// `{ group, name }` UNIQUE index. That index would reject the group-less
// services the new code writes (every one has group = null → duplicate key on
// the second). This drops the stale group indexes so inserts succeed, and lets
// Mongoose (re)build the current-schema `{ category, name }` unique index.
//
// It touches indexes, and one kind of data: a second service with the same
// name in a category is switched off and renamed so the unique index can be
// built (settleDuplicateNames). Nothing is deleted; bookings keep snapshots.

'use strict';

const Service = require('../models/Service');
const logger = require('./logger');

const STALE_INDEXES = ['group_1_name_1', 'group_1_displayOrder_1'];

/**
 * Two services with the same name in one category.
 *
 * Production had two "Housekeeper" rows under one category, and the
 * { category, name } unique index could not be built over them: every boot
 * logged "syncIndexes deferred ... E11000 duplicate key" and the catalogue
 * ran without the guard that stops a third copy being added.
 *
 * NOTHING IS DELETED. In each group the row that matters most is kept as it
 * is: the one the most bookings and price bands point at, then an active one,
 * then the oldest. Every other row is switched off (it leaves the pickers,
 * which already showed the name once) and renamed "<name> (duplicate <id>)",
 * so the index builds and an admin can see it in the catalogue and delete it.
 * Bookings keep their own snapshot of the name, and a booking pointing at a
 * renamed row still resolves by id. Idempotent: once renamed there is no
 * group left to settle.
 */
async function settleDuplicateNames() {
  const groups = await Service.aggregate([
    { $group: { _id: { category: '$category', name: '$name' }, ids: { $push: '$_id' }, n: { $sum: 1 } } },
    { $match: { n: { $gt: 1 } } },
  ]);
  if (!groups.length) return;
  const ContactInquiry = require('../models/ContactInquiry');
  const ServicePrice = require('../models/ServicePrice');
  for (const g of groups) {
    const rows = await Service.find({ _id: { $in: g.ids } }).select('_id name isActive createdAt').lean();
    const scored = await Promise.all(rows.map(async (r) => ({
      r,
      refs: (await ContactInquiry.countDocuments({ $or: [{ 'services.id': r._id }, { 'specificService.id': r._id }] }))
        + (await ServicePrice.countDocuments({ service: r._id })),
    })));
    scored.sort((a, b) => (b.refs - a.refs)
      || ((b.r.isActive ? 1 : 0) - (a.r.isActive ? 1 : 0))
      || (new Date(a.r.createdAt || 0) - new Date(b.r.createdAt || 0)));
    for (const { r } of scored.slice(1)) {
      const name = `${r.name} (duplicate ${String(r._id).slice(-6)})`;
      await Service.updateOne({ _id: r._id }, { $set: { name, isActive: false } });
      logger.warn(`Catalogue index repair: "${r.name}" appeared twice in one category; kept ${scored[0].r._id}, switched off and renamed ${r._id} to "${name}" (nothing deleted)`);
    }
  }
}

async function ensureCatalogueIndexes() {
  try {
    let existing = [];
    try {
      existing = await Service.collection.indexes();
    } catch (err) {
      // Collection may not exist yet on a brand-new database — nothing to repair.
      if (err.code === 26 || /ns not found|ns does not exist/i.test(err.message || '')) return;
      throw err;
    }

    const names = new Set(existing.map((i) => i.name));
    for (const stale of STALE_INDEXES) {
      if (names.has(stale)) {
        try {
          await Service.collection.dropIndex(stale);
          logger.info(`Catalogue index repair: dropped stale Service index "${stale}"`);
        } catch (err) {
          logger.warn(`Catalogue index repair: could not drop "${stale}": ${err.message}`);
        }
      }
    }

    await settleDuplicateNames();

    // Build the current-schema indexes (adds { category, name } unique). Safe
    // and idempotent now that no two services share a name in a category.
    await Service.syncIndexes().catch((err) => {
      logger.warn(`Catalogue index repair: syncIndexes deferred (${err.message})`);
    });
  } catch (err) {
    // Non-fatal: the app can still run; adding services just might warn until a
    // catalogue sync rebuilds cleanly.
    logger.warn(`Catalogue index repair skipped: ${err.message}`);
  }
}

module.exports = ensureCatalogueIndexes;
module.exports.settleDuplicateNames = settleDuplicateNames;
