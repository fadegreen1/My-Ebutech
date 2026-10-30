// utils/validateEnv.js
// Boot-time environment validation. Runs before the HTTP server starts.
//
// Why this exists
// ---------------
// Several security primitives fall back to a hardcoded development secret when
// their env var is missing:
//
//   • utils/fieldCrypto.js — derives the AES-256-GCM key that encrypts
//     applicants' GOVERNMENT ID NUMBERS at rest.
//   • utils/arrivalQr.js   — signs the arrival-QR links.
//
// Those fallbacks make local development painless, but if JWT_SECRET were ever
// unset in production the app would keep running and silently protect
// NDPA-regulated identity data with a string that is printed in this very
// repository. Nothing would look broken; the data would just be readable by
// anyone who can read the source.
//
// So: in production a missing or weak secret is a hard stop, not a warning.
// Failing to boot is loud, obvious, and fixable in one Render env edit —
// silently-weak crypto is none of those things.

'use strict';

const logger = require('./logger');

// Long enough that brute-forcing an HMAC/JWT signature is not on the table.
// `openssl rand -hex 48` (the value suggested in .env.example) gives 96 chars.
const MIN_SECRET_LENGTH = 32;

// Values that must never reach production — the in-repo dev fallbacks and the
// usual placeholder copy-paste suspects.
const FORBIDDEN_SECRETS = new Set([
  'ebutech-insecure-dev-secret',
  'secret',
  'changeme',
  'change-me',
  'your-secret-here',
  'test',
]);

function validateEnv() {
  const isProd = process.env.NODE_ENV === 'production';
  const errors = [];
  const warnings = [];

  const jwtSecret = String(process.env.JWT_SECRET || '').trim();

  if (!jwtSecret) {
    errors.push(
      'JWT_SECRET is not set. It signs every admin/worker/client session AND is the ' +
      'fallback key for encrypting applicants\' government ID numbers. ' +
      'Generate one with:  openssl rand -hex 48'
    );
  } else {
    if (FORBIDDEN_SECRETS.has(jwtSecret.toLowerCase())) {
      errors.push(
        'JWT_SECRET is set to a known placeholder/development value. ' +
        'Replace it with a unique random value:  openssl rand -hex 48'
      );
    } else if (jwtSecret.length < MIN_SECRET_LENGTH) {
      const msg =
        `JWT_SECRET is only ${jwtSecret.length} characters — it should be at least ` +
        `${MIN_SECRET_LENGTH}. Generate one with:  openssl rand -hex 48`;
      // Short-but-real secrets are a hard stop in production, a nudge in dev.
      (isProd ? errors : warnings).push(msg);
    }
  }

  // A dedicated, rotatable encryption key is strongly preferred over deriving
  // one from JWT_SECRET — otherwise rotating the JWT secret silently makes every
  // stored ID number undecryptable.
  const appKey = String(process.env.APP_ENCRYPTION_KEY || '').trim();
  if (!appKey) {
    warnings.push(
      'APP_ENCRYPTION_KEY is not set — the field-encryption key is being derived from ' +
      'JWT_SECRET. Set a dedicated key so rotating JWT_SECRET cannot orphan encrypted ' +
      'ID numbers:  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"'
    );
  } else if (!/^[0-9a-fA-F]{64}$/.test(appKey)) {
    warnings.push(
      'APP_ENCRYPTION_KEY is set but is not 64 hex characters, so it is being ignored ' +
      'and the key is derived from JWT_SECRET instead. Check the value.'
    );
  }

  warnings.forEach((w) => logger.warn(`Config: ${w}`));

  if (errors.length) {
    errors.forEach((e) => logger.error(`Config: ${e}`));
    logger.error('Refusing to start with an insecure configuration. Fix the above and redeploy.');
    // Give the logger a tick to flush before the process dies, so the operator
    // actually sees why it stopped in the Render log.
    setTimeout(() => process.exit(1), 100);
    return false;
  }

  return true;
}

module.exports = validateEnv;
module.exports.MIN_SECRET_LENGTH = MIN_SECRET_LENGTH;
