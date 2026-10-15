// utils/payments/reconcile.js — the sweep that catches what the webhook and
// the page missed.
//
// Paystack's webhook is the main way we hear about money, and the payment
// page polls while it is open. Either can miss: the instance was asleep or
// redeploying, the customer closed the app. This sweep runs every minute in
// the server (server.js) and on demand (scripts/reconcile-payments.js), and
// each pass is BOUNDED (a batch of each kind) and IDEMPOTENT: every action it
// takes is the same conditional, claim-first action the page or the webhook
// would take, so two sweeps, or a sweep and a webhook, cannot both act.
//
//   1. stored webhook events that are due (new, or failed and backed off)
//   2. attempts still `initiating` (Paystack's account never confirmed)
//   3. live attempts nobody is watching (pending / processing)
//   4. attempts that expired in the last day (a late success still lands)
//   5. settles that stopped half-way (money verified, lock lapsed)
//   6. refund requests Paystack never confirmed (looked up, never resent)
//   7. held payments nobody has been told about
//   8. manual payments (Paystack switched off) with nothing left to pay:
//      closed, so a client's history does not say "pending" for ever. Never
//      one the client said they sent: staff decide those.
//   9. every six hours: EBUPAY balances against their ledgers
//
// Render's free plan sleeps after fifteen minutes without traffic, and a
// sleeping instance runs no timers. A Paystack delivery wakes it, and its
// retries cover the gap; see docs/PAYMENTS-RUNBOOK.md for a paid plan or an
// external cron hitting the health endpoint.

'use strict';

const mongoose = require('mongoose');
const PaymentAttempt = require('../../models/PaymentAttempt');
const Wallet = require('../../models/Wallet');
const logger = require('../logger');
const webhooks = require('./webhooks');
const transfers = require('./transfers');
const refunds = require('./refunds');
const { alert, attemptLines } = require('./alerts');
const manual = require('./manual');

const BATCH = 20;
const LIVE_EVERY_MS = 2 * 60 * 1000;
const EXPIRED_EVERY_MS = 10 * 60 * 1000;
const DRIFT_EVERY_MS = 6 * 60 * 60 * 1000;

let running = false;
let lastDriftAt = 0;
let lastRun = null;

async function revisit(a, nextMs) {
  const after = await transfers.refresh(a, { by: 'reconcile' }).catch((e) => {
    logger.warn(`PAYMENTS: reconcile ${a.reference}: ${e.message}`);
    return null;
  });
  const now = after || a;
  /* Still open: come back later. Final: nothing more to look for. */
  const keep = ['initiating', 'pending', 'processing', 'expired'].includes(now.status);
  await PaymentAttempt.updateOne({ _id: a._id }, {
    $set: { 'reconcile.nextCheckAt': keep ? new Date(Date.now() + nextMs) : null },
  }).catch(() => {});
  return now;
}

/** One pass. Returns counts, for the log and the health panel. */
async function sweep() {
  if (running) return { skipped: true };
  if (mongoose.connection.readyState !== 1) return { skipped: true, reason: 'no database' };
  running = true;
  const out = { webhooks: 0, initiating: 0, live: 0, expired: 0, stranded: 0, refunds: 0, alerts: 0, manual: 0, drift: 0 };
  const now = new Date();
  try {
    out.webhooks = await webhooks.processDue({ limit: BATCH });

    /* Only Paystack transfers are asked about: a card record held for review
       and a manual bank transfer confirmed by staff have nothing to check. */
    const initiating = await PaymentAttempt.find({
      source: 'transfer', status: 'initiating', 'reconcile.nextCheckAt': { $lte: now },
    }).limit(BATCH);
    for (const a of initiating) { await transfers.refresh(a, { by: 'reconcile' }).catch(() => {}); out.initiating += 1; }

    const live = await PaymentAttempt.find({
      source: 'transfer',
      status: { $in: ['pending', 'processing'] },
      $or: [{ 'reconcile.nextCheckAt': null }, { 'reconcile.nextCheckAt': { $lte: now } }],
    }).limit(BATCH);
    for (const a of live) { await revisit(a, LIVE_EVERY_MS); out.live += 1; }

    const expired = await PaymentAttempt.find({
      source: 'transfer',
      status: 'expired',
      expiresAt: { $gt: new Date(now.getTime() - transfers.LATE_WINDOW_MS) },
      $or: [{ 'reconcile.nextCheckAt': null }, { 'reconcile.nextCheckAt': { $lte: now } }],
    }).limit(BATCH);
    for (const a of expired) { await revisit(a, EXPIRED_EVERY_MS); out.expired += 1; }

    const stranded = await PaymentAttempt.find({
      source: 'transfer',
      status: { $in: ['initiating', 'pending', 'processing', 'expired'] },
      receivedKobo: { $gt: 0 },
      lockUntil: { $lt: now },
    }).limit(BATCH);
    for (const a of stranded) {
      await transfers.refresh(a, { by: 'reconcile', force: true }).catch(() => {});
      out.stranded += 1;
    }

    const unconfirmed = await PaymentAttempt.find({
      status: 'refund_pending',
      $or: [{ 'refund.providerRefundId': null }, { 'refund.providerRefundId': { $exists: false } }],
      'refund.requestedAt': { $lt: new Date(now.getTime() - 60 * 1000) },
    }).limit(BATCH);
    for (const a of unconfirmed) { await refunds.reconcileUnconfirmed(a).catch(() => {}); out.refunds += 1; }

    const untold = await PaymentAttempt.find({ status: 'review_required', 'review.alertedAt': null }).limit(BATCH);
    for (const a of untold) {
      await alert(a.reference, 'Payment needs review', attemptLines(a)).catch(() => {});
      await PaymentAttempt.updateOne({ _id: a._id }, { $set: { 'review.alertedAt': new Date() } }).catch(() => {});
      out.alerts += 1;
    }

    out.manual = await manual.sweep({ limit: BATCH });

    if (Date.now() - lastDriftAt > DRIFT_EVERY_MS) {
      lastDriftAt = Date.now();
      out.drift = await checkDrift();
    }
  } catch (e) {
    logger.error(`PAYMENTS: reconcile sweep failed: ${e.message}`);
    out.error = e.message;
  } finally {
    running = false;
    lastRun = { at: new Date(), ...out };
  }
  const acted = Object.entries(out).filter(([k, v]) => k !== 'error' && v > 0);
  if (acted.length) logger.info(`PAYMENTS: reconcile ${acted.map(([k, v]) => `${k}=${v}`).join(' ')}`);
  return out;
}

/**
 * EBUPAY balances against their ledgers. `balanceKobo` is a cache; the
 * posted ledger rows are the truth (utils/wallet.js). Any difference is
 * raised, never "fixed" in code: a person finds out why first.
 */
async function checkDrift({ limit = 200 } = {}) {
  const { deriveBalanceKobo } = require('../wallet');
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const wallets = await Wallet.find({ updatedAt: { $gte: since } }).select('_id balanceKobo').limit(limit).lean();
  let drifted = 0;
  for (const w of wallets) {
    const ledger = await deriveBalanceKobo(w._id);
    if (ledger !== w.balanceKobo) {
      drifted += 1;
      alert(`drift-${w._id}`, 'An EBUPAY balance does not match its ledger', [
        `Wallet: ${w._id}`, `Balance: ${w.balanceKobo} kobo`, `Ledger: ${ledger} kobo`,
      ]).catch(() => {});
    }
  }
  return drifted;
}

function lastSweep() { return lastRun; }

/** Start the minute timer. Unref'd so it never keeps a shutting-down process alive. */
function start({ everyMs = 60 * 1000 } = {}) {
  const t = setInterval(() => { sweep().catch(() => {}); }, everyMs);
  if (t.unref) t.unref();
  return t;
}

module.exports = { sweep, start, checkDrift, lastSweep };
