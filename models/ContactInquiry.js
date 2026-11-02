// models/ContactInquiry.js
// Schema for contact form submissions from the website

const mongoose = require('mongoose');

const contactInquirySchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
      minlength: [2, 'Name must be at least 2 characters'],
      maxlength: [100, 'Name cannot exceed 100 characters'],
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      trim: true,
      lowercase: true,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Please provide a valid email address'],
    },
    phone: {
      type: String,
      required: [true, 'Phone number is required'],
      trim: true,
      match: [/^[\+]?[\d\s\-\(\)]{7,20}$/, 'Please provide a valid phone number'],
    },
    // The last ten digits of `phone`, and the only field anything should MATCH
    // ON. Kept in step by the pre-save hook below.
    //
    // WHY THIS EXISTS. `phone` is whatever the client typed, and the pattern
    // above deliberately allows spaces, dashes and brackets — a Nigerian
    // number is very often written "+234 801 234 5678". The account's bookings
    // list used to find a client's bookings with `new RegExp(last10 + '$')`
    // against that raw string, so it matched "+2348012345678" and MISSED
    // "+234 801 234 5678". Four of eight realistic formats missed.
    //
    // The effect was silent and bad: the booking simply did not appear in the
    // client's history, while `clientOwns()` — which strips non-digits before
    // comparing — happily let them open the same booking by code. Two rules
    // that must agree, disagreeing.
    //
    // Notification already had this field, done this way, for this reason.
    phone10: {
      type: String,
      trim: true,
      default: null,
      index: true,
    },
    // ── Service selection (3-level catalogue: Category → Group → Specific Service) ──
    // Each level stores both the catalogue ObjectId (for joins/reporting) and a name
    // snapshot taken at submission time, so the request stays accurate for job
    // assignment & tracking even if the catalogue entry is later renamed or removed.
    serviceCategory: {
      id: { type: mongoose.Schema.Types.ObjectId, ref: 'ServiceCategory', required: true },
      name: { type: String, required: true, trim: true },
    },
    // Legacy middle layer. Optional now that the catalogue is 2-level — retained
    // so historical bookings keep their snapshot, but new bookings omit it.
    serviceGroup: {
      id: { type: mongoose.Schema.Types.ObjectId, ref: 'ServiceGroup' },
      name: { type: String, trim: true },
    },
    /* ── WHAT WAS ACTUALLY BOOKED ─────────────────────────────────────────────
       `services` is the truth. `specificService` is the FIRST of them, kept
       populated because roughly thirty things read it — the admin list and
       modal, the worker's job payload, the client's tracker, six email
       templates, the matcher, the payout engine, the receipt, the printed
       records — and renaming a field with that many readers is how you find
       the thirtieth one in production. Write either; the pre-save hook keeps
       them in step.

       WHY THIS HAD TO CHANGE. The app has let a client tick up to three
       services under one category for a while, and this field is singular — so
       two of the three were silently discarded. The admin never saw them, the
       worker never saw them, and the client was at home expecting three jobs
       doing. A homeowner asking for switches, sockets and a rewire is one
       visit in real life, and the form was right; the server was throwing two
       thirds of the request away.

       The cap is PER CATEGORY (`ServiceCategory.maxServicesPerBooking`), not
       global, and that is the point: an electrician genuinely does three
       electrical jobs in one visit, and a backend developer genuinely is not a
       frontend developer. */
    services: {
      type: [{
        _id: false,
        id: { type: mongoose.Schema.Types.ObjectId, ref: 'Service', required: true },
        name: { type: String, required: true, trim: true },
      }],
      default: [],
    },

    specificService: {
      id: { type: mongoose.Schema.Types.ObjectId, ref: 'Service', required: true },
      name: { type: String, required: true, trim: true },
    },

    // ── Job location & scheduling ───────────────────────────────────────────
    state: {
      type: String,
      required: [true, 'State is required'],
      trim: true,
      maxlength: [100, 'State name cannot exceed 100 characters'],
    },
    address: {
      type: String,
      // Required for on-site work only. A remote job — web development,
      // design, consulting — has no address for anyone to attend, and asking
      // a client to describe a house nobody is visiting is how a form starts
      // feeling like paperwork. See isRemote below.
      required: [function () { return !this.isRemote; }, 'Address is required'],
      trim: true,
      minlength: [5, 'Address must be at least 5 characters'],
      maxlength: [300, 'Address cannot exceed 300 characters'],
    },
    // Which audience/site section the client booked from. Gives the admin an
    // immediate sense of the job context even before reading the property type.
    segment: {
      type: String,
      enum: ['residential', 'commercial', 'institutions', 'general'],
      default: 'general',
    },
    // The property type's NAME, and still the field every existing reader uses
    // — the admin dashboard filters on it, the notification email prints it,
    // and every booking ever taken carries it. `propertyTypeRef` below is the
    // link to the priced grid; this stays the display truth.
    propertyType: {
      type: String,
      // Same rule as `address`: a website has no property type.
      required: [function () { return !this.isRemote; }, 'Property type is required'],
      trim: true,
      maxlength: [60, 'Property type cannot exceed 60 characters'],
    },

    /* ── WHICH PRICED CELL THIS BOOKING LANDS IN ────────────────────────────
     *
     * The same mirror pattern as `services`/`specificService`: the new field
     * is the precise one and the old string stays populated, because roughly
     * thirty readers expect the string and a booking form that broke the admin
     * dashboard would be a bad trade for a price estimate.
     *
     * Nullable on purpose, in three real cases: remote work (no building at
     * all), a client who picked "Other" (they have told us the list does not
     * fit, which is exactly when EBUTECH should not be quoting), and a booking
     * from a client build that still sends only the free-text label and whose
     * label matched nothing. All three mean "no estimate", which the estimator
     * reports honestly as `basis: 'none'` rather than guessing a cell.
     */
    propertyTypeRef: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PropertyType',
      default: null,
    },

    /* ── WHAT EBUTECH TOLD THIS CLIENT IT WOULD COST ────────────────────────
     *
     * Snapshotted at creation and never recomputed, for the same reason
     * `isRemote` is (see utils/deliveryMode.js): an admin repricing the
     * catalogue next month must not silently rewrite what somebody agreed to
     * today. A client who booked against "₦80,000–₦150,000" is owed that
     * conversation, not whatever the grid says in March.
     *
     * It is also the ceiling the on-site payment requests are measured
     * against — the one number on a job that nobody standing in the building
     * has an interest in. See utils/estimator.js → withinBand.
     */
    estimate: {
      // 'banded' every line priced · 'partial' some · 'none' nothing
      basis: { type: String, enum: ['banded', 'partial', 'none'], default: 'none' },
      min: { type: Number, default: null },
      max: { type: Number, default: null },
      typical: { type: Number, default: null },
      excludesMaterials: { type: Boolean, default: false },
      quotedAt: { type: Date },
    },
    preferredDate: {
      type: Date,
    },

    message: {
      type: String,
      required: [true, 'Please describe the service you need'],
      trim: true,
      minlength: [10, 'Message must be at least 10 characters'],
      maxlength: [2000, 'Message cannot exceed 2000 characters'],
    },

    // ── Optional photos/documents uploaded with the request ────────────────
    attachments: [
      {
        filename: String,
        url: String,
        mimeType: String,
        size: Number,
        // Where the file lives: 'local' (served from /uploads) or 'cloudinary'.
        provider: { type: String, default: 'local' },
        // Cloudinary public_id (present only when provider === 'cloudinary'),
        // kept so the asset can be managed/deleted later.
        publicId: String,
      },
    ],

    consent: {
      type: Boolean,
      required: [true, 'Consent to be contacted is required'],
    },

    // ── Status per spec: Pending → In Progress → Completed / Cancelled ─────
    // Coarse status the admin dashboard shows. The finer worker-driven
    // lifecycle lives in `stage` below and keeps this in sync automatically.
    status: {
      type: String,
      enum: ['pending', 'in-progress', 'completed', 'cancelled'],
      default: 'pending',
    },

    // ── Does anyone travel for this job? ────────────────────────────────────
    // Stamped at creation from the catalogue (utils/deliveryMode.js) and never
    // recomputed, so an admin re-classifying a category later cannot change the
    // rules of a job already in flight. A worker halfway through an on-site job
    // must not find the arrival step gone, and a client expecting someone at
    // their door must not be told nobody is coming.
    //
    // Remote jobs (web and app development, design, consulting) run a shorter
    // lifecycle: requested → assigned → in_progress → completed → … with no
    // en_route and no arrived. See controllers/workerJobController.js.
    isRemote: {
      type: Boolean,
      default: false,
      index: true,
    },

    // ── Granular job lifecycle (worker-driven, Bolt-style) ──────────────────
    //   on site: requested → assigned → en_route → arrived → in_progress →
    //            completed → awaiting_payment → paid → closed   (or cancelled)
    //   remote:  requested → assigned →                in_progress →
    //            completed → awaiting_payment → paid → closed   (or cancelled)
    // `status` above is derived from this so existing admin views keep working.
    stage: {
      type: String,
      enum: ['requested', 'assigned', 'en_route', 'arrived', 'in_progress', 'completed', 'awaiting_payment', 'paid', 'closed', 'cancelled'],
      default: 'requested',
      index: true,
    },
    stageTimes: {
      assignedAt: Date,
      acceptedAt: Date,  // worker confirmed they're taking the job
      enRouteAt: Date,
      arrivedAt: Date,
      startedAt: Date,   // work officially begins when the arrival code validates
      completedAt: Date,
      paidAt: Date,
      closedAt: Date,
    },
    // Start-of-work validation. The client receives a one-time code; the worker
    // must enter it before work is marked started. Only the hash is stored.
    //
    // On an on-site job this proves the worker is standing at the client's
    // door. On a remote job there is no door, and the same code proves the
    // thing that actually matters in both cases: that the CLIENT agreed work
    // could begin. The worker holds the tracking code but never this one, so
    // they cannot start — and therefore cannot bill for — a job the client
    // hasn't started. Same mechanism, same guarantee, one less journey.
    // The field keeps the name `arrival` because renaming it would rewrite
    // every stored booking for a change of vocabulary.
    arrival: {
      codeHash: { type: String, select: false },
      // Plaintext code kept only while arrival is pending, so the client's QR
      // (a signed image link in their email) can be regenerated. Hidden by
      // default and cleared once the worker validates.
      code: { type: String, select: false },
      sentAt: Date,
      validatedAt: Date,
      attempts: { type: Number, default: 0 },
      // Client-side retrievals of the code (see P0-2). Counted separately from
      // `attempts` on purpose: a client fetching their code must never be able
      // to lock the worker out of validating.
      clientLookups: { type: Number, default: 0 },
    },
    // Clients have no accounts, so their push devices hang off the booking.
    // Hidden by default (privacy-relevant identifier) and capped per booking —
    // the tracking code is what authorises registration, so this is deliberately
    // a small, expiring surface. Cleared when the job closes or is cancelled.
    pushTokens: {
      type: [
        {
          _id: false,
          token: { type: String, required: true },
          platform: { type: String, enum: ['ios', 'android', 'web'], default: undefined },
          lastSeenAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
      select: false,
    },
    /* ── THE MATCHING LIFECYCLE ─────────────────────────────────────────────
       State that belongs to the search for a professional, not to the job.

       `candidatesNotifiedAt` is the one thing that makes "somebody is
       available" a NOTIFICATION rather than a repeated alarm. The client's
       phone polls every five seconds while the ring is on screen, so without a
       mark the push would fire on every poll; with it, it fires once per search
       and is cleared when a search starts over (a decline). It is also what
       lets the R-5 activation sweep push to a client whose phone is locked and
       who therefore is not polling at all. */
    matching: {
      candidatesNotifiedAt: { type: Date, default: null },

      /* ── THE PRIVATE OFFER (M-3) ──────────────────────────────────────────
         Nobody holds the specialty the client booked, so the nearest trade is
         asked FIRST, in private, and does not appear on the ring until they
         say yes.

         WHY NOT JUST SHOW THEM. A face that appears on the ring and then
         vanishes is worse than a slower search: the client has already started
         choosing somebody who was never available. So this is an offer with a
         lifetime, not a candidate — and `status` is the whole of it:

           pending   asked, waiting. The client sees a spinning ring and the
                     status ladder, and no face.
           accepted  they agreed. NOW they are a candidate and the ring draws
                     them. Accepting is not an assignment — the client still
                     chooses.
           declined  they said no. The next neighbour is asked, silently.
           expired   they never answered. Same.

         Accepting is deliberately not assignment: the client picked nobody
         yet, and a worker who agreed to be offered has not been given a job. */
      offer: {
        workerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Worker', default: null },
        name: { type: String, trim: true },
        // The trade they actually hold, which is NOT what the client booked —
        // that difference is the whole reason this is an offer. Recorded so a
        // support call can be answered without re-deriving the graph.
        profession: { type: String, trim: true },
        // What the client asked for and nobody held.
        specialty: { type: String, trim: true },
        // The nearest trade to that, which is what this worker was asked
        // about. Usually the same as `profession`, and separate from it
        // because a Full Stack Developer can be asked about Frontend: the
        // question was "Frontend" and the person is "Full Stack".
        neighbourTrade: { type: String, trim: true },
        offeredAt: { type: Date, default: null },
        expiresAt: { type: Date, default: null },
        status: {
          type: String,
          enum: ['pending', 'accepted', 'declined', 'expired'],
          default: undefined,
        },
        reason: { type: String, trim: true, maxlength: 300 },
      },

      /* Everybody who has already been asked about this booking, however it
         ended. A worker is never offered the same booking twice — being asked
         again after declining reads as EBUTECH not listening, and being asked
         again after an expiry is usually asking somebody who is asleep. */
      offeredTo: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Worker' }],
    },

    /* ── WHAT THE WORKER SAID WENT WRONG ─────────────────────────────────────
       A worker could accept, travel, arrive, validate, finish and bill — and
       had nowhere to say the client was out, the address was wrong, the site
       was unsafe, or that they did something the booking never listed and have
       already been paid without it. All of that was happening on WhatsApp, or
       not at all.

       `missed_service` is the one that carries money, and it is a REQUEST, not
       a charge: a worker raises it, an ADMIN approves it, and only then does
       the client see a payment request from EBUTECH. That middle step is the
       whole design — a worker who could bill a client again on their own has a
       mechanism for inventing work after the fact, and the client would have no
       way to tell an honest correction from an invented one. Every request is
       recorded whether approved or refused, so somebody who raises them
       constantly becomes visible.

       An approved charge is its OWN payment, with its own reference, and never
       touches `payment`, `stage` or the receipt number. The original payment is
       a settled fact a client may have filed; rewriting it to be larger would
       make that receipt a lie. See controllers/jobIssueController.js. */
    issues: [
      {
        kind: {
          type: String,
          enum: ['missed_service', 'client_absent', 'wrong_address', 'could_not_complete',
            'scope_changed', 'unsafe', 'other'],
          required: true,
        },
        /* In the worker's own words. Optional on most kinds and the only
           content on `other`, so it is what an admin actually reads. */
        note: { type: String, trim: true, maxlength: 1000 },
        raisedAt: Date,
        raisedBy: {
          id: { type: mongoose.Schema.Types.ObjectId, ref: 'Worker' },
          name: String,
          workerNumber: String,
        },
        /* `missed_service` only, and it comes from the CATALOGUE rather than a
           text box: a catalogue name is something an admin can price against
           the same service on other jobs and a client recognises from what
           they booked; a typed one is an argument waiting to happen. */
        service: {
          id: { type: mongoose.Schema.Types.ObjectId, ref: 'Service' },
          name: String,
        },
        amount: { type: Number, min: 0 },
        status: {
          type: String,
          enum: ['open', 'approved', 'rejected', 'paid'],
          default: 'open',
        },
        decided: {
          by: String,
          at: Date,
          note: { type: String, trim: true, maxlength: 500 },
        },
        /* Its OWN payment, with its own `-X<base36>` reference. It never
           touches `payment`, `stage` or the receipt number — see the note
           above. */
        charge: {
          reference: { type: String, index: true },
          checkoutUrl: String,
          requestedAt: Date,
          paidAt: Date,
          channel: String,
          gatewayReference: String,
        },
      },
    ],


    /* ── THE WORKER'S OWN ADJUSTMENT, CAPPED ────────────────────────────────
     *
     * "This job is smaller than the trip to it."
     *
     * The price grid is EBUTECH's published expectation for a normal instance
     * of a job in a kind of building, and it is a STALE number: cable prices
     * move, a band set in January is read in June, and the grid cannot know
     * that this ₦9,000 socket job is forty minutes across Port Harcourt in
     * traffic. Without a way to say so, a worker's only options are to decline
     * — leaving the client with nobody — or to take it and settle it on the
     * doorstep, which is the conversation the estimate exists to prevent.
     *
     * Bolt's shape: ONE proposal, CAPPED, with a reason, and the CLIENT accepts
     * before anybody travels. The cap is what makes a worker-set figure
     * acceptable without a human checking each one, and the gate on travelling
     * is what makes "the client accepts first" true rather than aspirational —
     * see controllers/priceAdjustmentController.js.
     */
    priceAdjustment: {
      amount: { type: Number, min: 0 },
      /* Shown to the client, and required. It is the only thing they have to
         decide on: "₦3,000 more" is a demand, "this is 40 minutes out and the
         job is one socket" is something somebody can agree with. */
      reason: { type: String, trim: true, maxlength: 300 },
      status: { type: String, enum: ['proposed', 'accepted', 'declined'] },
      proposedAt: Date,
      decidedAt: Date,
      by: {
        id: { type: mongoose.Schema.Types.ObjectId, ref: 'Worker' },
        name: String,
        workerNumber: String,
      },
    },

    /* ── MONEY ASKED FOR WHILE SOMEBODY IS IN THE BUILDING ──────────────────
     *
     * A worker who arrives at a solar job and finds there is no inverter on the
     * wall needs ₦180,000 of hardware before anything can start. They cannot
     * buy a client's battery out of their own pocket, and the only route open
     * to them was to telephone the client and ask for a transfer — which is the
     * single act every client is warned never to perform (rule 3) and is
     * indistinguishable from the fraud the arrival code exists to catch.
     *
     * So: the worker raises a request, the CLIENT pays EBUTECH directly, and
     * nothing is ever taken automatically. The control is not an admin on every
     * one — the figure was agreed between the two of them in person, on
     * arrival, before work started, which is how these jobs actually happen. It
     * is that the client sees exactly what and why (itemised, for materials),
     * pays it themselves, and that every request is a permanent record.
     *
     * An admin still stands in the middle for two cases, and only two: an
     * amount far outside EBUTECH's own published band for this job
     * (utils/estimator.js → withinBand), and a job already paid and closed,
     * where there is no live negotiation left to protect the client.
     *
     * DISTINCT FROM `issues` BELOW. That array is for a job already finished
     * and filed; this one is for a job in progress. Same product, different
     * amount of trust available, so different rules. See
     * controllers/paymentRequestController.js.
     */
    paymentRequests: [
      {
        purpose: {
          type: String,
          enum: ['materials', 'labour', 'extra_work', 'shortfall'],
          required: true,
        },
        /* Snapshotted so a label EBUTECH rewords next year does not silently
           relabel what a client already paid for. */
        label: { type: String, trim: true },

        /* THE ITEMISED LIST, and it is the most important field here.
           "Pay ₦180,000" is a demand; "1 × 200Ah battery, 1 × 1.5kVA inverter,
           4 × mounting rails" is an explanation a client can check, question
           and recognise on a receipt. Required for materials. Per-line amounts
           are optional on purpose — a worker reading a receipt in a shop
           should not have to apportion VAT to tell EBUTECH what they bought. */
        items: [
          {
            name: { type: String, trim: true, maxlength: 120 },
            qty: { type: Number, default: 1, min: 1 },
            amount: { type: Number, min: 0 },
          },
        ],

        amount: { type: Number, required: true, min: 0 },

        /* Required on everything except a FIRST materials request, whose item
           list explains itself. A second materials request especially:
           somebody has to say why the first was not enough, and that sentence
           is the record the client and the admin both read. */
        reason: { type: String, trim: true, maxlength: 600 },

        /* A worker who did not collect the full agreed amount is standing
           still on somebody else's time, so these sort to the top of an
           admin's queue. */
        urgent: { type: Boolean, default: false },

        /* Materials. Until it is paid there is nothing to install, and both
           the worker's screen and the client's say so rather than leaving two
           people wondering why nothing is happening. */
        blocksWork: { type: Boolean, default: false },

        status: {
          type: String,
          enum: ['pending_admin', 'awaiting_payment', 'paid', 'rejected', 'cancelled'],
          default: 'awaiting_payment',
        },

        raisedAt: Date,
        cancelledAt: Date,
        raisedBy: {
          id: { type: mongoose.Schema.Types.ObjectId, ref: 'Worker' },
          name: String,
          workerNumber: String,
        },

        /* Only populated where it needed a desk. `becauseOver` and
           `becauseSettled` record WHY it landed there, so an admin opening it
           does not have to work that out for themselves. */
        review: {
          required: Boolean,
          becauseOver: Number,
          becauseSettled: Boolean,
          by: String,
          at: Date,
          note: String,
        },

        /* Its OWN payment, with its own `-P<base36>` reference. It never
           touches `payment`, `stage` or the receipt number: a materials
           payment is not the job being paid for, and folding it in would make
           the client's receipt for the job say something untrue. */
        charge: {
          reference: { type: String, index: true },
          checkoutUrl: String,
          requestedAt: Date,
          paidAt: Date,
          channel: String,
          gatewayReference: String,
        },
      },
    ],

    /* ── WHAT THE CLIENT SAID WENT WRONG ────────────────────────────────────
     *
     * A worker could report seven kinds of problem. A client could report none.
     * Their only route was the support number at the bottom of an email, which
     * puts the complaint in somebody's call log and nowhere near the booking it
     * is about — so the admin reading the job cannot see it, and the client has
     * no idea whether anything happened.
     *
     * REFUNDS ARE MANUAL AND STAY MANUAL. A client saying "I was overcharged"
     * is making a claim about what happened in a building, and software cannot
     * adjudicate that: the figure might be right and the memory wrong, the
     * materials might genuinely have cost it, or somebody might have collected
     * cash on top — which is a conduct matter, not a refund. Each needs a
     * person to read the job.
     *
     * So `decision` records what EBUTECH decided, and `decision.refundSent` is
     * a SEPARATE second step somebody ticks once the transfer has actually
     * left Paystack. Splitting them is the point: collapsing the two would
     * make this record claim money has moved when nobody has sent anything.
     * See controllers/clientReportController.js.
     */
    clientReports: [
      {
        kind: {
          type: String,
          enum: ['overpaid', 'charged_for_work_not_done', 'asked_for_cash', 'work_quality',
            'damage', 'conduct', 'other'],
          required: true,
        },
        /* In the client's own words, and required. The whole advantage over the
           phone line is that the complaint ends up ON the booking. */
        note: { type: String, trim: true, maxlength: 1500 },
        amount: { type: Number, min: 0 },
        status: {
          type: String,
          enum: ['open', 'resolved', 'declined'],
          default: 'open',
        },
        raisedAt: Date,
        decision: {
          outcome: { type: String, enum: ['refund', 'upheld', 'declined'] },
          refundAmount: { type: Number, min: 0 },
          /* What the client is told. Required, because "declined" with no
             explanation is the version of this that loses a customer who was
             right. */
          note: { type: String, trim: true, maxlength: 1500 },
          by: String,
          at: Date,
          /* The money half, kept apart from the decision half on purpose. */
          refundSent: { type: Boolean, default: false },
          refundSentAt: Date,
          refundSentBy: String,
          refundReference: String,
        },
      },
    ],


    // Workers who turned this job down, so the admin can see the history and
    // reassignment doesn't hand it straight back to the same person.
    //
    // NOT just a note for a human any more: utils/candidateMatcher.js filters
    // these ids out of every later search for this booking, so a client who has
    // just watched somebody's face slide into the middle of the ring is never
    // offered them again.
    declinedBy: [
      {
        _id: false,
        workerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Worker' },
        name: { type: String, trim: true },
        reason: { type: String, trim: true, maxlength: 300 },
        at: { type: Date, default: Date.now },
      },
    ],
    // Set when the client cancels from the tracker/app (as opposed to an admin).
    cancellation: {
      by: { type: String, enum: ['client', 'admin', 'worker'], default: undefined },
      reason: { type: String, trim: true, maxlength: 300 },
      at: { type: Date },
    },
    // Amount the worker enters at completion (the agreed price). Payment is
    // collected to EBUTECH via Paystack.
    //
    // STILL THE TOTAL, and still the field everything downstream reads —
    // payments, the admin record, the payout engine, the receipt. `pricing`
    // below is what that total is MADE OF, added alongside rather than
    // replacing it, so nothing that already works had to be rewritten and a
    // booking from before the breakdown existed still renders.
    quotedAmount: { type: Number, min: 0, default: null },

    // ── What the money is made of ────────────────────────────────────────────
    // A client asked to pay ₦56,000 with no breakdown has to take the number on
    // trust, and the one question they always have — what am I paying for? —
    // has no answer on the screen. Three lines answer it, and they also answer
    // a question EBUTECH has at payout time: whose money is this?
    //
    // The worker types TWO of these; `platformFee` and `total` are computed
    // server-side in utils/platformFee.js and are never read from a request
    // body. A worker who can set the platform fee can set it to zero, and a
    // total that arrives pre-added is a total nobody checked against its parts.
    //
    // ALL OF IT IS STILL COLLECTED BY EBUTECH through Paystack — this is a
    // description of ONE payment, never three (CLAUDE.md rule 3). The split
    // exists so the payout engine can tell which part was ever the worker's
    // (serviceFee + materials) and which was always EBUTECH's.
    //
    // Every field is nullable: a booking completed before this existed has
    // `pricing: null` and both clients fall back to the single total.
    pricing: {
      serviceFee: { type: Number, min: 0, default: null },   // labour + travel
      materials: { type: Number, min: 0, default: 0 },       // small parts: hinges, bolts
      materialItems: { type: [String], default: undefined },  // their names
      // Big items the client keeps: a solar panel, a tank, a generator. Its own
      // line so the client sees "Equipment used" rather than a ₦200,000 panel
      // filed under washers. Both feed the platform fee (utils/platformFee.js).
      equipment: { type: Number, min: 0, default: 0 },
      equipmentItems: { type: [String], default: undefined },
      // The material names as one sentence, for clients older than the lists.
      materialsNote: { type: String, trim: true, maxlength: 200, default: null },
      platformFee: { type: Number, min: 0, default: null },  // EBUTECH's fee
      // The rate that produced platformFee, stored rather than re-derived: the
      // rule can change, and a receipt has to keep saying what was actually
      // charged on the day.
      platformRate: { type: Number, min: 0, default: null },
      total: { type: Number, min: 0, default: null },        // == the sum
      currency: { type: String, default: 'NGN' },
    },

    // ── Payment (Paystack — settles to the EBUTECH company account) ──────────
    // Money NEVER goes to a worker directly. A per-job reference + (optionally)
    // a dedicated virtual account are created; the client pays via the checkout
    // link or a bank transfer to the account number, and a webhook confirms it.
    payment: {
      status: { type: String, enum: ['none', 'pending', 'paid', 'failed'], default: 'none' },
      amount: { type: Number, default: null },      // Naira
      provider: { type: String, default: null },    // 'paystack'
      reference: { type: String, index: true },      // our unique per-job reference
      checkoutUrl: { type: String },                 // hosted Paystack checkout (card/transfer)
      virtualAccount: {                              // direct-transfer NUBAN (if provisioned)
        bank: String,
        accountNumber: String,
        accountName: String,
      },
      customerCode: { type: String },
      channel: { type: String },                     // card / bank_transfer / etc (from webhook)
      gatewayReference: { type: String },            // Paystack's own reference
      requestedAt: { type: Date },
      paidAt: { type: Date },
      // Sequential-looking, human-quotable receipt number issued once payment
      // is confirmed (e.g. EBR-2608-K7M2QP). Stored so it never changes.
      receiptNumber: { type: String, index: true, sparse: true },
    },

    // Once a paid job has been rolled into a worker payout it's marked here so
    // it can never be counted toward a second payout.
    earnings: {
      settledPayoutId: { type: mongoose.Schema.Types.ObjectId, ref: 'Payout', default: null },
      settledAt: { type: Date, default: null },
    },

    // ── Client's rating of the worker (after the job) ───────────────────────
    // One review per job. Red flags (paymentDiversion / impolite) feed the
    // worker's fraud/quality signals and the smart-ranking used at assignment.
    review: {
      stars: { type: Number, min: 1, max: 5 },
      completedJob: Boolean,
      satisfied: Boolean,
      paymentDiversion: Boolean, // "asked me to pay into a personal account"
      impolite: Boolean,
      comment: { type: String, trim: true, maxlength: [1000, 'Comment cannot exceed 1000 characters'] },
      ratedAt: Date,
    },

    // ── Admin-managed fields ───────────────────────────────────────────────
    technician: {
      type: String,
      trim: true,
      maxlength: [100, 'Technician name cannot exceed 100 characters'],
    },
    // ── Where the job is ────────────────────────────────────────────────────
    // Sent by the app when the client books, if they allowed location. Optional
    // and always will be: a booking made on the website, or by someone who
    // declined the permission, has none, and everything downstream degrades to
    // the typed address.
    //
    // SELECT:FALSE IS LOAD-BEARING. These coordinates are a person's home. They
    // go to the assigned worker and to nobody else — never to the public
    // tracker, which anyone holding a booking code can open. Making them opt-in
    // at the query means a new endpoint cannot leak them by forgetting to strip
    // a field; it has to ask.
    clientLocation: {
      type: {
        lat: { type: Number },
        lng: { type: Number },
        // How the fix was obtained, for support: 'app' today, room for
        // 'geocoded' if the address is ever resolved server-side.
        source: { type: String, trim: true, default: 'app' },
        capturedAt: { type: Date },
      },
      default: null,
      select: false,
    },

    // ── The journey, once the worker sets off ───────────────────────────────
    // Phase A of live tracking (docs/PRODUCT-SPEC.md §9): captured ONCE when
    // the worker taps "On my way", not streamed. That is the whole design — a
    // moving pin costs battery, data and a realtime channel, and the question a
    // client actually has is "roughly how long", which one fix answers.
    //
    // The worker's coordinates live here and NEVER reach the client. A client
    // who can watch where a worker is has something the worker never agreed to;
    // only the derived distance and ETA are ever sent out.
    travel: {
      startedAt: { type: Date, default: null },
      // Where the worker was when they set off. select:false for the same
      // reason as clientLocation, pointing the other way.
      from: {
        type: {
          lat: { type: Number },
          lng: { type: Number },
          at: { type: Date },
        },
        default: null,
        select: false,
      },
      /** Straight line, kilometres. Always available when both ends are known. */
      distanceKm: { type: Number, default: null },
      /** Drive time in minutes. Null unless a routing provider is configured. */
      etaMinutes: { type: Number, default: null },
      /** 'google' when routed, 'straight-line' when only the distance is known. */
      etaSource: { type: String, trim: true, default: null },
      /** When the estimate was last worked out — an ETA is only as good as this. */
      updatedAt: { type: Date, default: null },
    },

    // ── Worker assignment (Worker Assignment Workflow) ──────────────────────
    // Snapshot of the assigned Worker at the moment of assignment (name, phone,
    // profession, verification code) — matches the same snapshot pattern used
    // for serviceCategory/serviceGroup/specificService above, so the record
    // stays accurate even if the Worker is later edited or removed.
    assignedWorker: {
      id: { type: mongoose.Schema.Types.ObjectId, ref: 'Worker', default: null },
      name: { type: String, trim: true },
      phone: { type: String, trim: true },
      email: { type: String, trim: true },
      profession: { type: String, trim: true },
      verificationCode: { type: String, trim: true },
    },
    // "Send me the same electrician as last time."
    //
    // A REQUEST, never a booking. EBUTECH assigns every job by hand, and the
    // requested person may be busy, off-duty or working another state — so this
    // records who the client asked for and surfaces it to whoever assigns. The
    // client-facing copy promises nothing more than that.
    //
    // It is resolved server-side from a previous booking code the client can
    // prove is theirs, so no worker id is ever exposed to a client and nobody
    // can request a professional they have never actually worked with.
    preferredWorker: {
      id: { type: mongoose.Schema.Types.ObjectId, ref: 'Worker', default: null },
      name: { type: String, trim: true },
      // The booking the request came from, for support to trace it back.
      fromCode: { type: String, trim: true },
      requestedAt: { type: Date, default: null },
      // Set when the job is assigned: did the request get honoured? Answering
      // "how often do we manage it" needs this recorded at assignment time.
      honoured: { type: Boolean, default: null },
    },
    assignedAt: {
      type: Date,
      default: null,
    },
    appointmentDate: {
      type: Date,
    },
    adminNotes: {
      type: String,
      maxlength: [1000, 'Admin notes cannot exceed 1000 characters'],
    },
    jobPrice: {
      type: Number,
      min: [0, 'Price cannot be negative'],
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },

    // ── Tracking ───────────────────────────────────────────────────────────
    // Public, human-friendly reference (e.g. "EBU-K7M2QP") the client uses to
    // check their booking status on /track without needing an account. Random
    // and unguessable, so possession of the code authorises the lookup.
    trackingCode: {
      type: String,
      unique: true,
      sparse: true,
      uppercase: true,
      trim: true,
      index: true,
    },
    ipAddress: {
      type: String,
      select: false,
    },
    /* The account that made this booking, when it was made signed in. The
       booking list matches on it (utils/bookingScope.js), so an account sees
       what it booked itself before its email is verified, without email
       alone being enough to read anybody else's bookings. */
    clientAccount: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', default: null, index: true },
    emailNotificationSent: { type: Boolean, default: false },
    autoReplySent: { type: Boolean, default: false },

    /* ── WHAT WE HAVE ALREADY TOLD THIS CLIENT ────────────────────────────────
       Written by utils/clientNotify.js, which is the one gate every client
       email now goes through. Two jobs:

       `sent` is how an event marked `once` stays once. The rating request used
       to fire from two controllers, so a client who completed and then paid
       could be asked twice; a redelivered Paystack webhook is a second way to
       send one receipt twice. Both are now a conditional write against this.

       `count` is the ceiling (E-4). A correctly classified booking sends five.
       This is the backstop against a retry loop, not a product rule, and it is
       logged loudly when it bites so the cause gets found. */
    notified: {
      // event name → when it went out. A Map rather than named fields so
      // adding an event to the policy table needs no migration.
      sent: { type: Map, of: Date, default: undefined },
      count: { type: Number, default: 0 },
    },
    isDeleted: { type: Boolean, default: false, select: false },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Indexes for common admin queries
contactInquirySchema.index({ status: 1, createdAt: -1 });
contactInquirySchema.index({ email: 1 });
contactInquirySchema.index({ 'serviceCategory.id': 1 });
contactInquirySchema.index({ 'specificService.id': 1 });

// The hottest non-admin query in the product: every time a worker opens the app
// or the portal we run { 'assignedWorker.id': …, stage: { $nin: [...] } }, and
// the payout engine filters the same field. Without this it is a full
// collection scan of every booking ever made — fine at a few hundred rows,
// increasingly expensive on every worker app-open as the table grows.
// It also serves the worker-earnings query, which filters the same field and
// then narrows on payment.status — the index prefix does the expensive part.
contactInquirySchema.index({ 'assignedWorker.id': 1, stage: 1 });

// Exclude soft-deleted docs by default
// Derive phone10 from whatever was typed. A hook rather than a controller line
// so it cannot be forgotten by a future write path — bookings are created from
// the public form, the account, the app and the admin panel.
contactInquirySchema.pre('save', function (next) {
  if (this.isModified('phone') || !this.phone10) {
    const d = String(this.phone || '').replace(/\D/g, '');
    this.phone10 = d.length >= 10 ? d.slice(-10) : null;
  }

  mirrorServices(this);
  next();
});

/**
 * Keep `services` and `specificService` saying the same thing.
 *
 * A NAMED FUNCTION called from the hook, not an anonymous block inside it, so
 * scripts/check-multi-service.js can drive the rule itself. The alternative was
 * a check reaching into `schema.s.hooks` to fire a pre-save by hand, which
 * tests mongoose's internals as much as this rule.
 *
 * Both directions:
 *
 *   services set        → specificService is the first of them
 *   only the old field  → services is that one, so a booking written by a path
 *                         that has not been updated does not read as empty
 *
 * In the hook rather than in the controllers because bookings are created from
 * the public form, the account, the app and the admin panel, and a rule that
 * lives in one of those is a rule the other three break.
 */
function mirrorServices(doc) {
  const list = Array.isArray(doc.services) ? doc.services.filter((s) => s && s.id) : [];
  if (list.length) {
    const first = list[0];
    if (!doc.specificService || String(doc.specificService.id || '') !== String(first.id)) {
      doc.specificService = { id: first.id, name: first.name };
    }
  } else if (doc.specificService && doc.specificService.id) {
    doc.services = [{ id: doc.specificService.id, name: doc.specificService.name }];
  }
  return doc;
}
contactInquirySchema.statics.mirrorServices = mirrorServices;

contactInquirySchema.pre(/^find/, function (next) {
  this.where({ isDeleted: false });
  next();
});

// Auto-stamp completedAt when status set to 'completed'
contactInquirySchema.pre('findOneAndUpdate', function (next) {
  const update = this.getUpdate();
  const status = update && (update.status || (update.$set && update.$set.status));
  if (status === 'completed') {
    this.set({ completedAt: new Date() });
  }
  next();
});

const ContactInquiry = mongoose.model('ContactInquiry', contactInquirySchema);
module.exports = ContactInquiry;
