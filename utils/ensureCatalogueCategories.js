// utils/ensureCatalogueCategories.js
// Add categories that are in the master list but not in the live catalogue.
//
// WHY THIS HAS TO EXIST FOR WEB DEVELOPMENT TO BE REAL
// ----------------------------------------------------
// There were only two ways a category in `utils/serviceCatalogueData.js` ever
// reached a running database:
//
//   `utils/seed.js`                          — run by hand, on an empty install
//   admin → "Update Catalogue" (the sync)    — DROPS BOTH COLLECTIONS first
//
// So adding Web Development to the master list changes nothing in production
// until a member of staff presses a button whose other effect is to delete and
// rebuild the whole catalogue. Nobody presses that on a live system, and they
// should not have to: the entire point of M-1 is that the category does not
// exist, and shipping a fix that requires a destructive manual step is shipping
// a category that still does not exist.
//
// This is the additive third way. It inserts what is missing, by name, and
// touches nothing that is already there — so an admin who renamed a category,
// reordered it, hid it, or added services to it keeps all of that.
//
// WHAT IT DELIBERATELY DOES NOT DO
// --------------------------------
// It does not update, reconcile or remove anything. An existing category is
// left exactly as the admin left it, even if the master list now disagrees
// about its icon or its delivery mode — this file's job is "the category is
// missing entirely", which is a different problem from "the category has
// drifted", and quietly rewriting live rows at every boot is how an admin's
// deliberate edit disappears overnight.
//
// Idempotent, so a restart is a no-op. Never fatal: a failure leaves the
// catalogue exactly where it already was.

'use strict';

const ServiceCategory = require('../models/ServiceCategory');
const Service = require('../models/Service');
const serviceCatalogueData = require('./serviceCatalogueData');
const logger = require('./logger');

const slugify = (s) => String(s).trim().toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

async function ensureCatalogueCategories() {
  await addMissingCategories();
  /* ALWAYS, not only when something was added. On a live install nothing is
     missing, and an early return above this line is exactly how the cap fix
     would never have run where it was needed. */
  await ensureServiceCaps();
}

async function addMissingCategories() {
  try {
    const existing = await ServiceCategory.find({}).select('name').lean();

    /* An EMPTY catalogue means this install has never been seeded, and that is
       not this file's business — `utils/seed.js` owns the first build, and
       inserting 23 categories from a boot hook would race it. */
    if (!existing.length) return;

    const have = new Set(existing.map((c) => String(c.name || '').trim().toLowerCase()));
    const missing = serviceCatalogueData.filter((c) => !have.has(String(c.name).trim().toLowerCase()));
    if (!missing.length) return;

    // Appended after everything that already exists, so adding a category
    // never reshuffles the order an admin is used to.
    const base = existing.length;

    for (let i = 0; i < missing.length; i += 1) {
      const c = missing[i];
      try {
        // eslint-disable-next-line no-await-in-loop
        const category = await ServiceCategory.create({
          name: c.name,
          slug: slugify(c.name),
          icon: c.icon,
          displayOrder: base + i,
          isActive: true,
          deliveryMode: c.deliveryMode === 'remote' ? 'remote' : 'onsite',
          allowsMultipleProfessions: c.allowsMultipleProfessions === true,
          maxServicesPerBooking: Number(c.maxServicesPerBooking) > 0
            ? Number(c.maxServicesPerBooking) : 5,
        });

        const services = [...new Set((c.services || []).map((s) => String(s).trim()).filter(Boolean))];
        if (services.length) {
          // eslint-disable-next-line no-await-in-loop
          await Service.insertMany(
            services.map((name, si) => ({
              name,
              slug: slugify(name),
              category: category._id,
              displayOrder: si,
              isActive: true,
            })),
            { ordered: false },
          );
        }
        logger.info(`Catalogue: added "${c.name}" with ${services.length} service(s).`);
      } catch (e) {
        /* One bad category must not cost the others. A duplicate-key error
           here is the benign case — two instances booting at once, and the
           other one won. */
        if (e.code !== 11000) logger.warn(`Could not add catalogue category "${c.name}": ${e.message}`);
      }
    }
  } catch (err) {
    logger.error(`Could not reconcile catalogue categories: ${err.message}`);
  }
}

/**
 * The ONE thing this file does update on an existing row: a service cap the
 * master list sets LOWER than the default, on a live category still sitting on
 * that default.
 *
 * WHY THIS EXCEPTION, when the header says nothing existing is touched.
 * Web Development caps at ONE service in the master list, because a backend
 * developer is not a frontend developer and bundling both assigns somebody a
 * job they cannot deliver. But the live Web Development category existed
 * before the cap did, so the insert above never ran for it and nothing ever
 * wrote the 1. Mongoose filled in the schema default of five on every read, so
 * production let a client book a backend AND a frontend service as one job,
 * and the server accepted it, while every check in this repo (reading the
 * master list, not the database) reported the cap as one.
 *
 * WHY IT CANNOT OVERWRITE AN ADMIN'S CHOICE.
 *   - It only ever LOWERS a cap, to the master list's number. It never raises.
 *   - It only acts on a row whose cap is missing or exactly the default (5).
 *     There is no field for this in the admin dashboard, so a stored 5 is the
 *     default and not a decision; a cap somebody set to 2 through the API is
 *     left alone.
 * Idempotent: once the row says 1, the filter no longer matches it.
 */
async function ensureServiceCaps() {
  const DEFAULT_CAP = 5;
  const lowered = serviceCatalogueData.filter((c) => {
    const n = Number(c.maxServicesPerBooking);
    return Number.isFinite(n) && n > 0 && n < DEFAULT_CAP;
  });
  for (const c of lowered) {
    try {
      const name = String(c.name).trim();
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // eslint-disable-next-line no-await-in-loop
      const r = await ServiceCategory.updateMany(
        {
          name: { $regex: `^${escaped}$`, $options: 'i' },
          $or: [
            { maxServicesPerBooking: { $exists: false } },
            { maxServicesPerBooking: null },
            { maxServicesPerBooking: DEFAULT_CAP },
          ],
        },
        { $set: { maxServicesPerBooking: Number(c.maxServicesPerBooking) } },
      );
      const changed = (r && (r.modifiedCount ?? r.nModified)) || 0;
      if (changed) {
        logger.info(`Catalogue: "${name}" now caps at ${c.maxServicesPerBooking} service(s) per booking.`);
      }
    } catch (e) {
      /* Best-effort, like the rest of boot: a cap that could not be written is
         logged, and the server still starts. */
      logger.warn(`Could not apply the service cap for "${c.name}": ${e.message}`);
    }
  }
}

module.exports = ensureCatalogueCategories;
module.exports.ensureServiceCaps = ensureServiceCaps;
