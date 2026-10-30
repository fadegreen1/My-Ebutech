// utils/ensureWorkerAvailability.js
// Backfill `isAvailable` on workers created before the field existed.
//
// A schema `default` applies when a document is CREATED, not to documents
// already in the collection. So without this, every existing worker has the
// field missing rather than true — and the assignment picker sorts available
// workers first, where Mongo ranks a missing field BELOW false. The whole
// existing roster would sort underneath the people who had gone off duty.
//
// Idempotent: it only writes where the field is absent, so a restart is a
// no-op. Never fatal — a worker with no value still reads as available
// everywhere, because every consumer spells the default out as `!== false`.

'use strict';

const Worker = require('../models/Worker');
const logger = require('./logger');

async function ensureWorkerAvailability() {
  try {
    const res = await Worker.updateMany(
      { isAvailable: { $exists: false } },
      { $set: { isAvailable: true } },
    );
    const n = res.modifiedCount || res.nModified || 0;
    if (n) logger.info(`Availability backfill: ${n} worker(s) marked available.`);
  } catch (err) {
    logger.warn(`Availability backfill skipped: ${err.message}`);
  }
}

module.exports = ensureWorkerAvailability;
