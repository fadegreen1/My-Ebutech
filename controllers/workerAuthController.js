// controllers/workerAuthController.js
// Worker-portal authentication: set-PIN (first login via emailed link), login
// with Worker Number + PIN, me, logout.

'use strict';

const jwt = require('jsonwebtoken');
const Worker = require('../models/Worker');
const RevokedToken = require('../models/RevokedToken');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const { photoUrls } = require('../utils/cloudinary');
const baseUrl = require('../utils/baseUrl');
const crypto = require('crypto');
const { hashToken, provisionWorkerLogin } = require('../utils/workerCredentials');
const { emailEnabled, sendWorkerLoginSetupEmail, sendWorkerEmailVerification } = require('../utils/email');
const { sweepInBackground } = require('../utils/candidateSweep');
const fxRates = require('../utils/fxRates');

const COOKIE = 'wjwt'; // separate from the admin 'jwt' cookie

// Email-verification gate for the app's worker section.
const EMAIL_OTP_TTL_MIN = 15;
const EMAIL_OTP_MAX_ATTEMPTS = 5;
const EMAIL_OTP_COOLDOWN_MS = 60 * 1000;
const EMAIL_OTP_MAX_PER_HOUR = 5;

function signToken(id) {
  // `jwtid` names this one session, so Sign out can revoke it alone.
  return jwt.sign({ id, kind: 'worker' }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
    jwtid: crypto.randomBytes(16).toString('hex'),
    algorithm: 'HS256',
  });
}

function sendToken(worker, statusCode, res) {
  const token = signToken(worker._id);
  res.cookie(COOKIE, token, {
    expires: new Date(Date.now() + parseInt(process.env.JWT_COOKIE_EXPIRES_IN || 7, 10) * 24 * 60 * 60 * 1000),
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
  });
  const safe = {
    id: worker._id,
    fullName: worker.fullName,
    workerNumber: worker.workerNumber,
    profession: worker.profession,
    state: worker.state,
    verificationCode: worker.verificationCode,
    rating: worker.rating,
    jobsCompleted: worker.jobsCompleted,
  };
  res.status(statusCode).json({ status: 'success', token, data: { worker: safe } });
}

const PIN_RE = /^[A-Za-z0-9]{4,12}$/;

/* ── PIN brute-force lockout ────────────────────────────────────────────────
 *
 * See models/Worker.js for why the per-IP limiter on the route is not enough.
 * Two layers, because each covers what the other cannot:
 *
 *   · The ACCOUNT lock, persisted on the Worker document, survives a restart
 *     and applies across every Render instance. This is the real defence.
 *   · An IN-MEMORY counter keyed on whatever Worker Number was typed, real or
 *     not, so an unknown number that gets hammered is answered exactly like a
 *     real one that does. Without it, "too many attempts" would appear only for
 *     accounts that exist and the endpoint becomes the oracle Rule 7 forbids.
 *     It is deliberately NOT in the database: an attacker choosing random
 *     Worker Numbers would otherwise write a row per guess.
 */
const LOCK_AFTER = 5;                       // free tries before the door closes
const LOCK_STEPS_MS = [
  60 * 1000,          //  5 failures →  1 minute
  5 * 60 * 1000,      //  6          →  5 minutes
  15 * 60 * 1000,     //  7          → 15 minutes
  60 * 60 * 1000,     //  8 and on   →  1 hour
];
const MEM_TTL_MS = 60 * 60 * 1000;
const MEM_MAX = 5000;                       // bounded: this is attacker-fed

const memAttempts = new Map();              // workerNumber → { n, until, seen }

function memSweep() {
  const now = Date.now();
  for (const [k, v] of memAttempts) if (v.seen + MEM_TTL_MS < now) memAttempts.delete(k);
  // Still too big? Drop the oldest. Losing a counter costs an attacker
  // nothing they did not already have, and the account lock still holds.
  if (memAttempts.size > MEM_MAX) {
    const oldest = [...memAttempts.entries()].sort((a, b) => a[1].seen - b[1].seen);
    for (let i = 0; i < oldest.length - MEM_MAX; i += 1) memAttempts.delete(oldest[i][0]);
  }
}

function lockMsFor(failures) {
  const step = Math.min(failures - LOCK_AFTER, LOCK_STEPS_MS.length - 1);
  return LOCK_STEPS_MS[Math.max(0, step)];
}

/** How long this Worker Number is locked out for, in ms. 0 = not locked. */
function lockedForMs(workerNumber, worker) {
  const now = Date.now();
  const mem = memAttempts.get(workerNumber);
  const memUntil = mem && mem.until ? mem.until - now : 0;
  const docUntil = worker && worker.pinLockedUntil ? worker.pinLockedUntil.getTime() - now : 0;
  return Math.max(0, memUntil, docUntil);
}

function noteFailure(workerNumber, worker) {
  const now = Date.now();
  const mem = memAttempts.get(workerNumber) || { n: 0, until: 0, seen: now };
  mem.n += 1;
  mem.seen = now;
  if (mem.n >= LOCK_AFTER) mem.until = now + lockMsFor(mem.n);
  memAttempts.set(workerNumber, mem);
  memSweep();                    // AFTER the insert, or the cap is off by one

  if (worker) {
    worker.pinAttempts = (worker.pinAttempts || 0) + 1;
    if (worker.pinAttempts >= LOCK_AFTER) {
      worker.pinLockedUntil = new Date(now + lockMsFor(worker.pinAttempts));
    }
  }
}

function clearFailures(workerNumber, worker) {
  memAttempts.delete(workerNumber);
  if (worker) {
    worker.pinAttempts = 0;
    worker.pinLockedUntil = null;
  }
}

// Test seam: the check script drives the clock rather than sleeping through it.
exports.__auth = {
  LOCK_AFTER, lockMsFor, lockedForMs, noteFailure, clearFailures, memAttempts,
};

/**
 * POST /api/worker/auth/setup-pin   { token, pin, confirmPin }
 * First-time PIN set (or reset) via the emailed link.
 */
/**
 * POST /api/worker/auth/verify-email/request   { email }
 *
 * Gate for the app's worker section: it stays hidden until someone proves they
 * control an email address EBUTECH already holds for an active worker.
 *
 * ⚠️  Always answers 202 with the same message. Branching the response on
 * "is this a worker?" would turn this into an oracle for testing whether a
 * given person works for EBUTECH — which is exactly the reconnaissance an
 * impersonator wants before showing up at somebody's door.
 */
exports.requestEmailVerification = async (req, res, next) => {
  try {
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    const generic = {
      status: 'success',
      message: 'If that email belongs to an EBUTECH professional, we have sent it a 6-digit code.',
      data: { expiresInMinutes: EMAIL_OTP_TTL_MIN },
    };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      return next(new AppError('Enter a valid email address.', 400));
    }

    const worker = await Worker.findOne({ email, isActive: true })
      .select('+emailOtpHash +emailOtpExpires +emailOtpAttempts +emailOtpSentAt +emailOtpSendCount');

    // No worker: stop here, but return the same body as the success path.
    if (!worker) {
      logger.warn(`Worker email verification requested for unknown address: ${email}`);
      return res.status(202).json(generic);
    }

    const now = Date.now();
    const lastSent = worker.emailOtpSentAt ? worker.emailOtpSentAt.getTime() : 0;
    if (now - lastSent < EMAIL_OTP_COOLDOWN_MS) {
      return next(new AppError('Please wait a moment before requesting another code.', 429));
    }
    if (now - lastSent < 60 * 60 * 1000 && (worker.emailOtpSendCount || 0) >= EMAIL_OTP_MAX_PER_HOUR) {
      return next(new AppError('Too many codes requested. Please try again later.', 429));
    }
    worker.emailOtpSendCount = (now - lastSent < 60 * 60 * 1000) ? (worker.emailOtpSendCount || 0) + 1 : 1;
    worker.emailOtpSentAt = new Date();

    const code = String(crypto.randomInt(100000, 1000000));
    worker.emailOtpHash = hashToken(code);
    worker.emailOtpExpires = new Date(now + EMAIL_OTP_TTL_MIN * 60 * 1000);
    worker.emailOtpAttempts = 0;
    await worker.save({ validateBeforeSave: false });

    if (emailEnabled()) {
      sendWorkerEmailVerification({
        name: worker.fullName, email: worker.email, code, minutes: EMAIL_OTP_TTL_MIN,
      }).catch((e) => logger.error(`Worker email verification send failed: ${e.message}`));
    } else {
      logger.warn(`Email not configured, worker verification code for ${email} is ${code} (dev only)`);
    }

    logger.info(`Worker email verification code sent to ${worker.workerNumber || worker.fullName}`);
    res.status(202).json(generic);
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/worker/auth/verify-email/confirm   { email, code }
 * On success the app may reveal its worker section. Returns `hasPin` so the app
 * knows whether to show sign-in or first-time PIN setup.
 *
 * This does NOT sign anyone in — it only unlocks the section. Actually getting
 * into a worker account still needs the secret Worker Number plus the PIN.
 */
exports.confirmEmailVerification = async (req, res, next) => {
  try {
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    const code = String((req.body && req.body.code) || '').trim();
    if (!/^\d{6}$/.test(code)) {
      return next(new AppError('Enter the 6-digit code we emailed you.', 400));
    }

    const worker = await Worker.findOne({ email, isActive: true })
      .select('+emailOtpHash +emailOtpExpires +emailOtpAttempts +pinHash');
    // Same message whether the address is unknown or the code is wrong.
    const reject = () => next(new AppError('That code is not valid or has expired.', 400));
    if (!worker || !worker.emailOtpHash || !worker.emailOtpExpires) return reject();

    if ((worker.emailOtpAttempts || 0) >= EMAIL_OTP_MAX_ATTEMPTS) {
      return next(new AppError('Too many incorrect attempts. Please request a new code.', 429));
    }
    if (worker.emailOtpExpires.getTime() < Date.now() || worker.emailOtpHash !== hashToken(code)) {
      worker.emailOtpAttempts = (worker.emailOtpAttempts || 0) + 1;
      await worker.save({ validateBeforeSave: false });
      return reject();
    }

    worker.emailVerifiedAt = worker.emailVerifiedAt || new Date();
    worker.emailOtpHash = undefined;
    worker.emailOtpExpires = undefined;
    worker.emailOtpAttempts = 0;
    await worker.save({ validateBeforeSave: false });

    // Short-lived grant the app stores to keep the worker section unlocked.
    const accessToken = jwt.sign(
      { id: worker._id, kind: 'worker_access' },
      process.env.JWT_SECRET,
      { expiresIn: process.env.WORKER_ACCESS_EXPIRES_IN || '180d' }
    );

    logger.info(`Worker email verified: ${worker.workerNumber || worker.fullName}`);
    res.status(200).json({
      status: 'success',
      message: 'Email verified.',
      data: {
        accessToken,
        hasPin: !!worker.pinHash,
        // First name only — enough to personalise, nothing more disclosed.
        firstName: String(worker.fullName || '').split(' ')[0] || null,
      },
    });
  } catch (err) {
    next(err);
  }
};

exports.setupPin = async (req, res, next) => {
  try {
    const { token, pin, confirmPin } = req.body || {};
    // Text only, both: String() of an object is one fixed string, which is not
    // a guess worth allowing, and the PIN must never be anything but text.
    if (typeof token !== 'string' || !token) return next(new AppError('This setup link is invalid.', 400));
    if (typeof pin !== 'string' || !PIN_RE.test(pin)) {
      return next(new AppError('Your PIN must be 4–12 letters or numbers.', 400));
    }
    if (confirmPin !== undefined && pin !== confirmPin) {
      return next(new AppError('The two PINs do not match.', 400));
    }

    const worker = await Worker.findOne({
      setupTokenHash: hashToken(token),
      setupTokenExpires: { $gt: Date.now() },
    }).select('+setupTokenHash +setupTokenExpires');

    if (!worker) {
      /* NAME THE MOST LIKELY REASON. Only one setup link is live at a time —
         the plaintext token is never stored, so asking for another one mints a
         new one and retires the last. A worker who requested a link twice has
         two emails and only the newer one works, and "invalid or expired" on
         its own sends them looking for a fault that is not there. */
      return next(new AppError(
        'This setup link is no longer valid. If you asked for more than one, only the newest '
        + 'email works. Open that one. Otherwise request a new link.', 400,
      ));
    }
    if (!worker.isActive) {
      return next(new AppError('This worker account is inactive. Please contact EBUTECH.', 403));
    }

    await worker.setPin(pin);
    // Setting a new PIN through the emailed link clears any lockout. Someone
    // guessing at a worker's PIN would otherwise lock the real worker out of
    // their own reset — the attacker's failures becoming the victim's problem.
    // The link is a 32-byte token, so reaching here is proof of the mailbox.
    clearFailures(String(worker.workerNumber || '').toUpperCase(), worker);
    worker.setupTokenHash = undefined;
    worker.setupTokenExpires = undefined;
    worker.lastLogin = new Date();
    // Reaching here means they opened a link that was emailed to them, which is
    // itself proof they control the address — so the app's worker section
    // unlocks without asking them to verify the same email a second time.
    worker.emailVerifiedAt = worker.emailVerifiedAt || new Date();
    await worker.save({ validateBeforeSave: false });

    logger.info(`Worker PIN set: ${worker.fullName} (${worker.workerNumber})`);

    /* THE WORKER NUMBER IS NOW ACTIVE, so this person is in the pool for the
       first time. Every unassigned booking they could cover is re-searched, and
       any that now has a shortlist gets a push — the client whose ring found
       nobody an hour ago has a phone that is asleep and cannot learn on its own
       that a new professional exists. Fire and forget: a notification must
       never fail somebody's PIN setup. */
    sweepInBackground(worker, 'set their PIN');

    sendToken(worker, 200, res);
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/worker/auth/request-setup   { workerNumber }
 * Self-service for a worker who has a Worker Number but has never set a PIN (or
 * lost their link). We email a fresh set-your-PIN link to the address on file.
 * Always responds the same way so a Worker Number can't be probed, and the link
 * only ever goes to the worker's registered email.
 */
exports.requestSetup = async (req, res, next) => {
  const generic = {
    status: 'success',
    message: "If that Worker Number is registered, we've sent a setup link to the email on file. Please check your inbox (and spam).",
  };
  try {
    const workerNumber = String((req.body && req.body.workerNumber) || '').trim().toUpperCase();
    if (!/^EBW-[A-Z0-9]{8}$/.test(workerNumber)) return res.status(200).json(generic);

    const worker = await Worker.findOne({ workerNumber, isActive: true });
    if (!worker) return res.status(200).json(generic);

    const { setupToken } = await provisionWorkerLogin(worker);
    const setupUrl = `${baseUrl(req)}/worker?setup=${setupToken}`;

    /* ── THE EMAIL IS NOT AWAITED, AND THAT IS THE BUG THIS FIXES ─────────
     *
     * It was, and it made this endpoint as slow as whatever the mail provider
     * happened to be doing. On the SMTP path that is not a figure of speech:
     * `sendViaSmtp` tries port 587, waits out a connection timeout, then tries
     * 465 and waits again — which on a host that blocks outbound SMTP is the
     * better part of a minute before this route has said anything at all. The
     * browser or the platform gives up first, `worker-login.js` catches it and
     * shows "Could not send right now. Please try again."
     *
     * The worker then tries again. And every attempt mints a FRESH setup token
     * — the plaintext is never stored, so a resend cannot reuse the old one —
     * which silently kills the link any earlier attempt may have already
     * delivered. That is the reported symptom exactly: several errors, and
     * then one that works, with dead links in the inbox behind it.
     *
     * Rule 6: integrations degrade, never block. The worker gets their answer
     * as soon as the token is minted; the send happens behind it, and a
     * failure is loud in the log rather than in their face. Every other
     * controller in this file already does it this way. */
    if (emailEnabled()) {
      sendWorkerLoginSetupEmail({
        name: worker.fullName, email: worker.email, workerNumber: worker.workerNumber, setupUrl,
      }).catch((e) => logger.error(
        `Worker self-setup email FAILED for ${worker.workerNumber}: ${e.message}. `
        + 'They were told to check their inbox and nothing is coming.',
      ));
    } else {
      logger.warn(
        `Email is not configured. No setup link can reach ${worker.workerNumber}. `
        + 'Set BREVO_API_KEY (or the SMTP vars) or no worker can ever set a PIN.',
      );
    }
    logger.info(`Worker self-service setup link requested for ${worker.workerNumber}`);
    res.status(200).json(generic);
  } catch (err) {
    // Never leak internal errors on this endpoint; respond generically.
    logger.error(`requestSetup error: ${err.message}`);
    res.status(200).json(generic);
  }
};

/**
 * POST /api/worker/auth/login   { workerNumber, pin }
 */
exports.login = async (req, res, next) => {
  try {
    let { workerNumber, pin } = req.body || {};
    workerNumber = String(workerNumber || '').trim().toUpperCase();
    // Text only: an object or an array here reached the bcrypt comparison.
    if (typeof pin !== 'string') pin = '';
    if (!workerNumber || !pin) {
      return next(new AppError('Enter your Worker Number and PIN.', 400));
    }

    const worker = await Worker.findOne({ workerNumber, isActive: true })
      .select('+pinHash +pinAttempts +pinLockedUntil');

    // Locked? Say so without checking the PIN — and say the same thing whether
    // or not this Worker Number belongs to anybody, because the in-memory
    // counter tracks what was typed rather than what exists.
    const lockedMs = lockedForMs(workerNumber, worker);
    if (lockedMs > 0) {
      const mins = Math.max(1, Math.ceil(lockedMs / 60000));
      return next(new AppError(
        `Too many sign-in attempts. Please try again in ${mins} minute${mins === 1 ? '' : 's'}.`,
        429,
      ));
    }

    // ALWAYS run the comparison, even with no worker to compare against.
    // `!worker || … || await correctPin()` short-circuits, so a Worker Number
    // that exists costs ~100ms of bcrypt and one that does not returns at once
    // — a timing oracle that confirms a guessed or leaked number is real
    // without knowing the PIN. Rule 7 says the answer must not depend on
    // whether the account exists; that has to include how long it takes.
    const ok = worker && worker.accessEnabled
      ? await worker.correctPin(pin)
      : await Worker.burnPinComparison(pin);

    if (!ok) {
      noteFailure(workerNumber, worker);
      if (worker) await worker.save({ validateBeforeSave: false });
      return next(new AppError('Incorrect Worker Number or PIN.', 401));
    }

    clearFailures(workerNumber, worker);
    worker.lastLogin = new Date();
    await worker.save({ validateBeforeSave: false });

    logger.info(`Worker login: ${worker.fullName} (${worker.workerNumber})`);
    sendToken(worker, 200, res);
  } catch (err) {
    next(err);
  }
};

/** GET /api/worker/auth/me */
// One shape for "who am I", used by getMe and after a photo change so the app
// never has to guess what changed.
function workerView(w) {
  // The circle and the viewer each get the size they draw (utils/cloudinary
  // photoUrls). `photoUrl` stays the stored value, for older app builds.
  const photo = photoUrls(w.photoUrl, 160);
  return {
    id: w._id,
    fullName: w.fullName,
    workerNumber: w.workerNumber,
    profession: w.profession,
    // Every trade this worker covers. Shown on their own profile so they can
    // see what EBUTECH has them down for — and it is what decides which of
    // these a client is shown on a given job.
    professions: Array.isArray(w.professions) ? w.professions : [],
    state: w.state,
    email: w.email,
    phone: w.phone,
    verificationCode: w.verificationCode,
    photoUrl: w.photoUrl || null,
    photoThumbUrl: photo.thumb,
    photoFullUrl: photo.full,
    rating: w.rating,
    jobsCompleted: w.jobsCompleted,
    emailVerified: !!w.emailVerifiedAt,
    // The worker's own "can I take a job today". See models/Worker.js for why
    // this is not isActive. Spelled out with a default because a worker created
    // before the field existed has no value, and undefined must not read as
    // "off duty".
    isAvailable: w.isAvailable !== false,
    availabilityChangedAt: w.availabilityChangedAt || null,
    // Defaults spelled out: a worker created before this field existed has no
    // subdocument, and the app must not read that as "everything is off".
    // Display only: earnings are owed in US dollars whatever this says.
    // A choice no longer offered (euro, pound) reads as the default, naira.
    displayCurrency: fxRates.CODES.includes(w.displayCurrency) ? w.displayCurrency : fxRates.DEFAULT_CODE,
    notificationPrefs: {
      newJobs: (w.notificationPrefs && w.notificationPrefs.newJobs) !== false,
      payouts: (w.notificationPrefs && w.notificationPrefs.payouts) !== false,
      messages: (w.notificationPrefs && w.notificationPrefs.messages) !== false,
    },
    createdAt: w.createdAt,
  };
}

exports.getMe = async (req, res) => {
  res.status(200).json({ status: 'success', data: { worker: workerView(req.worker) } });
};

/**
 * POST /api/worker/me/photo   (multipart, field "photo")
 * The worker sets their own profile picture — the face the client sees on the
 * tracker before they open the door. Admin could already set this; now the
 * worker can too, which is the difference between a roster and a real profile.
 */
exports.updatePhoto = async (req, res, next) => {
  try {
    const f = req.file;
    const url = f.provider === 'cloudinary' ? f.url : `/uploads/avatars/${f.filename}`;

    const worker = req.worker;
    const previous = worker.photoUrl;
    // `photoPublicId` is select:false and protectWorker doesn't ask for it, so
    // it has to be fetched explicitly — reading it straight off `worker` is
    // always undefined, which would make the cleanup below a no-op and leave
    // every replaced image orphaned in Cloudinary.
    let previousPublicId = null;
    if (previous) {
      const prev = await Worker.findById(worker._id).select('+photoPublicId').lean().catch(() => null);
      previousPublicId = (prev && prev.photoPublicId) || null;
    }

    worker.photoUrl = url;
    await worker.save();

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
    if (f.provider === 'cloudinary' && f.publicId) {
      worker.photoPublicId = f.publicId;
      await worker.save().catch(() => {});
    }

    logger.info(`Worker ${worker.workerNumber} updated their profile photo`);
    res.status(200).json({ status: 'success', data: { worker: workerView(worker) } });
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /api/worker/me/notifications   { newJobs?, payouts?, messages? }
 * Only the keys sent are changed. Enforced in utils/push.js at send time.
 */
exports.updateNotificationPrefs = async (req, res, next) => {
  try {
    const body = req.body || {};
    const prefs = req.worker.notificationPrefs || {};
    ['newJobs', 'payouts', 'messages'].forEach((k) => {
      if (typeof body[k] === 'boolean') prefs[k] = body[k];
    });
    req.worker.notificationPrefs = prefs;
    await req.worker.save();
    res.status(200).json({ status: 'success', data: { worker: workerView(req.worker) } });
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /api/worker/me/preferences   { displayCurrency }
 * The currency the earnings page is shown in. Display only.
 */
exports.updatePreferences = async (req, res, next) => {
  try {
    const cur = req.body && req.body.displayCurrency;
    if (typeof cur !== 'string' || !fxRates.CODES.includes(cur)) {
      return next(new AppError('Choose one of the currencies on the list.', 400));
    }
    req.worker.displayCurrency = cur;
    await req.worker.save();
    res.status(200).json({ status: 'success', data: { worker: workerView(req.worker) } });
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /api/worker/me/availability   { isAvailable }
 *
 * The worker saying whether they can take work right now. Only the worker sets
 * this; an admin changing it would defeat the point of asking them.
 */
exports.updateAvailability = async (req, res, next) => {
  try {
    const next_ = (req.body || {}).isAvailable;
    if (typeof next_ !== 'boolean') {
      return next(new AppError('Send isAvailable as true or false.', 400));
    }
    // Only stamp the time when it actually changes, so "off duty · 3h" measures
    // how long they have been off rather than when they last opened the app.
    if (req.worker.isAvailable !== next_) {
      req.worker.isAvailable = next_;
      req.worker.availabilityChangedAt = new Date();
    }
    await req.worker.save();
    logger.info(`Worker ${req.worker.workerNumber} is now ${next_ ? 'available' : 'off duty'}`);

    /* Coming back on duty puts them in the pool, and that is the same event
       from a waiting client's side as a brand-new worker being activated: a
       professional who can do their job just became available. The sweep costs
       two indexed queries when nothing matches, so putting it on the most
       frequent of these transitions is cheap. */
    if (next_) sweepInBackground(req.worker, 'came back on duty');

    res.status(200).json({ status: 'success', data: { worker: workerView(req.worker) } });
  } catch (err) {
    next(err);
  }
};

/** POST /api/worker/auth/logout */
exports.logout = async (req, res) => {
  /* REVOKE THIS SESSION, not just the cookie. The app and the website send the
     token in a header, so clearing the cookie on its own left a copied token
     working for the rest of its week. Best-effort: a sign-out must never fail
     in front of the worker, and the app clears its own copy either way. */
  const s = req.workerSession || {};
  if (s.jti && s.exp) {
    try {
      await RevokedToken.updateOne(
        { jti: s.jti },
        { $setOnInsert: { jti: s.jti, kind: 'worker', exp: new Date(s.exp * 1000) } },
        { upsert: true },
      );
    } catch (e) {
      logger.error(`Worker sign-out could not revoke the session: ${e.message}`);
    }
  }
  res.cookie(COOKIE, 'loggedout', {
    expires: new Date(Date.now() + 5 * 1000), httpOnly: true,
    secure: process.env.NODE_ENV === 'production', sameSite: 'strict',
  });
  res.status(200).json({ status: 'success', message: 'Logged out.' });
};

/* The PIN guard, shared: the payout account change asks for the PIN too, and
   a wrong one there has to count against the same lockout as signing in, or a
   stolen session could guess the PIN on that form without ever being locked. */
exports.pinGuard = { lockedForMs, noteFailure, clearFailures };

/* ══════════════════════════════════════════════════════════════════════
   CHANGE YOUR PIN, from inside the panel
   ══════════════════════════════════════════════════════════════════════
   The owner's call: a worker should not have to message EBUTECH on WhatsApp
   to change their own PIN. They prove it is them one of two ways:

     * the PIN they have now (it shares the sign-in lockout, so a stolen
       session cannot guess at it here without being locked), or
     * a 6-digit code sent to the email EBUTECH holds for them (its own
       fields, never the email-gate code, five tries, ten minutes).

   And a worker who has forgotten it entirely asks EBUTECH Support, which
   hands the request straight to a person (POST /me/pin/forgot): only a
   person can check who is asking and send a new set-PIN link.

   A change signs every other device out (setPin moves pinChangedAt) and
   this response carries the new session, so the device that made the
   change stays signed in. An email says it happened. */
const PIN_OTP_TTL_MIN = 10;
const PIN_OTP_MAX_ATTEMPTS = 5;
const PIN_OTP_COOLDOWN_MS = 60 * 1000;
const PIN_OTP_MAX_PER_HOUR = 5;

/** "f•••••@gmail.com": enough for the worker to know which inbox, no more. */
function maskEmail(email) {
  const e = String(email || '');
  const at = e.indexOf('@');
  if (at < 1) return null;
  return `${e[0]}${'•'.repeat(Math.min(6, Math.max(3, at - 1)))}${e.slice(at)}`;
}

/** GET /api/worker/me/pin  How this worker can prove it is them. */
exports.pinOptions = async (req, res) => {
  const email = req.worker && req.worker.email;
  res.status(200).json({
    status: 'success',
    data: { email: email ? maskEmail(email) : null, canUseEmail: !!email && emailEnabled() },
  });
};

/** POST /api/worker/me/pin/code  Send the 6-digit code to the email on file. */
exports.sendPinCode = async (req, res, next) => {
  try {
    const worker = await Worker.findById(req.worker._id)
      .select('+pinOtpHash +pinOtpExpires +pinOtpAttempts +pinOtpSentAt +pinOtpSendCount');
    if (!worker || !worker.email) {
      return next(new AppError('There is no email on your account. Use your current PIN, or ask EBUTECH Support.', 409));
    }
    if (!emailEnabled()) {
      return next(new AppError('Email codes are not available right now. Use your current PIN, or ask EBUTECH Support.', 503));
    }
    const now = Date.now();
    const last = worker.pinOtpSentAt ? worker.pinOtpSentAt.getTime() : 0;
    if (now - last < PIN_OTP_COOLDOWN_MS) {
      return next(new AppError('Please wait a moment before asking for another code.', 429));
    }
    const inHour = now - last < 60 * 60 * 1000;
    if (inHour && (worker.pinOtpSendCount || 0) >= PIN_OTP_MAX_PER_HOUR) {
      return next(new AppError('Too many codes asked for. Please try again later.', 429));
    }
    const code = String(crypto.randomInt(100000, 1000000));
    worker.pinOtpHash = hashToken(code);
    worker.pinOtpExpires = new Date(now + PIN_OTP_TTL_MIN * 60 * 1000);
    worker.pinOtpAttempts = 0;
    worker.pinOtpSentAt = new Date(now);
    worker.pinOtpSendCount = inHour ? (worker.pinOtpSendCount || 0) + 1 : 1;
    await worker.save({ validateBeforeSave: false });

    require('../utils/email').sendWorkerPinChangeCode({
      name: worker.fullName, email: worker.email, code, minutes: PIN_OTP_TTL_MIN,
    }).catch((e) => logger.error(`Worker PIN code email failed: ${e.message}`));

    res.status(202).json({
      status: 'success',
      message: 'We sent a code to your email.',
      data: { email: maskEmail(worker.email), expiresInMinutes: PIN_OTP_TTL_MIN },
    });
  } catch (err) { next(err); }
};

/** POST /api/worker/me/pin  { method: 'pin'|'email', currentPin | code, newPin, confirmPin } */
exports.changePin = async (req, res, next) => {
  try {
    const b = req.body || {};
    const method = b.method === 'email' ? 'email' : 'pin';
    const newPin = b.newPin;
    if (typeof newPin !== 'string' || !PIN_RE.test(newPin)) {
      return next(new AppError('Your new PIN must be 4 to 12 letters or numbers.', 400));
    }
    if (b.confirmPin !== undefined && b.confirmPin !== newPin) {
      return next(new AppError('The two new PINs do not match.', 400));
    }

    const worker = await Worker.findById(req.worker._id)
      .select('+pinHash +pinAttempts +pinLockedUntil +pinOtpHash +pinOtpExpires +pinOtpAttempts');
    if (!worker) return next(new AppError('This worker account is no longer active.', 401));
    const key = String(worker.workerNumber || '').toUpperCase();

    if (method === 'pin') {
      const current = b.currentPin;
      if (typeof current !== 'string' || !current) {
        return next(new AppError('Enter your current PIN.', 400));
      }
      const lockedMs = lockedForMs(key, worker);
      if (lockedMs > 0) {
        return res.status(429).json({
          status: 'fail', code: 'PIN_LOCKED',
          message: `Too many wrong PINs. Try again in ${Math.ceil(lockedMs / 60000)} minute${lockedMs > 60000 ? 's' : ''}, or use an email code.`,
        });
      }
      if (!(await worker.correctPin(current))) {
        noteFailure(key, worker);
        await worker.save({ validateBeforeSave: false });
        logger.warn(`PIN change refused, wrong current PIN for ${worker.workerNumber}`);
        return res.status(403).json({ status: 'fail', code: 'PIN_WRONG', message: 'That is not your current PIN.' });
      }
      if (current === newPin) {
        return next(new AppError('Choose a PIN different from the one you have now.', 400));
      }
    } else {
      const code = typeof b.code === 'string' ? b.code.trim() : '';
      if (!/^\d{6}$/.test(code)) return next(new AppError('Enter the 6-digit code we emailed you.', 400));
      if (!worker.pinOtpHash || !worker.pinOtpExpires) {
        return next(new AppError('Ask for a code first.', 400));
      }
      /* The try is taken before the code is compared, atomically, so codes
         sent all at once cannot get more than five looks (the arrival-code
         lesson, applied here from the start). */
      const admitted = await Worker.updateOne(
        { _id: worker._id, $or: [{ pinOtpAttempts: { $lt: PIN_OTP_MAX_ATTEMPTS } }, { pinOtpAttempts: { $exists: false } }] },
        { $inc: { pinOtpAttempts: 1 } },
      );
      if (!(admitted && (admitted.modifiedCount || admitted.nModified))) {
        return next(new AppError('Too many wrong codes. Ask for a new one.', 429));
      }
      if (worker.pinOtpExpires.getTime() < Date.now()) {
        return next(new AppError('That code has expired. Ask for a new one.', 400));
      }
      if (worker.pinOtpHash !== hashToken(code)) {
        return next(new AppError('That code is not right. Check the email and try again.', 400));
      }
    }

    await worker.setPin(newPin);
    clearFailures(key, worker);
    worker.pinOtpHash = undefined;
    worker.pinOtpExpires = undefined;
    worker.pinOtpAttempts = 0;
    await worker.save({ validateBeforeSave: false });
    logger.info(`Worker PIN changed in the panel: ${worker.workerNumber} (by ${method})`);

    if (worker.email && emailEnabled()) {
      require('../utils/email').sendWorkerPinChangedNotice({ name: worker.fullName, email: worker.email })
        .catch((e) => logger.error(`Worker PIN changed notice failed: ${e.message}`));
    }
    // The new session for THIS device; every older one is now refused.
    sendToken(worker, 200, res);
  } catch (err) { next(err); }
};

/** POST /api/worker/me/pin/forgot  Hand a reset request to a person at EBUTECH. */
exports.forgotPin = async (req, res, next) => {
  try {
    const SupportConversation = require('../models/SupportConversation');
    const svc = require('../utils/supportService');
    const { hours } = require('../utils/supportKnowledge');
    const filter = { 'customer.kind': 'worker', 'customer.worker': req.worker._id };

    // Asking twice opens the same request rather than a second one.
    let conv = await SupportConversation.findOne({
      ...filter, status: 'open', 'escalation.reason': 'pin_reset',
    }).lean();
    if (!conv) {
      conv = (await SupportConversation.create({
        customer: { kind: 'worker', worker: req.worker._id, name: req.worker.fullName || null },
        topic: 'account', context: { kind: null, ref: null }, handler: 'ai',
      })).toObject();
      svc.audit(conv._id, { type: 'customer', id: null, name: null }, 'created', 'pin_reset');
      await svc.addCustomerMessage(conv, 'I have forgotten my PIN. Please help me reset it.', null);
      conv = await svc.handToPerson(conv._id, {
        reason: 'pin_reset', priority: 'high',
        body: 'A person at EBUTECH will check it is you, then send a link to set a new PIN to the email on '
          + `your account. They will reply here. ${hours().line}`,
        actor: { type: 'customer', id: null, name: null },
      });
      logger.info(`Worker PIN reset asked for, handed to the team: ${req.worker.workerNumber}`);
    }
    res.status(201).json({ status: 'success', data: { conversation: svc.customerConversationView(conv) } });
  } catch (err) { next(err); }
};
