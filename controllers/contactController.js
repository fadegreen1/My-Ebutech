// controllers/contactController.js
// Handles Service Request Form submissions from the EBUTECH website

const crypto = require('crypto');
const mongoose = require('mongoose');
const ContactInquiry = require('../models/ContactInquiry');
const Worker = require('../models/Worker');
const AppError = require('../utils/AppError');
const { avatarUrl } = require('../utils/cloudinary');
const logger = require('../utils/logger');
const baseUrl = require('../utils/baseUrl');
const { trackUrl: trackUrlFor } = require('../utils/siteConfig');
const { emailEnabled } = require('../utils/email');
const { paymentMode, manualView } = require('../utils/paymentMode');
const manualPayments = require('../utils/payments/manual');
const PaymentAttempt = require('../models/PaymentAttempt');
const {
  // The admin notification and the WORKER's assignment email are not client
  // email and are sent directly. Everything a CLIENT is told goes through
  // utils/clientNotify.js (E-1).
  sendContactFormEmail,
  sendWorkerAssignmentEmail,
} = require('../utils/email');
const { notifyClientEvent, notifyClientEventInBackground } = require('../utils/clientNotify');
const { resolveSelection } = require('./serviceCatalogController');
const { isStateActive } = require('../utils/regions');
const { professionForJob } = require('../utils/professionForJob');
const {
  blockingJobFor, blockedReason, verificationGaps, unverifiedReason,
} = require('../utils/workerEligibility');
const { findCandidates } = require('../utils/candidateMatcher');
/* What was booked, in the shape each surface needs. One file, because six of
   them show it and five would otherwise be a chance to name only the first of
   three services. */
const { serviceNames, serviceSummary } = require('../utils/serviceScope');
const { readPoint } = require('../utils/geo');
const PropertyType = require('../models/PropertyType');
const { estimateFor, snapshotOf, estimateSentence } = require('../utils/estimator');
/* The tracker shows the money a worker has asked for mid-job, and what the
   client reported. Both views are defined by the controller that owns the
   rules, not re-shaped here — two spellings of the same object is how the
   client's screen and the worker's end up disagreeing. One-directional:
   neither of those files requires this one. */
const {
  __requestView: paymentRequestView,
  blockedOnMaterials,
} = require('./paymentRequestController');
const { __reportView: clientReportView } = require('./clientReportController');
const { __adjustmentView: adjustmentView } = require('./priceAdjustmentController');
const { travelView } = require('../utils/travelEstimate');
const { notifyWorker, notifyBooking } = require('../utils/push');
const { sendSms } = require('../utils/sms');
const escapeRegex = require('../utils/escapeRegex');
const { pricingView } = require('../utils/platformFee');
/* The four-hour EBUCHAT window, from the file that owns it. Required rather
   than restated: a tracker that disagreed with the messaging endpoints about
   whether a thread is open would offer a client a row the API then refuses.
   One-directional — jobMessageController does not require this file back. */
const { threadOpen, threadClosesAt } = require('./jobMessageController');

// Human-friendly tracking code, e.g. "EBU-K7M2QP". Ambiguous characters
// (0/O, 1/I/L) are omitted so it's easy to read out and type.
const TRACK_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function makeTrackingCode() {
  let s = '';
  for (let i = 0; i < 6; i++) s += TRACK_ALPHABET[crypto.randomInt(TRACK_ALPHABET.length)];
  return `EBU-${s}`;
}

/**
 * Resolve "send me the same person as last time" into a preferred worker.
 *
 * The client sends the tracking code of a previous booking, not a worker id.
 * That is deliberate and does the security work for us:
 *
 *  • No worker id is ever exposed to a client, so none can be guessed at.
 *  • Ownership is inherent — the code has to belong to a booking made with the
 *    same phone or email, so nobody can request a professional they have never
 *    worked with, and this cannot be used to probe which workers exist.
 *  • It is impossible to express "assign me worker X" for an arbitrary X, which
 *    is what would turn this into a targeting tool.
 *
 * Returns null for anything that doesn't check out — a bad code, someone
 * else's booking, an unassigned or now-inactive worker. Never throws and never
 * explains why: a booking must still go through, and the response must not
 * become an oracle. Worst case the client gets whoever is available, which is
 * exactly what happens today.
 */
/**
 * Which priced cell is this booking in?
 *
 * Takes an id where a client sent one, and otherwise matches the FREE-TEXT
 * label by name or slug. The name path is the one that matters: every shipped
 * build — the website, the web app and every phone already out there — sends
 * only the label, so without it the estimate would appear for nobody until
 * three clients were released.
 *
 * Returns null freely, and a null is never an error. Remote work has no
 * building, "Other" means the list did not fit the client's place, and an
 * unrecognised label means EBUTECH genuinely does not know which cell this is.
 * All three mean no estimate, which the client reads as "we will confirm on
 * site" — the same thing they were told before any of this existed.
 *
 * Never throws (rule 6): an estimate is an improvement to a booking, never a
 * condition of one.
 */
async function resolvePropertyType({ id, name }) {
  try {
    if (id && mongoose.Types.ObjectId.isValid(id)) {
      const byId = await PropertyType.findOne({ _id: id, isActive: true }).select('name').lean();
      if (byId) return byId;
    }
    const label = String(name || '').trim();
    if (!label) return null;
    /* Anchored and escaped — a label arrives from a request body, and a
       regex metacharacter in it must not become a pattern.

       `aliases` is in here because the four audience forms never agreed with
       each other: the general one said "Home", the residential one said
       "Home / House", and both are on real bookings. Without the alias those
       bookings land in no cell and silently get no estimate. */
    const exact = new RegExp(`^${escapeRegex(label)}$`, 'i');
    return await PropertyType.findOne({
      isActive: true,
      $or: [{ name: exact }, { slug: exact }, { aliases: exact }],
    }).select('name').lean();
  } catch (err) {
    logger.warn(`Property type lookup failed: ${err.message}`);
    return null;
  }
}

async function resolvePreferredWorker(code, { phone, email }) {
  try {
    const raw = String(code || '').trim().toUpperCase();
    if (!/^EBU-[A-Z0-9]{6}$/.test(raw)) return null;

    const prior = await ContactInquiry.findOne({ trackingCode: raw })
      .select('assignedWorker phone email trackingCode')
      .lean();
    if (!prior || !prior.assignedWorker || !prior.assignedWorker.id) return null;

    // Ownership: same phone (compared on the last 10 digits, since bookings
    // store the number as typed) or the same email.
    const last10 = (v) => String(v || '').replace(/\D/g, '').slice(-10);
    const samePhone = last10(prior.phone).length === 10 && last10(prior.phone) === last10(phone);
    const sameEmail = !!prior.email && !!email &&
      String(prior.email).trim().toLowerCase() === String(email).trim().toLowerCase();
    if (!samePhone && !sameEmail) return null;

    // Still on the roster? A worker who has left cannot be requested.
    const Worker = require('../models/Worker');
    const w = await Worker.findById(prior.assignedWorker.id).select('fullName isActive').lean();
    if (!w || w.isActive === false) return null;

    return {
      id: prior.assignedWorker.id,
      name: w.fullName || prior.assignedWorker.name,
      fromCode: prior.trackingCode,
      requestedAt: new Date(),
      honoured: null,
    };
  } catch (e) {
    logger.warn(`Preferred-worker resolution failed: ${e.message}`);
    return null;
  }
}

/**
 * POST /api/contact
 * Public – process Service Request Form submission. Default status: pending (per spec)
 * Cross-checks the chosen Category/Group/Specific Service against the live
 * catalogue so disabled/renamed/deleted items can never be submitted, then
 * snapshots the names onto the request for accurate job assignment & tracking.
 */
exports.submitContactForm = async (req, res, next) => {
  try {
    const {
      name, email, phone,
      serviceCategoryId, serviceGroupId, specificServiceId, specificServiceIds,
      state, address, propertyType, propertyTypeId, preferredDate,
      message, consent, segment,
      repeatFromCode,
    } = req.body;

    // The service is resolved FIRST, because whether the rest of this form is
    // required depends on what was booked. A remote job — web development,
    // design, consulting — has no address for anyone to attend and no property
    // to have a type, and demanding them would be asking a client to describe
    // a house nobody is going to visit.
    //
    // serviceGroupId is accepted for backward compatibility with older clients
    // but no longer used — the catalogue is Category → Service now.
    void serviceGroupId;
    let selection;
    try {
      selection = await resolveSelection({
        categoryId: serviceCategoryId,
        // Several, in the order the client ticked them. `specificServiceId` is
        // still accepted for every shipped build — see resolveSelection.
        serviceIds: specificServiceIds,
        serviceId: specificServiceId,
      });
    } catch (selectionErr) {
      return next(selectionErr);
    }
    const remote = !!selection.isRemote;

    if (!remote && (!propertyType || !String(propertyType).trim())) {
      return next(new AppError('Please select a property type.', 400));
    }
    if (!remote && (!address || String(address).trim().length < 5)) {
      return next(new AppError('Please enter the address for this job.', 400));
    }

    // The state is asked for either way — it tells us where the client is, and
    // it is on every receipt.
    if (!state || !String(state).trim()) {
      return next(new AppError('Please select your state.', 400));
    }
    // Region gate: only accept a booking in a state EBUTECH actually serves
    // (has an active worker). The form greys out unavailable states, but enforce
    // it here too so a stale client or a direct API call can't slip one in.
    // isStateActive fails open when no state has workers yet, so this can never
    // block every booking on a mis-set roster.
    //
    // Skipped for remote work: nobody is travelling, so "do we have someone in
    // Yobe" is the wrong question to refuse a website build over.
    if (!remote && !(await isStateActive(state))) {
      return next(new AppError(
        `EBUTECH isn't available in ${String(state).trim()} yet. We're expanding fast. Please check back soon.`,
        400,
      ));
    }

    const allowedSegments = ['residential', 'commercial', 'institutions', 'general'];
    const bookingSegment = allowedSegments.includes(segment) ? segment : 'general';

    /* ── WHICH PRICED CELL, AND WHAT EBUTECH SAID IT WOULD COST ─────────────
     *
     * Resolved by id where the client sent one, and otherwise BY NAME off the
     * free-text label every shipped build still sends. The name match is the
     * part that matters: without it, the estimate would only appear for
     * clients on the newest build, and the website, the web app and every
     * phone already out there would carry on showing nothing.
     *
     * A miss is not an error. Remote work has no building, "Other" means the
     * list did not fit, and an unrecognised label means we genuinely do not
     * know which cell this is. All three are `basis: 'none'` and the client
     * reads "EBUTECH will confirm on site" — which is the honest answer and
     * the one they got before any of this existed.
     */
    const propertyRef = remote
      ? null
      : await resolvePropertyType({ id: propertyTypeId, name: propertyType });
    const estimate = await estimateFor({
      services: selection.services,
      propertyTypeId: propertyRef ? propertyRef._id : null,
      propertyTypeName: propertyRef ? propertyRef.name : null,
    });

    const attachments = (req.files || []).map((f) => ({
      filename: f.originalname,
      // Cloudinary gives a permanent secure_url; local storage serves from /uploads.
      url: f.provider === 'cloudinary' ? f.url : `/uploads/service-requests/${f.filename}`,
      mimeType: f.mimetype,
      size: f.size,
      provider: f.provider || 'local',
      publicId: f.publicId, // undefined for local files
    }));

    const baseDoc = {
      clientAccount: req.client ? req.client._id : null,
      name,
      email,
      phone,
      serviceCategory: selection.serviceCategory,
      // Everything booked, and the first of them under its old name. The
      // pre-save hook keeps the two in step; see ContactInquiry.services.
      services: selection.services,
      specificService: selection.specificService,
      // Stamped once, from the catalogue as it stands right now, and never
      // recomputed. An admin flipping a category to remote next month must not
      // rewrite the rules for a job already under way — see utils/deliveryMode.js.
      isRemote: selection.isRemote,
      state,
      // Left unset rather than filled with a placeholder on a remote job:
      // "N/A" in an address field is a value that has to be special-cased in
      // every place that reads it, forever.
      address: remote ? (String(address || '').trim() || undefined) : address,
      segment: bookingSegment,
      /* The RESOLVED name wins where there is one, so the string and the ref
         can never disagree — and so the name printed in the admin email comes
         from the database rather than from the request body (that field is
         rendered unescaped; see the note on ALLOWED_PROPERTY_TYPES). */
      propertyType: (propertyRef && propertyRef.name) || String(propertyType || '').trim() || undefined,
      propertyTypeRef: propertyRef ? propertyRef._id : null,
      estimate: snapshotOf(estimate),
      preferredDate: preferredDate || undefined,
      message,
      attachments,
      consent: consent === true || consent === 'true' || consent === 'on',
      // Where the job is, when the client told us. Always optional: a website
      // booking has none, and so does anyone who declined the permission or
      // said no. Everything downstream falls back to the typed address.
      //
      // THE KEYS ARE NAMED `atAddress*` ON PURPOSE, and this is the whole
      // safeguard. A phone's current fix is NOT the job's location — a client
      // books their mother's flat from their office, and the fix is the
      // office. Storing that would put a wrong ETA in front of the client and
      // keep a record of somewhere they never meant to tell us about.
      //
      // So the app may only fill these in once the client has confirmed they
      // are AT the address they typed. An older build that sends the raw
      // `latitude`/`longitude` it always sent is ignored here — deliberately.
      // It falls back to "set off 09:12", which is true, where the alternative
      // was a confident number built on a guess.
      clientLocation: (function () {
        // A remote job has no doorstep to drive to, so a fix would be noise.
        if (remote) return null;
        const p = readPoint(req.body, 'atAddressLat', 'atAddressLng');
        return p ? { lat: p.lat, lng: p.lng, source: 'app', capturedAt: new Date() } : null;
      })(),
      status: 'pending', // Always starts as Pending per workflow spec
      ipAddress: req.ip,
    };

    // "Send me the same person as last time" — resolved from a booking the
    // client can prove is theirs, never from a worker id they supply.
    const preferred = await resolvePreferredWorker(repeatFromCode, { phone, email });
    if (preferred) baseDoc.preferredWorker = preferred;

    // Create with a unique tracking code, retrying on the (very rare) collision.
    let inquiry;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        inquiry = await ContactInquiry.create({ ...baseDoc, trackingCode: makeTrackingCode() });
        break;
      } catch (e) {
        if (e && e.code === 11000 && e.keyPattern && e.keyPattern.trackingCode && attempt < 4) continue;
        throw e;
      }
    }

    /* One line for a subject and a log, from the one helper six surfaces use —
       "Changing switches +2 more" rather than silently naming only the first of
       three. See utils/serviceScope.js. */
    const bookedNames = selection.services.map((x) => x.name);
    const serviceLabel = `${selection.serviceCategory.name} › ${serviceSummary({ services: selection.services })}`;
    const portalUrl = `${baseUrl(req)}/admin/dashboard`;
    const trackUrl = trackUrlFor(inquiry.trackingCode, req);

    /* The ADMIN notification is not a client email and does not go through the
       gate: it is internal, it is not gated on a client's preferences, and it
       does not count against their booking's ceiling. */
    if (emailEnabled()) {
      sendContactFormEmail({
        name, email, phone, serviceLabel, message, state, address, propertyType, preferredDate,
        segment: bookingSegment,
        serviceCategoryName: selection.serviceCategory.name,
        specificServiceName: selection.specificService.name,
        // All of them, numbered in the email. An admin quoting a three-service
        // job cannot quote it from the first line alone.
        serviceNames: bookedNames,
        submittedAt: inquiry.createdAt,
        trackingCode: inquiry.trackingCode,
        // An online job: no address or building rows, and the date is a deadline.
        remote: !!inquiry.isRemote,
        /* The figure the client was shown. The dispatcher reading this email
           needs it: it is the number the worker will be held to on the
           doorstep, and quoting the job without it is quoting blind. */
        estimate: inquiry.estimate && inquiry.estimate.typical
          ? {
            typical: inquiry.estimate.typical,
            min: inquiry.estimate.min,
            max: inquiry.estimate.max,
            basis: inquiry.estimate.basis,
            excludesMaterials: inquiry.estimate.excludesMaterials,
          }
          : null,
        portalUrl,
      })
        .then(() => ContactInquiry.findByIdAndUpdate(inquiry._id, { emailNotificationSent: true }))
        .catch((err) => logger.error(`Admin email failed: ${err.message}`));
    }

    /* THE CLIENT'S COPY, through the gate (E-1). `once`, and it is the one
       email a signed-out client cannot do without: it carries the tracking
       code, which is their only way back to this booking. */
    notifyClientEvent('booking_received', {
      booking: inquiry,
      mail: {
        name, email, serviceLabel,
        serviceCategoryName: selection.serviceCategory.name,
        specificServiceName: selection.specificService.name,
        // Their own order read back to them — how a mis-tap gets caught before
        // somebody is standing in their hallway.
        serviceNames: bookedNames,
        trackingCode: inquiry.trackingCode,
        trackUrl,
        // "One visit" is a promise only an on-site job can make.
        remote: !!inquiry.isRemote,
      },
    }).then((r) => {
      if (r.emailed) return ContactInquiry.findByIdAndUpdate(inquiry._id, { autoReplySent: true });
      return null;
    }).catch(() => {});

    logger.info(`New service request #${inquiry._id} (${inquiry.trackingCode}) from ${name} (${email}) – ${serviceLabel} [status: pending]`);

    res.status(201).json({
      status: 'success',
      message: "Thank you! We'll be in touch shortly.",
      data: {
        id: inquiry._id,
        name: inquiry.name,
        trackingCode: inquiry.trackingCode,
        trackUrl: trackUrlFor(inquiry.trackingCode, req),
        serviceCategory: inquiry.serviceCategory,
        serviceGroup: inquiry.serviceGroup,
        specificService: inquiry.specificService,
        status: inquiry.status,
        createdAt: inquiry.createdAt,
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/contact/track/:code
 * Public — look up a booking by its tracking code and return a SAFE subset
 * (status, service, dates, and the assigned worker's contact once matched).
 * The code is random and unguessable, so possession authorises the lookup;
 * no personal data of the client is echoed back.
 */
exports.trackInquiry = async (req, res, next) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!/^EBU-[A-Z0-9]{6}$/.test(code)) {
      return next(new AppError('Please enter a valid booking code, e.g. EBU-K7M2QP.', 400));
    }

    const inquiry = await ContactInquiry.findOne({ trackingCode: code });
    if (!inquiry) {
      return next(new AppError('No booking found with that code. Please check it and try again.', 404));
    }

    res.status(200).json({ status: 'success', data: await trackView(inquiry) });
  } catch (err) {
    next(err);
  }
};

/**
 * Everything the tracker shows about a booking, as one object.
 *
 * EXTRACTED SO THERE IS ONE OF IT. `POST /track/:code/choose` answers with the
 * same shape, so the app paints the assigned ring without a second call — and
 * two hand-written copies of a payload this careful is how one of them ends up
 * carrying a field the other deliberately leaves out.
 */
async function trackView(inquiry) {
  {
    /* THE SHORTLIST, while nobody is assigned.
       Only computed on an unassigned booking, so the tracker costs exactly what
       it always did the moment somebody is on the job — which is most of a
       booking's life and all of its polling. */
    const { searching, candidates } = await findCandidates(inquiry);
    /* HOW THIS CLIENT PAYS RIGHT NOW (utils/paymentMode.js): Paystack, or,
       while the main admin has it switched off, EBUTECH's company account. */
    const pay = await paymentMode();
    /* With Paystack off: the name a transfer for this booking must come from
       (utils/payments/manual.js), and the payment the client started from
       their account, if any, so the booking can say Pending, Processing or
       Paid. Its reference only opens for the client who owns it. */
    const manualPayer = pay.mode === 'manual' ? await manualPayments.payerNameFor({ job: inquiry }) : null;
    const manualAttempt = await PaymentAttempt.findOne({
      source: 'manual', purpose: 'job', target: inquiry.trackingCode, status: { $ne: 'rejected' },
    }).sort({ createdAt: -1 }).select('reference status manual.sentAt createdAt').lean().catch(() => null);
    /* The same for each payment request: the latest bank transfer the client
       started for it (its target is the request's own reference). */
    const reqRefs = (inquiry.paymentRequests || []).map((r) => r.charge && r.charge.reference).filter(Boolean);
    const reqAttempts = {};
    if (reqRefs.length) {
      const found = await PaymentAttempt.find({
        source: 'manual', purpose: 'request', target: { $in: reqRefs }, status: { $ne: 'rejected' },
      }).sort({ createdAt: 1 }).select('reference target status manual.sentAt').lean().catch(() => []);
      (found || []).forEach((a) => { reqAttempts[a.target] = a; });
    }

    let worker = null;
    if (inquiry.assignedWorker && inquiry.assignedWorker.id) {
      worker = {
        name: inquiry.assignedWorker.name,
        profession: inquiry.assignedWorker.profession,
        phone: inquiry.assignedWorker.phone,
        // The client's half of the on-site anti-impostor check: the code the
        // real worker will state/show on arrival must match this.
        verificationCode: inquiry.assignedWorker.verificationCode || null,
        // Live reputation, looked up from the worker (not frozen at assignment).
        rating: null,
        // A face beats initials in a circle: the client can see who is coming.
        photoUrl: null,
      };
      // Pull the current rating/photo so the tracker can show ★4.9 and a face.
      // Best-effort: a missing worker just renders without them rather than failing.
      try {
        const w = await Worker.findById(inquiry.assignedWorker.id)
          .select('rating photoUrl jobsCompleted').lean();
        if (w) {
          if (w.rating && w.rating.count > 0) {
            worker.rating = { avg: w.rating.avg, count: w.rating.count };
          }
          // How many jobs they have actually finished — the number behind the
          // stars, and the one a client asked to see before letting somebody
          // into their house. Incremented in workerJobController.complete().
          worker.jobsCompleted = w.jobsCompleted || 0;
          // Delivered at the size the tracker paints it, not the stored
          // original. See utils/cloudinary.js → avatarUrl.
          worker.photoUrl = avatarUrl(w.photoUrl, 160);
        }
      } catch (_) { /* non-fatal: tracker still renders without a rating */ }
    }

    return {
      code: inquiry.trackingCode,
      status: inquiry.status,
      stage: inquiry.stage || 'requested',
      // Which tracker to draw. A remote job has no travel steps, so a client
      // must never be shown "on the way" for one — and the app must not have
      // to guess from the category name.
      isRemote: !!inquiry.isRemote,
      serviceCategory: inquiry.serviceCategory && inquiry.serviceCategory.name,
      service: inquiry.specificService && inquiry.specificService.name,
      /* Everything booked. `service` stays the first of them so every shipped
         tracker keeps rendering; `services` is the whole order, which is what a
         client checking a three-service booking came to see. One entry on an
         ordinary booking, so a client can render it unconditionally. */
      services: serviceNames(inquiry),
      state: inquiry.state,
      createdAt: inquiry.createdAt,
      updatedAt: inquiry.updatedAt,
      appointmentDate: inquiry.appointmentDate || null,
      // How far off the worker is, once they have set off.
      //
      // travelView() carries NO COORDINATES — not the worker's and not the
      // client's. This endpoint is opened by anyone holding a booking code,
      // which includes the assigned worker, so a coordinate here would be a
      // way to watch where somebody is. Only the derived distance, the ETA
      // and a ready-made line ever leave.
      travel: travelView(inquiry.travel),
      assignedWorker: worker,

      /* HAS THE CLIENT BEEN GIVEN A START CODE YET.
         A boolean, never the code — the code itself is gated behind
         proof of the booking's email or phone (rule 4), and this endpoint is
         openable by anyone holding the tracking code, the assigned worker
         included. The worker's own job payload already carries this same
         flag, so it is not a secret; it is what lets the account decide
         whether to offer a remote client the "Ready to start" panel. It was
         missing, so that panel never rendered on a real remote booking —
         only against a stub that was more generous than the server. */
      startCodeSent: !!(inquiry.arrival && inquiry.arrival.sentAt),

      /* CAN THIS BOOKING STILL BE TALKED ABOUT.
         EBUCHAT closes four hours after completion (jobMessageController).
         Without this the account went on offering "Message your
         professional" on a thread the API would refuse to accept a message
         into — a row that leads to a dead end is worse than no row.
         `closesAt` is here so the account can warn before it goes rather
         than only after. */
      chat: {
        canSend: !!(inquiry.assignedWorker && inquiry.assignedWorker.id) && threadOpen(inquiry),
        closesAt: threadClosesAt(inquiry),
      },
      // Payment (safe subset) so the tracker can show the pay screen.
      /* WHAT THE MONEY IS MADE OF. `null` on a booking completed before the
         breakdown existed, and on one not completed at all — both clients
         check for the object and fall back to the single amount, so a
         half-populated object would render three empty money rows. */
      pricing: pricingView(inquiry),

      /* ── WHAT EBUTECH SAID IT WOULD COST ──────────────────────────────
       *
       * Here from the moment the booking exists, which means it is on screen
       * when the shortlist appears and still there while somebody is on the
       * way — the Bolt shape: you know the fare before you accept the driver.
       *
       * The booking's SNAPSHOT, not today's grid. A client who booked against
       * ₦80,000–₦150,000 is owed that conversation, not whatever the catalogue
       * says next month.
       *
       * `sentence` is composed here so no surface has to remember to say what
       * an estimate is not — a range a client reads as a quote is a grievance
       * on somebody's doorstep. `null` on a booking with no priced cell, and
       * every reader must handle that: it means "we will confirm on site",
       * which is what clients were told before any of this existed.
       */
      estimate: inquiry.estimate && inquiry.estimate.typical ? {
        basis: inquiry.estimate.basis,
        min: inquiry.estimate.min,
        max: inquiry.estimate.max,
        typical: inquiry.estimate.typical,
        excludesMaterials: !!inquiry.estimate.excludesMaterials,
        propertyType: inquiry.propertyType || null,
        quotedAt: inquiry.estimate.quotedAt || null,
        sentence: estimateSentence({
          ...inquiry.estimate.toObject ? inquiry.estimate.toObject() : inquiry.estimate,
          propertyTypeName: inquiry.propertyType || null,
        }, { remote: !!inquiry.isRemote }),
      } : null,

      /* ── MONEY THE WORKER HAS ASKED FOR, MID-JOB ──────────────────────
       *
       * Materials, workmanship, extra work agreed on site, or a balance that
       * was not collected. The client pays EBUTECH — the checkout link is
       * here, on the CLIENT's payload only, because the worker's copy
       * deliberately does not carry it (rule 3: the money is not theirs to
       * collect).
       *
       * `pending_admin` rows are included on purpose. A worker who has told
       * the client "I have sent it" and a client who sees nothing is the worst
       * version of this, so the tracker shows that EBUTECH is checking it
       * rather than nothing at all.
       */
      paymentRequests: (inquiry.paymentRequests || [])
        .filter((r) => r.status !== 'cancelled')
        .map((r) => {
          const v = paymentRequestView(r, { forClient: true, remote: !!inquiry.isRemote });
          /* With Paystack off a request is paid to the company account,
             quoting its own reference; its old checkout is not shown. */
          if (pay.mode !== 'paystack') v.checkoutUrl = null;
          v.manual = pay.mode === 'manual' && r.status === 'awaiting_payment'
            ? manualView(pay.account, (r.charge && r.charge.reference) || inquiry.trackingCode, manualPayer) : null;
          /* 'paystack' | 'manual' | 'none': how this one is paid right now. */
          v.method = pay.mode;
          const ma = r.charge && reqAttempts[r.charge.reference];
          v.manualPayment = ma
            ? { reference: ma.reference, status: ma.status, sentAt: (ma.manual && ma.manual.sentAt) || null }
            : null;
          return v;
        }),

      /* Why nothing is happening on site, said once, in one place, so the
         worker's screen and the client's cannot disagree about it. */
      awaitingMaterials: blockedOnMaterials(inquiry),

      /* ── THE WORKER'S CAPPED ADJUSTMENT ───────────────────────────────
       *
       * The one notification in this product that BLOCKS the job until the
       * client answers: nobody travels on an adjusted price the client has
       * not agreed to. So the tracker has to carry it, and carry the REASON —
       * that sentence is the whole of what is being decided on, and a screen
       * showing only a figure would be asking somebody to agree to nothing.
       *
       * `null` when nothing was ever asked, which is almost every booking.
       */
      priceAdjustment: adjustmentView(inquiry.priceAdjustment),

      /* What the client reported, and what EBUTECH answered. A case that
         closes silently is a client who concludes nothing happened. */
      reports: (inquiry.clientReports || []).map(clientReportView),

      payment: inquiry.payment && inquiry.payment.status && inquiry.payment.status !== 'none' ? {
        status: inquiry.payment.status,
        amount: inquiry.payment.amount,
        /* 'paystack' | 'manual' | 'none'. With Paystack off, the checkout and
           the booking's Paystack account made earlier are not shown: the
           company account and the booking code to quote are. */
        method: pay.mode,
        checkoutUrl: pay.mode === 'paystack' ? (inquiry.payment.checkoutUrl || null) : null,
        virtualAccount: pay.mode === 'paystack' ? (inquiry.payment.virtualAccount || null) : null,
        manual: pay.mode === 'manual' && inquiry.payment.status !== 'paid'
          ? manualView(pay.account, inquiry.trackingCode, manualPayer) : null,
        /* { reference, status, sentAt } of the latest bank transfer to the
           company account for this booking, whatever the mode now. */
        manualPayment: manualAttempt
          ? { reference: manualAttempt.reference, status: manualAttempt.status, sentAt: (manualAttempt.manual && manualAttempt.manual.sentAt) || null }
          : null,
      } : null,
      // Rating: whether this job can be / has been rated (client-facing form).
      // Only offer the rating once the job is paid (or closed), so the pay
      // step comes first.
      rateable: ['paid', 'closed'].includes(inquiry.stage) ||
        (['completed', 'awaiting_payment'].includes(inquiry.stage) && (!inquiry.payment || inquiry.payment.status === 'none')),
      rated: !!(inquiry.review && inquiry.review.ratedAt),
      reviewStars: inquiry.review && inquiry.review.ratedAt ? inquiry.review.stars : null,

      /* ── THE RING'S SHORTLIST ────────────────────────────────────────
       *
       * Both fields are ALWAYS present, even once somebody is assigned
       * (`false` and `[]` then), so the app has one thing to read rather than
       * a field that appears and disappears under it.
       *
       *   searching: true, candidates: []   still looking — normal, not an error
       *   searching: true, candidates: [..] pick one
       *   searching: false, no candidates, no assignedWorker
       *                                     the search genuinely found nobody
       *
       * At most two. No phone, no address, no email on any of them: they have
       * not been assigned to anything, and this is a shortlist rather than a
       * contact card. See utils/candidateMatcher.js.
       */
      searching,
      candidates,
    };
  }
}

/* Exposed so scripts/check-radial-matcher.js can assert what a client actually
   receives — the same reason workerJobController exports __jobView. The leak
   this guards is not hypothetical: a candidate is a real person's record, and
   one `...w` would put their phone number on a payload anyone holding a booking
   code can open. */
exports.__trackView = trackView;

/**
 * POST /api/contact/track/:code/rate
 * Public — the client rates the worker after the job. One review per job.
 * Red flags update the worker's fraud/quality signals; the star rating updates
 * their running average (which drives smart ranking at assignment time).
 */
exports.submitRating = async (req, res, next) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!/^EBU-[A-Z0-9]{6}$/.test(code)) {
      return next(new AppError('Invalid booking code.', 400));
    }

    const inquiry = await ContactInquiry.findOne({ trackingCode: code });
    if (!inquiry) return next(new AppError('No booking found with that code.', 404));

    // Rating is available once paid/closed, or once completed when no payment
    // gateway is in play (so the pay step always comes first when it applies).
    const paymentPending = inquiry.payment && ['pending'].includes(inquiry.payment.status);
    const rateable = ['paid', 'closed'].includes(inquiry.stage) ||
      (['completed', 'awaiting_payment'].includes(inquiry.stage) && !paymentPending);
    if (!rateable) return next(new AppError('Please complete payment before rating the job.', 409));
    if (inquiry.review && inquiry.review.ratedAt) {
      return next(new AppError('You have already rated this job. Thank you!', 409));
    }

    const b = req.body || {};
    const stars = Number(b.stars);
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
      return next(new AppError('Please give a star rating from 1 to 5.', 400));
    }
    const asBool = (v) => v === true || v === 'true' || v === 'on' || v === 1 || v === '1';
    const review = {
      stars,
      completedJob: b.completedJob !== undefined ? asBool(b.completedJob) : undefined,
      satisfied: b.satisfied !== undefined ? asBool(b.satisfied) : undefined,
      paymentDiversion: asBool(b.paymentDiversion),
      impolite: asBool(b.impolite),
      comment: b.comment ? String(b.comment).trim().slice(0, 1000) : undefined,
      ratedAt: new Date(),
    };

    inquiry.review = review;
    // Rating closes out the job lifecycle.
    if (inquiry.stage !== 'cancelled') {
      inquiry.stage = 'closed';
      inquiry.stageTimes = inquiry.stageTimes || {};
      inquiry.stageTimes.closedAt = new Date();
    }
    await inquiry.save();

    // Update the worker's running average + flags (feeds smart ranking).
    const workerId = inquiry.assignedWorker && inquiry.assignedWorker.id;
    if (workerId) {
      const worker = await Worker.findById(workerId);
      if (worker) {
        const prevCount = (worker.rating && worker.rating.count) || 0;
        const prevAvg = (worker.rating && worker.rating.avg) || 0;
        const newCount = prevCount + 1;
        const newAvg = (prevAvg * prevCount + stars) / newCount;
        worker.rating = { avg: Math.round(newAvg * 100) / 100, count: newCount };
        worker.flags = worker.flags || { paymentDiversion: 0, impolite: 0 };
        if (review.paymentDiversion) worker.flags.paymentDiversion += 1;
        if (review.impolite) worker.flags.impolite += 1;
        await worker.save({ validateBeforeSave: false });
        if (review.paymentDiversion) {
          logger.warn(`FRAUD FLAG: worker ${worker.workerNumber} (${worker.fullName}) flagged for payment diversion on job ${inquiry.trackingCode}`);
        }
      }
    }

    logger.info(`Job ${inquiry.trackingCode} rated ${stars}★${review.paymentDiversion ? ' [payment-diversion flag]' : ''}`);
    res.status(200).json({ status: 'success', message: 'Thank you for your feedback!' });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/contact/track/:code/arrival-code   { email }   →  { code }
 * Public — hands the client their own 6-digit arrival code so they don't have
 * to go digging through SMS/email at the worst possible moment (the worker is
 * standing at the door).
 *
 * ⚠️  SECURITY — why this is a separate endpoint and NOT a field on the tracker.
 * `workerJobController.jobView()` returns `trackingCode` to the assigned worker,
 * so every worker already knows their job's tracking code. If the arrival code
 * were exposed on GET /track/:code, a worker could fetch it themselves and
 * validate their own arrival with no client present — defeating the entire
 * point of arrival validation and enabling exactly the fraud it exists to stop.
 * So this route additionally requires the booking's own email/phone: something
 * the worker is not given. Do not move this onto the tracker.
 */
exports.getArrivalCode = async (req, res, next) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!/^EBU-[A-Z0-9]{6}$/.test(code)) {
      return next(new AppError('Please enter a valid booking code.', 400));
    }

    const inquiry = await ContactInquiry.findOne({ trackingCode: code }).select('+arrival.code');
    if (!inquiry) return next(new AppError('No booking found with that code.', 404));

    /* WHO MAY HAVE THE CODE (NEW-64).
       · The booking's own account, signed in: owning the booking is proved by
         the session (utils/bookingScope.js), nothing more to type.
       · Anybody else: the booking's EMAIL. Never the phone: the assigned
         worker is shown the client's phone on their job screen, so a phone
         accepted here handed the worker the code and let them validate their
         own arrival with nobody at the door, the exact fraud this exists to
         stop. (`choose` drew this line already; this endpoint had not.) */
    const owner = !!(req.client && require('../utils/bookingScope').ownsBooking(inquiry, req.client));
    const supplied = String((req.body && req.body.email) || '').trim().toLowerCase();
    if (!owner && !supplied) {
      return next(new AppError('Please confirm the email address on the booking.', 400));
    }
    const ownEmail = String(inquiry.email || '').trim().toLowerCase();
    const matches = owner || (!!ownEmail && supplied === ownEmail);

    // Count the attempt whether or not it matched, so this can't be ground down.
    inquiry.arrival = inquiry.arrival || {};
    inquiry.arrival.clientLookups = (inquiry.arrival.clientLookups || 0) + 1;
    await inquiry.save();

    if (inquiry.arrival.clientLookups > 12) {
      return next(new AppError('Too many attempts. Please contact EBUTECH support.', 429));
    }
    if (!matches) {
      logger.warn(`Arrival-code lookup rejected for ${code} (contact mismatch)`);
      return next(new AppError('That does not match the details on this booking.', 403));
    }

    // On site the code is available once the worker marks arrival. Remotely
    // there is no arrival, so it is available once they accept — which is when
    // it is issued. The identity check above is unchanged and is what keeps
    // this out of a worker's reach; see the security note on this endpoint.
    const codeAvailable = inquiry.isRemote
      ? (!!(inquiry.arrival && inquiry.arrival.sentAt))
      : inquiry.stage === 'arrived';
    if (!codeAvailable) {
      return next(new AppError(
        inquiry.isRemote
          ? 'Your start code becomes available once your professional accepts the job.'
          : 'Your arrival code becomes available once the professional marks that they have arrived.',
        409,
      ));
    }
    if (inquiry.arrival.validatedAt || !inquiry.arrival.code) {
      return next(new AppError('This arrival code has already been used.', 409));
    }

    res.status(200).json({ status: 'success', data: { code: inquiry.arrival.code } });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/contact/track/:code/choose   { workerId, email }
 * Public — the client picks one of the professionals the ring offered them.
 *
 * ⚠️  THE EMAIL IS REQUIRED AND IS NOT OPTIONAL CONVENIENCE.
 * Standing rule 4: the assigned worker is given the booking's `trackingCode`,
 * so anything gated on the code alone is available to a worker. Deciding WHO
 * COMES TO A CLIENT'S HOUSE is not a decision a code-only caller gets to make —
 * a worker holding the code could otherwise hand the job to themselves, or to
 * whoever they liked. Same proof `cancel` and the arrival code already take.
 *
 * Unlike those two, this one takes the EMAIL SPECIFICALLY rather than "email or
 * phone". A booking's phone number is printed on the worker's own job screen,
 * because they need it to ring the client; the email is not. Accepting the
 * phone here would hand the proof to the one party this check exists to keep
 * out. It costs a client nothing — the app already knows the address it booked
 * with.
 *
 * On success the response body is the same shape `track` returns, so the app
 * paints the assigned ring without a second call.
 */
exports.chooseCandidate = async (req, res, next) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!/^EBU-[A-Z0-9]{6}$/.test(code)) {
      return next(new AppError('Please enter a valid booking code.', 400));
    }

    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    if (!email) {
      return next(new AppError(
        'Please confirm the email address on this booking to choose a professional.', 400,
      ));
    }
    const workerId = String((req.body && req.body.workerId) || '').trim();
    if (!workerId) return next(new AppError('Please choose a professional.', 400));

    const inquiry = await ContactInquiry.findOne({ trackingCode: code });
    if (!inquiry) return next(new AppError('No booking found with that code.', 404));

    if (email !== String(inquiry.email || '').trim().toLowerCase()) {
      logger.warn(`Choose rejected for ${code} (email mismatch)`);
      return next(new AppError(
        'That does not match the email address on this booking.', 403, 'not_your_booking',
      ));
    }

    /* REFUSAL 1 — the booking is no longer in a state that can be chosen for.
       Somebody else already picked, an admin assigned by hand while the client
       was deciding, or the booking was cancelled. */
    if (inquiry.stage !== 'requested' || (inquiry.assignedWorker && inquiry.assignedWorker.id)) {
      return next(new AppError(
        inquiry.stage === 'cancelled'
          ? 'This booking has been cancelled.'
          : 'This booking already has a professional assigned.',
        409, 'booking_not_choosable',
      ));
    }

    /* Re-run the search rather than trusting the id that came back. The list
       the client is looking at was built up to five seconds ago, and in that
       time the person they picked may have taken another job. */
    const { candidates } = await findCandidates(inquiry, { limit: 50 });
    const picked = candidates.find((c) => String(c.id) === workerId);

    if (!picked) {
      /* REFUSALS 2 and 3, and they are different sentences in the app.
         "Taken" is somebody who was free and now holds a job they have not
         started; "no longer eligible" is everything else — went off duty, was
         deactivated, declined this booking. Distinguishing them is the
         difference between "try again in a moment" and "pick someone else". */
      const blocking = await blockingJobFor(workerId).catch(() => null);
      if (blocking) {
        return next(new AppError(
          'That professional has just taken another job. Please choose someone else.',
          409, 'worker_taken',
        ));
      }
      return next(new AppError(
        'That professional is no longer available for this booking. Please choose someone else.',
        409, 'worker_ineligible',
      ));
    }

    const worker = await Worker.findById(workerId);
    if (!worker) {
      return next(new AppError(
        'That professional is no longer available for this booking. Please choose someone else.',
        409, 'worker_ineligible',
      ));
    }

    const assignedAt = new Date();
    const shownProfession = await professionForJob(worker, inquiry.serviceCategory);

    /* THE WRITE IS CONDITIONAL, and that is the whole race protection.
       Two people can hold the same booking code — a client on their phone and
       the same client on the website — and two `save()`s would both succeed
       with the last one winning silently. The filter re-states the two things
       checked above, so a booking assigned between the check and the write
       fails the update instead of overwriting it. */
    const updated = await ContactInquiry.findOneAndUpdate(
      {
        _id: inquiry._id,
        stage: 'requested',
        $or: [{ 'assignedWorker.id': null }, { 'assignedWorker.id': { $exists: false } }],
      },
      {
        $set: {
          assignedWorker: {
            id: worker._id,
            name: worker.fullName,
            phone: worker.phone,
            email: worker.email,
            profession: shownProfession || worker.profession,
            verificationCode: worker.verificationCode,
          },
          assignedAt,
          stage: 'assigned',
          status: 'in-progress',
          'stageTimes.assignedAt': assignedAt,
          ...(inquiry.preferredWorker && inquiry.preferredWorker.id
            ? { 'preferredWorker.honoured': String(inquiry.preferredWorker.id) === String(worker._id) }
            : {}),
        },
      },
      { new: true },
    );

    if (!updated) {
      return next(new AppError(
        'This booking already has a professional assigned.', 409, 'booking_not_choosable',
      ));
    }

    logger.info(
      `Job ${updated.trackingCode}: CLIENT CHOSE ${worker.fullName} (${worker.verificationCode}) `
      + `off the ring [matched on ${picked.matchedOn}]`,
    );

    announceAssignment(updated, worker, assignedAt);

    res.status(200).json({ status: 'success', data: await trackView(updated) });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/contact/track/:code/cancel   { email, reason? }
 * Public — lets a client call off a booking before work has started.
 *
 * Requires the booking's email/phone for the same reason as the arrival code:
 * the assigned worker knows the tracking code, and a worker must not be able to
 * cancel their own job.
 */
exports.cancelBooking = async (req, res, next) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!/^EBU-[A-Z0-9]{6}$/.test(code)) {
      return next(new AppError('Please enter a valid booking code.', 400));
    }

    const inquiry = await ContactInquiry.findOne({ trackingCode: code });
    if (!inquiry) return next(new AppError('No booking found with that code.', 404));

    // The same proof as the arrival code, for the same reason: the booking's
    // signed-in account, or its email; never the phone the worker can see.
    const owner = !!(req.client && require('../utils/bookingScope').ownsBooking(inquiry, req.client));
    const supplied = String((req.body && req.body.email) || '').trim().toLowerCase();
    const ownEmail = String(inquiry.email || '').trim().toLowerCase();
    const matches = owner || (!!supplied && !!ownEmail && supplied === ownEmail);
    if (!matches) {
      return next(new AppError('Please confirm the email address on the booking.', 403));
    }

    if (inquiry.stage === 'cancelled') {
      return next(new AppError('This booking is already cancelled.', 409));
    }
    // Once the worker has started, cancelling is a support conversation.
    if (!['requested', 'assigned', 'en_route', 'arrived'].includes(inquiry.stage)) {
      return next(new AppError('Work has already started on this booking. Please contact EBUTECH support.', 409));
    }

    const reason = String((req.body && req.body.reason) || '').trim().slice(0, 300);
    const worker = inquiry.assignedWorker && inquiry.assignedWorker.id ? { ...inquiry.assignedWorker } : null;

    inquiry.stage = 'cancelled';
    inquiry.status = 'cancelled';
    inquiry.cancellation = { by: 'client', reason: reason || undefined, at: new Date() };
    await inquiry.save();
    // Clear the booking's registered devices — nothing further to notify about.
    // Done as its own update because `pushTokens` is select:false and wasn't
    // loaded on this document.
    await ContactInquiry.updateOne({ _id: inquiry._id }, { $set: { pushTokens: [] } }).catch(() => {});

    // Tell the worker their job is off — they may already be travelling.
    if (worker && worker.id) {
      notifyWorker(worker.id, {
        title: 'Job cancelled',
        body: 'A job assigned to you has been cancelled by the client.',
        data: { type: 'job_cancelled', jobId: String(inquiry._id) },
      }).catch(() => {});
      sendSms(worker.phone, `EBUTECH: Job ${inquiry.trackingCode} has been cancelled by the client. Please do not travel to the address.`)
        .catch(() => {});
    }

    logger.info(`Job ${inquiry.trackingCode} CANCELLED by client${reason ? `, ${reason}` : ''}`);
    res.status(200).json({ status: 'success', message: 'Your booking has been cancelled.' });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/contact/track/:code/add-service   { serviceId, email }
 *
 * "I forgot one." Adds a service to a booking NOBODY IS ASSIGNED TO YET.
 *
 * TWO RULES, AND BOTH ARE THE POINT.
 *
 * It is EMAIL-CHECKED, like `choose` and for the same reason: the assigned
 * worker holds the tracking code (rule 4), so a code-only caller could
 * otherwise grow the job they are about to be sent to.
 *
 * And it is refused ONCE SOMEBODY IS ASSIGNED. The scope a worker accepted is
 * the scope they accepted — growing it underneath them is how a person arrives
 * expecting one job and is asked for another, which is exactly the surprise
 * the offer flow exists to remove. After assignment the route is a
 * conversation with the client and, if it comes to money, a payment request.
 *
 * Goes through `resolveSelection` rather than appending by hand, so the
 * per-category cap, the belongs-to-this-category rule and the no-half-remote
 * rule are enforced in one place instead of drifting into a second copy. The
 * cap is checked against the WHOLE booking, or a client could add past it one
 * service at a time.
 */
exports.addService = async (req, res, next) => {
  try {
    const code = String((req.params && req.params.code) || '').trim().toUpperCase();
    const inquiry = await ContactInquiry.findOne({ trackingCode: code });
    if (!inquiry) return next(new AppError('No booking found with that reference.', 404));

    /* THE BOOKING'S EMAIL, never the phone — the worker's job screen shows the
       client's phone number. Same rule as chooseCandidate. */
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    if (!email || email !== String(inquiry.email || '').trim().toLowerCase()) {
      return next(new AppError(
        'Please confirm the email address this booking was made with.',
        403, 'not_your_booking',
      ));
    }

    if (inquiry.assignedWorker && inquiry.assignedWorker.id) {
      return next(new AppError(
        'Somebody is already assigned to this booking, so we cannot add to it. The scope they '
        + 'accepted is what they are coming for. Message them about anything else you need and '
        + 'they will sort it out with you on site.',
        409, 'already_assigned',
      ));
    }

    const serviceId = String((req.body && req.body.serviceId) || '').trim();
    if (!mongoose.Types.ObjectId.isValid(serviceId)) {
      return next(new AppError('Please choose which service to add.', 400));
    }

    const existing = (inquiry.services || []).map((s) => String(s.id));
    if (existing.includes(serviceId)) {
      return next(new AppError('That service is already on this booking.', 409, 'already_booked'));
    }

    let selection;
    try {
      selection = await resolveSelection({
        categoryId: inquiry.serviceCategory && (inquiry.serviceCategory.id || inquiry.serviceCategory._id),
        serviceIds: existing.concat([serviceId]),
      });
    } catch (selectionErr) {
      return next(selectionErr);
    }

    inquiry.services = selection.services;
    await inquiry.save();

    logger.info(`Job ${inquiry.trackingCode}: client added a service (${serviceNames(inquiry).length} now)`);

    res.status(200).json({
      status: 'success',
      message: 'Added. One professional will handle all of it in a single visit.',
      data: {
        services: serviceNames(inquiry),
        summary: serviceSummary(inquiry),
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/contact/my-bookings   { email }   →  202 (always)
 * Public — clients have no accounts, so a reinstalled app loses the device-local
 * list of tracking codes. This emails the list to the address on the bookings.
 *
 * ⚠️  Deliberately returns the same 202 whether or not the address has bookings,
 * and never returns booking data in the response body. Returning results here
 * would let anyone enumerate customers by guessing email addresses.
 */
exports.myBookings = async (req, res, next) => {
  try {
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    const generic = {
      status: 'success',
      message: 'If we have bookings for that email address, we have sent them to it.',
    };
    // Same response shape regardless — no probing.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return res.status(202).json(generic);

    const bookings = await ContactInquiry.find({ email })
      .sort({ createdAt: -1 })
      .limit(20)
      .select('trackingCode stage status serviceCategory specificService state createdAt');

    if (bookings.length) {
      /* EXEMPT in the policy table, and this is the clearest case for it: it is
         the way back in after a reinstall, and the client asked for it in this
         same request. Gating somebody's account recovery on a notification
         preference would be a trap. No `booking` is passed — this is about
         twenty of them, so it belongs to no single one's ceiling. */
      notifyClientEventInBackground('bookings_list', {
        clientEmail: email,
        mail: {
          email,
          bookings: bookings.map((b) => ({
            code: b.trackingCode,
            stage: b.stage,
            service: (b.specificService && b.specificService.name)
              || (b.serviceCategory && b.serviceCategory.name) || 'Service',
            state: b.state,
            createdAt: b.createdAt,
          })),
          trackUrl: `${baseUrl(req)}/track`,
        },
      });
    }

    res.status(202).json(generic);
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/admin/inquiries
 * Admin – list all service requests with filtering, sorting & pagination
 */
exports.getAllInquiries = async (req, res, next) => {
  try {
    const {
      status,
      category,   // filter by serviceCategory.id
      page = 1,
      limit = 20,
      sort = '-createdAt',
      search,
    } = req.query;

    const filter = {};
    if (status)   filter.status = status;
    if (category) filter['serviceCategory.id'] = category;
    // Escaped so a search term is matched literally — raw input in $regex is a
    // ReDoS vector (see utils/escapeRegex.js).
    const safeSearch = escapeRegex(search);
    if (safeSearch) {
      filter.$or = [
        { name:    { $regex: safeSearch, $options: 'i' } },
        { email:   { $regex: safeSearch, $options: 'i' } },
        { message: { $regex: safeSearch, $options: 'i' } },
        { 'specificService.name': { $regex: safeSearch, $options: 'i' } },
        /* EVERY booked service, not just the first. `specificService` is a
           mirror of `services[0]`, so searching only it made the second and
           third services on a booking unfindable — a dispatcher looking for
           "rewiring" would not see the booking that has it third. */
        { 'services.name': { $regex: safeSearch, $options: 'i' } },
        /* EVERY booked service, not just the first. `specificService` is a
           mirror of `services[0]`, so searching only it made the second and
           third services on a booking unfindable — a dispatcher looking for
           "rewiring" would not see the booking that has it third. */
        { 'services.name': { $regex: safeSearch, $options: 'i' } },
        /* EVERY service, not just the first. A booking can hold five, and
           `specificService` is only the one the client picked first — so
           searching "Full wiring" used to miss the booking where it was the
           third item, which is the booking an admin is most likely hunting
           for. Both clauses, because historical bookings have no `services`
           array at all. */
        { 'services.name': { $regex: safeSearch, $options: 'i' } },
      ];
    }

    const skip  = (parseInt(page) - 1) * parseInt(limit);
    const total = await ContactInquiry.countDocuments(filter);

    const inquiries = await ContactInquiry.find(filter)
      .sort(sort)
      .skip(skip)
      .limit(parseInt(limit))
      .select('-__v');

    res.status(200).json({
      status: 'success',
      results: inquiries.length,
      pagination: {
        total,
        page:  parseInt(page),
        pages: Math.ceil(total / parseInt(limit)),
        limit: parseInt(limit),
      },
      data: inquiries,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/admin/inquiries/:id
 */
exports.getInquiry = async (req, res, next) => {
  try {
    const inquiry = await ContactInquiry.findById(req.params.id).select('+ipAddress');
    if (!inquiry) return next(new AppError('Service request not found', 404));
    res.status(200).json({ status: 'success', data: inquiry });
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /api/admin/inquiries/:id
 * Admin – update service request: status, notes, technician, appointment
 */
exports.updateInquiry = async (req, res, next) => {
  try {
    const { status, adminNotes, technician, appointmentDate, jobPrice } = req.body;

    const updateFields = {};
    if (status !== undefined)          updateFields.status          = status;
    if (adminNotes !== undefined)      updateFields.adminNotes      = adminNotes;
    if (technician !== undefined)      updateFields.technician      = technician;
    if (appointmentDate !== undefined) updateFields.appointmentDate = appointmentDate || null;
    if (jobPrice !== undefined)        updateFields.jobPrice        = jobPrice === '' ? null : Number(jobPrice);

    const inquiry = await ContactInquiry.findByIdAndUpdate(
      req.params.id,
      updateFields,
      { new: true, runValidators: true }
    );

    if (!inquiry) return next(new AppError('Service request not found', 404));

    /* AN APPOINTMENT SET BY EBUTECH IS NEWS TO THE CLIENT (NEW-68). Staff
       scheduling a visit used to change the booking in silence; the client
       learnt the day only by opening it. The push says it happened, the day
       is behind it on the booking (rule 5: nothing personal on a lock screen).
       Best-effort: a failed push never undoes the update (rule 6). */
    if (appointmentDate) {
      require('../utils/push').notifyBooking(inquiry, {
        title: 'EBUTECH',
        body: 'Your appointment has been scheduled. Open EBUTECH to see the day.',
        data: { type: 'appointment_set', code: inquiry.trackingCode },
      }).catch(() => {});
    }

    logger.info(`Request #${inquiry._id} updated – status: "${status}" – by admin ${req.admin.email}`);
    res.status(200).json({ status: 'success', data: inquiry });
  } catch (err) {
    next(err);
  }
};

/**
 * DELETE /api/admin/inquiries/:id
 * Superadmin only – soft-delete
 */
exports.deleteInquiry = async (req, res, next) => {
  try {
    const inquiry = await ContactInquiry.findByIdAndUpdate(
      req.params.id,
      { isDeleted: true },
      { new: true }
    );
    if (!inquiry) return next(new AppError('Service request not found', 404));
    logger.info(`Request #${inquiry._id} soft-deleted by admin ${req.admin.email}`);
    res.status(200).json({ status: 'success', data: null });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/admin/inquiries/:id/assign
 * Admin – assign a verified worker to a service request. This is the core of
 * the Worker Assignment Workflow: snapshots the worker onto the request,
 * moves status to "in-progress", then fires the client + worker assignment
 * emails simultaneously.
 */
exports.assignWorker = async (req, res, next) => {
  try {
    const { workerId } = req.body;

    const inquiry = await ContactInquiry.findById(req.params.id);
    if (!inquiry) return next(new AppError('Service request not found', 404));

    const worker = await Worker.findById(workerId);
    if (!worker) return next(new AppError('Worker not found', 404));

    /* ── M-4: NOBODY HALF-PROVISIONED GOES TO A CLIENT ────────────────────
     *
     * The candidate query refuses these four facts and so does this. Note what
     * is NOT here: a `force` escape. The busy rule below has one, because a
     * worker five minutes from finishing genuinely can take a second job and a
     * dispatcher may know that. There is no equivalent knowledge about an
     * unverified record — EBUTECH's whole promise is that the person who
     * knocks was checked, and a rule staff can walk around is not a rule.
     *
     * This replaces a bare `isActive` check, which was one of the four.
     */
    const gaps = verificationGaps(worker);
    if (gaps.length) {
      return next(new AppError(unverifiedReason(worker, gaps), 409, 'worker_unverified'));
    }

    /* ── THE SAME ELIGIBILITY RULE THE MATCHER USES ────────────────────────
     *
     * A worker holding a job they have not arrived at and started is not
     * eligible for another one, and that has to be true HERE as well as on the
     * candidate query. The client's ring and the admin's picker dispatch the
     * same people to the same houses; a rule enforced on only one of them is a
     * rule that gets walked around by whichever screen staff actually use, and
     * the client left waiting is told the system said their worker was free.
     *
     * `exceptBooking` is this booking: re-assigning a job, or reassigning it to
     * the same person, must not be blocked by the job itself.
     *
     * THE OVERRIDE, and why it is narrow. Dispatch is done by hand and there
     * are real reasons to break this — two jobs in the same building, a worker
     * who has phoned in to say they are five minutes from finishing. So a MAIN
     * admin can pass `force: true`, which is logged with their name and the job
     * it displaced. A sub-admin cannot, and nobody can do it by accident.
     */
    const blocking = await blockingJobFor(worker._id, { exceptBooking: inquiry._id });
    if (blocking) {
      const forced = req.body && (req.body.force === true || req.body.force === 'true');
      if (!forced || req.admin.role !== 'admin') {
        return next(new AppError(
          blockedReason(worker, blocking)
          + (req.admin.role === 'admin'
            ? ' If you know they can take both, a main administrator can send this again with "force".'
            : ''),
          409,
        ));
      }
      logger.warn(
        `ELIGIBILITY OVERRIDE: ${req.admin.email} assigned ${worker.fullName} `
        + `(${worker.workerNumber || worker.verificationCode}) to ${inquiry.trackingCode} `
        + `while they still hold ${blocking.trackingCode} at stage "${blocking.stage}".`,
      );
    }

    const assignedAt = new Date();

    // Which of this worker's professions to present for THIS job. An
    // electrician who also does solar, assigned to a solar install, should
    // reach the client as a Solar Engineer — the answer to the question they
    // actually asked. Resolved from what the worker genuinely holds, never
    // invented from the category, so this can never claim a qualification they
    // do not have. See utils/professionForJob.js.
    //
    // Stamped here rather than resolved on every read: one write, and the app,
    // the website tracker, the emails and the admin all become correct at
    // once. It also keeps the record honest — how they were presented on this
    // job, even if their professions change later.
    const shownProfession = await professionForJob(worker, inquiry.serviceCategory);

    inquiry.assignedWorker = {
      id: worker._id,
      name: worker.fullName,
      phone: worker.phone,
      email: worker.email,
      profession: shownProfession || worker.profession,
      verificationCode: worker.verificationCode,
    };
    inquiry.assignedAt = assignedAt;

    // If the client asked for someone specific, record whether they got them.
    // Without this there is no way to answer "how often do we actually manage
    // it", which is the number that says whether the feature is worth keeping.
    if (inquiry.preferredWorker && inquiry.preferredWorker.id) {
      inquiry.preferredWorker.honoured =
        String(inquiry.preferredWorker.id) === String(worker._id);
    }

    // Assigning a worker means the job is underway — but don't reopen a job
    // that's already been marked completed or cancelled by mistake.
    if (inquiry.status === 'pending') inquiry.status = 'in-progress';
    // Move the granular lifecycle to 'assigned' so the worker can act on it
    // from their portal (On my way → Arrived → Validate → Complete).
    if (['requested', 'assigned'].includes(inquiry.stage) || !inquiry.stage) {
      inquiry.stage = 'assigned';
      inquiry.stageTimes = inquiry.stageTimes || {};
      inquiry.stageTimes.assignedAt = assignedAt;
    }

    await inquiry.save();

    logger.info(`Worker ${worker.fullName} (${worker.verificationCode}) assigned to request #${inquiry._id} by admin ${req.admin.email}`);

    announceAssignment(inquiry, worker, assignedAt);

    res.status(200).json({ status: 'success', data: inquiry });
  } catch (err) {
    next(err);
  }
};

/**
 * Tell everyone a job has been given to somebody.
 *
 * ONE COPY, because there are two ways a booking gets assigned now — an admin
 * from the dashboard, and a client sliding a face into the middle of the ring —
 * and the second must not be a quieter version of the first. A client who
 * picked their own professional needs the same confirmation email, and the
 * worker needs the same job details, as one dispatched by hand.
 *
 * Fire and forget, on purpose (rule 6): a mail server or Expo having a bad
 * minute must never roll back an assignment that really happened.
 */
function announceAssignment(inquiry, worker, assignedAt) {
  /* THE CLIENT'S HALF, through the gate, together with its push — one event,
     one call (E-1). Not `once`: a worker declines, somebody else is assigned,
     and the client has to be told who is actually coming. */
  notifyClientEventInBackground('worker_assigned', {
    booking: inquiry,
    mail: {
      name: inquiry.name,
      email: inquiry.email,
      worker: {
        name: worker.fullName,
        phone: worker.phone,
        profession: worker.profession,
        verificationCode: worker.verificationCode,
      },
      code: inquiry.trackingCode,
      trackUrl: trackUrlFor(inquiry.trackingCode),
      // No door on an online job: the start code is what the client gives.
      remote: !!inquiry.isRemote,
    },
    push: {
      title: 'EBUTECH',
      body: 'Your worker has been assigned. Tap to view worker details.',
      data: { code: inquiry.trackingCode },
    },
  });

  // The WORKER's half is not a client email and stays a direct send.
  if (emailEnabled()) {
    Promise.all([
      sendWorkerAssignmentEmail({
        worker: { name: worker.fullName, email: worker.email, verificationCode: worker.verificationCode },
        job: {
          clientName: inquiry.name,
          clientPhone: inquiry.phone,
          address: inquiry.address,
          state: inquiry.state,
          propertyType: inquiry.propertyType,
          serviceCategoryName: inquiry.serviceCategory && inquiry.serviceCategory.name,
          specificServiceName: inquiry.specificService && inquiry.specificService.name,
          /* THE WHOLE SCOPE. A worker who arrives for a switch and is asked to
             rewire a building either refuses in a client's hallway or does it
             for the price of a switch. */
          serviceNames: serviceNames(inquiry),
          preferredDate: inquiry.preferredDate,
          message: inquiry.message,
          assignedAt,
          remote: !!inquiry.isRemote,
          portalUrl: require('../utils/siteConfig').workerJobUrl(inquiry._id),
        },
      }).catch((err) => logger.error(`Worker assignment email failed: ${err.message}`)),
    ]);
  }

  // Push — the two load-bearing notifications in the whole system. Generic
  // bodies only: these render on locked screens in public (no client name,
  // phone or address; no worker name). The app fetches detail once tapped.
  notifyWorker(worker._id, {
    title: 'New job assigned',
    /* "+2 more" rather than naming only the first: a worker deciding whether
       to accept from a lock screen is deciding about the whole job. Still no
       client name, phone or address (rule 5). */
    body: `New job in ${inquiry.state || 'your area'}, ${serviceSummary(inquiry)}`,
    data: { type: 'job_assigned', jobId: String(inquiry._id) },
  }).catch(() => {});
}

/**
 * GET /api/admin/inquiries/stats
 * Summary stats: counts by status (active only), service category, top specific
 * services, trend over 30 days, all-time total (including archived)
 */
exports.getInquiryStats = async (req, res, next) => {
  try {
    const ContactInquiryRaw = require('mongoose').model('ContactInquiry');

    // Aggregations bypass the pre(/^find/) soft-delete hook, so exclude deleted
    // docs explicitly to keep these "active" figures accurate.
    const activeOnly = { isDeleted: { $ne: true } };
    const [statusBreakdown, categoryBreakdown, topServices, recentTrend, allTimeTotal] = await Promise.all([
      // Active (non-deleted) counts by status
      ContactInquiry.aggregate([
        { $match: activeOnly },
        { $group: { _id: '$status', count: { $sum: 1 } } },
        { $sort:  { count: -1 } },
      ]),
      ContactInquiry.aggregate([
        { $match: activeOnly },
        { $group: { _id: '$serviceCategory.name', count: { $sum: 1 } } },
        { $sort:  { count: -1 } },
      ]),
      /* MOST-REQUESTED SERVICES, counting every service on a booking.
         This grouped on `specificService.name`, so a booking holding five
         services counted once — for the first of them — and the other four
         were invisible in the one report that says what EBUTECH should be
         hiring for. A rewire that is usually booked alongside something else
         would have looked like a service nobody wants.

         `$ifNull` before the unwind because every booking made before
         multi-service support has no `services` array: without it those rows
         unwind to nothing and the report loses the entire history. */
      ContactInquiry.aggregate([
        { $match: activeOnly },
        {
          $project: {
            booked: {
              $cond: [
                { $gt: [{ $size: { $ifNull: ['$services', []] } }, 0] },
                '$services.name',
                [{ $ifNull: ['$specificService.name', 'Service'] }],
              ],
            },
          },
        },
        { $unwind: '$booked' },
        { $group: { _id: '$booked', count: { $sum: 1 } } },
        { $sort:  { count: -1 } },
        { $limit: 10 },
      ]),
      ContactInquiry.aggregate([
        { $match: { ...activeOnly, createdAt: { $gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } } },
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, count: { $sum: 1 } } },
        { $sort:  { _id: 1 } },
      ]),
      // All-time total INCLUDING soft-deleted (for historical accuracy)
      ContactInquiryRaw.countDocuments({}),
    ]);

    const activeTotal = statusBreakdown.reduce((acc, s) => acc + s.count, 0);

    res.status(200).json({
      status: 'success',
      data: {
        total: allTimeTotal,
        activeTotal,
        byStatus: statusBreakdown,
        byService: categoryBreakdown, // kept as "byService" for admin-dashboard.js backward-compat
        topSpecificServices: topServices,
        last30Days: recentTrend,
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/admin/inquiries/report?month=6&year=2026
 * Monthly report: all jobs in period (active + archived), revenue total
 */
exports.getMonthlyReport = async (req, res, next) => {
  try {
    const ContactInquiryRaw = require('mongoose').model('ContactInquiry');

    const now = new Date();
    const month = parseInt(req.query.month) || (now.getMonth() + 1);
    const year  = parseInt(req.query.year)  || now.getFullYear();

    const start = new Date(year, month - 1, 1);
    const end   = new Date(year, month, 1);

    const jobs = await ContactInquiryRaw.find({
      createdAt: { $gte: start, $lt: end },
    }).sort({ createdAt: -1 }).lean();

    const totalRevenue   = jobs.reduce((sum, j) => sum + (j.jobPrice || 0), 0);
    const completedJobs  = jobs.filter(j => j.status === 'completed');
    const pendingJobs    = jobs.filter(j => j.status === 'pending');
    const inProgressJobs = jobs.filter(j => j.status === 'in-progress');
    const cancelledJobs  = jobs.filter(j => j.status === 'cancelled');
    const revenueEarned  = completedJobs.reduce((sum, j) => sum + (j.jobPrice || 0), 0);

    res.status(200).json({
      status: 'success',
      data: {
        period: { month, year, label: start.toLocaleDateString('en-NG', { month: 'long', year: 'numeric' }) },
        summary: {
          total:      jobs.length,
          completed:  completedJobs.length,
          inProgress: inProgressJobs.length,
          pending:    pendingJobs.length,
          cancelled:  cancelledJobs.length,
          totalRevenue,
          revenueEarned,
        },
        jobs,
      },
    });
  } catch (err) {
    next(err);
  }
};
