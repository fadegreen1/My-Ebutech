// controllers/adminPaymentsController.js — the payments review queue.
//
// Money that could not be applied automatically (a wrong amount, a second
// payment for a paid bill, a payment nobody can match, a different currency)
// is HELD as a PaymentAttempt in `review_required` and raised as an alert.
// This is where a person decides what happens to it.
//
// READING is a sub-admin's job: answering "where did my money go" is support
// work. DECIDING (credit EBUPAY, refund) is the main admin's, like every other
// action in this product that moves money on a human's say-so.

'use strict';

const PaymentAttempt = require('../models/PaymentAttempt');
const WebhookEvent = require('../models/WebhookEvent');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const review = require('../utils/payments/review');
const refunds = require('../utils/payments/refunds');
const reconcile = require('../utils/payments/reconcile');
const { txnStatus } = require('../utils/payments/txn');
const { allowList, transferChannelOn } = require('../utils/ebupayAccess');
const { surplusPolicy } = require('../utils/payments/policy');

const REF = /^EBU[TXM]-[A-Z0-9]{12}$/;

async function load(req) {
  const ref = String(req.params.ref || '').trim().toUpperCase();
  if (!REF.test(ref)) return null;
  return PaymentAttempt.findOne({ reference: ref });
}

const kobo = (naira) => (naira === undefined || naira === null || naira === '' ? null : Math.round(Number(naira) * 100));

/* GET /api/admin/payments/attempts?status=attention|review_required|… */
exports.list = async (req, res, next) => {
  try {
    const status = String(req.query.status || 'attention');
    const rows = await review.list({ status, limit: req.query.limit });
    res.json({ status: 'success', data: { attempts: rows } });
  } catch (e) { next(e); }
};

/* GET /api/admin/payments/attempts/:ref */
exports.detail = async (req, res, next) => {
  try {
    const a = await load(req);
    if (!a) return next(new AppError('No payment with that reference.', 404));
    res.json({ status: 'success', data: { attempt: review.adminView(a) } });
  } catch (e) { next(e); }
};

/* GET /api/admin/payments/health — is the machinery working? */
exports.health = async (req, res, next) => {
  try {
    const [attention, refundPending, initiatingStale, deadEvents, failedEvents] = await Promise.all([
      PaymentAttempt.countDocuments({ status: 'review_required' }),
      PaymentAttempt.countDocuments({ status: 'refund_pending' }),
      PaymentAttempt.countDocuments({ status: 'initiating', createdAt: { $lt: new Date(Date.now() - 5 * 60 * 1000) } }),
      WebhookEvent.countDocuments({ status: 'dead' }),
      WebhookEvent.countDocuments({ status: 'failed' }),
    ]);
    const list = allowList();
    res.json({
      status: 'success',
      data: {
        transactions: txnStatus().supported === false ? 'unavailable' : (txnStatus().supported ? 'working' : 'not yet used'),
        transferChannel: transferChannelOn() ? 'on' : 'off',
        // How many are on the pilot list, never who.
        ebupayAccess: list === '*' ? 'everyone' : `${list.length} address${list.length === 1 ? '' : 'es'}`,
        surplusPolicy: surplusPolicy(),
        needsReview: attention,
        refundsPending: refundPending,
        stuckStarting: initiatingStale,
        webhookEventsFailed: failedEvents,
        webhookEventsDead: deadEvents,
        lastSweep: reconcile.lastSweep(),
      },
    });
  } catch (e) { next(e); }
};

function decided(res, out) {
  if (!out.ok) return res.status(409).json({ status: 'fail', message: out.error });
  return res.json({ status: 'success', data: { attempt: review.adminView(out.attempt), warning: out.warning || null } });
}

function needNote(req) {
  const note = String((req.body && req.body.note) || '').trim();
  return note.length >= 4 ? note : null;
}

/* POST /api/admin/payments/attempts/:ref/credit-wallet  { note } */
exports.creditWallet = async (req, res, next) => {
  try {
    const a = await load(req);
    if (!a) return next(new AppError('No payment with that reference.', 404));
    const note = needNote(req);
    if (!note) return next(new AppError('Say why. It is kept with the decision.', 422));
    const out = await review.creditToWallet(a, { admin: req.admin, note });
    if (out.ok) logger.info(`PAYMENTS: ${a.reference} credited to EBUPAY by admin ${req.admin && req.admin._id}`);
    return decided(res, out);
  } catch (e) { next(e); }
};

/* POST /api/admin/payments/attempts/:ref/refund  { amount (naira, optional), note } */
exports.refund = async (req, res, next) => {
  try {
    const a = await load(req);
    if (!a) return next(new AppError('No payment with that reference.', 404));
    const note = needNote(req);
    if (!note) return next(new AppError('Say why. It is kept with the decision.', 422));
    const out = await refunds.requestRefund(a, { amountKobo: kobo(req.body.amount), admin: req.admin, note });
    return decided(res, out);
  } catch (e) { next(e); }
};

/* POST /api/admin/payments/attempts/:ref/manual-refund  { externalReference, amount, note } */
exports.manualRefund = async (req, res, next) => {
  try {
    const a = await load(req);
    if (!a) return next(new AppError('No payment with that reference.', 404));
    const note = needNote(req);
    if (!note) return next(new AppError('Say why. It is kept with the decision.', 422));
    const out = await refunds.recordManualRefund(a, {
      externalReference: req.body.externalReference, amountKobo: kobo(req.body.amount), admin: req.admin, note,
    });
    return decided(res, out);
  } catch (e) { next(e); }
};

/* POST /api/admin/payments/reconcile — run one sweep now. */
exports.reconcileNow = async (req, res, next) => {
  try {
    const out = await reconcile.sweep();
    res.json({ status: 'success', data: out });
  } catch (e) { next(e); }
};
