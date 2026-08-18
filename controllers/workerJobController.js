// controllers/workerJobController.js
// Worker-side job lifecycle actions (Bolt-style):
//   assigned → en_route → arrived → in_progress → completed
// Each action is guarded: only the assigned worker may act, and only from the
// correct preceding stage. Timestamps are recorded at every step.

'use strict';

const crypto = require('crypto');
const ContactInquiry = require('../models/ContactInquiry');
const Worker = require('../models/Worker');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const { hashToken } = require('../utils/workerCredentials');
const baseUrl = require('../utils/baseUrl');
const { emailEnabled } = require('../utils/email');
const { sendClientWorkerEnRouteEmail, sendClientArrivalCodeEmail, sendClientRatingRequest } = require('../utils/email');
const { paystackEnabled } = require('../utils/paystack');
const { initiatePaymentForJob } = require('./paymentController');
const { sendSms } = require('../utils/sms');
const { notifyBooking } = require('../utils/push');
const arrivalQr = require('../utils/arrivalQr');

// Map the granular worker stage onto the coarse admin status so existing admin
// views/stats keep working.
function statusForStage(stage) {
  if (stage === 'requested') return 'pending';
  if (stage === 'cancelled') return 'cancelled';
  if (['completed', 'awaiting_payment', 'paid', 'closed'].includes(stage)) return 'completed';
  return 'in-progress'; // assigned / en_route / arrived / in_progress
}
exports.statusForStage = statusForStage;

// A safe view of a job for the worker (they need the client's contact + address
// to do the job, but not internal admin fields).
function jobView(j) {
  return {
    id: j._id,
    trackingCode: j.trackingCode,
    stage: j.stage,
    status: j.status,
    client: { name: j.name, phone: j.phone },
    service: {
      category: j.serviceCategory && j.serviceCategory.name,
      group: j.serviceGroup && j.serviceGroup.name,
      specific: j.specificService && j.specificService.name,
    },
    propertyType: j.propertyType,
    state: j.state,
    address: j.address,
    message: j.message,
    preferredDate: j.preferredDate,
    quotedAmount: j.quotedAmount,
    arrivalValidated: !!(j.arrival && j.arrival.validatedAt),
    // Has this worker confirmed they're taking the job? The stage stays
    // 'assigned' either way — accepting is a timestamp, not a new stage, so
    // nothing downstream had to change.
    accepted: !!(j.stageTimes && j.stageTimes.acceptedAt),
    times: j.stageTimes,
    createdAt: j.createdAt,
  };
}

// Load a job and assert it belongs to the logged-in worker.
async function loadOwnedJob(req) {
  const job = await ContactInquiry.findById(req.params.id).select('+arrival.codeHash +arrival.code');
  if (!job) throw new AppError('Job not found.', 404);
  const assignedId = job.assignedWorker && job.assignedWorker.id;
  if (!assignedId || String(assignedId) !== String(req.worker._id)) {
    throw new AppError('This job is not assigned to you.', 403);
  }
  return job;
}

/** GET /api/worker/jobs — active jobs assigned to this worker */
exports.getMyJobs = async (req, res, next) => {
  try {
    const jobs = await ContactInquiry.find({
      'assignedWorker.id': req.worker._id,
      stage: { $nin: ['cancelled'] },
    }).sort({ 'stageTimes.assignedAt': -1, createdAt: -1 });
    res.status(200).json({ status: 'success', results: jobs.length, data: jobs.map(jobView) });
  } catch (err) {
    next(err);
  }
};

/** GET /api/worker/jobs/:id */
exports.getJob = async (req, res, next) => {
  try {
    const job = await loadOwnedJob(req);
    res.status(200).json({ status: 'success', data: jobView(job) });
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /api/worker/jobs/:id/accept
 * The worker confirms they're taking the job. This records `acceptedAt` rather
 * than introducing an `accepted` stage — the job is still 'assigned', so every
 * existing guard, admin view and stat keeps working untouched.
 */
exports.accept = async (req, res, next) => {
  try {
    const job = await loadOwnedJob(req);
    if (job.stage !== 'assigned') {
      return next(new AppError('This job can no longer be accepted.', 409));
    }
    job.stageTimes = job.stageTimes || {};
    if (!job.stageTimes.acceptedAt) job.stageTimes.acceptedAt = new Date();
    await job.save();

    notifyBooking(job, {
      title: 'EBUTECH',
      body: 'Your professional has confirmed your booking.',
      data: { type: 'job_accepted', code: job.trackingCode },
    }).catch(() => {});

    logger.info(`Job ${job.trackingCode}: ACCEPTED by ${req.worker.workerNumber}`);
    res.status(200).json({ status: 'success', message: 'Job accepted.', data: jobView(job) });
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /api/worker/jobs/:id/decline   { reason? }
 * The worker can't take it (sick, off-shift, too far). The job goes back to the
 * pool for the admin to reassign, and the decline is recorded against both the
 * job (so it isn't handed straight back to the same person) and the worker (a
 * ranking signal — repeatedly turning work down should cost you position).
 */
exports.decline = async (req, res, next) => {
  try {
    const job = await loadOwnedJob(req);
    if (!['assigned', 'en_route'].includes(job.stage)) {
      return next(new AppError('You can only decline a job before you arrive.', 409));
    }

    const reason = String((req.body && req.body.reason) || '').trim().slice(0, 300);
    const workerName = req.worker.fullName;

    job.declinedBy = job.declinedBy || [];
    job.declinedBy.push({ workerId: req.worker._id, name: workerName, reason: reason || undefined, at: new Date() });

    // Back to the pool: clear the assignment entirely so the admin's picker
    // treats it as unassigned again.
    job.assignedWorker = undefined;
    job.assignedAt = null;
    job.stage = 'requested';
    job.status = statusForStage('requested');
    job.stageTimes = job.stageTimes || {};
    job.stageTimes.assignedAt = undefined;
    job.stageTimes.acceptedAt = undefined;
    job.stageTimes.enRouteAt = undefined;
    await job.save();

    Worker.updateOne({ _id: req.worker._id }, { $inc: { jobsDeclined: 1 } }).catch(() => {});

    // Tell the client, or the app goes silent at the one moment they'd be most
    // anxious: they were just told a professional was assigned, and now the
    // worker has vanished from their tracker with no explanation. Says nothing
    // about who declined or why — that's between us and the worker.
    notifyBooking(job, {
      title: 'EBUTECH',
      body: "We're assigning you another professional.",
      data: { type: 'worker_reassigning', code: job.trackingCode },
    }).catch(() => {});

    logger.warn(`Job ${job.trackingCode}: DECLINED by ${req.worker.workerNumber}${reason ? ` — ${reason}` : ''}; returned to pool`);
    res.status(200).json({ status: 'success', message: 'Job declined. It has been returned to EBUTECH for reassignment.' });
  } catch (err) {
    next(err);
  }
};

/** PATCH /api/worker/jobs/:id/on-my-way   assigned → en_route */
exports.onMyWay = async (req, res, next) => {
  try {
    const job = await loadOwnedJob(req);
    if (job.stage !== 'assigned') {
      return next(new AppError('You can only start heading out for a newly assigned job.', 409));
    }
    job.stage = 'en_route';
    job.status = statusForStage('en_route');
    job.stageTimes = job.stageTimes || {};
    job.stageTimes.enRouteAt = new Date();
    await job.save();

    if (emailEnabled()) {
      sendClientWorkerEnRouteEmail({
        name: job.name, email: job.email,
        worker: { name: req.worker.fullName, profession: req.worker.profession, phone: req.worker.phone, verificationCode: req.worker.verificationCode },
      }).catch((e) => logger.error(`En-route email failed: ${e.message}`));
    }
    notifyBooking(job, {
      title: 'EBUTECH',
      body: 'Your professional is on the way.',
      data: { type: 'worker_en_route', code: job.trackingCode },
    }).catch(() => {});

    logger.info(`Job ${job.trackingCode}: worker ${req.worker.workerNumber} EN ROUTE`);
    res.status(200).json({ status: 'success', data: jobView(job) });
  } catch (err) {
    next(err);
  }
};

/** PATCH /api/worker/jobs/:id/arrived   en_route → arrived (+ send client code) */
exports.arrived = async (req, res, next) => {
  try {
    const job = await loadOwnedJob(req);
    if (!['en_route', 'assigned'].includes(job.stage)) {
      return next(new AppError('You can only mark arrival for a job you are heading to.', 409));
    }

    // One-time 6-digit arrival code. The client receives it; we store only the
    // hash. The worker must enter it to prove they are the dispatched worker.
    const code = String(crypto.randomInt(100000, 1000000));
    job.stage = 'arrived';
    job.status = statusForStage('arrived');
    job.stageTimes = job.stageTimes || {};
    job.stageTimes.arrivedAt = new Date();
    // Store the hash (for validation) + plaintext (so the client's QR can be
    // regenerated); the plaintext is cleared once validated.
    job.arrival = { codeHash: hashToken(code), code, sentAt: new Date(), attempts: 0 };
    await job.save();

    // Signed QR image link for the client's email (worker can scan instead of type).
    const qrUrl = arrivalQr.url(baseUrl(req), String(job._id));

    if (emailEnabled()) {
      sendClientArrivalCodeEmail({
        name: job.name, email: job.email, code, qrUrl,
        worker: { name: req.worker.fullName, profession: req.worker.profession, verificationCode: req.worker.verificationCode },
      }).catch((e) => logger.error(`Arrival-code email failed: ${e.message}`));
    }
    // SMS the code straight to the client's phone (best channel for arrival).
    sendSms(job.phone, `EBUTECH: Your arrival code is ${code}. Give it to the professional at your location to confirm they are from EBUTECH. Do not share otherwise.`)
      .catch(() => {});

    // Push the client to the app rather than the code itself — the arrival code
    // must not sit on a lock screen, and the app can now fetch it over
    // POST /track/:code/arrival-code once the client opens it.
    notifyBooking(job, {
      title: 'Your professional has arrived',
      body: 'Open EBUTECH for the arrival code to confirm their identity.',
      data: { type: 'worker_arrived', code: job.trackingCode },
    }).catch(() => {});

    logger.info(`Job ${job.trackingCode}: worker ${req.worker.workerNumber} ARRIVED, code sent to client`);
    res.status(200).json({ status: 'success', message: 'Arrival code sent to the client. Ask them for it to validate.', data: jobView(job) });
  } catch (err) {
    next(err);
  }
};

/** POST /api/worker/jobs/:id/validate   { code }   arrived → in_progress (clock starts) */
exports.validateArrival = async (req, res, next) => {
  try {
    const job = await loadOwnedJob(req);
    if (job.stage !== 'arrived') {
      return next(new AppError('You can only validate right after marking that you have arrived.', 409));
    }
    const code = String((req.body && req.body.code) || '').trim();
    if (!/^\d{6}$/.test(code)) {
      return next(new AppError('Enter the 6-digit code the client received.', 400));
    }
    if ((job.arrival && job.arrival.attempts) >= 5) {
      return next(new AppError('Too many incorrect attempts. Please contact EBUTECH support.', 429));
    }
    if (!job.arrival || job.arrival.codeHash !== hashToken(code)) {
      job.arrival = job.arrival || {};
      job.arrival.attempts = (job.arrival.attempts || 0) + 1;
      await job.save();
      return next(new AppError('That code does not match. Please check with the client and try again.', 400));
    }

    // Validated — work officially begins now.
    job.stage = 'in_progress';
    job.status = statusForStage('in_progress');
    job.stageTimes = job.stageTimes || {};
    job.stageTimes.startedAt = new Date();
    job.arrival.validatedAt = new Date();
    job.arrival.code = undefined; // clear the plaintext code + disable the QR
    await job.save();

    logger.info(`Job ${job.trackingCode}: arrival VALIDATED, work started`);
    res.status(200).json({ status: 'success', message: 'Validated. You can start the job now.', data: jobView(job) });
  } catch (err) {
    next(err);
  }
};

/** POST /api/worker/jobs/:id/complete   { amount }   in_progress → completed */
exports.complete = async (req, res, next) => {
  try {
    const job = await loadOwnedJob(req);
    if (job.stage !== 'in_progress') {
      return next(new AppError('You can only complete a job that is in progress.', 409));
    }
    // Must be POSITIVE, not merely non-negative. Zero used to pass here, and the
    // app's own check (`n >= 0`) let an EMPTY amount box through as 0 — so a
    // worker could tap "Job done" with nothing typed, and the client would be
    // emailed and texted a request to pay ₦0, with a Paystack charge raised for
    // nothing. A genuinely free callout is an admin decision, not the result of
    // an empty field.
    const amount = Number((req.body && req.body.amount) != null ? req.body.amount : NaN);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) {
      return next(new AppError('Enter the agreed amount for the job (in Naira).', 400));
    }

    job.stage = 'completed';
    job.status = statusForStage('completed');
    job.quotedAmount = Math.round(amount);
    job.stageTimes = job.stageTimes || {};
    job.stageTimes.completedAt = new Date();
    if (!job.completedAt) job.completedAt = job.stageTimes.completedAt; // legacy field
    await job.save();

    // Count the completed job toward the worker's record (feeds ranking).
    Worker.updateOne({ _id: req.worker._id }, { $inc: { jobsCompleted: 1 } }).catch(() => {});

    logger.info(`Job ${job.trackingCode}: COMPLETED by ${req.worker.workerNumber}, amount ₦${job.quotedAmount}`);

    let message = 'Job marked complete.';
    if (paystackEnabled()) {
      // Create the payment request to the EBUTECH account; this moves the job to
      // 'awaiting_payment' and emails the client the amount + account/link. The
      // rating request fires after payment is confirmed (webhook).
      try {
        await initiatePaymentForJob(job, req);
        message = "Job complete. We've sent the client the payment details.";
      } catch (e) {
        logger.error(`Payment initiation failed for ${job.trackingCode}: ${e.message}`);
        message = 'Job complete. Payment could not be requested automatically — an admin will follow up.';
      }
    } else if (emailEnabled() && job.trackingCode) {
      // No gateway configured: ask for the rating now, as before.
      sendClientRatingRequest({
        name: job.name, email: job.email, workerName: req.worker.fullName,
        rateUrl: `${baseUrl(req)}/track?code=${job.trackingCode}`,
      }).catch((e) => logger.error(`Rating request email failed: ${e.message}`));
    }

    res.status(200).json({ status: 'success', message, data: jobView(job) });
  } catch (err) {
    next(err);
  }
};
