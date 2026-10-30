/**
 * utils/totp.js — time-based one-time codes, the kind Google Authenticator,
 * Microsoft Authenticator, Authy and 1Password all show (RFC 6238, built on
 * RFC 4226): HMAC-SHA1 over a 30-second counter, six digits.
 *
 * No dependency: it is forty lines of Node's own crypto, and a second-factor
 * library is exactly the kind of package not to add to an admin login without
 * need. scripts/check-admin-2fa.js holds it to the RFC's published vectors.
 *
 * Secrets are base32 (what an authenticator app's "enter a setup key" takes)
 * and are stored encrypted (utils/fieldCrypto.js), never in the clear.
 */
const crypto = require('crypto');

const STEP = 30;
const DIGITS = 6;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i === -1) throw new Error('Not a base32 secret');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new secret: 20 random bytes, the size RFC 4226 recommends. */
function newSecret() {
  return base32Encode(crypto.randomBytes(20));
}

/** The code for one 30-second step (HOTP over the step counter). */
function codeAt(secret, step, algo = 'sha1', digits = DIGITS) {
  const key = Buffer.isBuffer(secret) ? secret : base32Decode(secret);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac(algo, key).update(counter).digest();
  const off = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

const stepOf = (ms = Date.now()) => Math.floor(ms / 1000 / STEP);

/**
 * Check a code. A phone's clock drifts, so the step either side is accepted
 * too. Returns the step that matched (so the caller can refuse the same code
 * twice), or -1. The comparison is constant-time.
 */
function verify(secret, code, { now = Date.now(), window = 1 } = {}) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return -1;
  const here = stepOf(now);
  for (let d = -window; d <= window; d += 1) {
    const want = codeAt(secret, here + d);
    if (crypto.timingSafeEqual(Buffer.from(want), Buffer.from(c))) return here + d;
  }
  return -1;
}

/** The address an authenticator app reads from the QR code. */
function otpauthUri({ secret, account, issuer = 'EBUTECH' }) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP}`;
}

/* Backup codes: ten, each "xxxx-xxxx" from an alphabet with no look-alikes,
   stored only as SHA-256 hashes and each usable once. */
const BACKUP_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
function newBackupCodes(n = 10) {
  return Array.from({ length: n }, () => {
    const b = crypto.randomBytes(8);
    const s = Array.from(b, (x) => BACKUP_ALPHABET[x % BACKUP_ALPHABET.length]).join('');
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  });
}
const hashBackup = (code) => crypto.createHash('sha256')
  .update(String(code || '').toLowerCase().replace(/[^a-z0-9]/g, '')).digest('hex');

module.exports = { newSecret, codeAt, verify, stepOf, otpauthUri, base32Encode, base32Decode, newBackupCodes, hashBackup, STEP };
