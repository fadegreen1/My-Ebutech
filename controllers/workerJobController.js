// controllers/workerJobController.js
// Worker-side job lifecycle actions (Bolt-style). Each action is guarded: only
// the assigned worker may act, and only from the correct preceding stage.
// Timestamps are recorded at every step.
//
// There are two shapes of job, and which one applies is decided when the
// booking is created and stamped on it as `isRemote` (see utils/deliveryMode.js):
//
//   on site   assigned → en_route → arrived → in_progress → completed
//   remote    assigned →                      in_progress → completed
//
// A remote job — web or app development, design, consulting — has nowhere to
// travel to, so "on my way" and "I've arrived" are not steps, they are
// nonsense. Asking a developer to tap "I've arrived" before writing code is the
// kind of detail that tells a user the software was not built for them.
//
// What does NOT change is the code. On an on-site job the client's one-time
// code proves the worker is standing at their door. On a remote job it proves
// the same thing that mattered all along: that the client agreed work could
// begin. The worker holds the tracking code but never the client's code, so
// they cannot start — and so cannot bill for — a job the client has not
// started. Remote jobs get the code at ACCEPT rather than at ARRIVED, because
// that is the moment the equivalent thing becomes true.

'use strict';

const crypto = require('crypto');
const ContactInquiry = require('../models/ContactInquiry');
const Worker = require('../models/Worker');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const { hashToken } = require('../utils/workerCredentials');
const baseUrl = require('../utils/baseUrl');
/* `emailEnabled()` is not checked here any more: the gate checks it once, for
   every event, so a controller that forgets cannot send into a void. */
/* No client email helper is imported here any more (E-1). Everything a client
   is told goes through the one policy table, which decides email, push, both
   or neither, reads their preferences, and holds the per-booking ceiling. */
const { notifyClientEventInBackground } = require('../utils/clientNotify');
const { initiatePaymentForJob } = require('./paymentController');
const { sendSms } = require('../utils/sms');
const { notifyBooking } = require('../utils/push');
const arrivalQr = require('../utils/arrivalQr');
const { unreadByBooking, threadOpen, threadClosesAt } = require('./jobMessageController');
const { readPoint } = require('../utils/geo');
const { estimate, travelView } = require('../utils/travelEstimate');
const { priceBreakdown, pricingView, MAX_NAIRA } = require('../utils/platformFee');
const { serviceNames, serviceCount, serviceSummary } = require('../utils/serviceScope');
const { __issueView: issueView } = require('./jobIssueController');
const {
  __requestView: paymentRequestView,
  blockedOnMaterials,
} = require('./paymentRequestController');
const {
  blockedFromTravelling,
  __adjustmentView: adjustmentView,
} = require('./priceAdjustmentController');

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
      /* EVERYTHING THEY ARE THERE TO DO, in the order the client chose.
         `specific` is still the first of them, so every screen written before
         this keeps working — but a worker whose payload says "Changing
         switches" on a job that is really three jobs finds out in a client's
         hallway, and then either refuses or does three for the price of one.
         `all` has one entry on an ordinary booking, so a client can render it
         unconditionally. */
      all: serviceNames(j),
      count: serviceCount(j),
    },
    propertyType: j.propertyType,
    state: j.state,
    address: j.address,
    message: j.message,
    preferredDate: j.preferredDate,
    quotedAmount: j.quotedAmount,
    /* What that total is made of, for a worker checking a job they have
       already billed. NOT payout information — this is the client-facing
       price in naira, which the worker themselves typed. Their earnings are a
       different number, in USD, on a different screen (CLAUDE.md rule 3). */
    pricing: pricingView(j),
    // Which lifecycle this job runs. The client apps branch on this rather
    // than guessing from the category name.
    isRemote: !!j.isRemote,
    arrivalValidated: !!(j.arrival && j.arrival.validatedAt),
    // Whether the client's start code has been issued yet. On a remote job the
    // worker needs to know the client has something to read out to them.
    startCodeSent: !!(j.arrival && j.arrival.sentAt),
    /* WHETHER THIS THREAD STILL ACCEPTS MESSAGES.
       EBUCHAT shuts four hours after completion, and no stage on this payload
       says so on its own — `completed` is both the hour after the work and the
       week after it. Same shape and the same `threadOpen()` the client's
       tracker carries, so the worker's Message button and the client's cannot
       disagree about whether there is a conversation to open. Without it the
       worker app offered a button whose send the API would refuse. */
    chat: {
      canSend: threadOpen(j),
      closesAt: threadClosesAt(j),
    },
    // Has this worker confirmed they're taking the job? The stage stays
    // 'assigned' either way — accepting is a timestamp, not a new stage, so
    // nothing downstream had to change.
    accepted: !!(j.stageTimes && j.stageTimes.acceptedAt),
    // What the CLIENT is being told about the journey — the same object the
    // tracker renders, so a worker can see the number their client is planning
    // around and is not surprised by it. No coordinates, in either direction.
    //
    // The client's own coordinates are NOT here, and that is a decision rather
    // than an omission. They exist to compute this estimate and nothing else.
    // A phone fix is not a street address: it is 100m-accurate at best, and it
    // could be the wrong building. `address` is what the client typed and is
    // what a worker must navigate by — handing over a pin that quietly
    // disagrees with it would send someone to the wrong gate, which is a worse
    // failure than having no pin at all.
    travel: travelView(j.travel),
    times: j.stageTimes,
    /* WHAT THEY HAVE ALREADY REPORTED, and what EBUTECH decided.
       A worker who raises a request and then sees nothing goes back to ringing
       the client directly, which is the behaviour the whole feature exists to
       replace — so the outcome has to be visible on the job itself, not only in
       a push they may have missed. */
    issues: (j.issues || []).map(issueView),
    /* ── MONEY THEY HAVE ASKED THE CLIENT FOR ─────────────────────────────
       Same reasoning as `issues`: a worker who sends a request and then sees
       nothing assumes the channel does not work and telephones the client,
       which is exactly what this replaces.

       NO CHECKOUT URL on this side — `requestView` withholds it for the worker
       deliberately. They can see that EBUTECH asked, which is what they need
       in order to stop chasing, and nothing that would let them chase it
       (rule 3: the money is not theirs to collect). */
    paymentRequests: (j.paymentRequests || [])
      .filter((r) => r.status !== 'cancelled')
      .map((r) => paymentRequestView(r, { remote: !!j.isRemote })),

    /* Why they cannot start. A materials request the client has not paid is
       the single most common reason a worker is standing in a compound doing
       nothing, and it has to say so on the job rather than leaving them to
       work it out. Computed by the controller that owns the rule, so this
       screen and the client's tracker cannot disagree. */
    awaitingMaterials: blockedOnMaterials(j),

    /* The one request still waiting on the client or EBUTECH (id, label,
       amount, status), or null. While it is there the worker cannot ask for
       more money or send the bill: the job screen says so and offers to
       cancel it (paymentRequestController.openRequest). */
    openRequest: (() => {
      const o = require('./paymentRequestController').openRequest(j);
      return o ? { id: String(o._id), label: o.label, amount: o.amount, status: o.status } : null;
    })(),

    /* The capped adjustment they asked for, and whether the client has
       answered. On the job itself, because a worker waiting on this cannot
       travel and must be able to see why. */
    priceAdjustment: adjustmentView(j.priceAdjustment),

    /* WHAT THE CLIENT SAID WENT WRONG — the kind and the status only.
       Deliberately NOT the client's note or the amount: a worker reading a
       complaint about themselves verbatim, with a figure attached, is a
       conversation on a doorstep rather than one at EBUTECH. They can see that
       something was raised and that it is being looked at, which is fair
       notice; the detail is the admin's. */
    clientReports: (j.clientReports || []).map((r) => ({
      kind: r.kind,
      status: r.status,
      raisedAt: r.raisedAt || null,
    })),

    createdAt: j.createdAt,
  };
}

// Exposed so scripts/check-eta.js can assert what a worker actually receives.
// The leak this guards is not hypothetical: `clientLocation` is loaded onto
// this document on purpose, two lines below, and one spread of `...j` would put
// somebody's home address on the wire.
exports.__jobView = jobView;

// Load a job and assert it belongs to the logged-in worker.
// `+clientLocation` and `+travel.from` are pulled in explicitly because both are
// `select: false` on the model — they are somebody's position, and the default
// for a position is "not loaded". They are used for the arithmetic below and
// never reach jobView().
async function loadOwnedJob(req) {
  const job = await ContactInquiry.findById(req.params.id)
    .select('+arrival.codeHash +arrival.code +clientLocation +travel.from');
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

    // Unread message counts for the badges, in one aggregate rather than a
    // query per row. Degrades to no badges rather than failing the list.
    const unread = await unreadByBooking(jobs.map((j) => j._id), 'worker');
    res.status(200).json({
      status: 'success',
      results: jobs.length,
      data: jobs.map((j) => ({ ...jobView(j), unreadMessages: unread[String(j._id)] || 0 })),
    });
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

    // A remote job has no arrival step to hang the code off, so accepting is
    // where the client gets it. Issued once: accepting twice must not invalidate
    // a code the client has already been given and may be about to read out.
    const issueCode = job.isRemote && !(job.arrival && job.arrival.codeHash);
    let code = null;
    if (issueCode) {
      code = String(crypto.randomInt(100000, 1000000));
      job.arrival = { codeHash: hashToken(code), code, sentAt: new Date(), attempts: 0 };
    }
    await job.save();

    if (code) {
      // Same delivery as an arrival code, different words: nobody is coming.
      sendSms(
        job.phone,
        `EBUTECH: Your start code is ${code}. Give it to your professional when you are ready for work to begin. Do not share otherwise.`,
      ).catch(() => {});
      /* Through the gate (E-1), and NOT exempt: a client who muted job updates
         still gets this, because `arrival_code` is one of the five that stay —
         it is needed at the door, and rule 5 means a push can never carry the
         code itself. Deliberately not `once`: a code gets re-issued. */
      notifyClientEventInBackground('arrival_code', {
        booking: job,
        mail: {
          name: job.name, email: job.email, code, remote: true,
          worker: {
            name: req.worker.fullName,
            profession: req.worker.profession,
            verificationCode: req.worker.verificationCode,
          },
        },
      });
    }

    notifyBooking(job, job.isRemote
      ? {
        // No code in the body — it renders on a lock screen. Same rule as arrival.
        title: 'Your professional is ready to start',
        body: 'Open EBUTECH for your start code and to message them.',
        data: { type: 'job_accepted', code: job.trackingCode },
      }
      : {
        title: 'EBUTECH',
        body: 'Your professional has confirmed your booking.',
        data: { type: 'job_accepted', code: job.trackingCode },
      }).catch(() => {});

    logger.info(`Job ${job.trackingCode}: ACCEPTED by ${req.worker.workerNumber}${code ? ' (remote, start code sent)' : ''}`);
    res.status(200).json({
      status: 'success',
      message: job.isRemote
        ? 'Job accepted. The client has been sent a start code. Ask them for it when you are ready to begin.'
        : 'Job accepted.',
      data: jobView(job),
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST (or PATCH) /api/worker/jobs/:id/decline   { reason? }
 *
 * The worker can't take it (sick, off-shift, too far). The job goes back to the
 * pool, and the decline is recorded against both the job and the worker (a
 * ranking signal — repeatedly turning work down should cost you position).
 *
 * WHAT CHANGED WHEN THE RING BECAME THE MATCHER. This used to mean "an admin
 * will reassign it". It now also means the client's ring starts turning again,
 * and `declinedBy` stops being a note for a human and becomes an enforced
 * exclusion: utils/candidateMatcher.js filters those ids out of every later
 * search for THIS booking. A client who has just watched somebody's face slide
 * into the middle of the ring must not be offered the same person a minute
 * later.
 *
 * Two methods on purpose. POST is what the spec asks for and what new clients
 * use; PATCH is what every shipped build of the app and the website's worker
 * portal already sends, and a worker on an old build who cannot turn a job down
 * is a worker who simply does not go.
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
    /* The search starts over, so the "we have already told this client about a
       shortlist" mark has to go with it. Without clearing it, the one push that
       says somebody is available again would never fire for this booking. */
    if (job.matching) job.matching.candidatesNotifiedAt = null;
    await job.save();

    Worker.updateOne({ _id: req.worker._id }, { $inc: { jobsDeclined: 1 } }).catch(() => {});

    /* Tell the client, or the app goes silent at the one moment they'd be most
       anxious: they were just told a professional was assigned, and now the
       worker has vanished from their tracker with no explanation. Says nothing
       about who declined or why (rule 5) — that's between us and the worker.

       `search_resumed`, not `worker_reassigning`. The ring can already tell the
       two apart on its own and says "Finding you another professional" rather
       than "Searching for a professional" — a small difference that answers the
       question the client actually has. The old type stays in both routing
       tables so feed rows written before this deploy still lead somewhere. */
    notifyBooking(job, {
      title: 'EBUTECH',
      body: "We're finding you another professional.",
      data: { type: 'search_resumed', code: job.trackingCode },
    }).catch(() => {});

    logger.warn(`Job ${job.trackingCode}: DECLINED by ${req.worker.workerNumber}${reason ? `, ${reason}` : ''}; returned to pool`);
    res.status(200).json({ status: 'success', message: 'Job declined. It has been returned to EBUTECH for reassignment.' });
  } catch (err) {
    next(err);
  }
};

/**
 * Work out how far off the worker is and write it onto the job.
 *
 * Shared by "on my way" and the position refresh. Returns nothing and throws
 * nothing: an ETA is a nicety, and a worker who set off really did set off
 * whether or not a mapping provider felt like answering (rule 6).
 *
 * `job` must have been loaded with `+clientLocation`, or there is nothing to
 * measure to and every journey silently becomes "on the way".
 */
async function recordTravel(job, req, { startedAt } = {}) {
  const had = job.travel || {};
  // Set once. A refresh re-measures the distance but must not move the moment
  // they left: "set off 09:12" is the one fact here that cannot become less
  // true as the journey goes on.
  const began = had.startedAt || startedAt || new Date();

  try {
    const from = readPoint(req.body);
    const to = job.clientLocation && job.clientLocation.lat != null
      ? { lat: job.clientLocation.lat, lng: job.clientLocation.lng }
      : null;

    const est = await estimate(from, to);

    // NOTHING NEW WAS MEASURED — no fix from the worker, or a client who never
    // shared a location. Keep whatever we had and only record that the journey
    // has begun.
    //
    // Without this, a refresh call that arrives without a usable position wipes
    // a perfectly good "About 18 min away" back to "On the way". A stale
    // estimate carrying an honest `updatedAt` is far better than none: the
    // client can see when it was worked out and judge it themselves.
    if (est.distanceKm === null) {
      job.travel = { ...had, startedAt: began };
      return;
    }

    job.travel = {
      startedAt: began,
      from: { lat: from.lat, lng: from.lng, at: new Date() },
      ...est,
    };
  } catch (err) {
    logger.warn(`Travel estimate failed for ${job.trackingCode}: ${err.message}`);
    job.travel = { ...had, startedAt: began };
  }
}

// Exposed for scripts/check-eta.js. The rule worth holding here — a refresh
// must never leave the client knowing LESS than before — is invisible from the
// outside and easy to undo by accident.
exports.__recordTravel = recordTravel;

/**
 * PATCH /api/worker/jobs/:id/on-my-way   assigned → en_route
 * Body (all optional): { latitude, longitude } — where the worker is setting
 * off from. Used once, for the distance and ETA; never sent to the client.
 */
exports.onMyWay = async (req, res, next) => {
  try {
    const job = await loadOwnedJob(req);
    // Refused here, not merely hidden in the UI. An older app build that still
    // shows the travel buttons must not be able to push a remote job into a
    // stage its client is never shown a tracker for.
    if (job.isRemote) {
      return next(new AppError('This job is done remotely. There is nowhere to travel to.', 409));
    }
    if (job.stage !== 'assigned') {
      return next(new AppError('You can only start heading out for a newly assigned job.', 409));
    }
    /* THE GATE ON THE CAPPED ADJUSTMENT. "The client accepts, and then the
       worker sets off" is only true if something refuses the second without
       the first, and a hidden button is not that something — an older app
       build still shows it. See controllers/priceAdjustmentController.js. */
    const waiting = blockedFromTravelling(job);
    if (waiting) return next(waiting);
    const enRouteAt = new Date();
    job.stage = 'en_route';
    job.status = statusForStage('en_route');
    job.stageTimes = job.stageTimes || {};
    job.stageTimes.enRouteAt = enRouteAt;
    // Awaited, so the client's tracker has the estimate the moment the push
    // lands — but capped at four seconds inside utils/routing.js, because the
    // worker is sitting looking at a spinner while this runs.
    await recordTravel(job, req, { startedAt: enRouteAt });
    await job.save();

    /* ON THE WAY IS A PUSH AND NOTHING ELSE NOW (E-2).
       The timeliest event in the product and the least durable: useful for ten
       minutes, worthless after. It looked like the most activity and justified
       a credit the least. The policy table decides that — this call says what
       happened and the table says it is push-only, so the classification lives
       in one readable place rather than in the shape of this block.

       No distance or ETA in the body. It renders on a lock screen in public
       (rule 5), and "about 2 km away" tells a stranger reading over a shoulder
       that somebody is about to be at this person's door. The estimate is on
       the tracker, which is behind the booking code. */
    notifyClientEventInBackground('worker_en_route', {
      booking: job,
      push: { title: 'EBUTECH', body: 'Your professional is on the way.', data: { code: job.trackingCode } },
    });

    const t = job.travel || {};
    logger.info(`Job ${job.trackingCode}: worker ${req.worker.workerNumber} EN ROUTE`
      + (t.etaMinutes ? ` (~${t.etaMinutes} min)` : t.distanceKm ? ` (${t.distanceKm} km)` : ' (no estimate)'));
    res.status(200).json({ status: 'success', data: jobView(job) });
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /api/worker/jobs/:id/position   { latitude, longitude }
 *
 * Re-measure the journey. Stage does not change — this is the *only* endpoint
 * in this file that moves nothing, which is why it is safe to call repeatedly.
 *
 * WHY THIS IS PULLED, NOT PUSHED
 * A live moving pin needs a socket open for the length of a drive across
 * Lagos, on a worker's own data and battery, so a client can watch a dot. This
 * costs one request whenever the app decides it is worth one — typically when
 * the worker foregrounds it — and answers the only question the client
 * actually has. If a dot on a map is ever worth building, this endpoint is
 * where it starts, not something it replaces.
 *
 * The response deliberately carries only the derived view: a worker calling
 * this does not get told where their client is.
 */
exports.updatePosition = async (req, res, next) => {
  try {
    const job = await loadOwnedJob(req);
    if (job.stage !== 'en_route') {
      // Not an error worth shouting about — the app can easily be a beat
      // behind the worker, who may have tapped "I've arrived" a second ago.
      return res.status(200).json({ status: 'success', data: { travel: travelView(job.travel) } });
    }
    await recordTravel(job, req);
    await job.save();
    res.status(200).json({ status: 'success', data: { travel: travelView(job.travel) } });
  } catch (err) {
    next(err);
  }
};

/** PATCH /api/worker/jobs/:id/arrived   en_route → arrived (+ send client code) */
exports.arrived = async (req, res, next) => {
  try {
    const job = await loadOwnedJob(req);
    if (job.isRemote) {
      return next(new AppError('This job is done remotely. There is nowhere to arrive at. Ask the client for their start code instead.', 409));
    }
    if (!['en_route', 'assigned'].includes(job.stage)) {
      return next(new AppError('You can only mark arrival for a job you are heading to.', 409));
    }

    /* ONE ARRIVAL. Two taps of I've arrived both passed the check above and
       each minted a code, so the client was sent two and only the second one
       worked. The stage is claimed atomically; the loser is told it is done. */
    const claimed = await ContactInquiry.updateOne(
      { _id: job._id, stage: { $in: ['en_route', 'assigned'] }, 'assignedWorker.id': req.worker._id },
      { $set: { stage: 'arrived', status: statusForStage('arrived') } },
    );
    if (!(claimed && (claimed.modifiedCount || claimed.nModified))) {
      return next(new AppError('You have already marked that you arrived.', 409));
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


    // SMS the code straight to the client's phone (best channel for arrival).
    sendSms(job.phone, `EBUTECH: Your arrival code is ${code}. Give it to the professional at your location to confirm they are from EBUTECH. Do not share otherwise.`)
      .catch(() => {});

    /* THE EMAIL AND THE PUSH ARE ONE EVENT, so they are one call (E-1). The
       email carries the code and the QR; the push carries neither and says to
       open the app — the arrival code must not sit on a lock screen, and the
       app fetches it over POST /track/:code/arrival-code once opened. */
    notifyClientEventInBackground('arrival_code', {
      booking: job,
      mail: {
        name: job.name, email: job.email, code, qrUrl,
        worker: { name: req.worker.fullName, profession: req.worker.profession, verificationCode: req.worker.verificationCode },
      },
      push: {
        title: 'Your professional has arrived',
        body: 'Open EBUTECH for the arrival code to confirm their identity.',
        data: { code: job.trackingCode },
      },
    });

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
    // On site the code follows arrival. Remotely there is no arrival, so it
    // follows acceptance — the job is still 'assigned' at that point, and the
    // code having been issued is what says the worker is ready to begin.
    const validStage = job.isRemote
      ? (job.stage === 'assigned' && !!(job.arrival && job.arrival.codeHash))
      : job.stage === 'arrived';
    if (!validStage) {
      return next(new AppError(
        job.isRemote
          ? 'Accept the job first. The client is sent their start code when you do.'
          : 'You can only validate right after marking that you have arrived.',
        409,
      ));
    }
    /* THE SAME GATE AS THE TRIP, FOR A JOB WITH NO TRIP. On site, "the
       client answers the price before anybody moves" is enforced at On my
       way. A remote job never calls On my way, so its start code is the
       first thing the worker does after asking: without this, the work could
       start (and be billed) on a figure the client never answered. */
    if (job.isRemote && blockedFromTravelling(job)) {
      return next(new AppError(
        'You asked the client about the price and they have not answered yet. Work can start once they do.',
        409, 'adjustment_pending',
      ));
    }
    const code = String((req.body && req.body.code) || '').trim();
    if (!/^\d{6}$/.test(code)) {
      return next(new AppError('Enter the 6-digit code the client received.', 400));
    }
    /* THE TRY IS TAKEN BEFORE THE CODE IS CHECKED, AND ATOMICALLY. The count
       used to be read, compared and saved, so fifty guesses sent at once all
       read "0 attempts" and all got checked: the five-try cap on a six-digit
       code held only for somebody typing. Now a guess is admitted only by
       winning one of the five increments, whatever arrives at the same time. */
    const admitted = await ContactInquiry.updateOne(
      {
        _id: job._id,
        'assignedWorker.id': req.worker._id,
        $or: [{ 'arrival.attempts': { $lt: 5 } }, { 'arrival.attempts': { $exists: false } }],
      },
      { $inc: { 'arrival.attempts': 1 } },
    );
    if (!(admitted && (admitted.modifiedCount || admitted.nModified))) {
      return next(new AppError('Too many incorrect attempts. Please contact EBUTECH support.', 429));
    }
    // The count lives in the database now; the loaded copy is left alone so a
    // later save never writes a stale number back over it.
    if (!job.arrival || !job.arrival.codeHash || job.arrival.codeHash !== hashToken(code)) {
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

    // On site, the client can see work start. Remotely they cannot see
    // anything at all, so the one moment worth telling them about is this one.
    if (job.isRemote) {
      notifyBooking(job, {
        title: 'Work has started',
        body: 'Your professional has started on your job.',
        data: { type: 'job_started', code: job.trackingCode },
      }).catch(() => {});
    }

    logger.info(`Job ${job.trackingCode}: ${job.isRemote ? 'start code' : 'arrival'} VALIDATED, work started`);
    res.status(200).json({
      status: 'success',
      message: job.isRemote ? 'Validated. You can start work now.' : 'Validated. You can start the job now.',
      data: jobView(job),
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/worker/jobs/:id/complete   in_progress → completed
 *
 * Body, in the order of preference the worker's client will actually send:
 *
 *   { serviceFee, materials, materialItems,      the itemised price
 *     equipment, equipmentItems }
 *   { serviceFee, materials, materialsNote }    the same, from an older build
 *   { amount }                                 the old single figure
 *
 * BOTH ARE ACCEPTED, and that is not indecision. A mobile app is only updated
 * when somebody takes the update from a store, so for as long as an old build
 * is on any phone in Nigeria, `{ amount }` is what that phone will send when a
 * worker finishes a job. Refusing it would strand them mid-job at the one
 * moment they cannot walk away from — standing in a client's house, unable to
 * bill.
 *
 * `{ amount }` KEEPS ITS OLD MEANING EXACTLY: it is the TOTAL, and the booking
 * gets no breakdown. It is tempting to read it as a service fee and add the
 * platform fee on top — but that old build's own confirmation dialog told the
 * worker "the client will be asked to pay ₦47,500", and the worker said that
 * number out loud to somebody standing next to them. Adding ₦475 to it after
 * the fact would make the app a liar in the client's kitchen. Decomposing it
 * the other way is no better: it would invent a service fee and a fee split
 * that neither party ever agreed to.
 *
 * So `pricing` stays null on those jobs, which is exactly the case both
 * clients were built to handle — they show the single total and say the
 * itemised breakdown appears once the professional submits one. An old build
 * never collected one, and the honest thing is to say so.
 *
 * WHAT THE BODY NEVER CARRIES is `platformFee` or `total`. Both are computed in
 * utils/platformFee.js from the two typed figures and nothing else. A worker
 * who can set the platform fee can set it to zero; a total that arrives
 * pre-added is a total nobody has checked against its parts, and it is the
 * figure the client is charged.
 */
exports.complete = async (req, res, next) => {
  try {
    const job = await loadOwnedJob(req);
    if (job.stage !== 'in_progress') {
      return next(new AppError('You can only complete a job that is in progress.', 409));
    }

    /* NOT WHILE A REQUEST IS OPEN (the owner's rule, paymentRequestController
       openRequest): the client answers one question about money at a time,
       and the main bill is a question about money. */
    const openReq = require('./paymentRequestController').openRequest(job);
    if (openReq) {
      return next(new AppError(
        openReq.status === 'pending_admin'
          ? 'EBUTECH is still checking your payment request. Finish the job once it is answered.'
          : `The client has not paid your request for ${openReq.label || 'this job'} yet. Finish the job once they do, or cancel the request.`,
        409, 'request_open',
      ));
    }

    const body = req.body || {};
    const legacy = body.serviceFee == null && body.amount != null;

    /* Must be POSITIVE, not merely non-negative. Zero used to pass here, and
       the app's own check (`n >= 0`) let an EMPTY amount box through as 0, so
       a worker could tap "Job done" with nothing typed and the client would be
       emailed and texted a request to pay ₦0, with a Paystack charge raised
       for nothing. A genuinely free callout is an admin decision, not the
       result of an empty field. */
    let pricing = null;
    let total;

    if (legacy) {
      // The old single figure, unchanged in meaning: it IS the total, and the
      // booking gets no breakdown. See the note above the function.
      const amount = Number(body.amount);
      if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_NAIRA) {
        return next(new AppError('Enter the agreed amount for the job (in Naira).', 400));
      }
      total = Math.round(amount);
    } else {
      const priced = priceBreakdown({
        serviceFee: body.serviceFee,
        materials: body.materials,
        materialItems: body.materialItems,
        materialsNote: body.materialsNote,
        equipment: body.equipment,
        equipmentItems: body.equipmentItems,
      });
      if (!priced.ok) return next(new AppError(priced.message, 400));
      pricing = priced.pricing;
      total = priced.pricing.total;
    }

    /* ONE COMPLETION, EVER. Two taps of Job done (or the app and the website
       at once) both passed the stage check above before either saved, and
       each went on to bill the client. The stage is claimed atomically first;
       the request that loses is told it is already done. The bill goes in the
       same write, so a job can never be left "completed" with no amount. */
    const doneAt = new Date();
    const claim = {
      stage: 'completed', status: statusForStage('completed'),
      quotedAmount: total, 'stageTimes.completedAt': doneAt,
    };
    if (pricing) claim.pricing = pricing;
    if (!job.completedAt) claim.completedAt = doneAt;
    const claimed = await ContactInquiry.updateOne(
      { _id: job._id, stage: 'in_progress', 'assignedWorker.id': req.worker._id },
      { $set: claim },
    );
    if (!(claimed && (claimed.modifiedCount || claimed.nModified))) {
      return next(new AppError('This job has already been marked complete.', 409));
    }

    job.stage = 'completed';
    job.status = statusForStage('completed');
    if (pricing) job.pricing = pricing;
    // The total, in the field everything downstream already reads: payments,
    // the admin record, the receipt, the payout engine. Adding `pricing`
    // alongside rather than replacing this is why none of them had to change.
    job.quotedAmount = total;
    job.stageTimes = job.stageTimes || {};
    job.stageTimes.completedAt = doneAt;
    if (!job.completedAt) job.completedAt = job.stageTimes.completedAt; // legacy field
    await job.save();

    /* THE JOB COUNT IS NOT INCREMENTED HERE. It moved to the moment payment is
       CONFIRMED — see paymentController, where the stage becomes `paid`.
       "Completed" is the worker's own claim that they finished; the client has
       not yet agreed to it with money. Counting here meant a worker's public
       profile advertised jobs nobody had paid for, and it is the number a
       client reads when deciding whether to let somebody into their house. */

    logger.info(`Job ${job.trackingCode}: COMPLETED by ${req.worker.workerNumber}, `
      + (pricing
        ? `service ₦${pricing.serviceFee} + materials ₦${pricing.materials} `
          + `+ equipment ₦${pricing.equipment} + platform ₦${pricing.platformFee} = ₦${total}`
        : `amount ₦${total} (no breakdown, older client)`));

    let message = 'Job marked complete.';
    /* Paystack, or with it switched off, EBUTECH's company account
       (utils/paymentMode.js). Only with neither does a job stop at
       "completed" with no payment step. */
    if ((await require('../utils/paymentMode').paymentMode()).mode !== 'none') {
      // Create the payment request to the EBUTECH account; this moves the job to
      // 'awaiting_payment' and emails the client the amount + account/link. The
      // rating request fires after payment is confirmed (webhook).
      try {
        await initiatePaymentForJob(job, req);
        message = "Job complete. We've sent the client the payment details.";
      } catch (e) {
        logger.error(`Payment initiation failed for ${job.trackingCode}: ${e.message}`);
        message = 'Job complete. Payment could not be requested automatically. An admin will follow up.';
      }
    }
    /* NO RATING-REQUEST EMAIL HERE ANY MORE, and none in paymentController
       either. It fired from both, so a client who completed and then paid was
       asked twice — and the answer is not "ask once by email": the app asks at
       the end of the job, in the ring, and the website's tracker shows the
       rating form the moment the booking is rateable. An email a day later is a
       second ask for something already asked once (E-2). The `rating_request`
       event stays in utils/clientNotify.js sending nothing, so the decision is
       visible instead of looking like an oversight. */

    res.status(200).json({ status: 'success', message, data: jobView(job) });
  } catch (err) {
    next(err);
  }
};

/* ══════════════════════════════════════════════════════════════════════════
   M-3 · THE PRIVATE OFFER, from the worker's side

   A client booked a specialty nobody holds — UI/UX Design, say — and this
   worker holds the nearest trade. They are being ASKED, not assigned, and the
   client cannot see them while this is happening (utils/candidateMatcher.js
   has the reasoning; the short version is that a face appearing on the ring and
   then vanishing is worse than a slower search).

   Accepting is NOT being given the job. It puts them on the client's ring as a
   candidate, and the client still chooses. That is said out loud in the
   response, because "accept" means assignment everywhere else in this product
   and a worker who thinks they have a job and then does not is a worker who
   stops trusting the app.
   ══════════════════════════════════════════════════════════════════════════ */

/** The offer as the worker should see it. Client contact details are NOT here:
    nothing has been assigned, so there is nobody to ring yet. */
function offerView(j) {
  const o = (j.matching && j.matching.offer) || {};
  return {
    jobId: j._id,
    // What the client asked for, and what this worker actually holds. Both,
    // because the gap between them is the reason they are being asked at all.
    asked: o.specialty || null,
    yourProfession: o.profession || null,
    service: {
      category: j.serviceCategory && j.serviceCategory.name,
      specific: j.specificService && j.specificService.name,
      // The whole job. Somebody weighing up an offer is weighing up all of it.
      all: serviceNames(j),
      count: serviceCount(j),
    },
    state: j.state,
    isRemote: !!j.isRemote,
    preferredDate: j.preferredDate,
    // Enough to judge the work without identifying the client.
    message: j.message,
    offeredAt: o.offeredAt || null,
    expiresAt: o.expiresAt || null,
    createdAt: j.createdAt,
  };
}
exports.__offerView = offerView;

/** GET /api/worker/offers — offers waiting on this worker, newest first. */
exports.getMyOffers = async (req, res, next) => {
  try {
    const now = new Date();
    const offers = await ContactInquiry.find({
      'matching.offer.workerId': req.worker._id,
      'matching.offer.status': 'pending',
      'matching.offer.expiresAt': { $gt: now },
      stage: 'requested',
      'assignedWorker.id': null,
    }).sort({ 'matching.offer.offeredAt': -1 }).limit(20);

    res.status(200).json({
      status: 'success',
      results: offers.length,
      data: offers.map(offerView),
    });
  } catch (err) {
    next(err);
  }
};

/**
 * Load an offer and assert it is live and addressed to this worker.
 * Deliberately specific about WHY it refused: "expired" and "somebody else got
 * it" are different things to be told, and a worker who opened a push ninety
 * seconds too late should be told that rather than shown a generic error.
 */
async function loadOwnOffer(req) {
  const job = await ContactInquiry.findById(req.params.id);
  if (!job) throw new AppError('That job no longer exists.', 404);

  const offer = (job.matching && job.matching.offer) || {};
  if (!offer.workerId || String(offer.workerId) !== String(req.worker._id)) {
    throw new AppError('This job was not offered to you.', 403, 'not_your_offer');
  }
  if (offer.status !== 'pending') {
    throw new AppError(
      offer.status === 'accepted'
        ? 'You have already accepted this one. The client is choosing now.'
        : 'This offer has already closed.',
      409, 'offer_closed',
    );
  }
  if (offer.expiresAt && new Date(offer.expiresAt).getTime() <= Date.now()) {
    throw new AppError(
      'This offer has expired and has gone to somebody else. Nothing you did wrong, '
      + 'they are time-limited because a client is waiting while we ask.',
      409, 'offer_expired',
    );
  }
  if (job.stage !== 'requested' || (job.assignedWorker && job.assignedWorker.id)) {
    throw new AppError('This booking already has a professional.', 409, 'offer_closed');
  }
  return job;
}

/**
 * POST /api/worker/jobs/:id/offer/accept
 * They agree to be offered to the client. Not an assignment — see the note
 * above this block.
 */
exports.acceptOffer = async (req, res, next) => {
  try {
    const job = await loadOwnOffer(req);

    /* Conditional, so a double-tap cannot accept twice and the client's own
       poll cannot expire it out from under this write. */
    const claimed = await ContactInquiry.updateOne(
      {
        _id: job._id,
        'matching.offer.workerId': req.worker._id,
        'matching.offer.status': 'pending',
      },
      { $set: { 'matching.offer.status': 'accepted' } },
    );
    if (!(claimed && (claimed.modifiedCount || claimed.nModified))) {
      return next(new AppError('This offer has already closed.', 409, 'offer_closed'));
    }

    logger.info(`Job ${job.trackingCode}: offer ACCEPTED by ${req.worker.workerNumber}. Now a candidate.`);
    res.status(200).json({
      status: 'success',
      // Says plainly what did and did not just happen.
      message: 'Thanks. You are now being shown to the client for this job. '
        + 'They choose from a shortlist, so this is not confirmed yet. '
        + 'We will notify you if they pick you.',
      data: offerView(job),
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/worker/jobs/:id/offer/decline   { reason? }
 * They pass. The next nearest worker is asked, silently, on the client's next
 * poll — the client is never told this happened.
 */
exports.declineOffer = async (req, res, next) => {
  try {
    const job = await loadOwnOffer(req);
    const reason = String((req.body && req.body.reason) || '').trim().slice(0, 300);

    await ContactInquiry.updateOne(
      {
        _id: job._id,
        'matching.offer.workerId': req.worker._id,
        'matching.offer.status': 'pending',
      },
      {
        $set: { 'matching.offer.status': 'declined', 'matching.offer.reason': reason || undefined },
        // Asked once, never again for this booking.
        $addToSet: { 'matching.offeredTo': req.worker._id },
      },
    );

    /* NOT counted as `jobsDeclined`. That signal exists for turning down work
       you were ASSIGNED, and it costs the worker ranking position. Passing on
       a job outside your own trade is the system asking a favour, and charging
       somebody for saying no to a favour is how you stop being told the truth
       about what they can do. */
    logger.info(
      `Job ${job.trackingCode}: offer DECLINED by ${req.worker.workerNumber}`
      + `${reason ? `, ${reason}` : ''}; asking the next one.`,
    );
    res.status(200).json({
      status: 'success',
      message: 'No problem. We will ask somebody else. This does not affect your standing.',
    });
  } catch (err) {
    next(err);
  }
};
