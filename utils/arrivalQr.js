// utils/arrivalQr.js
// Signed QR image for the on-site arrival code. The QR simply encodes the
// 6-digit code so the worker can scan it instead of typing. The image is served
// from a signed URL (HMAC of the job id) that only appears in the client's
// private arrival email — so the code isn't exposed on the public tracker.

'use strict';

const crypto = require('crypto');
const QRCode = require('qrcode');

function secret() {
  return process.env.JWT_SECRET || 'ebutech-insecure-dev-secret';
}

function sign(jobId) {
  return crypto.createHmac('sha256', secret()).update('arrival:' + jobId).digest('hex').slice(0, 24);
}

function verify(jobId, token) {
  if (!token) return false;
  const a = Buffer.from(sign(jobId));
  const b = Buffer.from(String(token));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Full signed URL for the client's arrival QR image. */
function url(baseUrl, jobId) {
  return `${baseUrl}/api/qr/arrival/${jobId}?t=${sign(jobId)}`;
}

/** PNG buffer of a QR encoding `code`. */
function png(code) {
  return QRCode.toBuffer(String(code), {
    type: 'png', width: 240, margin: 1,
    color: { dark: '#111111', light: '#ffffff' },
  });
}

module.exports = { sign, verify, url, png };
