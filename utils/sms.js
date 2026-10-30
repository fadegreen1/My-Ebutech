// utils/sms.js
// SMS notifications for Nigeria (Termii by default). Best-effort and gated:
// with no provider key configured, smsEnabled() is false and sendSms() is a
// no-op (logged), so the app runs unchanged until the key is added in Render.
//
// Env:
//   SMS_PROVIDER      'termii' (default)
//   TERMII_API_KEY    from the Termii dashboard
//   TERMII_SENDER_ID  approved sender ID (default 'EBUTECH')
//   TERMII_CHANNEL    'generic' | 'dnd' | 'whatsapp' (default 'generic')

'use strict';

const logger = require('./logger');

function smsEnabled() {
  return Boolean(process.env.TERMII_API_KEY);
}

/**
 * Normalise a Nigerian phone number to E.164 digits (2348012345678).
 * Returns null if it doesn't look like a usable number.
 */
function normalizeNgPhone(raw) {
  let d = String(raw || '').replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('234')) { /* already country-coded */ }
  else if (d.startsWith('0')) d = '234' + d.slice(1);
  else if (d.length === 10) d = '234' + d; // e.g. 8012345678
  if (!/^234\d{10}$/.test(d)) return null;
  return d;
}

/**
 * Send an SMS. Never throws — returns { sent: boolean }. Safe to call
 * fire-and-forget.
 */
async function sendSms(to, message) {
  if (!smsEnabled()) {
    logger.warn('SMS not configured — skipping message (set TERMII_API_KEY to enable).');
    return { sent: false, reason: 'disabled' };
  }
  const phone = normalizeNgPhone(to);
  if (!phone) {
    logger.warn(`SMS skipped — unrecognised phone number: ${to}`);
    return { sent: false, reason: 'bad_number' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch('https://api.ng.termii.com/api/sms/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: phone,
        from: process.env.TERMII_SENDER_ID || 'EBUTECH',
        sms: message,
        type: 'plain',
        channel: process.env.TERMII_CHANNEL || 'generic',
        api_key: process.env.TERMII_API_KEY,
      }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || (data && data.code && data.code !== 'ok')) {
      logger.error(`SMS send failed to ${phone}: ${data.message || res.status}`);
      return { sent: false, reason: 'provider_error' };
    }
    logger.info(`SMS sent to ${phone} (${data.message_id || 'ok'})`);
    return { sent: true };
  } catch (err) {
    logger.error(`SMS send error to ${phone}: ${err.message}`);
    return { sent: false, reason: 'exception' };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { smsEnabled, sendSms, normalizeNgPhone };
