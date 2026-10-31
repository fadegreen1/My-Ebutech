// models/Client.js
// A client account for the EBUTECH app.
//
// Accounts are OPTIONAL by design. The whole booking flow works without one —
// you book, you get a tracking code, you track it. An account only adds
// convenience: your bookings follow you to a new phone, your addresses are
// saved, and your history survives a reinstall.
//
// Identity is EITHER a phone number verified by a one-time code (the primary
// path — every Nigerian user has a phone and bookings already carry one) OR a
// Google account verified by an ID token from the Google sign-in SDK. No
// password: there is nothing here worth the support burden of password resets,
// and both OTP and Google ID tokens are strictly harder to phish reuse out of.
//
// A single account can be reached by either identity — if the Google email
// matches an existing phone-verified client, we link the googleId to that same
// row rather than creating a duplicate. See clientAuthController.googleSignIn.

'use strict';

const mongoose = require('mongoose');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const clientSchema = new mongoose.Schema(
  {
    // E.164 without the '+' (2348012345678). Unique when set — one account per
    // number. Optional so Google-first accounts can exist without a phone until
    // the user adds one (they'll be prompted at first booking).
    phone: {
      type: String,
      trim: true,
    },
    phoneVerifiedAt: { type: Date, default: null },
    /** When the password was last set; older sessions are refused. */
    passwordChangedAt: { type: Date, default: null },

    fullName: { type: String, trim: true, maxlength: 120 },

    // Email is now the PRIMARY identity for app accounts (sign up / sign in with
    // email + password, or Google). Unique when set; sparse so the legacy
    // phone-only / Google-only rows that never had an email don't collide on
    // null. (If pre-existing data holds duplicate emails, the unique index will
    // surface them on build — expected, and rare given Google linking.)
    email: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: 200,
    },
    emailVerifiedAt: { type: Date, default: null },
    // Profile photo. Either Google's `picture` (set at sign-in) or one the
    // client uploaded themselves via POST /api/client/me/photo.
    avatarUrl: { type: String, trim: true, maxlength: 500 },
    // Cloudinary id for a self-uploaded photo, so replacing one can clean up
    // the last. Never sent to a client — it is an internal storage handle.
    avatarPublicId: { type: String, trim: true, maxlength: 300, select: false },

    // ── Password (email sign-in) ─────────────────────────────────────────────
    // bcrypt hash, never selected by default — same handling as worker PINs and
    // admin passwords. Optional: Google-only accounts have none until the user
    // sets one via the reset flow.
    passwordHash: { type: String, select: false },
    // Emailed 6-digit reset code (hash only), mirroring the OTP fields below.
    pwdResetHash: { type: String, select: false },
    pwdResetExpires: { type: Date, select: false },
    pwdResetAttempts: { type: Number, default: 0, select: false },
    pwdResetSentAt: { type: Date, select: false },

    // Emailed 6-digit code to confirm the account's email address. The magic
    // link in the same email carries a signed JWT instead, so it needs no
    // storage here. Same hash scheme as the OTP / reset code.
    emailVerifyHash: { type: String, select: false },
    emailVerifyExpires: { type: Date, select: false },
    emailVerifyAttempts: { type: Number, default: 0, select: false },
    emailVerifySentAt: { type: Date, select: false },

    // ── Google sign-in ──────────────────────────────────────────────────────
    // `googleId` is Google's stable `sub` claim from the verified ID token.
    // Using the sub (not email) as the key means an account survives the user
    // changing their Google email address. Sparse-unique so most accounts (OTP-
    // only) can leave it unset without conflicting on a null value.
    googleId: {
      type: String,
      trim: true,
    },
    googleEmailVerifiedAt: { type: Date, default: null },

    // ── Google OAuth handoff (browser-mediated flow) ─────────────────────────
    // The app can't complete Google OAuth itself in Expo Go (Google rejects the
    // exp:// redirect). So the backend runs the whole flow against its own
    // stable HTTPS callback, then hands the app a *one-time* code to swap for a
    // real session token. We store only the hash of that code, with a short
    // expiry, and clear it the instant it's redeemed — single use, like an OTP.
    oauthExchangeHash: { type: String, select: false },
    oauthExchangeExpires: { type: Date, select: false },
    oauthExchangeWasNew: { type: Boolean, select: false },

    // Saved addresses so a repeat booking is two taps, not a form.
    addresses: [
      {
        _id: false,
        id: { type: String, default: () => crypto.randomUUID() },
        label: { type: String, trim: true, maxlength: 40 },   // Home, Office…
        address: { type: String, trim: true, required: true, maxlength: 300 },
        state: { type: String, trim: true, maxlength: 60 },
        propertyType: { type: String, trim: true, maxlength: 60 },
        isDefault: { type: Boolean, default: false },
      },
    ],

    // ── Login (OTP) ─────────────────────────────────────────────────────────
    // Only the hash of the code is stored, the same way arrival codes and
    // worker setup tokens are handled elsewhere in this codebase.
    otpHash: { type: String, select: false },
    otpExpires: { type: Date, select: false },
    otpAttempts: { type: Number, default: 0, select: false },
    // Rate limits the *sending* of codes, independent of the IP-based limiter,
    // so one number can't be used to spam SMS from many IPs.
    otpSentAt: { type: Date, select: false },
    otpSendCount: { type: Number, default: 0, select: false },

    lastLogin: { type: Date },

    // Push devices for this account. Booking-scoped tokens still exist for
    // signed-out users; these are the account-wide ones.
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

    /* THE SHOP BASKET, so it follows the person from the app to the website
       and back. Ids and quantities only: a basket is a wish list, and what it
       costs is priced by the server from the product rows every time it is
       read (utils/shopPricing). Not selected unless asked for. */
    shopCart: {
      type: [{
        _id: false,
        product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
        qty: { type: Number, min: 1, max: 20, required: true },
      }],
      default: [],
      select: false,
    },

    // What this client wants to be notified about. Checked in utils/push.js
    // before a push is sent, so turning one off actually stops the send rather
    // than merely hiding it in the app.
    //
    // Everything defaults to on: an existing account that has never opened the
    // screen must keep getting the job updates it already relies on. Offers is
    // the one exception — opting people into marketing by default is not how we
    // want to treat them, and nothing sends it yet.
    notificationPrefs: {
      jobUpdates: { type: Boolean, default: true },
      payments: { type: Boolean, default: true },
      // Messages from the assigned professional on the job thread. Its own
      // switch rather than folded into jobUpdates: someone who has muted
      // progress pings still wants to hear that the person doing their job
      // asked them a question.
      messages: { type: Boolean, default: true },
      offers: { type: Boolean, default: false },
    },

    isActive: { type: Boolean, default: true },
    // Soft delete, so an account deletion doesn't orphan the job/payment
    // records we're legally required to retain.
    isDeleted: { type: Boolean, default: false, select: false },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// ── Unique-but-optional identities ──────────────────────────────────────────
// phone, email and googleId are each unique *when present*, and most accounts
// legitimately omit at least one: an email sign-up has no phone and no
// googleId. Declared here as partial indexes rather than `unique: true` on the
// field, because a plain unique index treats "absent" as null and then permits
// only ONE document without the field — the first account saves and every one
// after it fails with a duplicate-key error.
//
// A partial filter is used instead of `sparse` because sparse only skips
// missing fields; a field explicitly set to null is still indexed. Matching on
// `$type: 'string'` covers both.
//
// Changing these options does not repair an index that already exists —
// Mongoose issues createIndex, MongoDB answers IndexOptionsConflict, and the
// old definition survives. utils/repairClientIndexes.js drops the stale one at
// startup so the definition below can actually take effect.
const uniqueWhenPresent = (field) =>
  clientSchema.index(
    { [field]: 1 },
    { unique: true, partialFilterExpression: { [field]: { $type: 'string' } } }
  );

uniqueWhenPresent('phone');
uniqueWhenPresent('email');
uniqueWhenPresent('googleId');

// Hide deleted accounts from every ordinary query, matching the pattern used
// by ContactInquiry.
clientSchema.pre(/^find/, function (next) {
  if (!this.getOptions().withDeleted) this.where({ isDeleted: { $ne: true } });
  next();
});

/** Hash an OTP the same way the rest of the codebase hashes short secrets. */
clientSchema.statics.hashOtp = function (code) {
  return crypto.createHash('sha256').update(String(code)).digest('hex');
};

/** Issue a fresh 6-digit OTP, store its hash, and return the plaintext. */
clientSchema.methods.setOtp = function (ttlMinutes = 10) {
  const code = String(crypto.randomInt(100000, 1000000));
  this.otpHash = this.constructor.hashOtp(code);
  this.otpExpires = new Date(Date.now() + ttlMinutes * 60 * 1000);
  this.otpAttempts = 0;
  return code;
};

/** Constant-time-ish check of a supplied OTP against the stored hash. */
clientSchema.methods.checkOtp = function (code) {
  if (!this.otpHash || !this.otpExpires) return false;
  if (this.otpExpires.getTime() < Date.now()) return false;
  const a = Buffer.from(this.constructor.hashOtp(code));
  const b = Buffer.from(this.otpHash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

clientSchema.methods.clearOtp = function () {
  this.otpHash = undefined;
  this.otpExpires = undefined;
  this.otpAttempts = 0;
};

/** Hash for the one-time Google OAuth handoff code — same scheme as the OTP. */
clientSchema.statics.hashOauthCode = function (code) {
  return crypto.createHash('sha256').update(String(code)).digest('hex');
};

// ── Password (email sign-in) ─────────────────────────────────────────────────
/**
 * Hash and store a new password.
 *
 * Cost 10, not 12. `bcryptjs` is a pure-JavaScript implementation (no native
 * bindings), and this runs on a shared-CPU free tier — each extra cost factor
 * doubles the work, so 12 can take tens of seconds there and push a sign-up
 * past the client's request timeout, which reads as "loading forever". 10 is
 * ~4x faster and still the widely used default for consumer passwords.
 * Override with BCRYPT_COST once the service has real CPU.
 */
const BCRYPT_COST = Math.min(Math.max(parseInt(process.env.BCRYPT_COST, 10) || 10, 8), 14);

clientSchema.methods.setPassword = async function (plain) {
  this.passwordHash = await bcrypt.hash(String(plain), BCRYPT_COST);
  // Sessions issued before this moment stop working (middleware/clientAuth):
  // a reset is how somebody throws out whoever stole their session.
  this.passwordChangedAt = new Date();
};

/** Verify a candidate password. Always false when no password is set. */
clientSchema.methods.checkPassword = async function (plain) {
  if (!this.passwordHash) return false;
  return bcrypt.compare(String(plain), this.passwordHash);
};

/** Issue a 6-digit password-reset code, store its hash + expiry, return plaintext. */
clientSchema.methods.setPwdReset = function (ttlMinutes = 15) {
  const code = String(crypto.randomInt(100000, 1000000));
  this.pwdResetHash = this.constructor.hashOtp(code);
  this.pwdResetExpires = new Date(Date.now() + ttlMinutes * 60 * 1000);
  this.pwdResetAttempts = 0;
  return code;
};

/** Constant-time check of a supplied reset code against the stored hash. */
clientSchema.methods.checkPwdReset = function (code) {
  if (!this.pwdResetHash || !this.pwdResetExpires) return false;
  if (this.pwdResetExpires.getTime() < Date.now()) return false;
  const a = Buffer.from(this.constructor.hashOtp(code));
  const b = Buffer.from(this.pwdResetHash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

clientSchema.methods.clearPwdReset = function () {
  this.pwdResetHash = undefined;
  this.pwdResetExpires = undefined;
  this.pwdResetAttempts = 0;
};

// ── Email verification ───────────────────────────────────────────────────────
/** Issue a 6-digit email-verification code, store its hash + expiry. */
clientSchema.methods.setEmailVerify = function (ttlMinutes = 30) {
  const code = String(crypto.randomInt(100000, 1000000));
  this.emailVerifyHash = this.constructor.hashOtp(code);
  this.emailVerifyExpires = new Date(Date.now() + ttlMinutes * 60 * 1000);
  this.emailVerifyAttempts = 0;
  return code;
};

clientSchema.methods.checkEmailVerify = function (code) {
  if (!this.emailVerifyHash || !this.emailVerifyExpires) return false;
  if (this.emailVerifyExpires.getTime() < Date.now()) return false;
  const a = Buffer.from(this.constructor.hashOtp(code));
  const b = Buffer.from(this.emailVerifyHash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

clientSchema.methods.clearEmailVerify = function () {
  this.emailVerifyHash = undefined;
  this.emailVerifyExpires = undefined;
  this.emailVerifyAttempts = 0;
};

/**
 * Mint a one-time handoff code for the browser-mediated Google flow, store its
 * hash + a short expiry, remember whether this sign-in created the account, and
 * return the plaintext (which only ever travels back to *our* app deep link).
 */
clientSchema.methods.setOauthExchange = function (isNew, ttlSeconds = 120) {
  const code = crypto.randomBytes(32).toString('hex');
  this.oauthExchangeHash = this.constructor.hashOauthCode(code);
  this.oauthExchangeExpires = new Date(Date.now() + ttlSeconds * 1000);
  this.oauthExchangeWasNew = !!isNew;
  return code;
};

clientSchema.methods.clearOauthExchange = function () {
  this.oauthExchangeHash = undefined;
  this.oauthExchangeExpires = undefined;
  this.oauthExchangeWasNew = undefined;
};

module.exports = mongoose.model('Client', clientSchema);
