// utils/paystack.js
// Paystack integration for collecting job payments to the EBUTECH company
// account. Two complementary rails, both settling to the main account:
//   1. A per-job checkout (transaction initialize) — the client can pay by card
//      or bank transfer; the checkout also exposes a per-transaction virtual
//      account. Reconciled by our unique `reference`.
//   2. A dedicated virtual account (NUBAN) surfaced on the job so the client
//      can transfer directly to an account number (shown in email/SMS/in-app).
//
// Everything is gated behind paystackEnabled(): with no PAYSTACK_SECRET_KEY the
// app runs exactly as before (jobs stop at 'completed', no payment step), so
// this deploys safely before the keys are added in Render.

'use strict';

const crypto = require('crypto');
const logger = require('./logger');

const BASE = 'https://api.paystack.co';

function paystackEnabled() {
  return Boolean(process.env.PAYSTACK_SECRET_KEY);
}

function secret() {
  return process.env.PAYSTACK_SECRET_KEY;
}

// Small fetch wrapper with auth + timeout. Throws on non-2xx with Paystack's
// message so callers can log/decide.
async function api(path, { method = 'GET', body } = {}) {
  if (!paystackEnabled()) throw new Error('Paystack is not configured.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(BASE + path, {
      method,
      headers: {
        Authorization: `Bearer ${secret()}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.status === false) {
      throw new Error(json.message || `Paystack ${path} failed (${res.status})`);
    }
    return json.data;
  } finally {
    clearTimeout(timer);
  }
}

/** Initialize a transaction → returns { authorization_url, access_code, reference }. */
function initializeTransaction({ email, amountKobo, reference, metadata, callbackUrl }) {
  return api('/transaction/initialize', {
    method: 'POST',
    body: {
      email,
      amount: amountKobo,
      reference,
      metadata,
      callback_url: callbackUrl,
      channels: ['card', 'bank', 'bank_transfer', 'ussd'],
    },
  });
}

/** Verify a transaction by reference → returns the transaction object. */
function verifyTransaction(reference) {
  return api(`/transaction/verify/${encodeURIComponent(reference)}`);
}

/** Create (or fetch) a customer by email → returns the customer object. */
function createCustomer({ email, firstName, lastName, phone }) {
  return api('/customer', {
    method: 'POST',
    body: { email, first_name: firstName, last_name: lastName, phone },
  });
}

/**
 * Assign a dedicated virtual account (NUBAN) to a customer. Payments to it
 * settle to the main account. Requires the Dedicated Virtual Account feature on
 * the Paystack business + a supported preferred bank (wema-bank / titan-paystack).
 * Returns { account_number, account_name, bank: { name } }.
 */
function createDedicatedAccount({ customerCode, preferredBank }) {
  return api('/dedicated_account', {
    method: 'POST',
    body: { customer: customerCode, preferred_bank: preferredBank || process.env.PAYSTACK_PREFERRED_BANK || 'wema-bank' },
  });
}

/** Verify a Paystack webhook signature (HMAC SHA512 of the raw body). */
function verifySignature(rawBody, signature) {
  if (!paystackEnabled() || !signature) return false;
  const hash = crypto.createHmac('sha512', secret()).update(rawBody).digest('hex');
  // timing-safe compare
  const a = Buffer.from(hash);
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = {
  paystackEnabled,
  initializeTransaction,
  verifyTransaction,
  createCustomer,
  createDedicatedAccount,
  verifySignature,
};
