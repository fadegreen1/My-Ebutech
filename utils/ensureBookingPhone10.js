// utils/ensureBookingPhone10.js
// Backfill `phone10` on bookings created before the field existed.
//
// WHY THIS MATTERS MORE THAN A USUAL BACKFILL
// -------------------------------------------
// `phone10` is what the account's bookings list matches on. Until it is
// populated, every booking a client made before this deploy is INVISIBLE in
// their history unless their email happens to match too — and email is the
// other half of the same $or, so anyone who booked as a guest with a different
// address loses the lot.
//
// The bug this replaces was worse and quieter: the list matched
// `new RegExp(last10 + '$')` against the RAW `phone` field, which legitimately
// contains spaces and dashes because that is how a Nigerian number is written.
// "+2348012345678" matched. "+234 801 234 5678" did not. Four of eight
// realistic formats missed, and the booking simply was not there.
//
// Idempotent: only writes where the field is missing, so a restart is a no-op.
// Never fatal — a failure here leaves the old rows unmatched, which is exactly
// where they already were.

'use strict';

const ContactInquiry = require('../models/ContactInquiry');
const logger = require('./logger');

async function ensureBookingPhone10() {
  try {
    // A pre-save hook cannot help here: these documents are not being saved.
    // An aggregation pipeline update does the whole collection server-side in
    // one round trip rather than pulling every booking into Node.
    const res = await ContactInquiry.updateMany(
      { phone10: { $in: [null, ''] } },
      [
        {
          $set: {
            phone10: {
              $let: {
                vars: {
                  // Strip everything that is not a digit. Mongo has no regex
                  // replace before 4.4, so this reduces character by character
                  // — the collection is small and this runs once.
                  digits: {
                    $reduce: {
                      input: { $split: [{ $ifNull: ['$phone', ''] }, ''] },
                      initialValue: '',
                      in: {
                        $cond: [
                          { $in: ['$$this', ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']] },
                          { $concat: ['$$value', '$$this'] },
                          '$$value',
                        ],
                      },
                    },
                  },
                },
                in: {
                  $cond: [
                    { $gte: [{ $strLenCP: '$$digits' }, 10] },
                    { $substrCP: [
                      '$$digits',
                      { $subtract: [{ $strLenCP: '$$digits' }, 10] },
                      10,
                    ] },
                    null,
                  ],
                },
              },
            },
          },
        },
      ],
    );
    const n = res.modifiedCount || res.nModified || 0;
    if (n) logger.info(`Backfilled phone10 on ${n} booking${n === 1 ? '' : 's'}.`);
  } catch (err) {
    logger.error(`Could not backfill booking phone10: ${err.message}`);
  }
}

module.exports = ensureBookingPhone10;
