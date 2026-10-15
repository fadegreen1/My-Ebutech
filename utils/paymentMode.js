// utils/paymentMode.js — how a client pays EBUTECH right now. Asked by every
// place that starts a payment, so the answer exists once.
//
//   'paystack'  the switch is on and a Paystack key is set: card, Pay with
//               Transfer, the per-booking account, EBUPAY top-ups (as before)
//   'manual'    the main admin switched Paystack off: clients pay by bank
//               transfer to EBUTECH's verified company account, quoting the
//               booking code or order number, and staff confirm it by hand
//               (POST /api/admin/payments/manual/...)
//   'none'      the switch is on but no Paystack key is set: no payment step,
//               exactly as before Paystack existed
//
// WHAT THE SWITCH NEVER DOES: refuse money already on its way. A Paystack
// webhook for a checkout opened before the switch went off is still verified
// and applied (paymentController, utils/payments/). EBUPAY balances can still
// be spent; only adding money through Paystack pauses.
//
// READ THROUGH A SHORT CACHE (15 s), refreshed at once on every change made on
// this instance, so a view builder that cannot wait (clientView, orderView)
// can ask `cachedMode()` without a database call.

'use strict';

const mongoose = require('mongoose');
const PaymentSettings = require('../models/PaymentSettings');
const paystack = require('./paystack');
const logger = require('./logger');

const TTL_MS = 15 * 1000;
let cache = null;   // the lean settings document
let cachedAt = 0;

const DEFAULTS = { _id: 'payments', paystackOn: true, account: null, pending: null, history: [] };

async function loadSettings({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cachedAt < TTL_MS) return cache;
  /* No connection (a restart, the stub-driven checks): keep the last known
     answer rather than queue a query that times out. */
  if (mongoose.connection.readyState !== 1) return cache || DEFAULTS;
  try {
    const doc = await PaymentSettings.findById('payments').lean();
    cache = doc || DEFAULTS;
  } catch (e) {
    /* Unreadable settings keep the last known answer; with none at all, the
       default (Paystack on) is how EBUTECH has always run. */
    logger.warn(`Payment settings could not be read: ${e.message}`);
    cache = cache || DEFAULTS;
  }
  cachedAt = Date.now();
  return cache;
}

function invalidate() { cachedAt = 0; }

/** The account a client may pay into, or null. Only a VERIFIED one. */
function publicAccount(s) {
  const a = s && s.account;
  if (!a || !a.accountNumber || !a.verifiedAt) return null;
  return { bankName: a.bankName, accountNumber: a.accountNumber, accountName: a.accountName };
}

function modeOf(s) {
  if (s && s.paystackOn === false) return publicAccount(s) ? 'manual' : 'none';
  return paystack.paystackEnabled() ? 'paystack' : 'none';
}

/** `{ mode, account }` where account is set only in manual mode. */
async function paymentMode() {
  const s = await loadSettings();
  const mode = modeOf(s);
  return { mode, account: mode === 'manual' ? publicAccount(s) : null };
}

/** The last known answer, without waiting. Warm after the first read. */
function cachedMode() {
  if (!cache) {
    loadSettings().catch(() => {});
    return { mode: modeOf(DEFAULTS), account: null };
  }
  if (Date.now() - cachedAt >= TTL_MS) loadSettings().catch(() => {});
  const mode = modeOf(cache);
  return { mode, account: mode === 'manual' ? publicAccount(cache) : null };
}

/** Is Paystack the way money is collected right now? */
async function collectingByPaystack() {
  return (await paymentMode()).mode === 'paystack';
}

/**
 * What a client is shown to pay by hand: the account, the one thing they
 * must type into their bank app so staff can match the money (the booking
 * code, the order number, or the charge's reference), and the name the
 * transfer must come from (utils/payments/manual.js checks it).
 */
function manualView(account, narration, payerName) {
  if (!account) return null;
  return {
    bankName: account.bankName,
    accountNumber: account.accountNumber,
    accountName: account.accountName,
    narration: String(narration || ''),
    payerName: payerName ? String(payerName) : null,
  };
}

/** The refusal every Paystack-only door answers with while it is off. */
const PAYSTACK_OFF = {
  status: 'fail',
  code: 'PAYSTACK_OFF',
  message: 'Online payment is paused for now. Pay by bank transfer to EBUTECH: the account details are on your booking or order.',
};

module.exports = {
  loadSettings, invalidate, paymentMode, cachedMode, collectingByPaystack,
  publicAccount, modeOf, manualView, PAYSTACK_OFF,
};
