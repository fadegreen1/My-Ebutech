// utils/generateVerificationCode.js
// Generates unique Bolt-style worker verification codes, e.g. "EBT-3K7Q9A".
//
// Ambiguous characters (0/O, 1/I/L) are excluded from the alphabet so codes
// are easy to read aloud and re-type when a client verifies a technician
// on-site.

const Worker = require('../models/Worker');

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no O, I, L, 0, 1
const CODE_LENGTH = 6;
const PREFIX = 'EBT-';
const MAX_ATTEMPTS = 10;

function randomCode() {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    code += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  }
  return PREFIX + code;
}

/**
 * Generates a verification code guaranteed to be unique among current Workers.
 * Retries on the rare collision; throws after MAX_ATTEMPTS as a safety net.
 */
async function generateUniqueVerificationCode() {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const code = randomCode();
    // eslint-disable-next-line no-await-in-loop
    const existing = await Worker.findOne({ verificationCode: code }).select('_id');
    if (!existing) return code;
  }
  throw new Error('Could not generate a unique verification code — please try again.');
}

module.exports = { generateUniqueVerificationCode };
