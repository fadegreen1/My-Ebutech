// controllers/payoutController.js
// Worker payout runs (admin) + a worker-facing earnings view.
//
// Eligible earnings = jobs the worker was assigned that the client has PAID
// (payment.status 'paid') and that haven't already been settled into a payout.
// The confidential formula lives in utils/payoutEngine.js; worker responses
// never include NGN internals or the signal breakdown.

'use strict';

const ContactInquiry = require('../models/ContactInquiry');
const Worker = require('../models/Worker');
const Payout = require('../models/Payout');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const baseUrl = require('../utils/baseUrl');
const { computePayout, usdRate } = require('../utils/payoutEngine');
const { emailEnabled, sendWorkerPayoutEmail } = require('../utils/email');
const { notifyWorker } = require('../utils/push');

// Paid, assigned, not-yet-settled jobs in [start, end).
async function eligibleJobs(start, end) {
  const q = {
    'payment.status': 'paid',
    'assignedWorker.id': { $ne: null },
    $or: [{ 'earnings.settledPayoutId': null }, { 'earnings.settledPayoutId': { $exists: false } }],
  };
  if (start || end) {
    q['payment.paidAt'] = {};
    if (start) q['payment.paidAt'].$gte = start;
    if (end) q['payment.paidAt'].$lt = end;
  }
  return ContactInquiry.find(q);
}

// Count active workers per state once, so the scarcity factor is consistent.
async function stateWorkerCounts() {
  const rows = await Worker.aggregate([
    { $match: { isActive: true } },
    { $group: { _id: '$state', n: { $sum: 1 } } },
  ]);
  const map = new Map();
  rows.forEach((r) => map.set(r._id, r.n));
  return map;
}

// Build per-worker payout computations for a period (no persistence).
async function computeRuns(start, end) {
  const jobs = await eligibleJobs(start, end);
  const byWorker = new Map();
  jobs.forEach((j) => {
    const id = String(j.assignedWorker.id);
    if (!byWorker.has(id)) byWorker.set(id, []);
    byWorker.get(id).push(j);
  });

  const counts = await stateWorkerCounts();
  const runs = [];
  for (const [workerId, wJobs] of byWorker) {
    const worker = await Worker.findById(workerId);
    if (!worker) continue;
    const calc = computePayout(worker, wJobs, { activeWorkersInState: counts.get(worker.state) });
    runs.push({ worker, jobs: wJobs, calc });
  }
  return runs;
}

function resolvePeriod(req) {
  const now = new Date();
  const days = parseInt(req.query.days || req.body.days, 10);
  let start = req.body.periodStart ? new Date(req.body.periodStart) : null;
  let end = req.body.periodEnd ? new Date(req.body.periodEnd) : null;
  if (!start && Number.isFinite(days) && days > 0) {
    start = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    end = now;
  }
  // Default: everything up to now that hasn't been paid out yet.
  if (!end) end = now;
  return { start, end };
}

/** GET /api/admin/payouts/preview?days=14 — what a run would produce (no writes). */
exports.previewPayouts = async (req, res, next) => {
  try {
    const { start, end } = resolvePeriod(req);
    const runs = await computeRuns(start, end);
    res.status(200).json({
      status: 'success',
      data: {
        period: { start, end },
        usdRate: usdRate(),
        totals: {
          workers: runs.length,
          jobs: runs.reduce((s, r) => s + r.calc.jobsCount, 0),
          grossNaira: runs.reduce((s, r) => s + r.calc.grossNaira, 0),
          payoutNaira: runs.reduce((s, r) => s + r.calc.payoutNaira, 0),
          payoutUsd: Math.round(runs.reduce((s, r) => s + r.calc.payoutUsd, 0) * 100) / 100,
        },
        workers: runs.map((r) => ({
          workerId: r.worker._id, name: r.worker.fullName, workerNumber: r.worker.workerNumber,
          profession: r.worker.profession, state: r.worker.state,
          jobs: r.calc.jobsCount, grossNaira: r.calc.grossNaira,
          payoutNaira: r.calc.payoutNaira, payoutUsd: r.calc.payoutUsd,
        })),
      },
    });
  } catch (err) { next(err); }
};

/** POST /api/admin/payouts/run { periodStart?, periodEnd?, days? } — persist payouts. */
exports.runPayouts = async (req, res, next) => {
  try {
    const { start, end } = resolvePeriod(req);
    const runs = await computeRuns(start, end);
    if (!runs.length) return next(new AppError('No unsettled paid jobs found for this period.', 400));

    const created = [];
    for (const r of runs) {
      const payout = await Payout.create({
        worker: {
          id: r.worker._id, name: r.worker.fullName, workerNumber: r.worker.workerNumber,
          profession: r.worker.profession, state: r.worker.state,
        },
        periodStart: start || r.jobs.reduce((min, j) => (min && min < j.createdAt ? min : j.createdAt), null),
        periodEnd: end,
        jobsCount: r.calc.jobsCount,
        grossNaira: r.calc.grossNaira,
        payoutNaira: r.calc.payoutNaira,
        payoutUsd: r.calc.payoutUsd,
        usdRate: r.calc.usdRate,
        jobIds: r.jobs.map((j) => j._id),
        signals: r.calc.signals,
        status: 'pending',
        runBy: req.admin.email,
      });
      // Mark the jobs settled so they can't be paid twice.
      await ContactInquiry.updateMany(
        { _id: { $in: r.jobs.map((j) => j._id) } },
        { $set: { 'earnings.settledPayoutId': payout._id, 'earnings.settledAt': new Date() } }
      );
      created.push(payout);

      // Notify the worker their payout is being processed (USD figure only).
      if (emailEnabled()) {
        sendWorkerPayoutEmail({
          name: r.worker.fullName, email: r.worker.email,
          amountUsd: r.calc.payoutUsd, status: 'processing',
          portalUrl: `${baseUrl(req)}/worker-login.html`,
        }).catch((e) => logger.error(`Payout email failed: ${e.message}`));
      }
      notifyWorker(r.worker._id, {
        title: 'Payout on the way',
        body: `$${Number(r.calc.payoutUsd).toFixed(2)} is being processed.`,
        data: { type: 'payout_processing', payoutId: String(payout._id) },
      }).catch(() => {});
    }

    logger.info(`Payout run by ${req.admin.email}: ${created.length} workers, $${created.reduce((s, p) => s + p.payoutUsd, 0).toFixed(2)}`);
    res.status(201).json({
      status: 'success',
      message: `Created ${created.length} payout(s).`,
      data: { count: created.length, payoutUsdTotal: Math.round(created.reduce((s, p) => s + p.payoutUsd, 0) * 100) / 100 },
    });
  } catch (err) { next(err); }
};

/** GET /api/admin/payouts?status=&page= — list payouts (admin). */
exports.listPayouts = async (req, res, next) => {
  try {
    const { status, page = 1, limit = 30 } = req.query;
    const filter = {};
    if (status) filter.status = status;
    const skip = (parseInt(page, 10) - 1) * parseInt(limit, 10);
    const [payouts, total] = await Promise.all([
      Payout.find(filter).sort({ createdAt: -1 }).skip(skip).limit(parseInt(limit, 10)),
      Payout.countDocuments(filter),
    ]);
    res.status(200).json({ status: 'success', results: payouts.length, total, data: payouts });
  } catch (err) { next(err); }
};

/** PATCH /api/admin/payouts/:id { status } — mark processing/paid/cancelled. */
exports.updatePayout = async (req, res, next) => {
  try {
    const { status } = req.body;
    if (!['pending', 'processing', 'paid', 'cancelled'].includes(status)) {
      return next(new AppError('Invalid payout status.', 422));
    }
    const payout = await Payout.findById(req.params.id);
    if (!payout) return next(new AppError('Payout not found.', 404));

    payout.status = status;
    if (status === 'paid' && !payout.paidAt) payout.paidAt = new Date();
    // Cancelling releases the jobs so they can be re-run later.
    if (status === 'cancelled') {
      await ContactInquiry.updateMany(
        { _id: { $in: payout.jobIds } },
        { $set: { 'earnings.settledPayoutId': null, 'earnings.settledAt': null } }
      );
    }
    await payout.save();

    if (status === 'paid' && emailEnabled()) {
      const worker = await Worker.findById(payout.worker.id);
      if (worker) {
        sendWorkerPayoutEmail({
          name: worker.fullName, email: worker.email, amountUsd: payout.payoutUsd, status: 'paid',
          portalUrl: `${baseUrl(req)}/worker-login.html`,
        }).catch((e) => logger.error(`Payout paid email failed: ${e.message}`));
      }
    }
    if (status === 'paid') {
      notifyWorker(payout.worker.id, {
        title: 'You have been paid',
        body: `$${Number(payout.payoutUsd).toFixed(2)} has been sent to your account.`,
        data: { type: 'payout_paid', payoutId: String(payout._id) },
      }).catch(() => {});
    }
    logger.info(`Payout ${payout._id} -> ${status} by ${req.admin.email}`);
    res.status(200).json({ status: 'success', data: payout });
  } catch (err) { next(err); }
};

/**
 * GET /api/worker/earnings  (worker) — SAFE view: current estimated earnings,
 * lifetime totals, and payout history in USD. No NGN internals, no signals.
 */
exports.workerEarnings = async (req, res, next) => {
  try {
    const workerId = req.worker._id;

    // Current unsettled paid jobs → live estimate for "processing soon".
    const pendingJobs = await ContactInquiry.find({
      'assignedWorker.id': workerId,
      'payment.status': 'paid',
      $or: [{ 'earnings.settledPayoutId': null }, { 'earnings.settledPayoutId': { $exists: false } }],
    });
    const counts = await stateWorkerCounts();
    const estimate = computePayout(req.worker, pendingJobs, { activeWorkersInState: counts.get(req.worker.state) });

    // Lifetime + period totals of value generated (gross of paid jobs).
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const yearStart = new Date(now.getFullYear(), 0, 1);
    const paidJobs = await ContactInquiry.find({ 'assignedWorker.id': workerId, 'payment.status': 'paid' })
      .select('quotedAmount payment.paidAt');
    const sumIn = (from) => paidJobs
      .filter((j) => j.payment && j.payment.paidAt && j.payment.paidAt >= from)
      .reduce((s, j) => s + (j.quotedAmount || 0), 0);

    // Payout history — safe fields only.
    const payouts = await Payout.find({ 'worker.id': workerId }).sort({ createdAt: -1 }).limit(24)
      .select('payoutUsd status periodStart periodEnd jobsCount paidAt createdAt');

    res.status(200).json({
      status: 'success',
      data: {
        currency: 'USD',
        estimatedNextPayoutUsd: estimate.payoutUsd,      // for the unsettled jobs
        estimatedFromJobs: estimate.jobsCount,
        lifetimeJobsPaid: paidJobs.length,
        totalValueGeneratedNairaThisMonth: sumIn(monthStart),
        totalValueGeneratedNairaThisYear: sumIn(yearStart),
        rating: req.worker.rating,
        jobsCompleted: req.worker.jobsCompleted,
        payouts: payouts.map((p) => ({
          amountUsd: p.payoutUsd, status: p.status, jobs: p.jobsCount,
          periodStart: p.periodStart, periodEnd: p.periodEnd, paidAt: p.paidAt, createdAt: p.createdAt,
        })),
      },
    });
  } catch (err) { next(err); }
};
