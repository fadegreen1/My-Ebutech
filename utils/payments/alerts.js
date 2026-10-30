// utils/payments/alerts.js — tell a person when money needs one.
//
// Structured and REDACTED: an attempt's reference, purpose, the bill it was
// for and the amounts, never an account number, a customer's details or a
// secret. Best-effort (rule 6): a failed email never undoes anything, and the
// same item is not mailed twice within ALERT_REPEAT_MS.

'use strict';

const logger = require('../logger');
const siteConfig = require('../siteConfig');

const ALERT_REPEAT_MS = 6 * 60 * 60 * 1000;
const sent = new Map(); // key -> time, per process; the attempt also records alertedAt

const naira = (kobo) => `₦${(Math.round(Number(kobo) || 0) / 100).toLocaleString('en-NG')}`;

/** Mask everything but the last four digits of an account number. */
function maskAccount(n) {
  const d = String(n || '').replace(/\D/g, '');
  return d.length > 4 ? `${'*'.repeat(d.length - 4)}${d.slice(-4)}` : d;
}

function adminUrl() {
  try {
    const origin = String(process.env.APP_BASE_URL || '').replace(/\/+$/, '');
    return origin ? origin + siteConfig.LINKS.adminPaymentsReview : null;
  } catch (e) { return null; }
}

/**
 * Raise one alert. `key` deduplicates (an attempt's reference, a wallet id).
 * Logged as an ERROR line whether or not email is configured, so Render's log
 * search finds every one.
 */
async function alert(key, title, lines = []) {
  logger.error(`PAYMENTS ALERT [${key}] ${title} :: ${lines.join(' | ')}`);
  const last = sent.get(key);
  if (last && Date.now() - last < ALERT_REPEAT_MS) return false;
  sent.set(key, Date.now());
  try {
    const { sendPaymentsAlertEmail } = require('../email');
    await sendPaymentsAlertEmail({ title, lines, adminUrl: adminUrl() });
    return true;
  } catch (e) {
    logger.warn(`Payments alert email failed for ${key}: ${e.message}`);
    return false;
  }
}

/** The lines for an attempt that needs review. */
function attemptLines(a) {
  return [
    `Reference: ${a.reference}`,
    `For: ${a.purpose}${a.target ? ` ${a.purpose === 'wallet' ? '(EBUPAY top-up)' : a.target}` : ''}`,
    `Asked: ${naira(a.expectedKobo)}  Received: ${naira(a.receivedKobo)}`,
    `Why: ${(a.review && (a.review.reason || a.review.code)) || 'unknown'}`,
  ];
}

module.exports = { alert, attemptLines, maskAccount, naira, ALERT_REPEAT_MS };
