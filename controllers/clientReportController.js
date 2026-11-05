// controllers/clientReportController.js
// THE CLIENT'S SIDE OF "SOMETHING WENT WRONG".
//
// A worker could report seven kinds of problem. A client could report none.
// Their only route was the support phone number at the bottom of an email,
// which means the complaint exists in somebody's call log and nowhere near the
// booking it is about — so the admin looking at the job cannot see it, and the
// client has no idea whether anything happened.
//
// WHY REFUNDS ARE MANUAL, AND WILL STAY MANUAL
// --------------------------------------------
// A client reporting "I was overcharged" is making a claim about what happened
// in a building, which is not a thing software can adjudicate. The figure might
// be right and the client misremembering; the worker might have collected cash
// on top of the Paystack request, which is a conduct matter rather than a
// refund; the materials might genuinely have cost that. Every one of those
// needs somebody to read the job, look at what was requested and when, and
// possibly ring both parties.
//
// So this file opens a CASE and notifies an admin. It never moves money. There
// is deliberately no automatic refund rail anywhere in this product: a
// one-click refund button on an admin screen is how a wrong refund gets issued
// at speed, and a refund wrongly issued cannot be taken back from a client.
// `decideReport` records the decision and sends the client EBUTECH's answer;
// the transfer itself is made by a human, through Paystack's own dashboard,
// against the reference in the case.
//
// WHAT AUTHORISES A REPORT
// ------------------------
// The tracking code AND the booking's email — the same proof `choose`,
// `cancel` and `add-service` require, and for the same reason: the assigned
// worker holds the tracking code (rule 4). A worker who could open a dispute
// against their own job, in the client's name, is a worker who can bury a
// complaint by pre-empting it with a frivolous one.
//
// Email and not phone, specifically, because the worker's job screen SHOWS the
// client's phone number. See the note on contactController.chooseCandidate.

'use strict';

const ContactInquiry = require('../models/ContactInquiry');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const baseUrl = require('../utils/baseUrl');
const { trackUrl: trackUrlFor } = require('../utils/siteConfig');
const { notifyClientEventInBackground } = require('../utils/clientNotify');
const { MAX_NAIRA } = require('../utils/platformFee');
const { naira } = require('../utils/estimator');

/**
 * WHAT A CLIENT CAN REPORT.
 *
 * `money: true` means the case is about a figure, so an admin's answer can be
 * a refund. The rest are conduct and quality — equally worth recording, and
 * routed to the same desk, but no refund decision attaches to them.
 *
 * `afterPaymentOnly` on the money ones: "I was overcharged" before paying
 * anything is not a complaint, it is a disagreement about a request, and the
 * right answer there is to not pay it — which the request email says plainly.
 */
const REPORT_KINDS = Object.freeze({
  overpaid: {
    money: true,
    afterPaymentOnly: true,
    label: 'I was charged more than we agreed',
    hint: 'Tell us what you agreed with the professional and what you were asked for.',
  },
  charged_for_work_not_done: {
    money: true,
    afterPaymentOnly: true,
    label: 'I paid for something that was not done',
    hint: 'Tell us which part of the job was not completed.',
  },
  asked_for_cash: {
    /* NOT a refund case — a conduct case, and the most serious one here. A
       worker asking for cash or a direct transfer is the exact behaviour rule 3
       and the whole payment-request flow exist to remove, so it is reportable
       at ANY stage and never gated on having paid. */
    money: false,
    label: 'Someone asked me to pay them directly',
    hint: 'This should never happen. Tell us who asked and what they asked for.',
  },
  work_quality: {
    money: false,
    label: 'The work was not done properly',
    hint: 'Tell us what is wrong so we can get it put right.',
  },
  damage: {
    money: false,
    label: 'Something was damaged',
    hint: 'Tell us what was damaged and how.',
  },
  conduct: {
    money: false,
    label: 'How I was treated',
    hint: 'Tell us what happened. This goes to a person at EBUTECH, not to the professional.',
  },
  other: {
    money: false,
    label: 'Something else',
    hint: 'Tell us what happened.',
  },
});

/** One open case per kind, per booking. */
function openOfKind(job, kind) {
  return (job.clientReports || [])
    .find((r) => r.kind === kind && r.status === 'open') || null;
}

function reportView(r) {
  const spec = REPORT_KINDS[r.kind] || {};
  return {
    id: String(r._id),
    kind: r.kind,
    label: spec.label || r.kind,
    note: r.note || null,
    amount: r.amount == null ? null : r.amount,
    status: r.status,
    raisedAt: r.raisedAt || null,
    outcome: (r.decision && r.decision.outcome) || null,
    /* What EBUTECH told them, so the tracker shows the answer rather than just
       "closed" — a case that closes silently is a client who concludes nothing
       happened. */
    answer: (r.decision && r.decision.note) || null,
    refundAmount: (r.decision && r.decision.refundAmount) || null,
    /* THE DECISION AND THE TRANSFER ARE TWO FACTS, and this is the second one.
       An admin ticks it once the money has actually left Paystack, so the
       client can be told "sent" rather than "agreed" — and, until then, told
       "agreed" rather than "sent". It was stored and shown on the admin
       dashboard but withheld here, which left the app with an agreed refund it
       could never report as having arrived. */
    refundSent: !!(r.decision && r.decision.refundSent),
    decidedAt: (r.decision && r.decision.at) || null,
  };
}

exports.REPORT_KINDS = REPORT_KINDS;
exports.__reportView = reportView;

/** GET /api/contact/track/:code/report-kinds — what this client can report now. */
exports.getReportKinds = async (req, res, next) => {
  try {
    const job = await ContactInquiry.findOne({ trackingCode: String(req.params.code || '').trim().toUpperCase() })
      .select('stage payment paymentRequests clientReports')
      .lean();
    if (!job) return next(new AppError('No booking found with that reference.', 404));

    /* "Has any money actually been taken on this job?" — the booking's own
       payment, or any work request that was paid. Both count: a client who
       paid ₦180,000 for materials and nothing else has still been charged. */
    const paidAnything = !!(job.payment && job.payment.status === 'paid')
      || (job.paymentRequests || []).some((r) => r.status === 'paid');

    res.status(200).json({
      status: 'success',
      data: {
        kinds: Object.keys(REPORT_KINDS)
          .filter((k) => !(REPORT_KINDS[k].afterPaymentOnly && !paidAnything))
          .map((k) => ({
            kind: k,
            label: REPORT_KINDS[k].label,
            hint: REPORT_KINDS[k].hint,
            /* So the form can ask for a figure on the money ones and not on
               the others, rather than showing everybody an amount box. */
            needsAmount: !!REPORT_KINDS[k].money,
            alreadyOpen: !!openOfKind(job, k),
          })),
        /* Said out loud, here, because a client expecting an instant refund and
           getting silence is a client who telephones five times. */
        refundsAreManual: true,
        refundNote: 'A person at EBUTECH reviews every report about money. Where a refund is owed '
          + 'we send it to the account you paid from. We will never ask you for your bank '
          + 'details.',
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/contact/track/:code/reports
 *   { kind, note, amount?, email }
 *
 * Opens a case against the booking and puts it where the admin looking at that
 * job will see it. Moves no money, ever.
 */
exports.raiseReport = async (req, res, next) => {
  try {
    const code = String((req.params && req.params.code) || '').trim().toUpperCase();
    const job = await ContactInquiry.findOne({ trackingCode: code });
    if (!job) return next(new AppError('No booking found with that reference.', 404));

    /* THE BOOKING'S EMAIL, not the phone. The assigned worker holds the
       tracking code AND is shown the client's phone number on their job
       screen, so accepting the phone would hand the proof to the party this
       check exists to keep out. Same rule as `choose` and `add-service`. */
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    if (!email || email !== String(job.email || '').trim().toLowerCase()) {
      return next(new AppError(
        'Please confirm the email address this booking was made with.',
        403, 'not_your_booking',
      ));
    }

    const kind = String((req.body && req.body.kind) || '').trim();
    const spec = REPORT_KINDS[kind];
    if (!spec) return next(new AppError('Please choose what the problem is.', 400));

    if (openOfKind(job, kind)) {
      return next(new AppError(
        'You have already reported that on this booking and EBUTECH is looking at it. We will '
        + 'come back to you.',
        409, 'already_open',
      ));
    }

    const paidAnything = !!(job.payment && job.payment.status === 'paid')
      || (job.paymentRequests || []).some((r) => r.status === 'paid');
    if (spec.afterPaymentOnly && !paidAnything) {
      return next(new AppError(
        'Nothing has been paid on this booking yet. If you have been asked for an amount you did '
        + 'not agree to, do not pay it, tell us instead and we will take it up.',
        409, 'nothing_paid',
      ));
    }

    /* A note is required on every one of these, and it is not a formality: the
       whole purpose of this endpoint over the phone line is that the complaint
       ends up ON the booking, in the client's own words, where the admin
       reading the job can see it. */
    const note = String((req.body && req.body.note) || '').trim().slice(0, 1500);
    if (note.length < 10) {
      return next(new AppError(
        'Please tell us what happened. A sentence or two is enough. This goes to a person at '
        + 'EBUTECH along with your booking.',
        400, 'note_required',
      ));
    }

    let amount;
    if (spec.money && req.body && req.body.amount) {
      const n = Number(String(req.body.amount).replace(/[₦,\s]/g, ''));
      if (!Number.isFinite(n) || n <= 0 || n > MAX_NAIRA) {
        return next(new AppError('Please check the amount.', 400));
      }
      amount = Math.round(n);
    }

    job.clientReports = job.clientReports || [];
    job.clientReports.push({
      kind, note, amount, status: 'open', raisedAt: new Date(),
    });
    await job.save();

    const raised = job.clientReports[job.clientReports.length - 1];

    /* `warn`, not `info`, and deliberately: this is the line an admin scanning
       logs should stop at. `asked_for_cash` especially — that is the behaviour
       the whole payment-request flow exists to remove. */
    logger.warn(
      `Job ${job.trackingCode}: CLIENT REPORT "${kind}"${amount ? ` (${naira(amount)})` : ''}, `
      + `${note.slice(0, 160)}`,
    );

    res.status(201).json({
      status: 'success',
      message: spec.money
        ? 'Thank you. This is with EBUTECH now. A person will look at your job and what was '
          + 'charged on it, and we will email you what we find. Where a refund is owed we send it '
          + 'to the account you paid from.'
        : 'Thank you. This is with EBUTECH now. A person will look at it and come back to you.',
      data: reportView(raised),
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/admin/inquiries/:id/reports/:reportId/decide
 *   { outcome: 'refund'|'upheld'|'declined', refundAmount?, note }
 *
 * Records what EBUTECH decided and tells the client. **Moves no money.**
 *
 * `outcome: 'refund'` means a human has decided one is owed and is going to
 * make it, by hand, through Paystack's dashboard against the reference on this
 * booking. The case holds the figure and the decision so there is a record of
 * who agreed to it and why — which is the thing a refund actually needs, and
 * the thing a one-click button would skip.
 */
exports.decideReport = async (req, res, next) => {
  try {
    const job = await ContactInquiry.findById(req.params.id);
    if (!job) return next(new AppError('Service request not found.', 404));

    const list = job.clientReports || [];
    const report = list.id
      ? list.id(req.params.reportId)
      : list.find((r) => String(r._id) === String(req.params.reportId));
    if (!report) return next(new AppError('That report no longer exists.', 404));
    if (report.status !== 'open') {
      return next(new AppError('That report has already been answered.', 409, 'already_decided'));
    }

    const outcome = String((req.body && req.body.outcome) || '').trim();
    if (!['refund', 'upheld', 'declined'].includes(outcome)) {
      return next(new AppError('Choose an outcome: refund, upheld or declined.', 400));
    }

    /* The client is told what EBUTECH found, in EBUTECH's words, so a note is
       required. "Declined" with no explanation is the version of this that
       loses a customer who was right. */
    const note = String((req.body && req.body.note) || '').trim().slice(0, 1500);
    if (note.length < 5) {
      return next(new AppError(
        'Say what you found. The client reads this. A decision with no explanation is worse than '
        + 'no answer.',
        400, 'note_required',
      ));
    }

    let refundAmount;
    if (outcome === 'refund') {
      const n = Number(String((req.body && req.body.refundAmount) || report.amount || '')
        .replace(/[₦,\s]/g, ''));
      if (!Number.isFinite(n) || n <= 0 || n > MAX_NAIRA) {
        return next(new AppError('Set the refund amount.', 400));
      }
      refundAmount = Math.round(n);
    }

    report.status = outcome === 'declined' ? 'declined' : 'resolved';
    report.decision = {
      outcome,
      refundAmount,
      note,
      by: req.admin.email,
      at: new Date(),
      /* FALSE, AND IT STAYS FALSE UNTIL A HUMAN TICKS IT. This flag is the
         difference between "we decided to refund" and "the money has gone",
         and conflating those two is how a client is told they have been
         refunded when nobody has sent anything. The admin marks it paid from
         the booking once the transfer is actually out of Paystack. */
      refundSent: false,
    };
    await job.save();

    logger.warn(
      `Job ${job.trackingCode}: client report ${report._id} (${report.kind}) → ${outcome}`
      + `${refundAmount ? ` ${naira(refundAmount)} TO BE REFUNDED BY HAND` : ''} by ${req.admin.email}`,
    );

    /* Through the one gate (E-1), under `payments`: this is a money decision
       somebody may need to keep or forward, so it is always emailed. */
    notifyClientEventInBackground('refund_decision', {
      booking: job,
      mail: {
        name: job.name,
        email: job.email,
        code: job.trackingCode,
        kindLabel: (REPORT_KINDS[report.kind] && REPORT_KINDS[report.kind].label) || report.kind,
        outcome,
        amount: refundAmount || null,
        note,
        trackUrl: trackUrlFor(job.trackingCode, req),
      },
      push: {
        title: 'EBUTECH',
        // Rule 5: no amount and no outcome on a lock screen.
        body: 'We have answered your report on a booking.',
        data: { code: job.trackingCode },
      },
    });

    res.status(200).json({
      status: 'success',
      data: reportView(report),
      message: outcome === 'refund'
        ? `Recorded, and the client has been told. ${naira(refundAmount)} still has to be sent by `
          + 'hand from the Paystack dashboard. Nothing here moves money.'
        : 'Recorded, and the client has been told.',
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/admin/inquiries/:id/reports/:reportId/refund-sent
 *
 * "I have made the transfer." A separate, deliberate second step.
 *
 * Splitting the decision from the transfer is the whole point: one person can
 * agree a refund is owed, the money leaves Paystack by hand, and only then does
 * the booking say it has gone. Collapsing the two would make the record claim
 * something nobody had checked.
 */
exports.markRefundSent = async (req, res, next) => {
  try {
    const job = await ContactInquiry.findById(req.params.id);
    if (!job) return next(new AppError('Service request not found.', 404));

    const list = job.clientReports || [];
    const report = list.id
      ? list.id(req.params.reportId)
      : list.find((r) => String(r._id) === String(req.params.reportId));
    if (!report) return next(new AppError('That report no longer exists.', 404));
    if (!report.decision || report.decision.outcome !== 'refund') {
      return next(new AppError('No refund was agreed on that report.', 409, 'no_refund_agreed'));
    }
    if (report.decision.refundSent) {
      return next(new AppError('That refund is already marked as sent.', 409, 'already_sent'));
    }

    report.decision.refundSent = true;
    report.decision.refundSentAt = new Date();
    report.decision.refundSentBy = req.admin.email;
    report.decision.refundReference = String((req.body && req.body.reference) || '').trim().slice(0, 120) || undefined;
    await job.save();

    logger.info(
      `Job ${job.trackingCode}: refund of ${naira(report.decision.refundAmount)} marked SENT by `
      + `${req.admin.email}${report.decision.refundReference ? ` (${report.decision.refundReference})` : ''}`,
    );

    res.status(200).json({ status: 'success', data: reportView(report) });
  } catch (err) {
    next(err);
  }
};
