// utils/payments/webhooks.js — Paystack events, kept until they are done.
//
// THE ORDER IS THE POINT (controllers/paymentController.handleWebhook):
//
//   1. the signature is checked over the RAW bytes (HMAC SHA512, timing-safe)
//   2. the event is parsed and its shape checked
//   3. it is WRITTEN HERE (models/WebhookEvent), deduplicated by a key made
//      from what identifies it, and only THEN is Paystack answered 200
//   4. it is processed from that row: at once, and again with backoff if
//      anything fails, by the reconciliation sweep (utils/payments/reconcile)
//
// If step 3 fails, Paystack is answered 500 and delivers it again later. An
// event that keeps failing is retried with backoff up to MAX_ATTEMPTS times,
// then marked `dead` and raised as an alert: never silently dropped.
//
// A failure late in processing can never undo money that was applied: every
// handler below is idempotent (fixed ledger references, conditional claims on
// bills and attempts), so a retry re-runs safely and changes nothing that
// already happened.
//
// Where there is no database connection at all (the stub-driven checks), the
// event is processed BEFORE it is acknowledged instead, and a failure answers
// 500, which is the same promise kept the other way round.

'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');
const WebhookEvent = require('../../models/WebhookEvent');
const logger = require('../logger');
const { alert } = require('./alerts');

const MAX_ATTEMPTS = 12;
const LOCK_MS = 2 * 60 * 1000;
const backoffMs = (n) => Math.min(30 * 1000 * (2 ** Math.max(0, n - 1)), 60 * 60 * 1000);

/** May events be kept before they are acknowledged? */
function durable() {
  return mongoose.connection.readyState === 1;
}

/** A Paystack event we can act on at all: a named event with a data object. */
function wellFormed(event) {
  return !!event && typeof event === 'object'
    && typeof event.event === 'string' && event.event.length > 0 && event.event.length <= 100
    && !!event.data && typeof event.data === 'object' && !Array.isArray(event.data);
}

const str = (v, n = 120) => (v === undefined || v === null ? undefined : String(v).slice(0, n));
const num = (v) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));

/**
 * ONLY WHAT PROCESSING NEEDS. Never card details (bin, last4, authorization
 * codes), never the customer's name, phone or email, never the raw body.
 * The receiving account number is kept because it is how a transfer into a
 * wallet's own account is matched; it is never logged.
 */
function sanitize(data = {}) {
  const meta = data.metadata && typeof data.metadata === 'object' ? data.metadata : {};
  const auth = data.authorization && typeof data.authorization === 'object' ? data.authorization : {};
  const pickMeta = {};
  ['walletId', 'jobId', 'trackingCode', 'orderId', 'order', 'purpose', 'target', 'ebutech', 'attempt',
    'reference', 'receiver_account_number', 'transfer'].forEach((k) => {
    if (meta[k] !== undefined && meta[k] !== null && typeof meta[k] !== 'object') pickMeta[k] = str(meta[k]);
  });
  const out = {
    id: data.id !== undefined && data.id !== null ? str(data.id, 40) : undefined,
    reference: str(data.reference),
    amount: num(data.amount),
    currency: str(data.currency, 8),
    status: str(data.status, 40),
    channel: str(data.channel, 40),
    fees: num(data.fees),
    paid_at: str(data.paid_at || data.paidAt, 40),
    gateway_response: str(data.gateway_response, 120),
    transaction_reference: str(data.transaction_reference),
    refund_reference: str(data.refund_reference),
    customer: data.customer && data.customer.customer_code ? { customer_code: str(data.customer.customer_code, 40) } : undefined,
    metadata: Object.keys(pickMeta).length ? pickMeta : undefined,
    authorization: auth.receiver_bank_account_number
      ? { receiver_bank_account_number: str(auth.receiver_bank_account_number, 20) } : undefined,
    transaction: data.transaction && typeof data.transaction === 'object'
      ? { id: str(data.transaction.id, 40), reference: str(data.transaction.reference) } : undefined,
  };
  Object.keys(out).forEach((k) => out[k] === undefined && delete out[k]);
  return out;
}

/** One event, one row: the same delivery twice, or two racing, store once. */
function dedupeKey(event, d) {
  const parts = [event, d.id || '', d.reference || '', d.transaction_reference || '', d.refund_reference || '', d.status || ''];
  if (!d.id && !d.reference && !d.transaction_reference && !d.refund_reference) {
    // Nothing identifies it: its own content does.
    parts.push(JSON.stringify(d));
  }
  return crypto.createHash('sha256').update(parts.join('|')).digest('hex');
}

/**
 * Keep one event. Returns { doc, duplicate }. Throws if it could not be kept,
 * and then the caller answers Paystack 500 so it is delivered again.
 */
async function ingest(event) {
  const data = sanitize(event.data);
  const key = dedupeKey(event.event, data);
  try {
    const doc = await WebhookEvent.create({
      dedupeKey: key,
      event: event.event,
      reference: data.reference || data.transaction_reference || '',
      data,
      status: 'received',
      nextAttemptAt: new Date(),
    });
    return { doc, duplicate: false };
  } catch (e) {
    if (e && e.code === 11000) {
      const doc = await WebhookEvent.findOne({ dedupeKey: key });
      return { doc, duplicate: true };
    }
    throw e;
  }
}

/** What each event means. Returns a short outcome; throws to be retried. */
async function dispatch(event, data, { req = null } = {}) {
  switch (event) {
    case 'charge.success':
      return require('../../controllers/paymentController').routeChargeSuccess(data, { req });
    case 'bank.transfer.rejected':
      return require('./transfers').onTransferRejected(data);
    case 'refund.pending':
    case 'refund.processing':
    case 'refund.needs-attention':
    case 'refund.failed':
    case 'refund.processed':
      return require('./refunds').onRefundEvent(event, data);
    default:
      return `ignored:${event}`;
  }
}

/**
 * Process one stored event, if it is due and nobody else is on it.
 * Returns the row as it stands afterwards.
 */
async function processOne(id, { req = null } = {}) {
  const now = new Date();
  const ev = await WebhookEvent.findOneAndUpdate(
    {
      _id: id,
      $or: [
        { status: { $in: ['received', 'failed'] }, nextAttemptAt: { $lte: now } },
        { status: 'processing', lockUntil: { $lt: now } }, // a worker that died mid-way
      ],
    },
    { $set: { status: 'processing', lockUntil: new Date(now.getTime() + LOCK_MS) }, $inc: { attempts: 1 } },
    { new: true },
  );
  if (!ev) return WebhookEvent.findById(id);
  try {
    const outcome = String(await dispatch(ev.event, ev.data || {}, { req }) || 'done');
    return WebhookEvent.findOneAndUpdate({ _id: ev._id }, {
      $set: {
        status: outcome.startsWith('ignored') ? 'ignored' : 'processed',
        outcome: outcome.slice(0, 300),
        processedAt: new Date(),
        lockUntil: null,
      },
      $unset: { lastError: '' },
    }, { new: true });
  } catch (e) {
    const dead = ev.attempts >= MAX_ATTEMPTS;
    logger.error(`PAYMENTS: webhook ${ev.event} ${ev.reference || ''} failed (attempt ${ev.attempts}${dead ? ', giving up' : ''}): ${e.message}`);
    if (dead) {
      alert(`webhook-${ev._id}`, 'A Paystack event could not be processed', [
        `Event: ${ev.event}`, `Reference: ${ev.reference || 'none'}`, `Attempts: ${ev.attempts}`,
        `Last error: ${String(e.message).slice(0, 200)}`,
      ]).catch(() => {});
    }
    return WebhookEvent.findOneAndUpdate({ _id: ev._id }, {
      $set: {
        status: dead ? 'dead' : 'failed',
        lastError: String(e.message || e).slice(0, 500),
        nextAttemptAt: new Date(Date.now() + backoffMs(ev.attempts)),
        lockUntil: null,
      },
    }, { new: true });
  }
}

/** Everything due, oldest first, a bounded batch at a time. For the sweep. */
async function processDue({ limit = 25 } = {}) {
  const now = new Date();
  const due = await WebhookEvent.find({
    $or: [
      { status: { $in: ['received', 'failed'] }, nextAttemptAt: { $lte: now } },
      { status: 'processing', lockUntil: { $lt: now } },
    ],
  }).sort({ createdAt: 1 }).limit(limit).select('_id');
  let done = 0;
  for (const row of due) {
    // One at a time: the order Paystack sent them in is the order they apply.
    await processOne(row._id).catch((e) => logger.error(`PAYMENTS: webhook sweep: ${e.message}`));
    done += 1;
  }
  return done;
}

module.exports = {
  durable, wellFormed, sanitize, dedupeKey, ingest, dispatch, processOne, processDue,
  MAX_ATTEMPTS, backoffMs,
};
