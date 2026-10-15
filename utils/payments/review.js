// utils/payments/review.js — what staff can do with money held for review.
//
// Three decisions, each recorded with who made it, each possible ONCE:
//
//   creditToWallet      put the held money in the payer's EBUPAY
//                       (ledger reference `RVW:<attempt reference>`, unique,
//                       in the same transaction as the attempt's move)
//   requestRefund       through Paystack            (utils/payments/refunds)
//   recordManualRefund  refunded some other way     (utils/payments/refunds)
//
// No decision is ever made by code. This file is only reached from the admin
// routes (controllers/adminPaymentsController.js), main admin only.

'use strict';

const crypto = require('crypto');
const PaymentAttempt = require('../../models/PaymentAttempt');
const Client = require('../../models/Client');
const walletEngine = require('../wallet');
const { ebupayAllowedFor } = require('../ebupayAccess');
const { withTxn } = require('./txn');
const { move, naira } = require('./attempts');
const { maskAccount } = require('./alerts');

/** The admin's view of an attempt: everything a decision needs, nothing more. */
function adminView(a) {
  const st = a.settlement || {};
  return {
    id: String(a._id),
    reference: a.reference,
    source: a.source,
    channel: a.channel,
    purpose: a.purpose,
    target: a.target,
    client: a.client ? String(a.client) : null,
    status: a.status,
    expectedNaira: (a.expectedKobo || 0) / 100,
    receivedNaira: (a.receivedKobo || 0) / 100,
    receivedCurrency: a.receivedCurrency,
    appliedNaira: (st.appliedKobo || 0) / 100,
    walletNaira: (st.walletKobo || 0) / 100,
    heldNaira: (st.heldKobo || 0) / 100,
    refundedNaira: (st.refundedKobo || 0) / 100,
    providerTransactionId: a.providerTransactionId || null,
    providerReference: a.providerReference || null,
    providerStatus: a.providerStatus || null,
    // The collection account is EBUTECH's, but it is still masked here.
    account: a.account && a.account.accountNumber
      ? { bank: a.account.bank, accountNumber: maskAccount(a.account.accountNumber) } : null,
    expiresAt: a.expiresAt,
    review: a.review || null,
    refund: a.refund ? {
      status: a.refund.status || null,
      amountNaira: a.refund.amountKobo ? a.refund.amountKobo / 100 : null,
      requestedBy: a.refund.requestedBy || null,
      requestedAt: a.refund.requestedAt || null,
      processedAt: a.refund.processedAt || null,
      externalReference: a.refund.externalReference || null,
      providerRefundId: a.refund.providerRefundId || null,
    } : null,
    notice: a.providerNotice && a.providerNotice.code ? { code: a.providerNotice.code, at: a.providerNotice.at, count: a.providerNotice.count } : null,
    /* A bank transfer to the company account (utils/payments/manual.js):
       who it had to come from, who it came from, and the bank's reference. */
    manual: a.source === 'manual' && a.manual ? {
      payerName: a.manual.payerName || '',
      narration: a.manual.narration || '',
      sentAt: a.manual.sentAt || null,
      senderName: a.manual.senderName || null,
      bankReference: a.manual.bankReference || null,
      confirmedBy: a.manual.confirmedBy || null,
      confirmedAt: a.manual.confirmedAt || null,
    } : null,
    error: a.error && a.error.code ? a.error : null,
    reconcile: a.reconcile ? { attempts: a.reconcile.attempts, lastCheckedAt: a.reconcile.lastCheckedAt, lastError: a.reconcile.lastError } : null,
    history: (a.history || []).slice(-30),
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
}

/**
 * Put held money in the payer's EBUPAY. Only for a known client who has
 * EBUPAY (in the pilot, a client off the list would be credited a balance
 * they cannot see or spend: refund instead).
 */
async function creditToWallet(attempt, { admin, note }) {
  if (!attempt || attempt.status !== 'review_required') return { ok: false, error: 'Only a payment held for review can be credited.' };
  const held = Math.round(Number(attempt.settlement && attempt.settlement.heldKobo) || 0);
  if (!(held > 0)) return { ok: false, error: 'Nothing is held on this payment.' };
  if (!attempt.client) return { ok: false, error: 'This payment has no client on record, so it cannot go to an EBUPAY wallet. Refund it instead.' };
  if (attempt.receivedCurrency && String(attempt.receivedCurrency).toUpperCase() !== 'NGN') {
    return { ok: false, error: 'This payment was not in naira. Refund it instead.' };
  }
  const client = await Client.findById(attempt.client).select('email emailVerifiedAt').lean();
  if (!client) return { ok: false, error: 'That client no longer exists. Refund it instead.' };
  if (!ebupayAllowedFor(client)) return { ok: false, error: 'This client does not have EBUPAY yet. Refund it instead.' };

  const by = String((admin && (admin.email || admin._id)) || 'admin').slice(0, 120);
  /* THE CLAIM, before any money moves: two admins deciding at once (one
     crediting, one refunding) cannot both act. The refund path refuses a
     locked attempt (utils/payments/refunds.js). */
  const token = crypto.randomBytes(12).toString('hex');
  const now = new Date();
  const claimed = await PaymentAttempt.findOneAndUpdate(
    { _id: attempt._id, status: 'review_required', $or: [{ lockUntil: null }, { lockUntil: { $lt: now } }] },
    { $set: { lockUntil: new Date(now.getTime() + 2 * 60 * 1000), lockToken: token } },
    { new: true },
  );
  if (!claimed) return { ok: false, error: 'Somebody else is acting on this payment. Reload it.' };
  const w = await walletEngine.getOrCreateWallet(attempt.client);
  const reference = `RVW:${attempt.reference}`;
  const credit = {
    walletId: w._id,
    clientId: attempt.client,
    amountKobo: held,
    reference,
    kind: 'topup',
    channel: attempt.channel === 'bank_transfer' ? 'bank_transfer' : 'card',
    source: 'admin_review',
    paymentAttempt: attempt._id,
    gatewayReference: attempt.providerReference || attempt.reference,
    note: 'Added to EBUPAY by EBUTECH from a payment we held for you',
  };
  const set = {
    'settlement.walletKobo': (attempt.settlement.walletKobo || 0) + held,
    'settlement.heldKobo': 0,
    'settlement.state': 'credited',
    'review.resolvedAt': new Date(),
    'review.resolvedBy': by,
    'review.resolution': 'wallet_credit',
    'review.note': String(note || '').slice(0, 500),
    note: `${naira(held)} was added to your EBUPAY.`,
    lockUntil: null,
    lockToken: null,
  };
  /* The credit and the decision together, or neither. Without transactions
     (a standalone server), the credit's unique reference is what stops a
     second one: a retry finds it and only finishes the move. */
  const done = await withTxn(async (session) => {
    if (session) await walletEngine.credit({ ...credit, session });
    else await walletEngine.credit(credit);
    const moved = await move(attempt._id, 'review_required', 'paid', {
      set, by, note: `credited ${naira(held)} to EBUPAY`, session, extra: { lockToken: token },
    });
    if (!moved) throw Object.assign(new Error('Somebody else has just acted on this payment.'), { code: 'LOST_ATTEMPT' });
    return moved;
  }).catch(async (e) => {
    await PaymentAttempt.updateOne({ _id: attempt._id, lockToken: token }, { $set: { lockUntil: null, lockToken: null } }).catch(() => {});
    if (e && e.code === 'LOST_ATTEMPT') return null;
    throw e;
  });
  if (!done) return { ok: false, error: 'Somebody else has just acted on this payment. Reload it.' };
  require('../push').notifyClient(attempt.client, {
    title: 'EBUTECH', body: 'Money has been added to your EBUPAY balance.', data: { type: 'ebupay_topup' },
  }).catch(() => {});
  return { ok: true, attempt: done };
}

/** The queue, newest first. */
async function list({ status, limit = 50 } = {}) {
  const q = {};
  if (status === 'attention') q.status = { $in: ['review_required', 'refund_pending'] };
  else if (status) q.status = status;
  const rows = await PaymentAttempt.find(q).sort({ createdAt: -1 }).limit(Math.min(Math.max(Number(limit) || 50, 1), 200));
  return rows.map(adminView);
}

module.exports = { adminView, creditToWallet, list };
