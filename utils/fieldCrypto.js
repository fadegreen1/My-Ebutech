// utils/fieldCrypto.js
// AES-256-GCM encryption for sensitive identity fields stored at rest
// (e.g. government ID numbers). Ciphertext is stored as base64 in the shape
// "v1:<iv>:<authTag>:<data>" so it is self-describing and tamper-evident
// (GCM auth tag). Decryption failures never throw to the caller — they return
// null, so a rotated/incorrect key can't crash the app.
//
// Key resolution (in order):
//   1. process.env.APP_ENCRYPTION_KEY  — 64 hex chars (32 bytes). RECOMMENDED.
//      Generate with:  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
//   2. Fallback: a key derived from JWT_SECRET via scrypt, so the feature still
//      works out of the box. Set APP_ENCRYPTION_KEY in production for a
//      dedicated, rotatable key.

'use strict';

const crypto = require('crypto');
const logger = require('./logger');

const ALGO = 'aes-256-gcm';

let cachedKey = null;

function resolveKey() {
  if (cachedKey) return cachedKey;

  const raw = process.env.APP_ENCRYPTION_KEY;
  if (raw && /^[0-9a-fA-F]{64}$/.test(raw.trim())) {
    cachedKey = Buffer.from(raw.trim(), 'hex');
    return cachedKey;
  }

  // Fallback — derive a stable 32-byte key from JWT_SECRET.
  //
  // The last-resort literal below exists so a fresh clone works without any env
  // setup. It must NEVER be reachable in production: this key encrypts
  // applicants' government ID numbers, and the literal is printed in this repo.
  // server.js refuses to boot without a real JWT_SECRET (utils/validateEnv.js);
  // this second check covers entry points that skip that guard, such as the
  // seed script.
  const secret = process.env.JWT_SECRET || 'ebutech-insecure-dev-secret';
  if (!process.env.JWT_SECRET && process.env.NODE_ENV === 'production') {
    throw new Error(
      'Refusing to derive the field-encryption key from the built-in development ' +
      'secret in production. Set JWT_SECRET (and ideally APP_ENCRYPTION_KEY).'
    );
  }
  if (!process.env.APP_ENCRYPTION_KEY) {
    logger.warn(
      'APP_ENCRYPTION_KEY not set — deriving the field-encryption key from JWT_SECRET. ' +
      'Set a dedicated 64-hex-char APP_ENCRYPTION_KEY in production.'
    );
  }
  cachedKey = crypto.scryptSync(secret, 'ebutech-field-crypto-salt', 32);
  return cachedKey;
}

/**
 * Encrypt a UTF-8 string. Returns the ciphertext string, or null for
 * empty/nullish input.
 */
function encrypt(plaintext) {
  if (plaintext === undefined || plaintext === null || plaintext === '') return null;
  try {
    const key = resolveKey();
    const iv = crypto.randomBytes(12); // 96-bit nonce for GCM
    const cipher = crypto.createCipheriv(ALGO, key, iv);
    const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
  } catch (err) {
    logger.error(`fieldCrypto.encrypt failed: ${err.message}`);
    return null;
  }
}

/**
 * Decrypt a ciphertext string produced by encrypt(). Returns the plaintext,
 * or null if the value is empty, malformed, or the auth tag doesn't verify.
 */
function decrypt(ciphertext) {
  if (!ciphertext || typeof ciphertext !== 'string') return null;
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  try {
    const key = resolveKey();
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const data = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv(ALGO, key, iv);
    decipher.setAuthTag(tag);
    const dec = Buffer.concat([decipher.update(data), decipher.final()]);
    return dec.toString('utf8');
  } catch (err) {
    // Wrong key / tampered data / legacy plaintext — never throw.
    return null;
  }
}

/** Mask a value for display, e.g. "12345678901" -> "•••••••8901". */
function mask(value, visible = 4) {
  if (!value) return '';
  const s = String(value);
  if (s.length <= visible) return '•'.repeat(s.length);
  return '•'.repeat(Math.max(4, s.length - visible)) + s.slice(-visible);
}

module.exports = { encrypt, decrypt, mask };
