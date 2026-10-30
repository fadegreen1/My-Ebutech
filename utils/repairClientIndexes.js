// utils/repairClientIndexes.js
// Repairs the unique indexes on the clients collection at startup.
//
// THE BUG THIS EXISTS FOR
// -----------------------
// `phone`, `email` and `googleId` are each unique-but-optional: most accounts
// legitimately have no phone (email/Google sign-ups) and no googleId (email
// sign-ups). That only works if the unique index skips documents that lack the
// field. If such an index is ever created as plain `unique: true`, MongoDB
// indexes the absent field as null — and then *exactly one* document may omit
// it. The first account saves; every account after it fails with E11000, which
// the API reported as "an account with these details already exists" on an
// address that had never been used. Sign-up was effectively capped at one user.
//
// Adding `sparse: true` to the schema does not repair this. Mongoose never
// alters an index that already exists: it issues createIndex, MongoDB answers
// IndexOptionsConflict (85) because the options differ, and the original,
// broken index stays exactly as it was. It has to be dropped explicitly.
//
// So: drop any legacy index on these keys that lacks a null-skipping rule, and
// let the correct one be built in its place.
//
// A partial filter (`$type: 'string'`) is used rather than `sparse`, because
// sparse only skips *missing* fields — a field explicitly set to null is still
// indexed, and null is exactly what a cleared optional field tends to become.
// Partial indexes only real string values, so both cases are safe.
//
// Idempotent and non-fatal: on a healthy database it finds nothing to do, and
// any failure is logged and swallowed rather than blocking boot.

'use strict';

const mongoose = require('mongoose');
const logger = require('./logger');

// Keys that must never collide across the documents that legitimately omit them.
const UNIQUE_OPTIONAL_FIELDS = ['phone', 'email', 'googleId'];

function partialSpec(field) {
  return {
    name: `${field}_1`,
    unique: true,
    partialFilterExpression: { [field]: { $type: 'string' } },
    background: true,
  };
}

/** True when this index would wrongly treat "field absent" as a value. */
function needsRepair(idx, field) {
  if (!idx || !idx.unique) return false;          // non-unique can't collide
  if (idx.sparse) return false;                    // already skips missing
  if (idx.partialFilterExpression) return false;   // already filtered
  return Object.keys(idx.key || {}).join(',') === field;
}

async function repairClientIndexes() {
  try {
    const collection = mongoose.connection.collection('clients');

    let existing;
    try {
      existing = await collection.indexes();
    } catch (err) {
      // A collection that doesn't exist yet has nothing to repair.
      logger.info(`Client index check skipped: ${err.message}`);
      return;
    }

    for (const field of UNIQUE_OPTIONAL_FIELDS) {
      const idx = existing.find(
        (i) => Object.keys(i.key || {}).join(',') === field
      );

      if (idx && needsRepair(idx, field)) {
        logger.warn(
          `Repairing clients.${idx.name}: unique without sparse/partial, so only one ` +
          `document could omit "${field}" — this blocks new sign-ups. Dropping it.`
        );
        try {
          await collection.dropIndex(idx.name);
        } catch (err) {
          logger.error(`Could not drop clients.${idx.name}: ${err.message}`);
          continue; // leave the rest alone; creating over it would just conflict
        }
      } else if (idx) {
        continue; // already safe
      }

      // Absent, or just dropped — build the correct one.
      try {
        await collection.createIndex({ [field]: 1 }, partialSpec(field));
        logger.info(`clients.${field}_1 is now unique over real values only.`);
      } catch (err) {
        // Duplicate real values in the data will surface here. That is a data
        // problem to resolve deliberately, not something to fail boot over.
        logger.error(`Could not create clients.${field}_1: ${err.message}`);
      }
    }
  } catch (err) {
    logger.error(`Client index repair failed: ${err.message}`);
  }
}

module.exports = { repairClientIndexes };
