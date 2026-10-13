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
    let res;
    try {
      res = await fetch(BASE + path, {
        method,
        headers: {
          Authorization: `Bearer ${secret()}`,
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (netErr) {
      /* NO ANSWER IS NOT A NO. A timeout or a dropped connection says nothing
         about whether Paystack acted on the request, so the error is marked
         `uncertain` and a caller that was creating something must check the
         same reference before it ever asks again (utils/payments/transfers). */
      const err = new Error(`Paystack ${path} did not answer (${netErr.name === 'AbortError' ? 'timeout' : netErr.message})`);
      err.uncertain = true;
      err.status = 0;
      throw err;
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.status === false) {
      /* Carry the HTTP status and Paystack's own wording on the error.
         Without them every failure looks identical to the caller, and the two
         that matter most need OPPOSITE responses: "we could not find that
         account" is the worker's problem to fix, while "this business is not
         allowed to resolve accounts" is EBUTECH's — and telling a worker to
         re-check a correct account number because our Paystack account is not
         activated is worse than saying nothing. */
      const err = new Error(json.message || `Paystack ${path} failed (${res.status})`);
      err.status = res.status;
      err.paystackMessage = json.message || null;
      err.paystackCode = json.code || null;
      /* A 5xx may have been acted on before it failed: uncertain, like a
         timeout. A 4xx is Paystack saying no, which is definite. */
      err.uncertain = res.status >= 500;
      err.rateLimited = res.status === 429;
      throw err;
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

/**
 * PAY WITH TRANSFER, through the Charge API: a one-off account number for one
 * payment, which EBUTECH draws inside its own app instead of sending anybody
 * to a checkout link. Paystack answers `status: 'pending_bank_transfer'` with
 * `account_name`, `account_number`, `bank { name, slug }`,
 * `account_expires_at` and our `reference`; the money arriving is a signed
 * `charge.success` like any other. Paystack itself returns a transfer of the
 * wrong amount, a second transfer into the same account, and one made after
 * the account expired. Needs Pay with Transfer switched on for the business
 * (Paystack support enables it); without it this throws, and the clients
 * offer the card instead.
 */
function chargeBankTransfer({ email, amountKobo, reference, metadata, expiresAt }) {
  return api('/charge', {
    method: 'POST',
    body: {
      email,
      amount: amountKobo,
      reference,
      metadata,
      bank_transfer: expiresAt ? { account_expires_at: new Date(expiresAt).toISOString() } : {},
    },
  });
}

/**
 * CHECK PENDING CHARGE (GET /charge/:reference). Paystack's documented way to
 * find out what happened to a charge after a timeout or an exception on
 * /charge: wait ten seconds or more, then ask by the same reference. Never
 * create a second charge for the same payment without asking this first.
 */
function checkCharge(reference) {
  return api(`/charge/${encodeURIComponent(reference)}`);
}

/**
 * REFUND (POST /refund) a completed transaction, wholly or in part. Only ever
 * called by an admin action (utils/payments/refunds.js); never automatic.
 * Paystack answers with the refund's status and then sends refund.pending,
 * refund.processing, refund.needs-attention, refund.failed or
 * refund.processed. A bank-transfer payment can stall at needs-attention
 * until the customer's bank details are supplied.
 */
function createRefund({ transaction, amountKobo, merchantNote, customerNote }) {
  return api('/refund', {
    method: 'POST',
    body: {
      transaction,
      amount: amountKobo,
      currency: 'NGN',
      merchant_note: merchantNote,
      customer_note: customerNote,
    },
  });
}

/** Fetch one refund by its Paystack id. */
function fetchRefund(id) {
  return api(`/refund/${encodeURIComponent(id)}`);
}

/**
 * The refunds Paystack holds for one transaction (GET /refund?transaction=).
 * How a refund request that timed out is found out about: a refund is never
 * asked for twice without looking here first, because a second request for
 * part of a payment would be a second refund.
 */
function listRefunds({ transaction }) {
  return api(`/refund?transaction=${encodeURIComponent(transaction)}`);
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

/* ══════════════════════════════════════════════════════════════════════════
   PAYING WORKERS OUT — the other direction
   ══════════════════════════════════════════════════════════════════════════
   Everything above collects money TO EBUTECH. These three send it out again,
   and they exist to answer one question before a naira moves: does this
   account number really belong to this worker?

   The sequence matters and is not optional:
     listBanks()          → the worker PICKS their bank; nobody types a name
     resolveAccount()     → the BANK tells us whose account that number is
     createTransferRecipient() → Paystack keeps the details, we keep a token

   Without the resolve step, one transposed digit in a ten-digit NUBAN sends a
   worker's month to a stranger, and it is gone. With it, the worker sees the
   real account holder's name before they confirm, and we get an independent
   statement of who owns the account rather than trusting what was typed.
   ══════════════════════════════════════════════════════════════════════════ */

/* The bank list changes rarely and is identical for every worker, so it is
   cached in memory for an hour. Without this, every worker opening the payout
   screen costs a Paystack round trip before the form can even render. */
let bankCache = { at: 0, list: null };
const BANK_TTL_MS = 60 * 60 * 1000;

/**
 * Banks that can receive a transfer, for a country.
 * @returns {Promise<Array<{name: string, code: string, slug: string}>>}
 */
async function listBanks({ country = 'nigeria' } = {}) {
  if (bankCache.list && Date.now() - bankCache.at < BANK_TTL_MS) return bankCache.list;
  const data = await api(`/bank?country=${encodeURIComponent(country)}&perPage=200`);
  const list = (data || [])
    .filter((b) => b && b.name && b.code)
    .map((b) => ({ name: b.name, code: b.code, slug: b.slug }))
    .sort((a, b) => a.name.localeCompare(b.name));
  bankCache = { at: Date.now(), list };
  return list;
}

/**
 * Ask the bank who owns an account number.
 * @returns {Promise<{account_number: string, account_name: string}>}
 * Throws with Paystack's own message when the account cannot be found — which
 * is itself the useful answer, and is passed to the worker as "we could not
 * find that account" rather than being swallowed.
 */
function resolveAccount({ accountNumber, bankCode }) {
  return api(`/bank/resolve?account_number=${encodeURIComponent(accountNumber)}&bank_code=${encodeURIComponent(bankCode)}`);
}

/**
 * Register a transfer recipient. Paystack holds the bank details from here on
 * and hands back a token; we store the TOKEN, never the raw account number in
 * the clear. Same idea as a card vault, in the paying-out direction.
 * @returns {Promise<{recipient_code: string, details: object}>}
 */
function createTransferRecipient({ name, accountNumber, bankCode, currency = 'NGN' }) {
  return api('/transferrecipient', {
    method: 'POST',
    body: { type: 'nuban', name, account_number: accountNumber, bank_code: bankCode, currency },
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
  chargeBankTransfer,
  checkCharge,
  createRefund,
  fetchRefund,
  listRefunds,
  verifyTransaction,
  createCustomer,
  createDedicatedAccount,
  listBanks,
  resolveAccount,
  createTransferRecipient,
  verifySignature,
};
