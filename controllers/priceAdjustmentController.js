// controllers/priceAdjustmentController.js
// "THIS JOB IS SMALLER THAN THE TRIP TO IT."
//
// THE PROBLEM THE PRICE GRID CREATED
// ----------------------------------
// The grid is EBUTECH's published expectation for a normal instance of a job
// in a kind of building (utils/estimator.js). It is a good number and it is a
// STALE number: cable prices move, a band set in January is read in June, and
// the grid cannot know that this particular ₦9,000 socket job is forty minutes
// across Port Harcourt in traffic.
//
// Without a way to say so, a worker's only options on a job that does not pay
// for itself are to decline it — which leaves the client with nobody — or to
// take it and settle it on the doorstep, which is the conversation about money
// on arrival that the estimate exists to prevent.
//
// THE SHAPE, AND WHY IT IS BOLT'S
// -------------------------------
//   worker accepts  →  may propose ONE adjustment, capped, with a reason
//                   →  the CLIENT accepts it  →  only then does anybody travel
//
// Three things make this safe rather than an invitation to inflate:
//
//   1. IT IS CAPPED. ₦10,000, and the cap is the entire reason this can exist
//      without an admin in the middle. A ceiling a client can read in advance
//      is a different thing from an open box.
//   2. THE CLIENT ACCEPTS BEFORE ANYBODY MOVES. A worker cannot set off on an
//      adjusted price the client has not agreed to, so the worst case is a
//      declined adjustment and a client who knows where they stand — not
//      somebody arriving and asking for more.
//   3. ONE PER JOB. "Ask, get refused, ask for less" is haggling, and haggling
//      over a booking is the experience this product is meant to remove.
//
// A DECLINE IS NOT A PUNISHMENT, EITHER WAY
// -----------------------------------------
// If the client says no, the adjustment is simply gone and the job stands at
// the original figure. The worker may then travel, or decline the job the
// normal way and the ring finds somebody else. Nobody is forced: not the
// client into paying more, and not the worker into a job that does not pay for
// itself. Forcing either is how one of them stops using EBUTECH.

'use strict';

const ContactInquiry = require('../models/ContactInquiry');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const baseUrl = require('../utils/baseUrl');
const { trackUrl: trackUrlFor } = require('../utils/siteConfig');
const { notifyClientEventInBackground } = require('../utils/clientNotify');
const { notifyWorker } = require('../utils/push');
const { naira } = require('../utils/estimator');

/* ── THE CAP ─────────────────────────────────────────────────────────────────
 *
 * ₦10,000. This number is load-bearing: it is what makes a worker-set figure
 * acceptable without a human checking each one, so it has to stay small enough
 * that the worst case is an irritation rather than a loss. Raising it is not a
 * tuning decision — it changes what this feature is.
 */
const ADJUSTMENT_CAP_NGN = 10000;

/** Live where the client has not answered yet. */
function pendingAdjustment(job) {
  const a = job.priceAdjustment;
  return a && a.status === 'proposed' ? a : null;
}

/** What both sides see. The reason is shown to the client — it is the whole case. */
function adjustmentView(a) {
  if (!a || !a.status) return null;
  return {
    amount: a.amount,
    reason: a.reason || null,
    status: a.status,
    proposedAt: a.proposedAt || null,
    decidedAt: a.decidedAt || null,
    cap: ADJUSTMENT_CAP_NGN,
  };
}

exports.ADJUSTMENT_CAP_NGN = ADJUSTMENT_CAP_NGN;
exports.pendingAdjustment = pendingAdjustment;
exports.__adjustmentView = adjustmentView;

/**
 * POST /api/worker/jobs/:id/adjustment — `{ amount, reason }`
 *
 * Only at `assigned`, and only once. Before accepting there is nothing to
 * adjust; after setting off the client has already agreed to travel on a
 * figure, and changing it then is the doorstep conversation again.
 */
exports.propose = async (req, res, next) => {
  try {
    const job = await ContactInquiry.findById(req.params.id);
    if (!job) return next(new AppError('Job not found.', 404));
    const assigned = job.assignedWorker && job.assignedWorker.id;
    if (!assigned || String(assigned) !== String(req.worker._id)) {
      return next(new AppError('This job is not assigned to you.', 403));
    }

    if (job.stage !== 'assigned') {
      return next(new AppError(
        job.stage === 'requested'
          ? 'Accept the job first.'
          : 'You have already set off on this job. The price agreed before you left stands. If '
            + 'the work turns out to be bigger than it looked, ask for the difference once you '
            + 'are there and can say what it is for.',
        409, 'wrong_stage',
      ));
    }

    /* ONE PER JOB, whatever the outcome. "Ask, get refused, ask for less" is
       haggling over a booking, which is the experience this removes. */
    if (job.priceAdjustment && job.priceAdjustment.status) {
      return next(new AppError(
        job.priceAdjustment.status === 'proposed'
          ? 'The client has this and has not answered yet.'
          : 'You have already asked about the price on this job once.',
        409, 'already_asked',
      ));
    }

    const amount = Number(String((req.body && req.body.amount) || '').replace(/[₦,\s]/g, ''));
    if (!Number.isFinite(amount) || amount <= 0) {
      return next(new AppError('How much extra does this job need?', 400));
    }
    if (amount > ADJUSTMENT_CAP_NGN) {
      return next(new AppError(
        `The most you can add is ${naira(ADJUSTMENT_CAP_NGN)}. If this job needs more than that, `
        + 'it is a different job from the one EBUTECH priced, decline it and tell us why, and we '
        + 'will reprice it properly.',
        400, 'over_cap',
      ));
    }

    /* A REASON IS REQUIRED, and it is not paperwork: it is the only thing the
       client has to decide on. "₦3,000 more" is a demand; "this is 40 minutes
       out and the job is one socket" is something somebody can agree with. */
    const reason = String((req.body && req.body.reason) || '').trim().slice(0, 300);
    if (reason.length < 5) {
      return next(new AppError(
        'Tell the client why. They see this, and it is what they are deciding on.',
        400, 'reason_required',
      ));
    }

    job.priceAdjustment = {
      amount: Math.round(amount),
      reason,
      status: 'proposed',
      proposedAt: new Date(),
      by: { id: req.worker._id, name: req.worker.fullName, workerNumber: req.worker.workerNumber },
    };
    await job.save();

    logger.info(
      `Job ${job.trackingCode}: ${req.worker.workerNumber} proposed +${naira(amount)}, ${reason.slice(0, 100)}`,
    );

    notifyClientEventInBackground('price_adjustment', {
      booking: job,
      mail: {
        name: job.name,
        email: job.email,
        code: job.trackingCode,
        amount: Math.round(amount),
        reason,
        workerName: job.assignedWorker && job.assignedWorker.name,
        estimateTypical: (job.estimate && job.estimate.typical) || null,
        cap: ADJUSTMENT_CAP_NGN,
        trackUrl: trackUrlFor(job.trackingCode, req),
        // Remotely nobody travels: the answer holds the START, not the trip.
        remote: !!job.isRemote,
      },
      push: {
        title: 'EBUTECH',
        /* Rule 5: no figure and no worker name on a lock screen. It also has
           to convey urgency honestly — nobody is travelling until they look. */
        body: 'Your professional has asked about the price. Open EBUTECH to accept or decline.',
        data: { code: job.trackingCode },
      },
    });

    res.status(201).json({
      status: 'success',
      message: 'Sent to the client. Wait for them to accept before you set off. They are '
        + 'deciding on your reason, so nothing happens until they answer.',
      data: adjustmentView(job.priceAdjustment),
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/contact/track/:code/adjustment — `{ accept, email }`
 *
 * The client's answer. Email-checked for the hardest version of the usual
 * reason: the assigned worker holds the tracking code (rule 4), so a
 * code-only caller here would be a worker accepting their own price rise.
 */
exports.decide = async (req, res, next) => {
  try {
    const code = String((req.params && req.params.code) || '').trim().toUpperCase();
    const job = await ContactInquiry.findOne({ trackingCode: code });
    if (!job) return next(new AppError('No booking found with that reference.', 404));

    /* THE EMAIL, NEVER THE PHONE. The worker's job screen shows the client's
       phone number, so accepting the phone would hand the proof to exactly the
       party this check exists to keep out. Same rule as `choose`. */
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    if (!email || email !== String(job.email || '').trim().toLowerCase()) {
      return next(new AppError(
        'Please confirm the email address this booking was made with.',
        403, 'not_your_booking',
      ));
    }

    const live = pendingAdjustment(job);
    if (!live) {
      return next(new AppError(
        'There is nothing to decide on this booking.',
        409, 'nothing_pending',
      ));
    }

    const accept = req.body && (req.body.accept === true || req.body.accept === 'true');
    job.priceAdjustment.status = accept ? 'accepted' : 'declined';
    job.priceAdjustment.decidedAt = new Date();
    await job.save();

    logger.info(
      `Job ${job.trackingCode}: client ${accept ? 'ACCEPTED' : 'declined'} +${naira(live.amount)}`,
    );

    notifyWorker(live.by && live.by.id, {
      title: accept ? 'Price agreed' : 'The client said no',
      body: accept
        ? 'Open EBUTECH. You can set off.'
        : 'Open EBUTECH to see the job.',
      data: { type: 'price_adjustment_decided', jobId: String(job._id) },
    }).catch(() => {});

    res.status(200).json({
      status: 'success',
      message: accept
        ? 'Thank you. Your professional can now set off.'
        : 'No problem. The original price stands, and your professional will let us know whether '
          + 'they can still take the job.',
      data: adjustmentView(job.priceAdjustment),
    });
  } catch (err) {
    next(err);
  }
};

/**
 * The gate on travelling, called from workerJobController.onMyWay.
 *
 * Here rather than inlined there because it is the ENFORCEMENT of the whole
 * design — "the client accepts, and then the worker sets off" is only true if
 * something refuses the second without the first. A UI that merely hides the
 * button is not that something: an older app build still shows it.
 *
 * @returns {AppError|null}
 */
function blockedFromTravelling(job) {
  if (!pendingAdjustment(job)) return null;
  return new AppError(
    'You asked the client about the price and they have not answered yet. Give them a moment, '
    + 'they can see it on their booking, and we have sent it to them.',
    409, 'adjustment_pending',
  );
}
exports.blockedFromTravelling = blockedFromTravelling;
