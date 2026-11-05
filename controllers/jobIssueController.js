// controllers/jobIssueController.js
// "Report an issue" — the worker's only way to say something went wrong.
//
// WHAT WAS MISSING
// ----------------
// A worker could accept, travel, arrive, validate, finish and bill. There was
// nowhere to say the client was out, the address was wrong, the job could not
// be finished, the site was unsafe, or — the one that costs money — that they
// did something the booking never listed and have already been paid without it.
//
// All of that was happening on WhatsApp, or not at all.
//
// THE MONEY ONE, AND WHY IT IS SHAPED LIKE THIS
// ---------------------------------------------
// A worker who fits an extra socket, is paid for the three services on the
// booking, and then remembers, has exactly two options today: absorb it, or
// ring the client and ask them to transfer — which is the single thing EBUTECH
// tells every client never to do (CLAUDE.md rule 3). The second option is also
// indistinguishable from the fraud the arrival code and the payment-diversion
// flag exist to catch, so a worker doing an honest thing looks exactly like a
// worker doing the dishonest one.
//
// So `missed_service` is a REQUEST, never a charge:
//
//   worker raises it  →  an admin reviews it  →  only then does the client see
//                        a payment request, from EBUTECH, for the amount the
//                        ADMIN approved
//
// The admin step is the whole design. A worker who could bill a client again on
// their own has a mechanism for inventing work after the fact, and the client
// has no way to tell an honest correction from an invented one. With a human in
// the middle the honest correction gets paid and the invented one gets refused,
// and — because every request is recorded whether approved or not — a worker who
// raises them constantly becomes visible.
//
// WHAT IT DELIBERATELY DOES NOT DO
// --------------------------------
// It never touches `job.payment`, `job.stage` or the receipt. The original
// payment is a settled fact with a receipt number a client may have filed, and
// rewriting it to be bigger would make that receipt a lie. An approved charge
// is its OWN small payment with its own reference, and the job stays paid.

'use strict';

const mongoose = require('mongoose');
const ContactInquiry = require('../models/ContactInquiry');
const Service = require('../models/Service');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const baseUrl = require('../utils/baseUrl');
const { trackUrl: trackUrlFor } = require('../utils/siteConfig');
const paystack = require('../utils/paystack');
const { paymentMode, manualView } = require('../utils/paymentMode');
const { notifyClientEventInBackground } = require('../utils/clientNotify');
const { notifyWorker } = require('../utils/push');
const { MAX_NAIRA } = require('../utils/platformFee');

const isValidId = (id) => mongoose.Types.ObjectId.isValid(id);

/**
 * What a worker can report.
 *
 * `money: true` on exactly one of them. The rest are operational: an admin has
 * to know the client was out or the site was unsafe, and none of that should
 * have to travel by WhatsApp, but none of it bills anybody.
 */
const ISSUE_KINDS = Object.freeze({
  missed_service: {
    money: true,
    label: 'Did work that was not on the booking',
    /* Only after the work is done. "I will also be doing X" before finishing
       is not a missed service — it is a conversation with the client, and the
       amount they type at completion is where it belongs. */
    stages: ['completed', 'awaiting_payment', 'paid', 'closed'],
  },
  client_absent: {
    label: 'Nobody was there',
    stages: ['assigned', 'en_route', 'arrived'],
  },
  wrong_address: {
    label: 'The address was wrong',
    stages: ['assigned', 'en_route', 'arrived'],
  },
  could_not_complete: {
    label: 'Could not finish the job',
    stages: ['arrived', 'in_progress'],
  },
  scope_changed: {
    label: 'The client asked for something different',
    stages: ['arrived', 'in_progress'],
  },
  unsafe: {
    /* Allowed from EVERY stage, including after the job closed. Somebody
       reporting that they were threatened, or that a site was dangerous, must
       never meet a rule about when they were allowed to say so. */
    label: 'The site or the situation was unsafe',
    stages: null,
  },
  other: {
    label: 'Something else',
    stages: null,
  },
});

/* How long after a job a worker can still say they missed something.
   Not forever: "I fitted an extra socket" three weeks later is a support
   conversation, not a payment request, and a client should not be billable
   indefinitely for a job they consider finished. A week covers the realistic
   case — they noticed when they got home, or their next invoice did not add up. */
const MISSED_SERVICE_WINDOW_DAYS = 7;

/** A worker may have one money request open at a time, per booking. */
function openMoneyRequest(job) {
  return (job.issues || []).find((i) => ISSUE_KINDS[i.kind]
    && ISSUE_KINDS[i.kind].money
    && (i.status === 'open' || i.status === 'approved'));
}

/** What the worker and the admin both see. No client contact details. */
function issueView(i) {
  return {
    id: i._id,
    kind: i.kind,
    label: (ISSUE_KINDS[i.kind] && ISSUE_KINDS[i.kind].label) || i.kind,
    note: i.note || null,
    service: i.service && i.service.name ? { id: i.service.id, name: i.service.name } : null,
    amount: i.amount == null ? null : i.amount,
    status: i.status,
    raisedAt: i.raisedAt || null,
    raisedBy: i.raisedBy && i.raisedBy.name ? i.raisedBy.name : null,
    decidedAt: (i.decided && i.decided.at) || null,
    decisionNote: (i.decided && i.decided.note) || null,
    /* The client's half of an approved charge. `checkoutUrl` is here so the
       worker can see that EBUTECH did ask — not so they can chase it. */
    charge: i.charge && i.charge.reference ? {
      requestedAt: i.charge.requestedAt || null,
      paidAt: i.charge.paidAt || null,
    } : null,
  };
}
exports.__issueView = issueView;
exports.ISSUE_KINDS = ISSUE_KINDS;
exports.MISSED_SERVICE_WINDOW_DAYS = MISSED_SERVICE_WINDOW_DAYS;

/** GET /api/worker/jobs/:id/issue-kinds — what this worker may report right now. */
exports.getIssueKinds = async (req, res, next) => {
  try {
    const job = await ContactInquiry.findById(req.params.id);
    if (!job) return next(new AppError('Job not found.', 404));
    const assigned = job.assignedWorker && job.assignedWorker.id;
    if (!assigned || String(assigned) !== String(req.worker._id)) {
      return next(new AppError('This job is not assigned to you.', 403));
    }

    const stage = job.stage || 'requested';
    const kinds = Object.keys(ISSUE_KINDS)
      .filter((k) => !ISSUE_KINDS[k].stages || ISSUE_KINDS[k].stages.includes(stage))
      .map((k) => ({
        kind: k,
        label: ISSUE_KINDS[k].label,
        needsAmount: !!ISSUE_KINDS[k].money,
      }));

    res.status(200).json({
      status: 'success',
      data: {
        kinds,
        /* The services already on the booking, so "missed a service" offers the
           ones that were NOT booked rather than a free-text box. A catalogue
           name is something an admin can price and a client recognises; a typed
           one is an argument. */
        alreadyBooked: (job.services || []).map((s) => String(s.id)),
        canRaiseMoneyRequest: !openMoneyRequest(job),
        windowDays: MISSED_SERVICE_WINDOW_DAYS,
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/worker/jobs/:id/issues
 *   { kind, note?, serviceId?, amount? }
 *
 * Raises a report. For `missed_service` this is a REQUEST for an additional
 * charge and nothing more — the client is not told, and nothing is billed,
 * until an admin approves it.
 */
exports.raiseIssue = async (req, res, next) => {
  try {
    const job = await ContactInquiry.findById(req.params.id);
    if (!job) return next(new AppError('Job not found.', 404));
    const assigned = job.assignedWorker && job.assignedWorker.id;
    if (!assigned || String(assigned) !== String(req.worker._id)) {
      return next(new AppError('This job is not assigned to you.', 403));
    }

    const kind = String((req.body && req.body.kind) || '').trim();
    const spec = ISSUE_KINDS[kind];
    if (!spec) return next(new AppError('Please choose what the problem is.', 400));

    const stage = job.stage || 'requested';
    if (spec.stages && !spec.stages.includes(stage)) {
      return next(new AppError(
        kind === 'missed_service'
          ? 'You can only report missed work once the job is finished, before that, put it in the '
            + 'amount you enter at completion.'
          : 'That report does not apply at this stage of the job.',
        409, 'wrong_stage',
      ));
    }

    const note = String((req.body && req.body.note) || '').trim().slice(0, 1000);
    const entry = {
      kind,
      note: note || undefined,
      raisedAt: new Date(),
      raisedBy: {
        id: req.worker._id,
        name: req.worker.fullName,
        workerNumber: req.worker.workerNumber,
      },
      status: 'open',
    };

    if (spec.money) {
      /* ── THE WINDOW ─────────────────────────────────────────────────────── */
      const done = (job.stageTimes && job.stageTimes.completedAt) || job.completedAt || job.updatedAt;
      const ageDays = done ? (Date.now() - new Date(done).getTime()) / 86400000 : 0;
      if (ageDays > MISSED_SERVICE_WINDOW_DAYS) {
        return next(new AppError(
          `This job finished more than ${MISSED_SERVICE_WINDOW_DAYS} days ago. Please contact `
          + 'EBUTECH support. A client should not get a payment request for a job they consider '
          + 'long closed, so this one needs a person to look at it.',
          409, 'window_closed',
        ));
      }

      if (openMoneyRequest(job)) {
        return next(new AppError(
          'You already have a request waiting on this job. EBUTECH will come back to you on that '
          + 'one first.',
          409, 'already_open',
        ));
      }

      const amount = Number((req.body && req.body.amount) || 0);
      if (!Number.isFinite(amount) || amount <= 0) {
        return next(new AppError('Please enter what the extra work was worth.', 400));
      }
      if (amount > MAX_NAIRA) {
        return next(new AppError('That amount is too large. Please contact EBUTECH support.', 400));
      }

      /* THE SERVICE COMES FROM THE CATALOGUE, not a text box. A catalogue name
         is something an admin can price against the same service on other jobs
         and a client recognises from what they booked; a typed one is an
         argument waiting to happen. It must belong to the booking's own
         category and must not already be ON the booking — "I did the thing you
         paid me for" is not a missed service. */
      const serviceId = String((req.body && req.body.serviceId) || '').trim();
      if (!isValidId(serviceId)) {
        return next(new AppError('Please choose which extra service you did.', 400));
      }
      const already = (job.services || []).some((s) => String(s.id) === serviceId);
      if (already) {
        return next(new AppError(
          'That service is already on this booking, so it is part of what you were paid for.',
          409, 'already_booked',
        ));
      }
      const svc = await Service.findById(serviceId).lean();
      const catId = job.serviceCategory && (job.serviceCategory.id || job.serviceCategory._id);
      if (!svc || !svc.isActive || String(svc.category) !== String(catId)) {
        return next(new AppError(
          'That service is not one EBUTECH offers under this category.', 422,
        ));
      }

      entry.service = { id: svc._id, name: svc.name };
      entry.amount = amount;
    }

    job.issues = job.issues || [];
    job.issues.push(entry);
    await job.save();

    const raised = job.issues[job.issues.length - 1];

    /* THE CLIENT IS NOT TOLD. A worker's claim is not news until EBUTECH agrees
       with it — telling the client at this point would turn every request into
       a negotiation between the two of them, which is the thing the admin step
       exists to prevent. The admin sees it on the booking. */
    logger.warn(
      `Job ${job.trackingCode}: ISSUE "${kind}" raised by ${req.worker.workerNumber}`
      + (spec.money ? `, ${raised.service.name}, ₦${raised.amount}, awaiting admin review` : '')
      + (note ? `, ${note.slice(0, 120)}` : ''),
    );

    res.status(201).json({
      status: 'success',
      message: spec.money
        ? 'Thanks, sent to EBUTECH for review. The client is not charged anything until we '
          + 'approve it, and we will let you know either way.'
        : 'Thanks, reported to EBUTECH. Somebody will look at this.',
      data: issueView(raised),
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/admin/inquiries/:id/issues/:issueId/decide
 *   { approve: true|false, amount?, note? }
 *
 * The human in the middle. Approving a `missed_service` is what creates the
 * client's payment request — and the admin can approve a DIFFERENT amount from
 * the one asked for, which is the normal case rather than the exception: the
 * worker knows what they did, EBUTECH knows what it charges for it.
 */
exports.decideIssue = async (req, res, next) => {
  try {
    if (!isValidId(req.params.id)) return next(new AppError('Invalid booking id.', 400));
    const job = await ContactInquiry.findById(req.params.id);
    if (!job) return next(new AppError('Service request not found.', 404));

    const issue = (job.issues || []).id
      ? job.issues.id(req.params.issueId)
      : (job.issues || []).find((i) => String(i._id) === String(req.params.issueId));
    if (!issue) return next(new AppError('That report no longer exists.', 404));
    if (issue.status !== 'open') {
      return next(new AppError('That report has already been dealt with.', 409, 'already_decided'));
    }

    const spec = ISSUE_KINDS[issue.kind] || {};
    const approve = req.body && (req.body.approve === true || req.body.approve === 'true');
    const note = String((req.body && req.body.note) || '').trim().slice(0, 500);

    issue.decided = { by: req.admin.email, at: new Date(), note: note || undefined };

    if (!approve) {
      issue.status = 'rejected';
      await job.save();
      logger.info(
        `Job ${job.trackingCode}: issue ${issue._id} (${issue.kind}) REJECTED by ${req.admin.email}`
        + (note ? `, ${note}` : ''),
      );
      /* The WORKER is told, always, and with the reason if one was given. A
         request that vanishes silently is worse than one that is refused:
         somebody who never hears back assumes the channel does not work and
         goes back to ringing the client directly, which is the behaviour this
         whole feature exists to replace. */
      notifyWorker(issue.raisedBy && issue.raisedBy.id, {
        title: 'EBUTECH reviewed your report',
        body: 'Open EBUTECH to see what we decided.',
        data: { type: 'issue_decided', jobId: String(job._id) },
      }).catch(() => {});
      return res.status(200).json({ status: 'success', data: issueView(issue) });
    }

    // ── Approved ─────────────────────────────────────────────────────────────
    if (!spec.money) {
      issue.status = 'approved';
      await job.save();
      logger.info(`Job ${job.trackingCode}: issue ${issue._id} (${issue.kind}) acknowledged by ${req.admin.email}`);
      notifyWorker(issue.raisedBy && issue.raisedBy.id, {
        title: 'EBUTECH reviewed your report',
        body: 'Open EBUTECH to see what we decided.',
        data: { type: 'issue_decided', jobId: String(job._id) },
      }).catch(() => {});
      return res.status(200).json({ status: 'success', data: issueView(issue) });
    }

    /* The admin's amount wins where they gave one. They are the ones who know
       what EBUTECH charges for this service; the worker knows what they did. */
    const override = Number((req.body && req.body.amount) || 0);
    if (override > 0) {
      if (override > MAX_NAIRA) return next(new AppError('That amount is too large.', 400));
      issue.amount = override;
    }
    if (!issue.amount || issue.amount <= 0) {
      return next(new AppError('Set the amount to charge before approving.', 400));
    }

    /* ── THE CHARGE IS ITS OWN PAYMENT ────────────────────────────────────
       It never touches `job.payment`, `job.stage` or the receipt. The original
       payment is a settled fact with a receipt number the client may have
       filed, and rewriting it to be larger would make that receipt a lie. The
       job stays `paid`; this is a second, smaller request that stands alone. */
    const reference = `${job.trackingCode}-X${Date.now().toString(36)}`.toUpperCase();
    issue.charge = { reference, requestedAt: new Date() };

    /* With Paystack switched off (utils/paymentMode.js) there is no checkout:
       the client pays the company account quoting this reference, and staff
       confirm it (POST /api/admin/payments/manual/confirm). */
    const pm = await paymentMode();
    if (pm.mode === 'paystack') {
      try {
        const init = await paystack.initializeTransaction({
          email: job.email,
          amountKobo: Math.round(issue.amount * 100),
          reference,
          metadata: {
            jobId: String(job._id),
            trackingCode: job.trackingCode,
            // So the webhook knows this is an extra, not the job itself.
            issueId: String(issue._id),
            kind: 'additional_charge',
          },
          callbackUrl: trackUrlFor(job.trackingCode, req),
        });
        issue.charge.checkoutUrl = init && init.authorization_url;
      } catch (e) {
        /* Rule 6. The approval is a decision a human made and it stands; the
           client can be collected from by hand if the gateway is unavailable. */
        logger.error(`Additional-charge checkout failed for ${job.trackingCode}: ${e.message}`);
      }
    }

    issue.status = 'approved';
    await job.save();

    logger.info(
      `Job ${job.trackingCode}: ADDITIONAL CHARGE approved by ${req.admin.email}, `
      + `${issue.service && issue.service.name}, ₦${issue.amount}, ref ${reference}`,
    );

    /* NOW the client hears about it, from EBUTECH, with what it is for. Through
       the one gate (E-1), under `payments` — somebody who muted job updates has
       not agreed to stop being told what they owe. */
    notifyClientEventInBackground('additional_charge', {
      booking: job,
      mail: {
        name: job.name,
        email: job.email,
        amount: issue.amount,
        serviceName: issue.service && issue.service.name,
        workerName: job.assignedWorker && job.assignedWorker.name,
        code: job.trackingCode,
        note: issue.decided.note || null,
        checkoutUrl: issue.charge.checkoutUrl || null,
        manual: pm.mode === 'manual'
          ? manualView(pm.account, reference, await require('../utils/payments/manual').payerNameFor({ job }))
          : null,
        trackUrl: trackUrlFor(job.trackingCode, req),
      },
      push: {
        title: 'EBUTECH',
        // Rule 5: no amount and no service on a lock screen.
        body: 'There is an extra charge to review on a completed job.',
        data: { code: job.trackingCode },
      },
    });

    notifyWorker(issue.raisedBy && issue.raisedBy.id, {
      title: 'EBUTECH approved your request',
      body: 'Open EBUTECH to see what we decided.',
      data: { type: 'issue_decided', jobId: String(job._id) },
    }).catch(() => {});

    res.status(200).json({ status: 'success', data: issueView(issue) });
  } catch (err) {
    next(err);
  }
};

/**
 * Settle an approved additional charge. Called by the Paystack webhook when the
 * reference it was handed belongs to an issue rather than to a job.
 *
 * Idempotent, because webhooks are redelivered — and deliberately does NOT
 * touch the job's own payment, stage or receipt.
 */
async function settleAdditionalCharge(reference, { channel, gatewayReference } = {}) {
  const job = await ContactInquiry.findOne({ 'issues.charge.reference': reference });
  if (!job) return null;
  const issue = (job.issues || []).find((i) => i.charge && i.charge.reference === reference);
  if (!issue) return null;
  if (issue.status === 'paid') { job.settledNow = false; return job; }   // already settled

  /* THE CLAIM, in one conditional update (see settleRequest): two rails
     paying the same charge cannot both win, and `settledNow` says who did. */
  const paidAt = new Date();
  const claim = await ContactInquiry.updateOne(
    { _id: job._id, issues: { $elemMatch: { 'charge.reference': reference, status: { $ne: 'paid' } } } },
    {
      $set: {
        'issues.$.status': 'paid',
        'issues.$.charge.paidAt': paidAt,
        'issues.$.charge.channel': channel,
        'issues.$.charge.gatewayReference': String(gatewayReference || ''),
      },
    },
  );
  if (!claim || !(claim.modifiedCount || claim.nModified)) {
    const now = await ContactInquiry.findById(job._id);
    const out = now || job;
    out.settledNow = false;
    return out;
  }
  issue.status = 'paid';
  issue.charge.paidAt = paidAt;
  issue.charge.channel = channel;
  issue.charge.gatewayReference = String(gatewayReference || '');
  job.settledNow = true;

  logger.info(
    `Job ${job.trackingCode}: additional charge ${reference} PAID (₦${issue.amount}, ${channel})`,
  );

  notifyWorker(issue.raisedBy && issue.raisedBy.id, {
    title: 'Extra work paid',
    body: 'Open EBUTECH. The client has paid the extra charge on a job.',
    data: { type: 'issue_decided', jobId: String(job._id) },
  }).catch(() => {});

  return job;
}
exports.settleAdditionalCharge = settleAdditionalCharge;
