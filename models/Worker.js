// models/Worker.js
// Schema for EBUTECH's verified worker/technician roster.
// Workers are assigned to service requests (ContactInquiry) via the
// admin dashboard's Worker Assignment workflow — see controllers/contactController.js
// (assignWorker) and utils/email.js (assignment email templates).

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

// LEGACY. The real list now lives in the Profession collection, which an admin
// edits — see models/Profession.js. This array is kept only so existing worker
// records validate and so the workforce page has something to render before
// the seed runs; it is no longer the source of truth and must not be extended.
//
// Note the plurals. The application form offered singulars ("Plumber") from a
// DIFFERENT hardcoded list, so an approved applicant could not be written into
// a worker record whose enum only accepted "Plumbers". That is the bug this
// whole change removes; utils/ensureProfessions.js maps the two together.
const PROFESSIONS = [
  'Electrical Engineers', 'Solar Engineers', 'Mechanical Engineers', 'Civil Engineers',
  'Industrial Technicians', 'Electricians', 'Plumbers', 'AC Technicians',
  'CCTV Installers', 'Generator Engineers', 'Painters', 'Carpenters',
  'Furniture Installers', 'POP Installers', 'Tile Installers', 'Welders',
  'Fabricators', 'Facility Managers', 'Cleaners', 'Security Personnel',
  'Drivers', 'Heavy Equipment Operators', 'Industrial Safety Officers',
  'Maintenance Technicians', 'Construction Workers', 'General Labour',
];

const workerSchema = new mongoose.Schema(
  {
    fullName: {
      type: String,
      required: [true, 'Full name is required'],
      trim: true,
      minlength: [2, 'Full name must be at least 2 characters'],
      maxlength: [100, 'Full name cannot exceed 100 characters'],
    },
    phone: {
      type: String,
      required: [true, 'Phone number is required'],
      trim: true,
      match: [/^[\+]?[\d\s\-\(\)]{7,20}$/, 'Please provide a valid phone number'],
    },
    email: {
      type: String,
      required: [true, 'Email address is required'],
      trim: true,
      lowercase: true,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Please provide a valid email address'],
    },
    state: {
      type: String,
      required: [true, 'State is required'],
      trim: true,
      maxlength: [100, 'State name cannot exceed 100 characters'],
    },
    // Every profession this worker holds beyond their primary one. EBUTECH is
    // short-staffed and one person often covers two trades — an electrician who
    // also does solar. Recording that is what lets a client booking solar be
    // shown "Solar Engineer" rather than the label that happens to be first on
    // the record, and lets the admin see who can actually cover a job.
    //
    // Free-form against the Profession collection rather than an enum: the
    // whole point is that an admin can add a profession without a deploy.
    professions: {
      type: [{ type: String, trim: true, maxlength: 80 }],
      default: [],
    },

    profession: {
      type: String,
      required: [true, 'Profession / sector is required'],
      trim: true,
      // No enum. It used to be one, and it is what made the application form
      // and the worker record incompatible — two hardcoded lists, two
      // vocabularies, one of them always wrong. Validity is now "exists in the
      // Profession collection", checked in the controller where the collection
      // can actually be read.
      maxlength: [80, 'Profession cannot exceed 80 characters'],
    },

    // Bolt-style unique verification code — clients verify this against the
    // technician who arrives on-site. Format: EBT-XXXXXX (uppercase alphanumeric,
    // ambiguous characters like O/0/I/1 excluded). Generated server-side, never
    // user-editable after creation.
    verificationCode: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
    },

    isActive: {
      type: Boolean,
      default: true, // inactive workers are hidden from the assignment picker but kept for records
    },

    // ── Am I free right now? ────────────────────────────────────────────────
    // Deliberately NOT the same thing as isActive. isActive is EBUTECH's flag
    // for "is this person on the roster" and only an admin sets it. This is the
    // worker's own answer to "can you take a job today", and only the worker
    // sets it.
    //
    // It informs assignment, it does not block it. EBUTECH assigns by hand and
    // sometimes needs to ring someone who is off duty and ask — a picker that
    // hid them would make that impossible and send the admin to WhatsApp.
    //
    // There is no auto-reset. A worker who forgets to come back on would be
    // silently unassignable, so instead the admin sees how long it has been
    // off ("Off duty · 3h") and can act on it.
    isAvailable: {
      type: Boolean,
      default: true,
    },
    availabilityChangedAt: {
      type: Date,
      default: null,
    },

    notes: {
      type: String,
      trim: true,
      maxlength: [500, 'Notes cannot exceed 500 characters'],
    },

    // ── Worker portal login (secret credentials) ────────────────────────────
    // Distinct from verificationCode (which clients see on-site). This is the
    // secret ID the worker signs in with, alongside a PIN. Provisioned when the
    // worker is approved; the worker sets their own PIN via an emailed link so
    // the PIN is never sent over email.
    workerNumber: {
      type: String,
      unique: true,
      sparse: true, // allow existing workers without a number until provisioned
      uppercase: true,
      trim: true,
      index: true,
    },
    pinHash: { type: String, select: false },
    /** When the PIN was last set; older sessions are refused. */
    pinChangedAt: { type: Date, default: null },
    // ── Brute-force lockout on the PIN ──────────────────────────────────────
    // A PIN is four characters at its shortest, and workers pick digits because
    // it is called a PIN — so the space a guesser has to cover is 10,000. The
    // per-IP limiter on the route is not enough on its own: it caps ONE address
    // at 15 tries per 15 minutes, and an attacker with ten addresses covers the
    // whole space in under a day. Nigerian carriers also put many real workers
    // behind one NAT address, so tightening the IP limit hurts workers before
    // it hurts an attacker. The lock therefore has to live on the ACCOUNT.
    //
    // What is behind that PIN is why this matters: the worker's assigned jobs,
    // each carrying a client's name, phone number and home address, plus the
    // ability to mark themselves on the way to it.
    pinAttempts: { type: Number, default: 0, select: false },
    pinLockedUntil: { type: Date, default: null, select: false },
    accessEnabled: { type: Boolean, default: false }, // true once a PIN is set
    // One-time token (hashed) for the "set your PIN" / reset link.
    setupTokenHash: { type: String, select: false },
    setupTokenExpires: { type: Date, select: false },
    lastLogin: { type: Date },

    // ── Email verification (gates the app's worker section) ─────────────────
    // The mobile app only reveals worker sign-in to someone who can prove they
    // control an email address EBUTECH already holds for an active worker.
    // Set either by confirming a code sent to that address, or implicitly by
    // completing PIN setup through the emailed link — clicking that link is
    // itself proof of control.
    emailVerifiedAt: { type: Date, default: null },
    emailOtpHash: { type: String, select: false },
    emailOtpExpires: { type: Date, select: false },
    emailOtpAttempts: { type: Number, default: 0, select: false },
    emailOtpSentAt: { type: Date, select: false },
    emailOtpSendCount: { type: Number, default: 0, select: false },

    /* Changing the PIN from inside the panel, proved by a code sent to the
       email on file. Kept apart from the email-gate code above: that one only
       unlocks a section of the app, and must never be accepted as this. */
    pinOtpHash: { type: String, select: false },
    pinOtpExpires: { type: Date, select: false },
    pinOtpAttempts: { type: Number, default: 0, select: false },
    pinOtpSentAt: { type: Date, select: false },
    pinOtpSendCount: { type: Number, default: 0, select: false },

    // ── Reputation (drives smart ranking + payout later) ────────────────────
    rating: {
      avg: { type: Number, default: 0, min: 0, max: 5 },
      count: { type: Number, default: 0 },
    },
    /* ── WHAT THIS WORKER HAS DONE, PER KIND OF WORK ──────────────────────
     *
     * `jobsCompleted` and `rating` above are a whole career summarised. For
     * most of this roster that is the right summary, and it stops being right
     * the moment one person covers two trades — which is the normal case here,
     * and the entire point of `professions` and the Web Development graph.
     *
     * A client booking UI/UX design was being shown "214 jobs" that were all
     * electrical. The number was true and the impression it gave was false.
     *
     * Written at the same two moments the global figures are and never
     * anywhere else — the count when PAYMENT IS CONFIRMED, the rating when the
     * client reviews. Read by the matcher's ranking and the admin's worker
     * record. See utils/workerExperience.js.
     */
    byCategory: [
      {
        categoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'ServiceCategory' },
        /* A snapshot, refreshed on each job, so a renamed category stops being
           wrong on the next one rather than staying wrong forever. */
        name: String,
        jobsCompleted: { type: Number, default: 0, min: 0 },
        rating: {
          avg: { type: Number, default: 0, min: 0, max: 5 },
          count: { type: Number, default: 0, min: 0 },
        },
      },
    ],

    jobsCompleted: { type: Number, default: 0 },
    // Declined assignments. A ranking signal: a worker who repeatedly turns
    // work down should surface below one who takes it.
    jobsDeclined: { type: Number, default: 0 },
    // Profile photo shown to the client on the booking tracker — the single
    // biggest trust upgrade before someone knocks on your door.
    photoUrl: { type: String, trim: true, default: null },
    // Cloudinary id for photoUrl, so replacing a photo can delete the old asset
    // instead of leaving it billable forever. Not exposed by any API response.
    photoPublicId: { type: String, trim: true, default: null, select: false },
    // Registered devices for push. A worker may carry a phone and a tablet.
    // Hidden by default: a device token is a privacy-relevant identifier and
    // must not ride along in admin/API responses.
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
    // What this worker wants to be notified about, checked in utils/push.js
    // before sending. Defaults on, so an existing worker keeps receiving the
    // assignment alerts their income depends on.
    //
    // `newJobs` is deliberately separate from `payouts`: a worker who silences
    // payout notices at night must not also silence the job that pays them.
    /* The currency the worker's earnings page is SHOWN in (utils/fxRates.js).
       Earnings are always worked out and owed in US dollars; this only
       changes the display, at a public market rate. */
    // Naira by default (the owner's call); EUR/GBP stay in the enum only so a
    // choice saved while they were offered still validates. utils/fxRates.js.
    displayCurrency: { type: String, enum: ['NGN', 'USD', 'EUR', 'GBP'], default: 'NGN' },
    notificationPrefs: {
      newJobs: { type: Boolean, default: true },
      payouts: { type: Boolean, default: true },
      // Messages from a client on a job this worker is already doing. Kept
      // apart from newJobs on purpose — turning down new work is not the same
      // as ignoring the client you are currently working for.
      messages: { type: Boolean, default: true },
    },
    // Fraud / quality flags raised by clients in reviews. High flag counts push
    // a worker down the ranking and surface them for admin review.
    flags: {
      paymentDiversion: { type: Number, default: 0 },
      impolite: { type: Number, default: 0 },
    },

    /* ── Where this worker's payouts land ──────────────────────────────────
       Collected AFTER approval, never on the application form. An applicant
       who is never hired should never have handed us their bank details in
       the first place: it is a liability we would be holding for nothing, on
       people we have no relationship with.

       WHAT IS AND IS NOT STORED. The account number is encrypted at rest
       (AES-256-GCM, utils/fieldCrypto) and `select: false`; day to day the
       code reads `accountLast4`, which is all any screen needs. Paystack
       holds the real details behind `recipientCode` — the same idea as a card
       vault, in the paying-out direction — so a transfer never needs the
       plaintext at all.

       `accountName` is what the BANK returned for that number, never what the
       worker typed. That distinction is the whole anti-fraud value of it: it
       is an independent statement of who owns the account, which is why
       `nameMatchesWorker` can mean anything.

       DELIBERATELY NOT COLLECTED: BVN. Paystack does not need one to pay a
       NUBAN account, so holding the BVN of every worker would be a large
       standing liability bought for no operational gain. If a rail ever
       genuinely requires it, add it then, encrypted, and not before.

       `country` and `method` exist so this is not Nigeria-shaped forever: a
       second payout rail becomes another `method`, not a migration. */
    payout: {
      status: {
        type: String,
        enum: ['not_started', 'pending_review', 'verified', 'on_hold', 'rejected'],
        default: 'not_started',
        index: true,
      },
      country: { type: String, default: 'NG' },
      method: { type: String, default: 'bank_transfer_ng' },

      bankName: { type: String, trim: true, maxlength: 120 },
      bankCode: { type: String, trim: true, maxlength: 20 },
      accountLast4: { type: String, trim: true, maxlength: 4 },
      accountNumberEncrypted: { type: String, select: false },
      // The name the BANK gave for this account — not the one they typed.
      accountName: { type: String, trim: true, maxlength: 160 },
      // Whether that name looks like this worker. A mismatch is not always
      // fraud (a spouse's or parent's account is common and legitimate), so it
      // routes to a human instead of being blocked outright.
      nameMatchesWorker: { type: Boolean },

      // Paystack's token for the stored bank details.
      recipientCode: { type: String, select: false },

      verifiedAt: { type: Date },
      updatedAtByWorker: { type: Date },

      /* THE CHANGE HOLD, and it is the most important field here.

         The attack this exists for: somebody gets into a worker's portal
         session or guesses their PIN, swaps the bank account, waits for the
         next payout run, and the worker's month lands somewhere else. The PIN
         re-entry on a change raises the bar; this is what makes the attack
         survivable. For 48 hours after any change to these details, payout
         runs skip this worker, and the worker is told about the change by
         email and SMS the moment it happens — through channels an attacker
         holding a session does not control. That window is the difference
         between "we caught it" and "the money is gone". */
      holdUntil: { type: Date },

      /* Every change, forever. Who, when, from where, and what it went from
         and to (last four only). This is what answers "when did this account
         change, and was it before or after the payout that went missing" —
         a question that has no answer at all without a log. */
      history: {
        type: [{
          at: { type: Date, default: Date.now },
          action: { type: String },     // set | changed | verified | held | released | rejected
          by: { type: String },         // 'worker' or an admin email
          bankName: String,
          accountLast4: String,
          ip: String,
          note: String,
        }],
        default: [],
        select: false,
      },
    },
  },
  { timestamps: true }
);

workerSchema.index({ profession: 1, isActive: 1 });
workerSchema.index({ state: 1 });
// Smart ranking: best-rated, most-experienced workers first.
workerSchema.index({ 'rating.avg': -1, jobsCompleted: -1 });

workerSchema.statics.PROFESSIONS = PROFESSIONS;

// Set (and hash) the worker's PIN. Keep it short-numeric-friendly but allow
// alphanumerics; enforce a minimum length at the controller layer.
workerSchema.methods.setPin = async function (plainPin) {
  this.pinHash = await bcrypt.hash(String(plainPin), 12);
  // Sessions issued before this stop working (middleware/workerAuth): setting
  // a new PIN is how a worker throws out whoever had their session.
  this.pinChangedAt = new Date();
  this.accessEnabled = true;
};

workerSchema.methods.correctPin = async function (candidatePin) {
  if (!this.pinHash) return false;
  return bcrypt.compare(String(candidatePin), this.pinHash);
};

/**
 * Spend the same time comparing when there is nothing to compare against.
 *
 * A sign-in for a Worker Number that exists costs a bcrypt round; one that does
 * not used to return immediately. That gap answers "is this Worker Number
 * real?" to anyone with a stopwatch, without their knowing the PIN — which is
 * the existence oracle Rule 7 forbids. Always returns false.
 *
 * The hash is of a value nothing can be set to: PIN_RE allows only
 * alphanumerics, so no real PIN can ever match it.
 */
const DUMMY_PIN_HASH = bcrypt.hashSync('\x00 no such worker \x00', 12);
workerSchema.statics.burnPinComparison = async function (candidatePin) {
  await bcrypt.compare(String(candidatePin), DUMMY_PIN_HASH);
  return false;
};

const Worker = mongoose.model('Worker', workerSchema);
module.exports = Worker;
