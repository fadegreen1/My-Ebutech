// utils/applicationRef.js
// The public reference for a worker application — "EBA-7K3M9QP".
//
// What it is for: the applicant quotes it when they ring or email to ask where
// their application is, the admin searches by it, and it is printed at the top
// of the record. Before it existed the only handle either side had was a
// 24-character Mongo id, which nobody can read down a phone line.
//
// Why it is NOT the worker number: `Worker.workerNumber` ("EBW-…") is half of
// the worker portal login, paired with a PIN. Printing it on a document, or
// letting an applicant read it aloud, would be handing out a credential. This
// reference is safe to say out loud, and that is the entire point of it.
//
// Random, not sequential. A sequential number leaks how many people have
// applied and lets anyone guess a neighbouring reference; the alphabet also
// drops O/I/L/0/1 so a reference read over a bad line does not come back wrong.

'use strict';

const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no O, I, L, 0, 1
const LEN = 7;
const PREFIX = 'EBA-';

/** Does this string look like an application reference? Used to route a search. */
const REF_RE = new RegExp(`^${PREFIX}[${ALPHABET}]{${LEN}}$`, 'i');

function randomRef() {
  let s = '';
  for (let i = 0; i < LEN; i += 1) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return PREFIX + s;
}

/**
 * A reference no existing application holds.
 * @param {import('mongoose').Model} Model the ProfessionalApplication model
 */
async function generateUniqueRef(Model) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const ref = randomRef();
    // The pre-find hook filters out soft-deleted rows, and a deleted row still
    // holds its reference in a unique index — so ask for both.
    // eslint-disable-next-line no-await-in-loop
    const taken = await Model.findOne({ applicationRef: ref, isDeleted: { $in: [true, false] } }).select('_id');
    if (!taken) return ref;
  }
  throw new Error('Could not generate a unique application reference.');
}

/** Accept "eba-7k3m9qp", "7K3M9QP" or " EBA-7K3M9QP " and return the stored form. */
function normalizeRef(input) {
  const s = String(input || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!s) return '';
  const withPrefix = s.startsWith(PREFIX) ? s : PREFIX + s;
  return REF_RE.test(withPrefix) ? withPrefix : '';
}

module.exports = { generateUniqueRef, normalizeRef, REF_RE, PREFIX };
