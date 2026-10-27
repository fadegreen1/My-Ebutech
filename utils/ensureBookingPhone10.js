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

/* The last ten digits, as the model's pre-save hook derives them
   (models/ContactInquiry.js). */
function phone10Of(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : null;
}

async function ensureBookingPhone10() {
  try {
    /* IN NODE, NOT IN A PIPELINE. This was one aggregation update that split
       the phone into characters with $split and an empty separator, which
       MongoDB refuses ("$split requires a non-empty separator"), so it failed
       on every boot and backfilled nothing. The collection is small; reading
       the rows that need it and writing them back in batches is plain and
       works on every MongoDB version. Only rows that have a phone and lack
       phone10 are read, and only a usable result is written. */
    const cursor = ContactInquiry.find(
      { phone10: { $in: [null, ''] }, phone: { $nin: [null, ''] } },
      { phone: 1 },
    ).lean().cursor();
    let ops = [];
    let n = 0;
    for await (const row of cursor) {
      const p10 = phone10Of(row.phone);
      if (!p10) continue;
      ops.push({ updateOne: { filter: { _id: row._id }, update: { $set: { phone10: p10 } } } });
      if (ops.length >= 500) { n += (await ContactInquiry.bulkWrite(ops, { ordered: false })).modifiedCount || 0; ops = []; }
    }
    if (ops.length) n += (await ContactInquiry.bulkWrite(ops, { ordered: false })).modifiedCount || 0;
    if (n) logger.info(`Backfilled phone10 on ${n} booking${n === 1 ? '' : 's'}.`);
  } catch (err) {
    logger.error(`Could not backfill booking phone10: ${err.message}`);
  }
}

module.exports = ensureBookingPhone10;
module.exports.phone10Of = phone10Of;
