// controllers/payoutController.js
// Worker payout runs (admin) + a worker-facing earnings view.
//
// Eligible earnings = jobs the worker was assigned that the client has PAID
// (payment.status 'paid') and that haven't already been settled into a payout.
// The confidential formula lives in utils/payoutEngine.js; worker responses
// never include NGN internals or the signal breakdown.

'use strict';

const mongoose = require('mongoose');
const ContactInquiry = require('../models/ContactInquiry');
const Worker = require('../models/Worker');
const Payout = require('../models/Payout');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const baseUrl = require('../utils/baseUrl');
const { computePayout, usdRate } = require('../utils/payoutEngine');
const { emailEnabled, sendWorkerPayoutEmail } = require('../utils/email');
// One definition of "can this worker be paid", shared with the worker's own
// payout screen. Two copies drifting apart is how money reaches an account
// that was supposed to be on hold.
const { payoutBlockReason } = require('./workerPayoutAccountController');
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
//
// Returns the worker-count map alongside the runs. runPayouts has to recompute
// each payout against the jobs it actually managed to claim, and the scarcity
// factor must be the SAME map the preview used — recounting mid-run would let
// a worker activating between the two calls change the figure between what an
// admin approved and what gets written.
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
  return { runs, counts };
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
    const { runs } = await computeRuns(start, end);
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
    const { runs, counts } = await computeRuns(start, end);
    if (!runs.length) return next(new AppError('No unsettled paid jobs found for this period.', 400));

    const created = [];
    const skipped = [];
    for (const r of runs) {
      /* ── IS THERE ANYWHERE SAFE TO SEND IT? ──────────────────────────────
       *
       * Checked BEFORE the jobs are claimed, so a worker who cannot be paid
       * yet keeps their jobs unsettled and is simply picked up by the next
       * run. Claiming first would mark the work settled against a payout that
       * must not move, and the jobs would never be eligible again.
       *
       * The reason that matters most here is the 48-hour hold after a bank
       * account changes. That window only protects anyone if the payout run
       * actually honours it — otherwise a redirected account is paid out
       * before the worker has read the warning, which is the exact outcome
       * the hold exists to prevent.
       *
       * One definition of "payable", in the payout-account controller, so
       * this check and the worker's own screen can never disagree. */
      const blocked = payoutBlockReason(r.worker);
      if (blocked) {
        logger.warn(`Payout run: skipping ${r.worker.workerNumber}, ${blocked}. `
          + 'Their jobs stay unsettled and will be picked up by the next run.');
        skipped.push({ workerNumber: r.worker.workerNumber, name: r.worker.fullName, reason: blocked });
        continue;
      }

      /* ── CLAIM THE JOBS FIRST, ATOMICALLY ────────────────────────────────
       *
       * This used to create the Payout and THEN mark the jobs settled, which
       * is a read-then-write race with real money on the other end of it:
       *
       *   run A  reads J1, J2 as unsettled
       *   run B  reads J1, J2 as unsettled   (A has not written yet)
       *   run A  creates payout P_A, marks them settled
       *   run B  creates payout P_B, marks them settled again
       *
       * Two payouts for the same jobs, the same worker listed twice in the
       * pending queue, and nothing in the data to say which is the duplicate.
       * No exotic trigger needed: an admin double-clicking "Run payouts", or a
       * slow request retried by a browser or proxy, is enough.
       *
       * The fix is to make the claim the gate, and to do it before anything
       * else exists. `updateMany` applies its filter per document atomically,
       * so a job whose settledPayoutId is already set simply does not match —
       * whichever run gets there first wins it, and the loser is told.
       */
      const payoutId = new mongoose.Types.ObjectId();
      const wanted = r.jobs.map((j) => j._id);
      await ContactInquiry.updateMany(
        {
          _id: { $in: wanted },
          $or: [
            { 'earnings.settledPayoutId': null },
            { 'earnings.settledPayoutId': { $exists: false } },
          ],
        },
        { $set: { 'earnings.settledPayoutId': payoutId, 'earnings.settledAt': new Date() } },
      );

      // What we ACTUALLY got. Read back rather than trusting modifiedCount:
      // a concurrent run may have taken some of them, and we must pay for
      // exactly the jobs carrying our id and no others.
      const claimed = await ContactInquiry.find({ 'earnings.settledPayoutId': payoutId });
      if (!claimed.length) {
        logger.warn(`Payout run: every job for ${r.worker.workerNumber} was already `
          + 'claimed by a concurrent run, skipping, nothing paid twice.');
        continue;
      }
      if (claimed.length !== wanted.length) {
        logger.warn(`Payout run: claimed ${claimed.length} of ${wanted.length} jobs for `
          + `${r.worker.workerNumber}; the rest went to a concurrent run.`);
      }

      // Recompute on exactly what was claimed. Paying the figure worked out
      // for a larger set would overpay by the difference.
      const calc = computePayout(r.worker, claimed, {
        activeWorkersInState: counts.get(r.worker.state),
      });

      let payout;
      try {
        payout = await Payout.create({
          _id: payoutId,
          worker: {
            id: r.worker._id, name: r.worker.fullName, workerNumber: r.worker.workerNumber,
            profession: r.worker.profession, state: r.worker.state,
          },
          periodStart: start || claimed.reduce((min, j) => (min && min < j.createdAt ? min : j.createdAt), null),
          periodEnd: end,
          jobsCount: calc.jobsCount,
          grossNaira: calc.grossNaira,
          payoutNaira: calc.payoutNaira,
          payoutUsd: calc.payoutUsd,
          usdRate: calc.usdRate,
          jobIds: claimed.map((j) => j._id),
          signals: calc.signals,
          status: 'pending',
          runBy: req.admin.email,
        });
      } catch (err) {
        // The jobs are claimed but the payout does not exist, which would
        // strand them: never eligible again, never paid. Release and re-raise.
        await ContactInquiry.updateMany(
          { 'earnings.settledPayoutId': payoutId },
          { $set: { 'earnings.settledPayoutId': null, 'earnings.settledAt': null } },
        ).catch((e) => logger.error(
          `PAYOUT STRANDED: could not release jobs claimed by ${payoutId}, ${e.message}. `
          + 'These jobs need manual reconciliation.'));
        throw err;
      }
      r.calc = calc;                       // so the notification below matches
      created.push(payout);

      // Notify the worker their payout is being processed (USD figure only).
      if (emailEnabled()) {
        sendWorkerPayoutEmail({
          name: r.worker.fullName, email: r.worker.email,
          amountUsd: r.calc.payoutUsd, status: 'processing',
          portalUrl: `${require('../utils/siteConfig').url(require('../utils/siteConfig').LINKS.workerDashboard, req)}#/earnings`,
        }).catch((e) => logger.error(`Payout email failed: ${e.message}`));
      }
      notifyWorker(r.worker._id, {
        title: 'Payout on the way',
        body: `$${Number(r.calc.payoutUsd).toFixed(2)} is being processed.`,
        data: { type: 'payout_processing', payoutId: String(payout._id) },
      }).catch(() => {});
    }

    logger.info(`Payout run by ${req.admin.email}: ${created.length} workers, `
      + `$${created.reduce((s, p) => s + p.payoutUsd, 0).toFixed(2)}`
      + (skipped.length ? `, ${skipped.length} skipped (no payable account)` : ''));

    /* Skipped workers are REPORTED, not swallowed. Someone who set up their
       account an hour ago, or whose bank name did not match and is waiting on
       a review, has to be visible to the admin running this — otherwise they
       quietly miss payouts and the first anyone hears of it is the worker
       asking where their money is. */
    res.status(201).json({
      status: 'success',
      message: `Created ${created.length} payout(s).`
        + (skipped.length ? ` ${skipped.length} worker(s) skipped. See below.` : ''),
      data: {
        count: created.length,
        payoutUsdTotal: Math.round(created.reduce((s, p) => s + p.payoutUsd, 0) * 100) / 100,
        skipped,
      },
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

/**
 * Which status a payout may move to from where it is.
 *
 * `paid` and `cancelled` are TERMINAL, and that is the point of this table:
 *
 *  - Leaving `paid` would be undoing something that happened in the real world.
 *    Cancelling a paid payout used to release its jobs back into the pool, so
 *    the next run picked them up and the worker was queued for money they had
 *    already been sent. One PATCH, paid twice.
 *  - Leaving `cancelled` is just as bad in the other direction: the jobs went
 *    back into the pool the moment it was cancelled and may already sit in a
 *    newer payout. Flipping the old one to `paid` pays for them a second time
 *    and emails the worker about it.
 */
const PAYOUT_TRANSITIONS = {
  pending: ['processing', 'paid', 'cancelled'],
  processing: ['paid', 'cancelled'],
  paid: [],
  cancelled: [],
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

    const from = payout.status || 'pending';

    // Re-sending the same status is a no-op, not a repeat. A retried request or
    // a double-clicked button must not email and push the worker "You have been
    // paid" a second time for one payment — they will count the notifications,
    // not the transfers.
    if (from === status) {
      return res.status(200).json({ status: 'success', data: payout });
    }
    if (!(PAYOUT_TRANSITIONS[from] || []).includes(status)) {
      return next(new AppError(
        `A ${from} payout cannot be changed to ${status}.`
        + (from === 'paid'
          ? ' This payout has already been sent; releasing its jobs would pay them twice.'
          : ''),
        409,
      ));
    }

    payout.status = status;
    if (status === 'paid' && !payout.paidAt) payout.paidAt = new Date();

    // Cancelling releases the jobs so they can be re-run later — but ONLY the
    // ones still claimed by THIS payout. Scoping this to `jobIds` alone released
    // jobs that a newer payout had since claimed: cancel P1, run (P2 claims the
    // job), cancel P1 again from a stale list, and the job is loose while P2
    // still lists it. It gets paid by P2 and again by the next run.
    if (status === 'cancelled') {
      await ContactInquiry.updateMany(
        { _id: { $in: payout.jobIds }, 'earnings.settledPayoutId': payout._id },
        { $set: { 'earnings.settledPayoutId': null, 'earnings.settledAt': null } }
      );
    }
    await payout.save();

    if (status === 'paid' && emailEnabled()) {
      const worker = await Worker.findById(payout.worker.id);
      if (worker) {
        sendWorkerPayoutEmail({
          name: worker.fullName, email: worker.email, amountUsd: payout.payoutUsd, status: 'paid',
          portalUrl: `${require('../utils/siteConfig').url(require('../utils/siteConfig').LINKS.workerDashboard, req)}#/earnings`,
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
