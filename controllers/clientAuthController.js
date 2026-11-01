// controllers/clientAuthController.js
// Client accounts for the EBUTECH app: phone + one-time code, OR Google ID
// token from the Google sign-in SDK.
//
// Design notes worth knowing before changing anything here:
//
//  • Accounts are optional in the booking flow — this only adds a synced
//    history, saved addresses, and account-wide push.
//  • No passwords. Identity is either a phone number verified by OTP, or a
//    Google account verified by a signed ID token, or both (linked).
//  • `requestOtp` always answers the same way whether or not the number has an
//    account, so it can't be used to test which numbers are EBUTECH customers.
//  • Existing bookings are claimed by *phone number match*, which is the same
//    number we just proved the user controls. This is why the OTP matters: it
//    is what stops someone typing a stranger's number and inheriting their
//    booking history.
//  • The Google sign-in path uses `googleId` (Google's stable `sub` claim) as
//    the primary key, with a defensive fall-back to a *phone-verified* email
//    match for linking. It never links to an unverified-phone row — that would
//    let anyone with a matching email address claim it.

'use strict';

const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const Client = require('../models/Client');
const ContactInquiry = require('../models/ContactInquiry');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const { photoUrls } = require('../utils/cloudinary');
const siteConfig = require('../utils/siteConfig');
const { sendSms, normalizeNgPhone, smsEnabled } = require('../utils/sms');
const { emailEnabled } = require('../utils/email');
/* Client email goes through the one policy table (E-1), including the security
   mail — which is marked `exempt` THERE rather than routed around the gate, so
   the exemption is visible to whoever reads it next. */
const { notifyClientEvent } = require('../utils/clientNotify');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MIN_PASSWORD = 8;
const PWD_RESET_TTL_MIN = 15;
const EMAIL_VERIFY_TTL_MIN = 30;

/**
 * Mint a fresh email-verification code + magic link on `client` and email them.
 * The link carries a stateless signed token so it works from any device; the
 * code is for typing into the app. Best-effort delivery — never throws. The
 * caller is responsible for `client.save()` (this sets fields on the doc).
 */
function issueEmailVerification(client, req) {
  const code = client.setEmailVerify(EMAIL_VERIFY_TTL_MIN);
  client.emailVerifySentAt = new Date();
  // THE ADDRESS IS IN THE TOKEN. A link proves control of the inbox it was
  // sent to, and only that one: without it, a link mailed to an old address
  // would verify whatever address the account holds by the time it is
  // clicked, including one the person never had access to.
  const token = jwt.sign({ id: String(client._id), purpose: 'email_verify', email: client.email }, process.env.JWT_SECRET, {
    expiresIn: '2d',
  });
  const link = siteConfig.url(`/api/client/auth/verify-email/link?token=${encodeURIComponent(token)}`, req);
  if (emailEnabled()) {
    notifyClientEvent('email_verification', { clientEmail: client.email, mail: { name: client.fullName, email: client.email, code, link, minutes: EMAIL_VERIFY_TTL_MIN } })
      .catch((e) => logger.warn(`Verification email failed: ${e.message}`));
  } else {
    logger.warn(`Email not configured, verification code for ${client.email} is ${code} (dev only)`);
  }
}

// A single OAuth2Client is enough — verifyIdToken accepts an array of allowed
// audiences so we can accept tokens from any of our configured platform client
// IDs (iOS, Android, web) without needing one instance per platform.
const GOOGLE_AUDIENCES = String(process.env.GOOGLE_CLIENT_ID || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const googleAuthClient = new OAuth2Client();
function googleSignInEnabled() {
  return GOOGLE_AUDIENCES.length > 0;
}

// ── Browser-mediated Google OAuth (the flow the app actually uses) ───────────
// Google rejects the exp:// redirect Expo Go hands out, and the auth.expo.io
// proxy is deprecated. So the app opens `/auth/google/start` in a browser, the
// backend runs the whole OAuth code flow against its own stable HTTPS callback,
// and hands the app back a one-time code to exchange for a session token.
//
// This needs a *Web* OAuth client (id + secret), distinct from the native
// client IDs used only to verify app-side ID tokens. Falls back to the first
// GOOGLE_CLIENT_ID audience when a dedicated web id isn't set separately.
// Accept either naming. GOOGLE_OAUTH_* is the documented pair, but the obvious
// name to reach for alongside an existing GOOGLE_CLIENT_ID is GOOGLE_CLIENT_SECRET
// — and a secret set under that name being silently ignored is indistinguishable
// from "Google is broken": the flag stays false and the app hides the button.
// So read both, and let the explicit GOOGLE_OAUTH_* win when it's set.
const OAUTH_CLIENT_ID = String(
  process.env.GOOGLE_OAUTH_CLIENT_ID || GOOGLE_AUDIENCES[0] || ''
).trim();
const OAUTH_CLIENT_SECRET = String(
  process.env.GOOGLE_OAUTH_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || ''
).trim();

function googleOAuthEnabled() {
  return Boolean(OAUTH_CLIENT_ID && OAUTH_CLIENT_SECRET);
}

// The redirect URI Google calls back on. It MUST be byte-for-byte identical in
// the auth request and the token exchange, and match what's registered in the
// Google console.
//
// It's built from the *origin the app actually called* (the app talks to the
// API's Render host directly, which differs from the marketing canonical
// origin), so /start and /callback always agree and the URL is guaranteed
// reachable. An explicit env override wins when set; canonical origin is the
// last resort.
function googleCallbackUrl(req) {
  const override = String(process.env.GOOGLE_OAUTH_REDIRECT_ORIGIN || '').trim().replace(/\/+$/, '');
  let origin = override;
  if (!origin && req && typeof req.get === 'function') {
    const host = req.get('host');
    if (host) {
      // Render terminates TLS at its proxy, so trust the forwarded protocol.
      const proto = String(req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
      origin = `${proto}://${host}`;
    }
  }
  if (!origin) origin = siteConfig.canonicalOrigin(req);
  return `${origin}/api/client/auth/google/callback`;
}

// Only our own app is allowed as a post-sign-in redirect target — never an
// arbitrary URL, or the callback becomes an open redirect that leaks the
// one-time code. Expo Go uses exp://, a store build uses the ebutech:// scheme.
function isAllowedAppRedirect(uri) {
  return typeof uri === 'string' && /^(exp|exps|ebutech):\/\//i.test(uri.trim());
}

// The website passes a *path* on our own origin (e.g. "/account") rather than a
// deep link. Restricting to a leading single slash — not "//host" and not a
// "scheme:" — keeps this same-origin only, so it can never be turned into an
// open redirect. The absolute URL is rebuilt from our canonical origin.
function isAllowedWebRedirect(uri) {
  return typeof uri === 'string' && /^\/(?!\/)[^\s\\]*$/.test(uri.trim());
}

// Append a query param to a deep link that may already carry one (exp:// URLs
// often do: exp://host/--/google-auth?foo=bar).
function appendParam(uri, key, value) {
  const sep = uri.includes('?') ? '&' : '?';
  return `${uri}${sep}${key}=${encodeURIComponent(value)}`;
}

const OAUTH_STATE_TTL = '10m';

const COOKIE = 'cjwt';               // separate from admin 'jwt' and worker 'wjwt'
const OTP_TTL_MIN = 10;
const MAX_OTP_ATTEMPTS = 5;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_SENDS_PER_HOUR = 5;

// normalizeNgPhone already guarantees digits-only, but this keeps the regex
// construction obviously safe if that ever changes.
function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function signToken(id) {
  return jwt.sign({ id, kind: 'client' }, process.env.JWT_SECRET, {
    expiresIn: process.env.CLIENT_JWT_EXPIRES_IN || '90d', // long — it's a consumer app
  });
}

function sendToken(res, client) {
  const token = signToken(client._id);
  res.cookie(COOKIE, token, {
    expires: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
  });
  // A readable (non-httpOnly) display cookie so the server-rendered navbar can
  // greet the signed-in user by name without a DB hit on every page. It is for
  // display only and never trusted for auth — the httpOnly cjwt above is the
  // session. Sanitised and length-capped; refreshed on every token issue and on
  // profile edits (see updateMe), cleared on logout.
  setNameCookie(res, client);
  return token;
}

// First name for the greeting, from the profile name, else the email local
// part. Stripped to letters/spaces/hyphen/apostrophe so it is safe to render.
function displayName(client) {
  const fromName = String(client.fullName || '').trim().split(/\s+/)[0];
  const base = fromName || String(client.email || '').split('@')[0] || '';
  return base.replace(/[^\p{L}\s'-]/gu, '').trim().slice(0, 40);
}

function setNameCookie(res, client) {
  res.cookie('cname', displayName(client), {
    expires: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
    httpOnly: false,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
  });
}

function clearNameCookie(res) {
  res.cookie('cname', '', { expires: new Date(Date.now() + 5000), httpOnly: false });
}

function clientView(c) {
  // The circle and the viewer each get the size they draw (utils/cloudinary
  // photoUrls). `avatarUrl` stays the stored value, for older app builds.
  const photo = photoUrls(c.avatarUrl, 160);
  return {
    id: c._id,
    phone: c.phone || null,
    fullName: c.fullName || null,
    email: c.email || null,
    avatarUrl: c.avatarUrl || null,
    avatarThumbUrl: photo.thumb,
    avatarFullUrl: photo.full,
    emailVerified: Boolean(c.emailVerifiedAt),
    hasPassword: Boolean(c.passwordHash),
    hasGoogle: Boolean(c.googleId),
    hasPhone: Boolean(c.phone && c.phoneVerifiedAt),
    // Defaults spelled out rather than passed through: an account created
    // before this field existed has no subdocument, and the app must not read
    // that as "everything is off".
    notificationPrefs: {
      jobUpdates: (c.notificationPrefs && c.notificationPrefs.jobUpdates) !== false,
      payments: (c.notificationPrefs && c.notificationPrefs.payments) !== false,
      messages: (c.notificationPrefs && c.notificationPrefs.messages) !== false,
      offers: Boolean(c.notificationPrefs && c.notificationPrefs.offers),
    },
    addresses: (c.addresses || []).map((a) => ({
      id: a.id, label: a.label, address: a.address,
      state: a.state, propertyType: a.propertyType, isDefault: !!a.isDefault,
    })),
    createdAt: c.createdAt,
    /* WHAT THIS ACCOUNT MAY USE, decided on the server (utils/ebupayAccess.js,
       EBUPAY_ALLOWED_EMAILS and PAYSTACK_TRANSFER_ENABLED on Render). The app
       and the website hide EBUPAY and Pay with Transfer unless these say
       true; the server refuses them either way. */
    features: require('../utils/ebupayAccess').featuresFor(c),
  };
}

/**
 * POST /api/client/auth/request-otp   { phone }
 * Always returns the same 200 — never reveals whether the number is known.
 */
exports.requestOtp = async (req, res, next) => {
  try {
    const phone = normalizeNgPhone((req.body && req.body.phone) || '');
    const generic = {
      status: 'success',
      message: 'If that number can receive SMS, we have sent you a 6-digit code.',
      data: { expiresInMinutes: OTP_TTL_MIN },
    };
    if (!phone) {
      return next(new AppError('Enter a valid Nigerian phone number.', 400));
    }

    let client = await Client.findOne({ phone })
      .select('+otpHash +otpExpires +otpAttempts +otpSentAt +otpSendCount');
    if (!client) client = new Client({ phone });

    // Per-number throttle, independent of the IP limiter on the route.
    const now = Date.now();
    const lastSent = client.otpSentAt ? client.otpSentAt.getTime() : 0;
    if (now - lastSent < RESEND_COOLDOWN_MS) {
      return next(new AppError('Please wait a moment before requesting another code.', 429));
    }
    if (now - lastSent < 60 * 60 * 1000 && (client.otpSendCount || 0) >= MAX_SENDS_PER_HOUR) {
      return next(new AppError('Too many codes requested. Please try again later.', 429));
    }
    client.otpSendCount = (now - lastSent < 60 * 60 * 1000) ? (client.otpSendCount || 0) + 1 : 1;
    client.otpSentAt = new Date();

    const code = client.setOtp(OTP_TTL_MIN);
    await client.save();

    await sendSms(phone, `EBUTECH: Your sign-in code is ${code}. It expires in ${OTP_TTL_MIN} minutes. Never share this code with anyone.`)
      .catch(() => {});

    // Without an SMS provider configured there is no way to receive the code,
    // so surface it in the server log for development only. Never in the body.
    if (!smsEnabled()) {
      logger.warn(`SMS not configured. OTP for ${phone} is ${code} (dev only)`);
    }

    logger.info(`Client OTP requested for ${phone.slice(0, 6)}****`);
    res.status(200).json(generic);
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/client/auth/verify-otp   { phone, code }
 * On success: creates the account if new, claims any existing bookings made
 * with this number, and returns a long-lived token.
 */
exports.verifyOtp = async (req, res, next) => {
  try {
    const phone = normalizeNgPhone((req.body && req.body.phone) || '');
    const code = String((req.body && req.body.code) || '').trim();
    if (!phone) return next(new AppError('Enter a valid Nigerian phone number.', 400));
    if (!/^\d{6}$/.test(code)) return next(new AppError('Enter the 6-digit code we sent you.', 400));

    let client = await Client.findOne({ phone })
      .select('+otpHash +otpExpires +otpAttempts +passwordHash');
    if (!client || !client.otpHash) {
      return next(new AppError('That code is not valid. Please request a new one.', 400));
    }
    if ((client.otpAttempts || 0) >= MAX_OTP_ATTEMPTS) {
      return next(new AppError('Too many incorrect attempts. Please request a new code.', 429));
    }
    if (!client.checkOtp(code)) {
      client.otpAttempts = (client.otpAttempts || 0) + 1;
      await client.save();
      return next(new AppError('That code is not valid or has expired.', 400));
    }

    /* THE NUMBER BELONGS TO WHOEVER PROVES IT (NEW-64). A profile phone can be
       typed by anybody, so the row holding this number may be somebody else's
       account that never proved it (an email, password or Google sign-in, and
       no verified phone). Signing the person who just proved the number into
       THAT account would put them inside a stranger's account, and anything
       they booked there in the stranger's hands. So the unproved number is
       taken off that row and the person who proved it gets their own. */
    if (!client.phoneVerifiedAt && (client.email || client.passwordHash || client.googleId)) {
      const squatter = client;
      squatter.phone = undefined;
      squatter.clearOtp();
      await squatter.save();
      logger.warn(`Unproved phone ${phone.slice(0, 6)}**** detached from account ${squatter._id} by an SMS sign-in`);
      client = new Client({ phone });
    }

    const isNew = !client.phoneVerifiedAt;
    client.clearOtp();
    client.phoneVerifiedAt = client.phoneVerifiedAt || new Date();
    client.lastLogin = new Date();

    // Backfill the profile from the most recent booking on this number, so a
    // returning customer doesn't retype what we already know.
    if (!client.fullName || !client.email) {
      // Bookings store the number as the client typed it (0801…, +234801…),
      // so match on the last 10 digits, which are stable across formats.
      const last10 = escapeRegex(phone.slice(-10));
      const match = await ContactInquiry.findOne({ phone: new RegExp(last10 + '$') })
        .sort({ createdAt: -1 }).select('name email').lean().catch(() => null);
      if (match) {
        if (!client.fullName && match.name) client.fullName = match.name;
        if (!client.email && match.email) client.email = match.email;
      }
    }

    await client.save();
    const token = sendToken(res, client);

    logger.info(`Client ${isNew ? 'created' : 'signed in'}: ${phone.slice(0, 6)}****`);
    res.status(200).json({
      status: 'success',
      token,
      data: { client: clientView(client), isNewAccount: isNew },
    });
  } catch (err) {
    next(err);
  }
};

// ── Email + password (the primary identity for app accounts) ─────────────────

/**
 * POST /api/client/auth/register   { email, password, fullName? }
 * Creates an email-identified account and signs the user straight in. No email
 * verification gate — proving inbox control isn't required to start using the
 * app, and the forgot-password flow provides that proof if a password is ever
 * lost. Phone is no longer an identity; it's collected per-booking as contact.
 */
exports.register = async (req, res, next) => {
  try {
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    const password = String((req.body && req.body.password) || '');
    const fullName = String((req.body && req.body.fullName) || '').trim().slice(0, 120);

    if (!EMAIL_RE.test(email)) return next(new AppError('Enter a valid email address.', 400));
    if (password.length < MIN_PASSWORD) {
      return next(new AppError(`Your password must be at least ${MIN_PASSWORD} characters.`, 400));
    }

    // One account per email. Registration can't avoid revealing that an email is
    // already taken — the user needs to know to sign in instead. That's standard
    // and distinct from request-otp / forgot-password, which must never leak.
    const existing = await Client.findOne({ email }).select('+passwordHash');
    if (existing) {
      // An "unclaimed" row: it holds the address but nobody can actually sign
      // in as it — no password, no Google link, no verified email, no verified
      // phone. These are left behind by a sign-up that half-failed (the row
      // saved, the response did not), and they are a dead end: registering
      // says the email is taken, signing in says the password is wrong, and
      // resetting mails a code to an inbox with nothing to reset. Let this
      // registration complete the row instead of refusing it.
      //
      // Anything a real person could sign in with disqualifies it, so this can
      // never take over an account someone is using.
      const unclaimed =
        !existing.passwordHash &&
        !existing.googleId &&
        !existing.emailVerifiedAt &&
        !existing.phoneVerifiedAt;

      /* THE STANDARD THE OWNER ASKED FOR (X, Facebook): sign-up says plainly
         that the email is taken and offers the way in. It does not say HOW the
         account was made (password or Google). Bulk probing is held off by the
         sign-up limiter, and sign-in's failure stays generic (rule 7). */
      if (!unclaimed) {
        return next(new AppError('This email is already registered. Sign in, or reset your password if you have forgotten it.', 409));
      }

      logger.info(`Claiming unclaimed account row for ${email}`);
      if (fullName) existing.fullName = fullName;
      await existing.setPassword(password);
      existing.lastLogin = new Date();
      issueEmailVerification(existing, req);
      await existing.save();

      const claimedToken = sendToken(res, existing);
      return res.status(201).json({
        status: 'success',
        token: claimedToken,
        data: { client: clientView(existing), isNewAccount: true },
      });
    }

    const client = new Client({ email, fullName: fullName || undefined });
    await client.setPassword(password);
    client.lastLogin = new Date();
    // Signed in immediately, but emailVerifiedAt stays null until they confirm.
    issueEmailVerification(client, req);   // sets fields + fires the email
    await client.save();

    const token = sendToken(res, client);

    logger.info(`Client registered (email): ${email}`);
    res.status(201).json({
      status: 'success',
      token,
      data: { client: clientView(client), isNewAccount: true },
    });
  } catch (err) {
    if (err && err.code === 11000) {
      // Name the index that actually collided. A duplicate on anything other
      // than `email` means an index is treating an absent optional field as a
      // value (see utils/repairClientIndexes.js) — which caps sign-ups at one
      // account and is invisible from the generic message below.
      const field = Object.keys(err.keyValue || {})[0] || 'unknown';
      logger.error(`Register duplicate key on "${field}": ${JSON.stringify(err.keyValue || {})}`);
      if (field !== 'email') {
        return next(new AppError(
          'Something went wrong creating your account. Please try again shortly.', 500,
        ));
      }
      return next(new AppError('This email is already registered. Sign in, or reset your password if you have forgotten it.', 409));
    }
    next(err);
  }
};

/**
 * POST /api/client/auth/login   { email, password }
 * One generic error whether the email is unknown or the password is wrong, so
 * this can't be used to enumerate which emails have accounts.
 */
// A hash of nothing, at the client cost, made once on first use.
let DUMMY;
function dummyHash() {
  const cost = Math.min(Math.max(parseInt(process.env.BCRYPT_COST, 10) || 10, 8), 14); // models/Client.js
  if (!DUMMY) DUMMY = require('bcryptjs').hashSync('not-a-password', cost);
  return DUMMY;
}

exports.login = async (req, res, next) => {
  try {
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    const password = String((req.body && req.body.password) || '');
    if (!EMAIL_RE.test(email) || !password) {
      return next(new AppError('Enter your email and password.', 400));
    }

    const client = await Client.findOne({ email }).select('+passwordHash');
    /* THE SAME WORK EITHER WAY: with no account (or no password on it) there
       was no bcrypt compare, and the faster answer said which emails have an
       EBUTECH account (rule 7). A dummy compare at the same cost evens it. */
    let ok = false;
    if (client && client.passwordHash) ok = await client.checkPassword(password);
    else await require('bcryptjs').compare(password, dummyHash()).catch(() => false);
    if (!ok) {
      // Deliberately identical whether the email is unknown, the password is
      // wrong, or the account has no password because it was created through
      // Google — branching here would turn this into an account-existence
      // oracle (rule 7).
      //
      // ONE SHORT SENTENCE (the owner's ask). It used to add "If you signed up
      // with Google, use the Google button below", which read as a hint about
      // THIS account and was a paragraph where a line does. The two ways back
      // are already on the screen under it: Continue with Google, and Forgot
      // password, which emails a code to any account and so also SETS a first
      // password on one made with Google.
      return next(new AppError('Incorrect email or password.', 401));
    }

    client.lastLogin = new Date();
    await client.save();
    const token = sendToken(res, client);

    logger.info(`Client signed in (email): ${email}`);
    res.status(200).json({
      status: 'success',
      token,
      data: { client: clientView(client), isNewAccount: false },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/client/auth/forgot-password   { email }
 * Always the same 200, whether or not the email has an account — never an
 * oracle for who has an EBUTECH account (rule 7). A code is emailed only when a
 * real account exists, throttled to one per minute per account.
 */
exports.forgotPassword = async (req, res, next) => {
  try {
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    const generic = {
      status: 'success',
      message: 'If that email has an account, we have sent a reset code.',
      data: { expiresInMinutes: PWD_RESET_TTL_MIN },
    };
    if (!EMAIL_RE.test(email)) return res.status(200).json(generic);

    const client = await Client.findOne({ email }).select('+pwdResetSentAt');
    if (client) {
      const now = Date.now();
      const last = client.pwdResetSentAt ? client.pwdResetSentAt.getTime() : 0;
      if (now - last >= 60 * 1000) {
        const code = client.setPwdReset(PWD_RESET_TTL_MIN);
        client.pwdResetSentAt = new Date();
        await client.save();
        if (emailEnabled()) {
          notifyClientEvent('password_reset', { clientEmail: email, mail: { name: client.fullName, email, code, minutes: PWD_RESET_TTL_MIN } })
            .catch((e) => logger.warn(`Reset email failed: ${e.message}`));
        } else {
          logger.warn(`Email not configured, reset code for ${email} is ${code} (dev only)`);
        }
      }
    }

    res.status(200).json(generic);
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/client/auth/reset-password   { email, code, password }
 * Verifies the emailed code, sets the new password, and signs the user in.
 * Controlling the inbox proves the email, so we mark it verified here too.
 */
exports.resetPassword = async (req, res, next) => {
  try {
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    const code = String((req.body && req.body.code) || '').trim();
    const password = String((req.body && req.body.password) || '');
    if (!EMAIL_RE.test(email) || !/^\d{6}$/.test(code)) {
      return next(new AppError('Enter the 6-digit code we emailed you.', 400));
    }
    if (password.length < MIN_PASSWORD) {
      return next(new AppError(`Your password must be at least ${MIN_PASSWORD} characters.`, 400));
    }

    const client = await Client.findOne({ email })
      .select('+pwdResetHash +pwdResetExpires +pwdResetAttempts');
    if (!client || !client.pwdResetHash) {
      return next(new AppError('That code is not valid. Please request a new one.', 400));
    }
    if ((client.pwdResetAttempts || 0) >= 5) {
      return next(new AppError('Too many incorrect attempts. Please request a new code.', 429));
    }
    if (!client.checkPwdReset(code)) {
      client.pwdResetAttempts = (client.pwdResetAttempts || 0) + 1;
      await client.save();
      return next(new AppError('That code is not valid or has expired.', 400));
    }

    await client.setPassword(password);
    client.clearPwdReset();
    client.emailVerifiedAt = client.emailVerifiedAt || new Date();
    client.lastLogin = new Date();
    await client.save();

    const token = sendToken(res, client);
    logger.info(`Client password reset (email): ${email}`);
    res.status(200).json({
      status: 'success',
      token,
      data: { client: clientView(client), isNewAccount: false },
    });
  } catch (err) {
    next(err);
  }
};

// ── Email verification ───────────────────────────────────────────────────────

/**
 * POST /api/client/auth/verify-email/request   (signed-in client)
 * (Re)sends a verification code + magic link to the account's email. Throttled
 * to one per minute per account, on top of the route limiter.
 */
exports.requestEmailVerify = async (req, res, next) => {
  try {
    const client = await Client.findById(req.client._id).select('+emailVerifySentAt');
    if (!client) return next(new AppError('Session expired. Please sign in again.', 401));
    if (!client.email) return next(new AppError('Add an email to your account first.', 400));
    if (client.emailVerifiedAt) {
      return res.status(200).json({ status: 'success', message: 'Your email is already verified.' });
    }

    const now = Date.now();
    const last = client.emailVerifySentAt ? client.emailVerifySentAt.getTime() : 0;
    if (now - last < 60 * 1000) {
      return next(new AppError('Please wait a moment before requesting another code.', 429));
    }

    issueEmailVerification(client, req);
    await client.save();
    res.status(200).json({
      status: 'success',
      message: 'Verification code sent.',
      data: { expiresInMinutes: EMAIL_VERIFY_TTL_MIN },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/client/auth/verify-email/confirm   { code }   (signed-in client)
 * Confirms the emailed code and marks the account's email verified.
 */
exports.confirmEmailVerify = async (req, res, next) => {
  try {
    const code = String((req.body && req.body.code) || '').trim();
    if (!/^\d{6}$/.test(code)) return next(new AppError('Enter the 6-digit code we emailed you.', 400));

    const client = await Client.findById(req.client._id)
      .select('+emailVerifyHash +emailVerifyExpires +emailVerifyAttempts');
    if (!client) return next(new AppError('Session expired. Please sign in again.', 401));
    if (client.emailVerifiedAt) {
      return res.status(200).json({ status: 'success', data: { client: clientView(client) } });
    }
    if (!client.emailVerifyHash) {
      return next(new AppError('That code is not valid. Please request a new one.', 400));
    }
    if ((client.emailVerifyAttempts || 0) >= 5) {
      return next(new AppError('Too many incorrect attempts. Please request a new code.', 429));
    }
    if (!client.checkEmailVerify(code)) {
      client.emailVerifyAttempts = (client.emailVerifyAttempts || 0) + 1;
      await client.save();
      return next(new AppError('That code is not valid or has expired.', 400));
    }

    client.emailVerifiedAt = new Date();
    client.clearEmailVerify();
    await client.save();

    logger.info(`Client email verified: ${client.email}`);
    res.status(200).json({ status: 'success', data: { client: clientView(client) } });
  } catch (err) {
    next(err);
  }
};

/** A small branded HTML page for the magic-link result (opened in a browser). */
function verifyResultPage({ ok, title, message }) {
  const accent = ok ? '#1FA45C' : '#D64545';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${title} | EBUTECH</title></head>
<body style="margin:0;background:#f5f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="max-width:460px;margin:12vh auto;padding:0 20px;">
    <div style="background:#fff;border-radius:16px;padding:40px 32px;text-align:center;">
      <div style="display:inline-block;background:#1d1d1f;color:#c8891a;font-weight:800;font-size:14px;letter-spacing:0.5px;padding:8px 14px;border-radius:8px;">EBUTECH</div>
      <div style="width:64px;height:64px;border-radius:50%;background:${accent}1a;margin:28px auto 20px;line-height:64px;font-size:30px;color:${accent};">${ok ? '&#10003;' : '&#33;'}</div>
      <h1 style="margin:0 0 10px;font-size:22px;color:#1d1d1f;">${title}</h1>
      <p style="margin:0;font-size:15px;color:#6e6e73;line-height:1.6;">${message}</p>
    </div>
  </div>
</body></html>`;
}

/**
 * GET /api/client/auth/verify-email/link?token=…
 * The magic link from the verification email. Verifies the signed token and
 * marks the email verified, then shows a plain confirmation page. Idempotent —
 * clicking twice is harmless.
 */
exports.verifyEmailLink = async (req, res) => {
  const token = String((req.query && req.query.token) || '');
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (!decoded || decoded.purpose !== 'email_verify' || !decoded.id) {
      return res.status(400).send(verifyResultPage({
        ok: false, title: 'Link not valid',
        message: 'This verification link is not valid. Open the EBUTECH app and resend it.',
      }));
    }
    const client = await Client.findById(decoded.id);
    if (!client) {
      return res.status(400).send(verifyResultPage({
        ok: false, title: 'Link not valid',
        message: 'We could not find this account. Open the EBUTECH app and resend the email.',
      }));
    }
    // Sent to a different address from the one the account holds now (the
    // email was changed after it went out), or minted before links carried
    // the address at all: it proves nothing about the current inbox.
    if (!decoded.email || String(decoded.email).toLowerCase() !== String(client.email || '').toLowerCase()) {
      return res.status(400).send(verifyResultPage({
        ok: false, title: 'Link out of date',
        message: 'This link was sent to a different email address. Open the EBUTECH app and resend it.',
      }));
    }
    if (!client.emailVerifiedAt) {
      client.emailVerifiedAt = new Date();
      client.clearEmailVerify();
      await client.save();
      logger.info(`Client email verified via link: ${client.email}`);
    }
    return res.status(200).send(verifyResultPage({
      ok: true, title: 'Email verified',
      message: 'Your email is confirmed. You can return to the EBUTECH app and start booking.',
    }));
  } catch (err) {
    return res.status(400).send(verifyResultPage({
      ok: false, title: 'Link expired',
      message: 'This verification link has expired. Open the EBUTECH app and resend it.',
    }));
  }
};

/**
 * Find or create the EBUTECH client for a *verified* Google payload, and return
 * `{ client, isNew }`. The caller is responsible for `client.save()`.
 *
 * Matching order — the security-critical part, shared by every Google path so
 * it can never drift between them:
 *   1. googleId (Google's stable `sub`) → same account, straight sign-in.
 *   2. Phone-verified client with the same email → link googleId in place.
 *   3. Otherwise → create a fresh Google-only account (phone can be added later).
 *
 * The `phone-verified only` restriction on step 2 exists so an unclaimed OTP
 * row (someone entered their phone but never verified) can't be silently taken
 * over by a matching email — real accounts only.
 */
function sameEmail(a, b) {
  const x = String(a || '').trim().toLowerCase();
  return Boolean(x) && x === String(b || '').trim().toLowerCase();
}

async function resolveGoogleClient(payload) {
  const googleId = String(payload.sub);
  const email = String(payload.email || '').trim().toLowerCase();
  const name = String(payload.name || '').trim().slice(0, 120);
  const picture = String(payload.picture || '').trim().slice(0, 500);

  // 1. Match by googleId first — the stable identifier that survives an email
  //    change on the Google side.
  let client = await Client.findOne({ googleId });
  let isNew = false;

  // 2. Fall back to matching the email address, and link Google into that same
  //    row. Email is the account identity now, and Google has already told us
  //    (email_verified) that this person controls this address — so an existing
  //    account holding it is theirs.
  //
  //    This used to require `phoneVerifiedAt != null`, from when phone was the
  //    identity. Once accounts became email-first that condition matched almost
  //    nothing, so Google sign-in fell through to "create", collided with the
  //    unique email index, and surfaced as "an account already exists" — locking
  //    people out of their own account.
  if (!client && email) {
    client = await Client.findOne({ email });
    if (client) {
      client.googleId = googleId;
      client.googleEmailVerifiedAt = new Date();
      // The password is deliberately left in place.
      //
      // An earlier version cleared it whenever the account's email was still
      // unverified, on the theory that whoever set it had not proved they owned
      // the address. In practice the overwhelmingly common case is one person
      // who signed up with a password, never clicked the verification mail, and
      // then used the Google button — and silently destroying their password
      // locks them out of their own account with no explanation. That is a
      // certain harm traded against a speculative one.
      //
      // The pre-registration risk it guarded is already contained: an
      // unverified account cannot book, and linking here marks the email
      // verified (below) because Google has just proved ownership.
    }
  }

  // 3. Otherwise, create a new Google-only account. No phone yet — the user
  //    will supply one at first booking (or link it later via OTP).
  if (!client) {
    client = new Client({
      googleId,
      email: email || undefined,
      fullName: name || undefined,
      avatarUrl: picture || undefined,
      googleEmailVerifiedAt: new Date(),
    });
    isNew = true;
  }

  // Fill in any blanks Google gave us that we didn't already have. Never
  // overwrite something the user set themselves — their edited profile wins.
  if (!client.fullName && name) client.fullName = name;
  if (!client.email && email) client.email = email;
  if (!client.avatarUrl && picture) client.avatarUrl = picture;
  if (!client.googleEmailVerifiedAt) client.googleEmailVerifiedAt = new Date();
  // Both Google paths only reach here after email_verified === true, so
  // Google has proved the GOOGLE address. That verifies the account's email
  // only when they are the same address: an account found by googleId can
  // hold a different one (changed in the profile since), and Google has
  // proved nothing about that inbox.
  if (!client.emailVerifiedAt && sameEmail(client.email, email)) client.emailVerifiedAt = new Date();

  client.lastLogin = new Date();
  return { client, isNew };
}

/**
 * Resolve the account for a verified Google payload and persist it, recovering
 * from a duplicate-key collision instead of failing the sign-in.
 *
 * Why the recovery is necessary: every ordinary query is filtered by the
 * `isDeleted` pre-hook, but a soft-deleted row still occupies the unique
 * indexes on email/googleId. So a lookup can legitimately find nothing and the
 * insert then collide with a row we are not allowed to see — which reached
 * users as "an account with these details already exists" on an address that
 * looked brand new, with no way forward. Deleting an account also left its
 * googleId in place, so simply signing back in with Google hit the same wall.
 */
async function saveGoogleClient(payload) {
  try {
    const { client, isNew } = await resolveGoogleClient(payload);
    await client.save();
    return { client, isNew };
  } catch (err) {
    if (!err || err.code !== 11000) throw err;
    logger.warn(`Google link collided on ${JSON.stringify(err.keyValue || {})}; recovering`);

    const googleId = String(payload.sub);
    const email = String(payload.email || '').trim().toLowerCase();

    // Look again, this time including the soft-deleted rows the first lookup
    // could not see. That row IS the collision.
    const opts = { withDeleted: true };
    let client = await Client.findOne({ googleId }).select('+isDeleted').setOptions(opts);
    if (!client && email) {
      client = await Client.findOne({ email }).select('+isDeleted').setOptions(opts);
    }
    if (!client) throw err; // genuinely unexpected — let the caller report it

    // Signing in with Google reinstates an account the person had deleted;
    // refusing would strand them behind a row they can neither see nor reuse.
    if (client.isDeleted) {
      client.isDeleted = false;
      client.deletedAt = null;
      client.isActive = true;
      // deleteMe parks the number as "deleted:<id>" to free it — clear that so
      // the reinstated account can hold a real one again.
      if (typeof client.phone === 'string' && client.phone.startsWith('deleted:')) {
        client.phone = undefined;
      }
      logger.info(`Reinstated deleted account via Google: ${email || googleId.slice(0, 8)}`);
    }

    client.googleId = googleId;
    client.googleEmailVerifiedAt = new Date();
    if (email && !client.email) client.email = email;
    // Only the address Google proved (see resolveGoogleClient).
    if (!client.emailVerifiedAt && sameEmail(client.email, email)) client.emailVerifiedAt = new Date();
    client.lastLogin = new Date();
    await client.save();
    return { client, isNew: false };
  }
}

/**
 * POST /api/client/auth/google   { idToken }
 *
 * Legacy path: sign in with a Google ID token obtained *client-side*. Kept for
 * older app builds and native SDK sign-in; current app builds use the
 * browser-mediated flow below. The token is verified against Google's public
 * keys and one of our configured client IDs — we never trust an unverified
 * token, nor a Google account whose email Google has not verified.
 */
exports.googleSignIn = async (req, res, next) => {
  try {
    if (!googleSignInEnabled()) {
      return next(new AppError('Google sign-in is not enabled on this server.', 503));
    }

    const idToken = String((req.body && req.body.idToken) || '').trim();
    if (!idToken) {
      return next(new AppError('Google sign-in failed. Please try again.', 400));
    }

    let payload;
    try {
      const ticket = await googleAuthClient.verifyIdToken({
        idToken,
        audience: GOOGLE_AUDIENCES, // library accepts a string OR an array
      });
      payload = ticket.getPayload();
    } catch (err) {
      logger.warn(`Google token verification failed: ${err.message}`);
      return next(new AppError('Google sign-in failed. Please try again.', 401));
    }

    if (!payload || !payload.sub) {
      return next(new AppError('Google sign-in failed. Please try again.', 401));
    }
    // Google can federate other providers whose emails aren't verified.
    // Signing those in would let an attacker with an unverified email claim an
    // existing EBUTECH account by matching it — so we reject them outright.
    if (payload.email_verified !== true) {
      return next(new AppError('Your Google email is not verified. Please verify it with Google and try again.', 401));
    }

    const { client, isNew } = await saveGoogleClient(payload);

    const token = sendToken(res, client);

    logger.info(`Client ${isNew ? 'created' : 'signed in'} via Google: ${String(payload.sub).slice(0, 8)}****`);
    res.status(200).json({
      status: 'success',
      token,
      data: { client: clientView(client), isNewAccount: isNew },
    });
  } catch (err) {
    // Duplicate-key error from the unique email/phone/googleId indexes.
    if (err && err.code === 11000) {
      logger.warn(`Google sign-in duplicate key: ${JSON.stringify(err.keyValue || {})}`);
      return next(new AppError('An account with these details already exists. Please try signing in a different way.', 409));
    }
    next(err);
  }
};

/**
 * GET /api/client/auth/google/start?redirect=<app deep link>
 *
 * Entry point for the browser-mediated flow. Validates the app's return URL,
 * signs a short-lived state token that carries it, and 302-redirects the
 * browser to Google's consent screen. Everything sensitive rides in `state`
 * (signed, so Google hands it back untampered) — no server-side session.
 */
exports.googleStart = async (req, res, next) => {
  try {
    const redirect = String((req.query && req.query.redirect) || '').trim();

    // The app passes a deep link; the website passes a same-origin path. Either
    // is fine, nothing else is.
    const web = isAllowedWebRedirect(redirect);
    if (!isAllowedAppRedirect(redirect) && !web) {
      // We won't bounce to an unvalidated URL, so this one has to fail plainly.
      return next(new AppError('Invalid sign-in request.', 400));
    }
    if (!googleOAuthEnabled()) {
      // On the web we can't decorate a path with an error and keep it tidy, so
      // send configuration failures to the login page.
      return res.redirect(web
        ? '/login?error=' + encodeURIComponent('Google sign-in is not available right now.')
        : appendParam(redirect, 'error', 'Google sign-in is not available right now.'));
    }

    const state = jwt.sign({ r: redirect, web, purpose: 'google_oauth_state' }, process.env.JWT_SECRET, {
      expiresIn: OAUTH_STATE_TTL,
    });

    const oauth = new OAuth2Client({
      clientId: OAUTH_CLIENT_ID,
      clientSecret: OAUTH_CLIENT_SECRET,
      redirectUri: googleCallbackUrl(req),
    });
    const authUrl = oauth.generateAuthUrl({
      access_type: 'online',
      scope: ['openid', 'email', 'profile'],
      state,
      prompt: 'select_account',
      include_granted_scopes: true,
    });

    res.redirect(authUrl);
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/client/auth/google/callback?code&state
 *
 * Google returns here. We verify the signed state to recover the app's return
 * URL, exchange the code for an ID token, resolve the account, mint a one-time
 * handoff code, and bounce back into the app with it. The real session token is
 * never put in a URL — the app swaps the one-time code for it over HTTPS.
 */
exports.googleCallback = async (req, res, next) => {
  // Recover the redirect from the signed state first — without a trusted return
  // URL there's nowhere safe to send errors, so those few cases 400.
  let redirect = null;
  let web = false;
  try {
    const state = String((req.query && req.query.state) || '');
    const decoded = jwt.verify(state, process.env.JWT_SECRET);
    if (decoded && decoded.purpose === 'google_oauth_state'
        && (isAllowedAppRedirect(decoded.r) || isAllowedWebRedirect(decoded.r))) {
      redirect = decoded.r;
      web = !!decoded.web;
    }
  } catch {
    /* fall through to the 400 below */
  }
  if (!redirect) {
    return next(new AppError('This sign-in link has expired. Please try again.', 400));
  }

  // On the web, a failure goes to the login page carrying the message; in the
  // app, it decorates the deep link the way the app already parses.
  const fail = (msg) => res.redirect(web
    ? '/login?error=' + encodeURIComponent(msg)
    : appendParam(redirect, 'error', msg));

  try {
    if (!googleOAuthEnabled()) return fail('Google sign-in is not available right now.');

    // The user denied consent, or Google reported an error.
    if (req.query && req.query.error) {
      return fail('Google sign-in was cancelled.');
    }

    const code = String((req.query && req.query.code) || '').trim();
    if (!code) return fail('Google sign-in did not complete. Please try again.');

    const oauth = new OAuth2Client({
      clientId: OAUTH_CLIENT_ID,
      clientSecret: OAUTH_CLIENT_SECRET,
      redirectUri: googleCallbackUrl(req),
    });

    let payload;
    try {
      const { tokens } = await oauth.getToken(code);
      if (!tokens || !tokens.id_token) throw new Error('no id_token in token response');
      const ticket = await oauth.verifyIdToken({ idToken: tokens.id_token, audience: OAUTH_CLIENT_ID });
      payload = ticket.getPayload();
    } catch (err) {
      logger.warn(`Google OAuth token exchange failed: ${err.message}`);
      return fail('Google sign-in failed. Please try again.');
    }

    if (!payload || !payload.sub) return fail('Google sign-in failed. Please try again.');
    if (payload.email_verified !== true) {
      return fail('Your Google email is not verified. Please verify it with Google and try again.');
    }

    const { client, isNew } = await saveGoogleClient(payload);

    // Web: this browser is the one signing in, so set the session cookie and
    // land them on the page they asked for. No one-time code needed — the
    // cookie carries the session on the same origin.
    //
    // Redirect to the *relative* path, not canonicalOrigin+path: the cookie was
    // just set on whatever host served this callback, and canonicalOrigin can be
    // a different host (www vs apex). Sending the browser there would leave the
    // cookie behind and bounce a "signed-in" user straight back to /login. The
    // path is validated same-origin (leading single slash), so this is safe.
    if (web) {
      await client.save();
      sendToken(res, client);
      logger.info(`Client ${isNew ? 'created' : 'signed in'} via Google (web): ${String(payload.sub).slice(0, 8)}****`);
      return res.redirect(redirect);
    }

    // App: the browser is a throwaway sheet, so hand a one-time code back to the
    // app over its deep link and let it exchange that for the real token.
    const handoff = client.setOauthExchange(isNew);
    await client.save();
    logger.info(`Client ${isNew ? 'created' : 'signed in'} via Google (app): ${String(payload.sub).slice(0, 8)}****`);
    return res.redirect(appendParam(redirect, 'code', handoff));
  } catch (err) {
    if (err && err.code === 11000) {
      logger.warn(`Google OAuth duplicate key: ${JSON.stringify(err.keyValue || {})}`);
      return fail('An account with these details already exists. Please try signing in a different way.');
    }
    logger.error(`Google OAuth callback error: ${err.message}`);
    return fail('Something went wrong. Please try again.');
  }
};

/**
 * POST /api/client/auth/google/exchange   { code }
 *
 * The app swaps the one-time handoff code (from the callback redirect) for a
 * real session token. Single use: the code is cleared the moment it's redeemed,
 * so a replay — or an attacker who somehow saw the deep link — gets nothing.
 */
exports.googleExchange = async (req, res, next) => {
  try {
    const code = String((req.body && req.body.code) || '').trim();
    if (!code) return next(new AppError('Google sign-in failed. Please try again.', 400));

    const hash = Client.hashOauthCode(code);
    const client = await Client.findOne({ oauthExchangeHash: hash })
      .select('+oauthExchangeHash +oauthExchangeExpires +oauthExchangeWasNew');

    if (!client || !client.oauthExchangeExpires || client.oauthExchangeExpires.getTime() < Date.now()) {
      return next(new AppError('This sign-in has expired. Please try again.', 400));
    }

    const isNew = !!client.oauthExchangeWasNew;
    client.clearOauthExchange();     // single use
    client.lastLogin = new Date();
    await client.save();

    const token = sendToken(res, client);
    res.status(200).json({
      status: 'success',
      token,
      data: { client: clientView(client), isNewAccount: isNew },
    });
  } catch (err) {
    next(err);
  }
};

/** GET /api/client/auth/me */
exports.getMe = async (req, res) => {
  res.status(200).json({ status: 'success', data: { client: clientView(req.client) } });
};

/** POST /api/client/auth/logout */
exports.logout = async (req, res, next) => {
  try {
    // Drop this device's push token so a signed-out phone stops receiving
    // account notifications.
    const token = String((req.body && (req.body.expoPushToken || req.body.token)) || '').trim();
    if (token) {
      await Client.updateOne({ _id: req.client._id }, { $pull: { pushTokens: { token } } }).catch(() => {});
    }
    res.cookie(COOKIE, 'loggedout', { expires: new Date(Date.now() + 5000), httpOnly: true });
    clearNameCookie(res);
    res.status(200).json({ status: 'success', message: 'Signed out.' });
  } catch (err) {
    next(err);
  }
};

/** PATCH /api/client/me   { fullName?, email?, phone? }
 *
 * Phone is contact detail here, not identity — it is NOT marked verified and
 * does not become a sign-in method. It is saved so the booking form (app and
 * website) can pre-fill it. It still lands in the unique phone index, so a
 * number already tied to another account is refused. */
exports.updateMe = async (req, res, next) => {
  try {
    const { fullName, email, phone } = req.body || {};
    if (fullName !== undefined) {
      const v = String(fullName || '').trim();
      if (v && v.length > 120) return next(new AppError('That name is too long.', 400));
      req.client.fullName = v || undefined;
    }
    // A NEW ADDRESS IS AN UNVERIFIED ADDRESS. The verified mark is a fact
    // about one inbox; carried over to an address typed into a form it would
    // say something nobody has proved, on the profile tick and on everything
    // that trusts `emailVerifiedAt` (the EBUPAY gate among them). So a change
    // clears it, drops any code or link sent to the old one, and sends a code
    // to the new one.
    let emailChanged = false;
    if (email !== undefined) {
      const v = String(email || '').trim().toLowerCase();
      if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) {
        return next(new AppError('Enter a valid email address.', 400));
      }
      emailChanged = v !== String(req.client.email || '').toLowerCase();
      req.client.email = v || undefined;
      if (emailChanged) {
        req.client.emailVerifiedAt = null;
        req.client.clearEmailVerify();
      }
    }
    if (phone !== undefined) {
      const raw = String(phone || '').trim();
      // Compared in the normalised form, so re-saving the same number written
      // another way (0803…, +234803…) keeps its verified mark.
      const before = normalizeNgPhone(String(req.client.phone || '')) || String(req.client.phone || '');
      if (!raw) {
        req.client.phone = undefined;
      } else {
        const norm = normalizeNgPhone(raw);
        if (!norm) return next(new AppError('Enter a valid Nigerian phone number.', 400));
        req.client.phone = norm;
      }
      /* A NEW NUMBER IS AN UNPROVED NUMBER (NEW-64). The verified mark used to
         survive the edit, so an account that had proved its own number could
         type a stranger's in and the booking list, which matches a verified
         phone, handed over the stranger's bookings. The mark follows the
         number, exactly as the email's does. */
      if (String(req.client.phone || '') !== before) req.client.phoneVerifiedAt = null;
    }
    await req.client.save();
    // The code for the new address goes out only once the address is saved
    // (a save refused because another account holds it must not mail that
    // account's owner), and under the same one-a-minute rule as the resend
    // button: changing the email back and forth must not turn this into a
    // way to mail strangers.
    if (emailChanged && req.client.email) {
      const prev = await Client.findById(req.client._id).select('+emailVerifySentAt').lean().catch(() => null);
      const last = prev && prev.emailVerifySentAt ? new Date(prev.emailVerifySentAt).getTime() : 0;
      if (Date.now() - last >= 60 * 1000) {
        issueEmailVerification(req.client, req);
        await req.client.save();
      }
    }
    // Keep the nav greeting in step with a name/email edit.
    setNameCookie(res, req.client);
    res.status(200).json({ status: 'success', data: { client: clientView(req.client) } });
  } catch (err) {
    // A phone (or email) already tied to another account trips the unique index.
    if (err && err.code === 11000) {
      const field = Object.keys(err.keyValue || {})[0] || '';
      if (field === 'phone') {
        return next(new AppError('That phone number is already linked to another account.', 409));
      }
      if (field === 'email') {
        return next(new AppError('That email is already linked to another account.', 409));
      }
      return next(new AppError('Could not save those changes. Please try again.', 409));
    }
    next(err);
  }
};

/**
 * PATCH /api/client/me/notifications   { jobUpdates?, payments?, messages?, offers? }
 * Only the keys sent are changed, so the app can toggle one switch without
 * having to send the whole object back and risk clobbering another device's
 * change. Enforced in utils/push.js at send time, not just in the UI.
 */
exports.updateNotificationPrefs = async (req, res, next) => {
  try {
    const body = req.body || {};
    const allowed = ['jobUpdates', 'payments', 'messages', 'offers'];
    const prefs = req.client.notificationPrefs || {};
    allowed.forEach((k) => {
      if (typeof body[k] === 'boolean') prefs[k] = body[k];
    });
    req.client.notificationPrefs = prefs;
    await req.client.save();
    res.status(200).json({ status: 'success', data: { client: clientView(req.client) } });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/client/me/photo   (multipart, field "photo")
 * The client's own profile photo. Mirrors the worker's — same parser, same
 * limits, same public delivery — because the worker sees it when they arrive,
 * which makes it a two-way trust signal rather than decoration.
 */
exports.updatePhoto = async (req, res, next) => {
  try {
    const f = req.file;
    const url = f.provider === 'cloudinary' ? f.url : `/uploads/avatars/${f.filename}`;

    const client = req.client;
    const previous = client.avatarUrl;
    // The id of the image being replaced. `avatarPublicId` is select:false and
    // the auth middleware doesn't ask for it, so it has to be fetched
    // explicitly — reading it off `client` would always be undefined and the
    // cleanup below would silently never run. Only meaningful when we uploaded
    // the image ourselves: a Google `picture` URL has no publicId, so nothing
    // is ever destroyed on Google's side.
    let previousPublicId = null;
    if (previous) {
      const prev = await Client.findById(client._id).select('+avatarPublicId').lean().catch(() => null);
      previousPublicId = (prev && prev.avatarPublicId) || null;
    }

    client.avatarUrl = url;
    if (f.provider === 'cloudinary' && f.publicId) client.avatarPublicId = f.publicId;
    await client.save();

    // Best-effort cleanup of the old image so replaced photos don't accumulate
    // forever. Never allowed to fail the request — the new photo is already
    // saved and that is what the user asked for.
    if (previous && previous !== url) {
      try {
        if (f.provider === 'cloudinary' && previousPublicId) {
          const { destroy } = require('../utils/cloudinary');
          await destroy(previousPublicId).catch(() => {});
        } else if (previous.startsWith('/uploads/avatars/')) {
          const fs = require('fs');
          const path = require('path');
          const { AVATAR_DIR } = require('../middleware/avatarUpload');
          // basename only — never let a stored value walk out of the directory.
          fs.promises.unlink(path.join(AVATAR_DIR, path.basename(previous))).catch(() => {});
        }
      } catch { /* cleanup is optional */ }
    }

    res.status(200).json({ status: 'success', data: { client: clientView(client) } });
  } catch (err) {
    next(err);
  }
};

/**
 * DELETE /api/client/me
 * Apple requires an in-app account deletion path once accounts exist, and the
 * NDPA gives the right to erasure. Soft-deleted so the job and payment records
 * we're legally required to keep aren't orphaned — but the profile, addresses
 * and device tokens go, and the phone number is released.
 */
exports.deleteMe = async (req, res, next) => {
  try {
    const c = req.client;
    /* The photo is part of the profile the Privacy Policy says we remove.
       Its id is select:false (see updatePhoto), so it is fetched here. */
    const photo = c.avatarUrl || null;
    let photoId = null;
    if (photo) {
      const row = await Client.findById(c._id).select('+avatarPublicId').lean().catch(() => null);
      photoId = (row && row.avatarPublicId) || null;
    }
    c.avatarUrl = undefined;
    c.avatarPublicId = undefined;
    c.isDeleted = true;
    c.deletedAt = new Date();
    c.isActive = false;
    c.fullName = undefined;
    c.email = undefined;
    c.addresses = [];
    c.pushTokens = [];
    // Release the Google identity too. A soft-deleted row is invisible to every
    // lookup but still holds its unique indexes, so leaving googleId behind
    // meant signing back in with Google collided with a row we could not see.
    c.googleId = undefined;
    c.passwordHash = undefined;
    // Free the number so the person can sign up again later, while keeping the
    // row for referential integrity.
    c.phone = `deleted:${c._id}`;
    c.clearOtp();
    await c.save();

    // Best-effort, after the account is gone: a failed cleanup never undoes
    // the deletion the person asked for (rule 6).
    if (photo) {
      try {
        if (photoId) {
          const { destroy } = require('../utils/cloudinary');
          await destroy(photoId).catch(() => {});
        } else if (photo.startsWith('/uploads/avatars/')) {
          const fs = require('fs');
          const path = require('path');
          const { AVATAR_DIR } = require('../middleware/avatarUpload');
          fs.promises.unlink(path.join(AVATAR_DIR, path.basename(photo))).catch(() => {});
        }
      } catch { /* cleanup is optional */ }
    }

    res.cookie(COOKIE, 'loggedout', { expires: new Date(Date.now() + 5000), httpOnly: true });
    clearNameCookie(res);
    logger.info(`Client account deleted: ${c._id}`);
    res.status(200).json({
      status: 'success',
      message: 'Your account has been deleted. Records of completed jobs are retained where the law requires it.',
    });
  } catch (err) {
    next(err);
  }
};

module.exports.COOKIE = COOKIE;
module.exports.clientView = clientView;
module.exports.googleSignInEnabled = googleSignInEnabled;
module.exports.googleOAuthEnabled = googleOAuthEnabled;
// For scripts/check-profile-verify.js: which address Google sign-in verifies.
module.exports._resolveGoogleClient = resolveGoogleClient;
