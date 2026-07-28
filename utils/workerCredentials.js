// utils/workerCredentials.js
// Provisions worker-portal login credentials.
//
//   • workerNumber — a secret ID the worker signs in with (e.g. "EBW-7K3M9QP2").
//     Distinct from the client-facing verificationCode (EBT-…).
//   • setup token  — a one-time, hashed, expiring token embedded in the emailed
//     "set your PIN" link, so the PIN itself is never sent over email.

'use strict';

const crypto = require('crypto');
const Worker = require('../models/Worker');

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no O, I, L, 0, 1
const NUMBER_LEN = 8;
const PREFIX = 'EBW-';
const SETUP_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days to set the first PIN

function randomNumber() {
  let s = '';
  for (let i = 0; i < NUMBER_LEN; i += 1) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return PREFIX + s;
}

async function generateUniqueWorkerNumber() {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const n = randomNumber();
    // eslint-disable-next-line no-await-in-loop
    const existing = await Worker.findOne({ workerNumber: n }).select('_id');
    if (!existing) return n;
  }
  throw new Error('Could not generate a unique worker number.');
}

/** sha256 hash used for both the setup token and the on-site arrival code. */
function hashToken(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

/**
 * Provision (or re-provision) login for a worker: ensure a workerNumber exists
 * and mint a fresh setup token. Persists the worker. Returns the plaintext
 * setup token (for the email link) and the workerNumber. The PIN is NOT set
 * here — the worker sets it via the link.
 */
async function provisionWorkerLogin(worker) {
  if (!worker.workerNumber) {
    worker.workerNumber = await generateUniqueWorkerNumber();
  }
  const setupToken = crypto.randomBytes(32).toString('hex');
  worker.setupTokenHash = hashToken(setupToken);
  worker.setupTokenExpires = new Date(Date.now() + SETUP_TOKEN_TTL_MS);
  // Access stays disabled until the worker actually sets a PIN.
  await worker.save({ validateBeforeSave: false });
  return { workerNumber: worker.workerNumber, setupToken };
}

module.exports = { provisionWorkerLogin, generateUniqueWorkerNumber, hashToken };
