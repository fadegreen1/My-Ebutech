// utils/escapeRegex.js
// Turn a user-supplied search term into a literal, safe fragment for a MongoDB
// $regex query.
//
// Why this matters
// ----------------
// Passing raw input into `{ $regex: input }` hands the caller a small
// programming language pointed at the database. Two problems follow:
//
//   1. ReDoS — a pattern like `(a+)+$` backtracks catastrophically. One request
//      can pin a CPU and stall the whole Node process for every other user.
//   2. Unintended matching — metacharacters let a search escape the field it was
//      meant to scan (e.g. `.*` to enumerate every row).
//
// express-mongo-sanitize does NOT cover this: it strips `$`/`.` from object
// KEYS to stop operator injection, and leaves values untouched — which is
// exactly where the regex lives.
//
// The search endpoints here are admin-authenticated, so this is hardening rather
// than an open door — but sub-admins are lower-trust than the main admin, and a
// stolen admin session shouldn't also be a one-request denial of service.

'use strict';

// Longer than any realistic name/email/phone search, short enough that even a
// pathological pattern can't do much before it's matched literally anyway.
const MAX_TERM_LENGTH = 100;

/**
 * Escape every regex metacharacter so the term matches literally.
 * Returns '' for nullish/empty input, so callers can skip the filter entirely.
 */
function escapeRegex(term) {
  if (term === undefined || term === null) return '';
  return String(term)
    .slice(0, MAX_TERM_LENGTH)
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = escapeRegex;
module.exports.MAX_TERM_LENGTH = MAX_TERM_LENGTH;
