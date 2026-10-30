// utils/ensureApplicationProfessions.js
// Backfill `majorProfession` on applications written before the field existed.
//
// WHY A BACKFILL AND NOT A RENAME
// -------------------------------
// `profession` had four readers when this changed — the admin list filter, the
// admin search, the printed application record, and the join that finds a
// worker's original application by email. Renaming it in place would have found
// the fourth one in production. So `majorProfession` is the field that means
// something now, `profession` is kept as a mirror of it (see the pre-validate
// hook on the model), and this fills in the copy for every record that predates
// the split.
//
// It matters because `majorProfession: required` is enforced on save. Without
// this, an admin opening an old application and changing its status would be
// refused by a validator for a field nobody ever asked that applicant about.
//
// Idempotent: only touches records where the field is missing or empty, so a
// restart is a no-op. Never fatal — a failure leaves those rows exactly where
// they already were.

'use strict';

const ProfessionalApplication = require('../models/ProfessionalApplication');
const logger = require('./logger');

async function ensureApplicationProfessions() {
  try {
    // Deliberately NOT filtered by isDeleted: a soft-deleted application is
    // still restorable, and restoring one into a validation failure is a worse
    // bug than the one this fixes. `updateMany` is not matched by the model's
    // `/^find/` hook, so this filter is the whole filter.
    const res = await ProfessionalApplication.updateMany(
      { $or: [{ majorProfession: { $exists: false } }, { majorProfession: { $in: [null, ''] } }] },
      [
        {
          $set: {
            majorProfession: { $ifNull: ['$profession', ''] },
            subProfessions: { $ifNull: ['$subProfessions', []] },
          },
        },
      ],
    );
    const n = res.modifiedCount || res.nModified || 0;
    if (n) logger.info(`Backfilled majorProfession on ${n} application${n === 1 ? '' : 's'}.`);
  } catch (err) {
    logger.error(`Could not backfill application professions: ${err.message}`);
  }
}

module.exports = ensureApplicationProfessions;
