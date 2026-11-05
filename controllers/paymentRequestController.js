// controllers/paymentRequestController.js
// A WORKER ASKS THE CLIENT FOR MONEY, DURING THE JOB.
//
// WHY THIS IS NOT THE SAME THING AS jobIssueController
// ----------------------------------------------------
// That file handles the case where a job is FINISHED, PAID and filed, and a
// worker remembers something afterwards. There is no conversation left to
// protect the client, so an admin reviews it. Right call there.
//
// This file handles the case where somebody is STANDING IN THE BUILDING. The
// price was agreed between the client and the worker in person, on arrival,
// before work started — that is how EBUTECH jobs actually happen. So the
// control is not an admin: it is that
//
//   · the client sees exactly what and why, itemised, before paying
//   · the client PAYS IT THEMSELVES. Nothing is ever taken automatically.
//   · every request is a permanent record both the client and an admin can read
//   · the amount is measured against EBUTECH's own published band
//
// Requiring an admin on every one of these would be worse than useless. The
// solar case is the proof: a worker arrives, finds there is no inverter on the
// wall, and needs ₦180,000 of hardware before anything can start. Making that
// wait for a desk is a worker sitting in somebody's compound, a client whose
// day is gone, and — the thing this exists to prevent — a phone call asking
// them to transfer money to a person instead of to EBUTECH, which is the one
// act every client is warned never to perform (rule 3) and is indistinguishable
// from the fraud the arrival code exists to catch.
//
// WHERE AN ADMIN STILL STANDS IN THE MIDDLE
// -----------------------------------------
//   1. the amount is far outside EBUTECH's own band for this job. See
//      utils/estimator.js → withinBand: inside is ordinary, and well beyond it
//      "the building was bigger than it looked" cannot be told apart from an
//      invented figure from a desk.
//   2. the job is already PAID or CLOSED — no live negotiation. That is
//      jobIssueController's case and it keeps its rules.
//
// Both are refusals to send it to the CLIENT yet. Neither blocks the worker
// from raising it.
//
// THE FOUR PURPOSES, AND WHY A LABEL IS NOT DECORATION
// ----------------------------------------------------
// "Pay ₦180,000" is a demand. "Materials and equipment — 1 × 200Ah battery,
// 1 × 1.5kVA inverter, 4 × mounting rails, ₦180,000" is an explanation a
// client can check, question, and recognise on a receipt. The itemised list is
// the single most important field in this file: it is what makes an honest
// request obviously honest, and an invented one hard to write.
//
// MATERIALS IS MEANT TO HAPPEN ONCE
// ---------------------------------
// A worker who has seen the place should know what the place needs. A second
// materials request is allowed — sometimes a wall comes down and there is more
// behind it — but it requires a written reason, and the client and the admin
// both see that this is the second one.

'use strict';

const mongoose = require('mongoose');

const ContactInquiry = require('../models/ContactInquiry');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const baseUrl = require('../utils/baseUrl');
const { trackUrl: trackUrlFor } = require('../utils/siteConfig');
const paystack = require('../utils/paystack');
const { paymentMode, manualView } = require('../utils/paymentMode');
const { notifyClientEventInBackground } = require('../utils/clientNotify');
const { notifyWorker } = require('../utils/push');
const { MAX_NAIRA } = require('../utils/platformFee');
const { withinBand, naira } = require('../utils/estimator');

const isValidId = (id) => mongoose.Types.ObjectId.isValid(id);

/**
 * WHAT A WORKER CAN ASK FOR.
 *
 * `stages` is when it makes sense, and each one is a judgement rather than a
 * default:
 *
 *   materials   from `arrived` — the whole point is that somebody has SEEN the
 *               place. A materials request before arrival is a guess, and a
 *               guess is what the price grid already does better.
 *   labour      from `arrived` through `completed`. Workmanship is the thing
 *               that was agreed in person, so it can be asked for while the
 *               work is happening or once it is done.
 *   extra_work  from `in_progress` — the scope grew after starting. Before
 *               starting, a bigger scope is just the scope.
 *   shortfall   from `in_progress` — "I did not collect enough". Flagged
 *               urgent because a worker in this position is standing still on
 *               somebody else's time.
 */
const PURPOSES = Object.freeze({
  materials: {
    label: 'Materials and equipment',
    needsItems: true,
    /* THE ONE THAT BLOCKS WORK. A worker cannot buy a client's solar panel out
       of their own pocket, so until this is paid there is nothing to install.
       The worker's screen says so and the client's says so. */
    blocksWork: true,
    once: true,
    stages: ['arrived', 'in_progress'],
    clientHint: 'What the professional needs to buy before the work can be done.',
  },
  labour: {
    label: 'Workmanship',
    needsItems: false,
    blocksWork: false,
    once: false,
    stages: ['arrived', 'in_progress', 'completed', 'paid'],
    clientHint: 'The professional\'s charge for doing the work.',
  },
  extra_work: {
    label: 'Extra work agreed on site',
    needsItems: false,
    blocksWork: false,
    once: false,
    stages: ['in_progress', 'completed', 'paid'],
    clientHint: 'Work beyond what you booked, agreed with you on site.',
  },
  shortfall: {
    label: 'Balance not collected',
    needsItems: false,
    blocksWork: false,
    once: false,
    urgent: true,
    /* `paid` IS IN THIS LIST, and it is the main case rather than an edge.
       "I did not collect the full amount" is something a worker discovers when
       the money lands and it is short — which is to say, at `paid`. A list
       stopping at `completed` would make this purpose unusable exactly when it
       is needed, and would leave the settled-job branch below as dead code.

       Not `closed`, deliberately. A closed job is jobIssueController's
       `missed_service` path, with its seven-day window and its own rules; two
       routes to the same thing is how they drift apart. */
    stages: ['in_progress', 'completed', 'paid'],
    clientHint: 'The remainder of what was agreed for this job.',
  },
});

/**
 * THE SAME FOUR, IN AN ONLINE JOB'S WORDS. A web developer buys a domain, not
 * a battery; is paid by the finished stage, not for "workmanship"; and agrees
 * extra work in chat, not on site. Only the words change: the purpose, its
 * rules and its stages are the same, so nothing about the money moves.
 * `specFor` is the one place a label is read from.
 */
const REMOTE_COPY = Object.freeze({
  materials: {
    label: 'Services and licences',
    clientHint: 'What the professional pays for on your behalf, like a domain, hosting or a theme licence.',
  },
  labour: {
    label: 'Milestone',
    clientHint: 'Payment for a finished stage of your project.',
  },
  extra_work: {
    label: 'Extra work agreed with you',
    clientHint: 'Work beyond what you booked, agreed with you in chat.',
  },
});

function specFor(purpose, remote) {
  const base = PURPOSES[purpose];
  if (!base) return {};
  return remote && REMOTE_COPY[purpose] ? { ...base, ...REMOTE_COPY[purpose] } : base;
}

/** Requests that are still live — waiting on an admin, or on the client. */
const OPEN_STATUSES = ['pending_admin', 'awaiting_payment'];

/** Everything asked for on this job that the client has paid or still owes. */
function requestedSoFar(job) {
  return (job.paymentRequests || [])
    .filter((r) => r.status === 'awaiting_payment' || r.status === 'paid' || r.status === 'pending_admin')
    .reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
}

/**
 * THE ONE OPEN REQUEST, if there is one, of ANY purpose.
 *
 * The owner's rule: while the client has not paid what was last asked for,
 * the worker cannot ask for anything else, and cannot send the main bill
 * either (workerJobController.complete reads this too). One question in front
 * of the client at a time; a second one arriving before the first is
 * answered is how a client ends up unsure what they have and have not paid.
 * The worker can cancel the open one to unblock themselves.
 */
function openRequest(job) {
  return (job.paymentRequests || []).find((r) => OPEN_STATUSES.includes(r.status)) || null;
}

/** The main bill is out and unpaid: the same rule the other way round. */
function billOpen(job) {
  const stage = job.stage || 'requested';
  const p = job.payment || {};
  /* THE BILL IS OUT FROM THE MOMENT IT IS SENT, not from the moment a
     payment is started. With Paystack off, `payment.amount` stays empty
     until the client opens the transfer, so reading only that let a worker
     ask for more money on a bill the client had not paid: the one thing the
     owner's rule forbids. check-onsite-journey found it. */
  const amount = Number(p.amount) || Number(job.pricing && job.pricing.total) || Number(job.quotedAmount);
  return (stage === 'completed' || stage === 'awaiting_payment') && amount > 0 && p.status !== 'paid';
}

/** How many of this purpose have ever been raised (open, paid or refused). */
function countOfPurpose(job, purpose) {
  return (job.paymentRequests || []).filter((r) => r.purpose === purpose).length;
}

/**
 * Is the job waiting on a materials payment before work can continue?
 * Read by the worker's job screen and the client's tracker, so both halves
 * agree about why nothing is happening.
 */
function blockedOnMaterials(job) {
  return (job.paymentRequests || []).some((r) => r.blocksWork
    && (r.status === 'awaiting_payment' || r.status === 'pending_admin'));
}

/** What the worker, the client and the admin all see. No checkout URL for the worker. */
function requestView(r, { forClient = false, remote = false } = {}) {
  const spec = specFor(r.purpose, remote);
  return {
    id: String(r._id),
    purpose: r.purpose,
    label: spec.label || r.purpose,
    amount: r.amount,
    reason: r.reason || null,
    items: (r.items || []).map((i) => ({
      name: i.name, qty: i.qty || 1, amount: i.amount == null ? null : i.amount,
    })),
    status: r.status,
    urgent: !!r.urgent,
    blocksWork: !!r.blocksWork,
    raisedAt: r.raisedAt || null,
    raisedBy: r.raisedBy && r.raisedBy.name ? r.raisedBy.name : null,
    paidAt: (r.charge && r.charge.paidAt) || null,
    /* The CLIENT gets the checkout link. The worker deliberately does not:
       they can see that EBUTECH asked, which is what they need in order to
       stop chasing, and nothing more. Rule 3 — the money is not theirs to
       collect. */
    checkoutUrl: forClient ? ((r.charge && r.charge.checkoutUrl) || null) : undefined,
    reference: forClient ? ((r.charge && r.charge.reference) || null) : undefined,
    reviewNote: (r.review && r.review.note) || null,
  };
}

exports.PURPOSES = PURPOSES;
exports.specFor = specFor;
exports.openRequest = openRequest;
exports.billOpen = billOpen;
exports.__requestView = requestView;
exports.blockedOnMaterials = blockedOnMaterials;
exports.requestedSoFar = requestedSoFar;

/**
 * Clean an itemised list into something a client can read and an admin can
 * check. Names only — no prices per line required, because a worker standing
 * in a shop reading a receipt should not have to apportion VAT to tell EBUTECH
 * what they bought.
 */
function cleanItems(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((i) => {
      const name = String((i && (i.name || i.item)) || '').trim().slice(0, 120);
      if (!name) return null;
      const qty = Math.max(1, Math.min(9999, Math.round(Number(i.qty) || 1)));
      const amt = Number(String((i && i.amount) || '').replace(/[₦,\s]/g, ''));
      return {
        name,
        qty,
        amount: Number.isFinite(amt) && amt > 0 && amt <= MAX_NAIRA ? Math.round(amt) : undefined,
      };
    })
    .filter(Boolean)
    .slice(0, 40);
}

/**
 * GET /api/worker/jobs/:id/payment-purposes
 *
 * WHAT THE APP RENDERS ITS FLOW FROM. The worker's screen must not hold this
 * list: the stages decide what applies, "materials" must not be offered twice
 * without a reason, and a cap that lives in the app is a cap that goes stale
 * the moment a band is widened.
 */
exports.getPurposes = async (req, res, next) => {
  try {
    const job = await ContactInquiry.findById(req.params.id);
    if (!job) return next(new AppError('Job not found.', 404));
    const assigned = job.assignedWorker && job.assignedWorker.id;
    if (!assigned || String(assigned) !== String(req.worker._id)) {
      return next(new AppError('This job is not assigned to you.', 403));
    }

    const stage = job.stage || 'requested';
    const already = requestedSoFar(job);
    const open = openRequest(job);

    res.status(200).json({
      status: 'success',
      data: {
        purposes: Object.keys(PURPOSES)
          .filter((k) => PURPOSES[k].stages.includes(stage))
          .map((k) => {
            const spec = specFor(k, job.isRemote);
            const seen = countOfPurpose(job, k);
            return {
              purpose: k,
              label: spec.label,
              hint: spec.clientHint,
              needsItems: !!spec.needsItems,
              blocksWork: !!spec.blocksWork,
              urgent: !!spec.urgent,
              /* An open one of this purpose blocks another entirely — two live
                 requests for the same thing is a client being asked twice. */
              blocked: !!open || billOpen(job),
              /* A SECOND one needs a written reason. The first materials
                 request is explained by its own item list; the second needs
                 somebody to say why the first was not enough, and that
                 sentence is the record both the client and the admin read. */
              reasonRequired: seen > 0 || !spec.needsItems,
              timesRaised: seen,
            };
          }),
        /* So the flow can warn BEFORE somebody types a figure that will go to
           a desk rather than to the client. A worker who finds that out after
           submitting assumes the feature is broken. */
        alreadyRequested: already,
        goesToAdminAbove: Math.max(0, withinBand({ estimate: job.estimate, amount: 0, alreadyRequested: already }).ceiling - already),
        estimate: job.estimate && job.estimate.typical
          ? { typical: job.estimate.typical, min: job.estimate.min, max: job.estimate.max }
          : null,
        blockedOnMaterials: blockedOnMaterials(job),
        /* The request still waiting on the client (or on EBUTECH), so the
           flow can say so and offer to cancel it instead of a form. */
        openRequest: open ? requestView(open, { remote: !!job.isRemote }) : null,
        /* The bill is with the client: nothing more can be asked until it is paid. */
        billOpen: billOpen(job),
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/worker/jobs/:id/payment-requests
 *   { purpose, amount, reason?, items? }
 *
 * The client is asked directly where the figure is inside EBUTECH's own band,
 * and an admin is asked first where it is not. Either way the worker gets a
 * clear answer about which of those happened.
 */
exports.raiseRequest = async (req, res, next) => {
  try {
    const job = await ContactInquiry.findById(req.params.id);
    if (!job) return next(new AppError('Job not found.', 404));
    const assigned = job.assignedWorker && job.assignedWorker.id;
    if (!assigned || String(assigned) !== String(req.worker._id)) {
      return next(new AppError('This job is not assigned to you.', 403));
    }

    const purpose = String((req.body && req.body.purpose) || '').trim();
    const spec = PURPOSES[purpose];
    if (!spec) return next(new AppError('What is this payment for?', 400));

    const stage = job.stage || 'requested';
    if (!spec.stages.includes(stage)) {
      return next(new AppError(
        purpose === 'materials'
          ? 'You can ask for materials once you have arrived and seen the place. That is the '
            + 'whole point of asking then rather than guessing beforehand.'
          : 'That kind of payment does not apply at this stage of the job.',
        409, 'wrong_stage',
      ));
    }

    if (billOpen(job)) {
      return next(new AppError(
        'The client has not paid the bill for this job yet. You can ask for more once they do.',
        409, 'bill_open',
      ));
    }

    /* ONE OPEN REQUEST AT A TIME, of any kind (see openRequest). */
    const open = openRequest(job);
    if (open) {
      return next(new AppError(
        open.status === 'pending_admin'
          ? 'EBUTECH is still checking your last request. You can ask again once it is answered.'
          : `The client has not paid your last request (${naira(open.amount)}) yet. You can ask again once they do, or cancel it.`,
        409, 'request_open',
      ));
    }

    const amount = Number(String((req.body && req.body.amount) || '').replace(/[₦,\s]/g, ''));
    if (!Number.isFinite(amount) || amount <= 0) {
      return next(new AppError('How much is this payment for?', 400));
    }
    if (amount > MAX_NAIRA) {
      return next(new AppError('That amount is too large. Please contact EBUTECH support.', 400));
    }

    /* ── THE ITEMISED LIST ─────────────────────────────────────────────────
       Required for materials and nothing else. "Pay ₦180,000" is a demand;
       "1 × 200Ah battery, 1 × 1.5kVA inverter, 4 × mounting rails" is an
       explanation a client can check and recognise on a receipt. It is also
       what makes an honest request obviously honest. */
    const items = cleanItems(req.body && req.body.items);
    if (spec.needsItems && items.length === 0) {
      return next(new AppError(
        'List what you need to buy. The client sees this list and it is what tells them what '
        + 'they are paying for.',
        400, 'items_required',
      ));
    }

    /* ── THE REASON ────────────────────────────────────────────────────────
       Required on anything that is not a first materials request: the item
       list explains that one, and nothing explains the others. A second
       materials request especially — somebody has to say why the first was not
       enough, and that sentence is the record the client and the admin read. */
    const timesRaised = countOfPurpose(job, purpose);
    const reason = String((req.body && req.body.reason) || '').trim().slice(0, 600);
    const reasonRequired = timesRaised > 0 || !spec.needsItems;
    if (reasonRequired && reason.length < 5) {
      return next(new AppError(
        timesRaised > 0
          ? 'This is not the first request of this kind on this job, so please say why another one '
            + 'is needed. The client and EBUTECH both see this.'
          : 'Please say what this payment is for. The client sees this.',
        400, 'reason_required',
      ));
    }

    /* ── IS THIS INSIDE WHAT EBUTECH SAID THE JOB COSTS? ───────────────────
       The band is the only figure on this job that nobody standing in the
       building has an interest in. Measured across the WHOLE job, because
       three plausible requests can be implausible together. */
    const already = requestedSoFar(job);
    const band = withinBand({ estimate: job.estimate, amount, alreadyRequested: already });
    /* A job the client has already paid for and filed has no live
       negotiation, which is jobIssueController's whole reasoning — so it goes
       to a desk here too, however small the figure. */
    const settled = stage === 'paid' || stage === 'closed';
    const needsAdmin = !band.ok || settled;

    const entry = {
      purpose,
      label: specFor(purpose, job.isRemote).label,
      amount: Math.round(amount),
      reason: reason || undefined,
      items,
      urgent: !!spec.urgent,
      blocksWork: !!spec.blocksWork,
      status: needsAdmin ? 'pending_admin' : 'awaiting_payment',
      raisedAt: new Date(),
      raisedBy: {
        id: req.worker._id,
        name: req.worker.fullName,
        workerNumber: req.worker.workerNumber,
      },
      review: needsAdmin
        ? {
          required: true,
          /* Recorded so an admin opening this knows WHY it landed on their
             desk rather than having to work it out. */
          becauseOver: band.ok ? null : band.ceiling,
          becauseSettled: settled || undefined,
        }
        : undefined,
    };

    job.paymentRequests = job.paymentRequests || [];
    job.paymentRequests.push(entry);

    const saved = job.paymentRequests[job.paymentRequests.length - 1];

    /* Mint the checkout BEFORE saving where the client is being asked now, so
       the record and the reference land together — a saved request with no
       reference is one the client cannot pay and nothing will retry. */
    if (!needsAdmin) {
      await attachCharge(job, saved, req);
    }

    await job.save();

    if (needsAdmin) {
      logger.warn(
        `Job ${job.trackingCode}: payment request ${purpose} ${naira(amount)} by `
        + `${req.worker.workerNumber} NEEDS ADMIN REVIEW `
        + (settled ? '(job already settled)' : `(ceiling ${naira(band.ceiling)}, already ${naira(already)})`),
      );
    } else {
      logger.info(
        `Job ${job.trackingCode}: payment request ${purpose} ${naira(amount)} sent to client by `
        + `${req.worker.workerNumber}`,
      );
      await tellTheClient(job, saved, req);
    }

    res.status(201).json({
      status: 'success',
      message: needsAdmin
        ? (settled
          ? 'This job is already settled, so EBUTECH will review this before the client is asked. '
            + 'We will let you know.'
          : `That is more than EBUTECH's estimate for this job, so we will check it before asking `
            + 'the client. We will come back to you quickly.')
        : 'Sent to the client. They pay EBUTECH directly. Never collect cash or a transfer '
          + 'yourself.',
      data: {
        ...requestView(saved, { remote: !!job.isRemote }),
        needsAdmin,
        /* So the flow's last screen can say which of the two things happened,
           in the worker's own terms, rather than showing a generic receipt. */
        sentToClient: !needsAdmin,
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * Give a request its own Paystack reference and checkout.
 *
 * `-P<base36>` rather than the job's own reference, and never touching
 * `job.payment`: the booking's payment is a separate settled fact with its own
 * receipt number. The webhook tells them apart by this prefix — see
 * paymentController's step 0b and settleRequest below.
 *
 * Never throws (rule 6). A request with no checkout is still a real request an
 * admin can collect by hand; losing the record because a gateway was down
 * would be worse.
 */
async function attachCharge(job, request, req) {
  const reference = `${job.trackingCode}-P${Date.now().toString(36)}`.toUpperCase();
  request.charge = { reference, requestedAt: new Date() };
  /* No checkout while Paystack is switched off (utils/paymentMode.js): the
     client pays the company account quoting this reference. */
  if ((await paymentMode()).mode !== 'paystack') return;
  try {
    const init = await paystack.initializeTransaction({
      email: job.email,
      amountKobo: Math.round(request.amount * 100),
      reference,
      metadata: {
        jobId: String(job._id),
        trackingCode: job.trackingCode,
        requestId: String(request._id),
        purpose: request.purpose,
        kind: 'payment_request',
      },
      callbackUrl: trackUrlFor(job.trackingCode, req),
    });
    request.charge.checkoutUrl = init && init.authorization_url;
  } catch (e) {
    logger.error(`Payment-request checkout failed for ${job.trackingCode}: ${e.message}`);
  }
}

/**
 * Tell the client, through the one gate (E-1), under `payments`.
 *
 * Somebody who muted job updates has not agreed to stop being told what they
 * owe — which is why this is `payments` and not `jobUpdates`.
 */
async function tellTheClient(job, request, req) {
  const spec = specFor(request.purpose, job.isRemote);
  const pm = await paymentMode();
  notifyClientEventInBackground('work_payment_request', {
    booking: job,
    mail: {
      name: job.name,
      email: job.email,
      code: job.trackingCode,
      purpose: request.purpose,
      purposeLabel: spec.label || request.purpose,
      purposeHint: spec.clientHint || '',
      amount: request.amount,
      reason: request.reason || null,
      items: (request.items || []).map((i) => ({ name: i.name, qty: i.qty, amount: i.amount })),
      workerName: job.assignedWorker && job.assignedWorker.name,
      blocksWork: !!request.blocksWork,
      checkoutUrl: pm.mode === 'paystack' ? ((request.charge && request.charge.checkoutUrl) || null) : null,
      manual: pm.mode === 'manual'
        ? manualView(pm.account, (request.charge && request.charge.reference) || job.trackingCode,
          await require('../utils/payments/manual').payerNameFor({ job }))
        : null,
      trackUrl: trackUrlFor(job.trackingCode, req),
    },
    push: {
      title: 'EBUTECH',
      /* Rule 5: no amount, no itemised list, no worker name on a lock screen.
         "A payment to approve" is enough to make somebody open the app, which
         is all a push is for. */
      body: 'There is a payment to review on your job.',
      data: { code: job.trackingCode },
    },
  });
}

/**
 * POST /api/admin/inquiries/:id/payment-requests/:requestId/decide
 *   { approve, amount?, note? }
 *
 * Only reached by the requests that needed a desk — over EBUTECH's own band,
 * or on a job already settled. Behind `protect` rather than
 * `restrictTo('admin')`: a sub-admin dispatching jobs all day is exactly who
 * should be answering these, and every decision records who made it.
 */
exports.decideRequest = async (req, res, next) => {
  try {
    if (!isValidId(req.params.id)) return next(new AppError('Invalid booking id.', 400));
    const job = await ContactInquiry.findById(req.params.id);
    if (!job) return next(new AppError('Service request not found.', 404));

    const list = job.paymentRequests || [];
    const request = list.id
      ? list.id(req.params.requestId)
      : list.find((r) => String(r._id) === String(req.params.requestId));
    if (!request) return next(new AppError('That request no longer exists.', 404));
    if (request.status !== 'pending_admin') {
      return next(new AppError(
        request.status === 'awaiting_payment'
          ? 'That request already went to the client.'
          : 'That request has already been dealt with.',
        409, 'already_decided',
      ));
    }

    const approve = req.body && (req.body.approve === true || req.body.approve === 'true');
    const note = String((req.body && req.body.note) || '').trim().slice(0, 500);
    request.review = Object.assign(request.review || {}, {
      by: req.admin.email, at: new Date(), note: note || undefined,
    });

    if (!approve) {
      request.status = 'rejected';
      await job.save();
      logger.info(`Job ${job.trackingCode}: payment request ${request._id} REJECTED by ${req.admin.email}${note ? `, ${note}` : ''}`);
      /* The worker is told, always. A request that vanishes silently sends
         somebody back to ringing the client directly, which is the behaviour
         this whole flow exists to replace. */
      notifyWorker(request.raisedBy && request.raisedBy.id, {
        title: 'EBUTECH reviewed your payment request',
        body: 'Open EBUTECH to see what we decided.',
        data: { type: 'payment_request_decided', jobId: String(job._id) },
      }).catch(() => {});
      return res.status(200).json({ status: 'success', data: requestView(request) });
    }

    /* The admin's figure wins where they set one — they know what EBUTECH
       charges for this, and that is the entire reason it reached them. */
    const override = Number(String((req.body && req.body.amount) || '').replace(/[₦,\s]/g, ''));
    if (Number.isFinite(override) && override > 0) {
      if (override > MAX_NAIRA) return next(new AppError('That amount is too large.', 400));
      request.amount = Math.round(override);
    }
    if (!request.amount || request.amount <= 0) {
      return next(new AppError('Set the amount to charge before approving.', 400));
    }

    await attachCharge(job, request, req);
    request.status = 'awaiting_payment';
    await job.save();

    logger.info(
      `Job ${job.trackingCode}: payment request ${request._id} (${request.purpose}, `
      + `${naira(request.amount)}) APPROVED by ${req.admin.email}`,
    );

    await tellTheClient(job, request, req);
    notifyWorker(request.raisedBy && request.raisedBy.id, {
      title: 'EBUTECH approved your payment request',
      body: 'Open EBUTECH to see what we decided.',
      data: { type: 'payment_request_decided', jobId: String(job._id) },
    }).catch(() => {});

    res.status(200).json({ status: 'success', data: requestView(request) });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/worker/jobs/:id/payment-requests/:requestId/cancel
 *
 * "I asked for the wrong thing." Only while it is still unpaid, and only the
 * person who raised it.
 *
 * This exists because the alternative is a worker whose mistake is permanent
 * on the client's screen, and whose only way to correct it is to telephone
 * them — which is precisely the conversation this flow replaces.
 */
exports.cancelRequest = async (req, res, next) => {
  try {
    const job = await ContactInquiry.findById(req.params.id);
    if (!job) return next(new AppError('Job not found.', 404));
    const assigned = job.assignedWorker && job.assignedWorker.id;
    if (!assigned || String(assigned) !== String(req.worker._id)) {
      return next(new AppError('This job is not assigned to you.', 403));
    }

    const list = job.paymentRequests || [];
    const request = list.id
      ? list.id(req.params.requestId)
      : list.find((r) => String(r._id) === String(req.params.requestId));
    if (!request) return next(new AppError('That request no longer exists.', 404));
    if (!OPEN_STATUSES.includes(request.status)) {
      return next(new AppError(
        request.status === 'paid'
          ? 'The client has already paid that. Report an issue instead and EBUTECH will sort it out.'
          : 'That request is already closed.',
        409, 'not_open',
      ));
    }
    if (String(request.raisedBy && request.raisedBy.id) !== String(req.worker._id)) {
      return next(new AppError('That request is not yours to cancel.', 403));
    }

    request.status = 'cancelled';
    request.cancelledAt = new Date();
    await job.save();
    logger.info(`Job ${job.trackingCode}: payment request ${request._id} cancelled by ${req.worker.workerNumber}`);

    res.status(200).json({ status: 'success', data: requestView(request) });
  } catch (err) {
    next(err);
  }
};

/**
 * Settle a paid work request. Called by the Paystack webhook when the
 * reference it was handed belongs to a request rather than to a job or to an
 * additional charge.
 *
 * Idempotent, because webhooks are redelivered — and it never touches the
 * job's own payment, stage or receipt. A materials payment is not the job
 * being paid for.
 */
async function settleRequest(reference, { channel, gatewayReference } = {}) {
  const job = await ContactInquiry.findOne({ 'paymentRequests.charge.reference': reference });
  if (!job) return null;
  const request = (job.paymentRequests || [])
    .find((r) => r.charge && r.charge.reference === reference);
  if (!request) return null;
  if (request.status === 'paid') { job.settledNow = false; return job; }   // already settled

  /* THE CLAIM, in one conditional update, like settleJobAsPaid: a Paystack
     webhook and a bank transfer confirmed by staff landing on the same request
     cannot both pay it. `settledNow` tells the caller which one did, so the
     loser's money is held rather than absorbed (utils/payments/manual.js). */
  const paidAt = new Date();
  const claim = await ContactInquiry.updateOne(
    { _id: job._id, paymentRequests: { $elemMatch: { 'charge.reference': reference, status: { $ne: 'paid' } } } },
    {
      $set: {
        'paymentRequests.$.status': 'paid',
        'paymentRequests.$.charge.paidAt': paidAt,
        'paymentRequests.$.charge.channel': channel,
        'paymentRequests.$.charge.gatewayReference': String(gatewayReference || ''),
      },
    },
  );
  if (!claim || !(claim.modifiedCount || claim.nModified)) {
    const now = await ContactInquiry.findById(job._id);
    const out = now || job;
    out.settledNow = false;
    return out;
  }
  request.status = 'paid';
  request.charge.paidAt = paidAt;
  request.charge.channel = channel;
  request.charge.gatewayReference = String(gatewayReference || '');
  job.settledNow = true;

  logger.info(
    `Job ${job.trackingCode}: ${request.purpose} payment ${reference} PAID `
    + `(${naira(request.amount)}, ${channel})`,
  );

  /* THE WORKER NEEDS THIS ONE IMMEDIATELY. On a materials request they are
     standing in a building unable to start until the money lands, so the push
     that says it has is the difference between waiting and working. */
  notifyWorker(request.raisedBy && request.raisedBy.id, {
    title: request.blocksWork ? 'Materials paid. You can start' : 'Payment received',
    body: 'Open EBUTECH to see the job.',
    data: { type: 'payment_request_paid', jobId: String(job._id) },
  }).catch(() => {});

  return job;
}
exports.settleRequest = settleRequest;
