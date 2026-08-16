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
// It touches only indexes, never data. Existing bookings keep their snapshots.

'use strict';

const Service = require('../models/Service');
const logger = require('./logger');

const STALE_INDEXES = ['group_1_name_1', 'group_1_displayOrder_1'];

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

    // Build the current-schema indexes (adds { category, name } unique). Safe
    // and idempotent; a name collision here would only surface pre-existing
    // duplicate data, which the sync/dedup path resolves.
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
