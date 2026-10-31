// Can a client see their own bookings — and only their own?
//
// Two rules decide this, in two different files, and they MUST agree:
//
//   bookingQuery()  controllers/clientController.js   what the list finds
//   clientOwns()    controllers/jobMessageController.js  what a code opens
//
// They disagreed. The list built `new RegExp(last10 + '$')` and tested it
// against the RAW `phone` field — which legitimately contains spaces and
// dashes, because "+234 801 234 5678" is how a Nigerian number is written. So
// "+2348012345678" matched and "+234 801 234 5678" did not, while clientOwns()
// stripped non-digits from both sides and matched everything.
//
// The effect was silent: the booking was missing from the client's history but
// openable by code. Nobody sees a booking that is not there, so nobody reports
// it — which is exactly why it needs a check rather than a look.
//
// Runs against pure functions and an in-memory stand-in for the collection. No
// database, no server.
//
// Run: node scripts/check-booking-ownership.js

'use strict';

const path = require('path');
const ROOT = path.join(__dirname, '..');

const errs = [];
const note = (m) => errs.push(m);
const ok = (cond, m) => { if (!cond) note(m); };

/* The same normalisation the model's pre-save hook applies. */
const phone10Of = (raw) => {
  const d = String(raw || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : null;
};

/* Every way a Nigerian number gets typed into a booking form. */
const FORMATS = [
  '2348012345678',
  '08012345678',
  '+2348012345678',
  '+234 801 234 5678',
  '0801 234 5678',
  '0801-234-5678',
  '(234) 801 234 5678',
  '234 8012345678',
  '+234-801-234-5678',
  '  08012345678  ',
];

/* ══ 1. The hook derives the same ten digits from every format ═════════════ */
for (const f of FORMATS) {
  const got = phone10Of(f);
  ok(got === '8012345678',
    `phone10 of ${JSON.stringify(f)} is ${JSON.stringify(got)}, expected "8012345678" — `
    + 'the client will not find this booking in their history');
}

// And it refuses to invent one from something too short to be a number.
ok(phone10Of('12345') === null, 'a 5-digit string produced a phone10');
ok(phone10Of('') === null, 'an empty phone produced a phone10');
ok(phone10Of(null) === null, 'a null phone produced a phone10');

/* ══ 2. The list query matches every one of them ══════════════════════════ */
// bookingQuery is not exported, so this reproduces it exactly — and asserts
// that it does, by requiring the controller's source to still build the same
// shape. If the controller drifts, the string check below fails loudly rather
// than this file quietly testing a copy nobody uses.
// The rule lives in utils/bookingScope.js since NEW-64 (one copy, shared).
const raw = require('fs').readFileSync(
  path.join(ROOT, 'utils', 'bookingScope.js'), 'utf8');
// COMMENTS STRIPPED FIRST. The first version of this scanned the whole file
// and fired on the comment that EXPLAINS the old bug — "the old
// `new RegExp(last10 + '$')`" reads exactly like the bug to a regex. A check
// that cannot tell code from its own documentation will fail forever on a file
// that is correct, which teaches everyone to ignore it.
const src = raw
  .replace(/\/\*[\s\S]*?\*\//g, '')     // block comments
  .replace(/^\s*\/\/.*$/gm, '');        // line comments

if (!/or\.push\(\{ phone10: last10 \}\)/.test(src)) {
  note('bookingQuery no longer matches on phone10 — if it went back to a regex '
     + 'against the raw `phone`, formatted numbers are silently missing again');
}
if (/new RegExp\(last10/.test(src)) {
  note('bookingQuery builds a regex from the raw phone again — that is the bug');
}
if (!/replace\(\/\\D\/g, ''\)\.slice\(-10\)/.test(src)) {
  note('bookingQuery takes the last 10 CHARACTERS rather than the last 10 DIGITS');
}

/* ══ 3. The two rules agree, on every format, in both directions ══════════ */
const { __clientOwns } = require(path.join(ROOT, 'controllers', 'jobMessageController'));
if (!__clientOwns) {
  note('jobMessageController does not expose clientOwns for testing — add '
     + '`exports.__clientOwns = clientOwns` so the two rules can be compared');
} else {
  const client = {
    _id: 'c-ada',
    email: 'ada@example.com',
    emailVerifiedAt: new Date(),
    phone: '2348012345678',
    phoneVerifiedAt: new Date(),
  };

  for (const f of FORMATS) {
    const booking = { email: 'someone-else@example.com', phone: f, phone10: phone10Of(f) };

    // What the LIST would do: match phone10 exactly.
    const inList = booking.phone10 === '8012345678';
    // What a CODE would do.
    const byCode = __clientOwns(booking, client);

    ok(inList === byCode,
      `the two rules disagree for ${JSON.stringify(f)}: list=${inList}, byCode=${byCode} — `
      + 'a booking you can open is missing from your history, or the reverse');
    ok(inList, `a booking with phone ${JSON.stringify(f)} is missing from the list`);
  }

  /* ══ 4. And it does NOT match somebody else ═════════════════════════════ */
  const other = { email: 'other@example.com', phone: '2349099999999', phone10: '9099999999' };
  ok(!__clientOwns(other, client),
    "SOMEONE ELSE'S BOOKING passes the ownership check — that is a cross-account leak");
  ok(other.phone10 !== '8012345678', "someone else's booking would appear in this list");

  // An UNVERIFIED phone proves nothing: anyone can type a number into a form.
  const unverified = { email: 'nobody@example.com', phone: '2348012345678', phoneVerifiedAt: null };
  const theirs = { email: 'someone@example.com', phone: '08012345678', phone10: '8012345678' };
  ok(!__clientOwns(theirs, unverified),
    'an UNVERIFIED phone number was accepted as proof of ownership — anyone could '
    + "type a stranger's number into their profile and read that person's bookings");

  // Email is matched case-insensitively, or a booking made with "Ada@Example.com"
  // disappears for a client stored as "ada@example.com".
  const shouty = { email: 'ADA@EXAMPLE.COM', phone: '0000000000', phone10: '0000000000' };
  ok(__clientOwns(shouty, client),
    'an email differing only in case failed the ownership check');

  /* NEW-64: AN UNVERIFIED EMAIL OWNS NOTHING. Anybody can register with a
     stranger's address; until the inbox is proved, only what the account
     booked itself (clientAccount) is its own. */
  const squatter = { _id: 'c-squat', email: 'ada@example.com', emailVerifiedAt: null };
  const adas = { email: 'ada@example.com', phone: '0000000000', phone10: '0000000000', clientAccount: 'c-ada' };
  ok(!__clientOwns(adas, squatter),
    "an UNVERIFIED email was accepted as proof of ownership: anybody registering with a stranger's address reads their bookings");
  ok(__clientOwns(adas, { _id: 'c-ada', email: 'x@y.z' }),
    'a booking made from this account (clientAccount) is not recognised as its own');
  const { bookingQuery } = require(path.join(ROOT, 'utils', 'bookingScope'));
  const q = JSON.stringify(bookingQuery(squatter));
  ok(!/ada@example\.com/.test(q), 'the list query matches an unverified email: ' + q);
  ok(/clientAccount/.test(q), 'the list query does not include the account itself: ' + q);
}

/* ══ 5. Nothing matches an account with neither identity ══════════════════ */
if (/or\.length \? \{ \$or: or \} : \{ _id: null \}/.test(src)) {
  // Good: the empty case can never match every booking in the collection.
} else {
  note('bookingQuery no longer falls back to a never-match query — an account '
     + 'with no email and no verified phone could be handed the whole collection');
}

console.log(errs.length ? '\nISSUES:\n - ' + errs.join('\n - ') + '\n'
                        : `\nNO ISSUES — ${FORMATS.length} phone formats all resolve to one client, `
                          + 'and the list and the code agree\n');
process.exit(errs.length ? 1 : 0);
