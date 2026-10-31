// controllers/authController.js
// Admin authentication: login, logout, me, change-password, forgot/reset password

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const Admin = require('../models/Admin');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const baseUrl = require('../utils/baseUrl');
const { sendPasswordResetEmail, sendTestEmail, sendNewDeviceLoginEmail, emailEnabled } = require('../utils/email');
const { clientIp, describeDevice, geolocateIp } = require('../utils/requestContext');
const totp = require('../utils/totp');
const { encrypt, decrypt } = require('../utils/fieldCrypto');

// Concurrent-device caps per role. Main admin = single device (any new sign-in
// signs the previous one out); a sub-admin may be signed in on up to 3 devices.
const DEVICE_CAP = { admin: 1, subadmin: 3, support: 3 };

// ── Helpers ───────────────────────────────────────────────────────────────────

const signToken = (id, sid) => {
  return jwt.sign({ id, sid }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });
};

/**
 * Register a fresh login session for `admin` on the current device, enforcing
 * the per-role device cap by evicting the oldest sessions when over the limit.
 * Returns { sid, evicted, device, location, ip } for the caller (login) to use
 * for the security-alert email. Also persists the change.
 */
async function registerSession(admin, req, { reset = false } = {}) {
  const ip = clientIp(req);
  const userAgent = req.headers['user-agent'] || '';
  const device = describeDevice(userAgent);
  const location = (await geolocateIp(ip)) || 'Unknown location';
  const sid = crypto.randomBytes(16).toString('hex');

  if (!Array.isArray(admin.sessions)) admin.sessions = [];
  // Password changes reset everything; a normal login keeps other devices
  // (subject to the cap below).
  if (reset) admin.sessions = [];

  const cap = DEVICE_CAP[admin.role] || 1;
  // How many existing sessions must be evicted to make room for this one.
  let evicted = 0;
  while (admin.sessions.length >= cap) {
    admin.sessions.shift(); // drop the oldest (front of the array)
    evicted++;
  }

  admin.sessions.push({ sid, ip, device, location, userAgent, createdAt: new Date(), lastSeen: new Date() });

  const isNewIp = admin.lastLoginIp && admin.lastLoginIp !== ip;
  admin.lastLogin = new Date();
  admin.lastLoginIp = ip;
  await admin.save({ validateBeforeSave: false });

  return { sid, evicted, device, location, ip, isNewIp };
}

const sendTokenResponse = (admin, sid, statusCode, res) => {
  const token = signToken(admin._id, sid);

  const cookieOptions = {
    expires: new Date(
      Date.now() +
        parseInt(process.env.JWT_COOKIE_EXPIRES_IN || 7) * 24 * 60 * 60 * 1000
    ),
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
  };

  res.cookie('jwt', token, cookieOptions);

  /* WHAT THE BROWSER GETS: the admin's own name, role and settings, never
     the password hash, the session list, the reset token, or anything of the
     second step beyond whether it is on. (A login through the second step
     has those fields loaded.) */
  const view = admin.toObject ? admin.toObject() : Object.assign({}, admin);
  delete view.password;
  delete view.sessions;
  delete view.passwordResetToken;
  delete view.passwordResetExpires;
  view.twoFactor = { enabled: !!(view.twoFactor && view.twoFactor.enabled), enabledAt: (view.twoFactor && view.twoFactor.enabledAt) || null };

  res.status(statusCode).json({
    status: 'success',
    token,
    data: { admin: view },
  });
};

// ── Controllers ───────────────────────────────────────────────────────────────

// A bcrypt hash of nothing in particular, compared against when the email has
// no account, so a missing account costs the same time as a wrong password.
const DUMMY_HASH = '$2a$12$C6UzMDM.H6dfI/f/IKcEeO5Vb9zH0qHTzM8nYqBqk1Q1jH5o0bQ7e';

/**
 * POST /api/admin/auth/login
 */
exports.login = async (req, res, next) => {
  try {
    const { email, password } = req.body;

    const admin = await Admin.findOne({ email, isActive: true }).select('+password');

    /* THE SAME WORK EITHER WAY. Without an account there was no bcrypt
       compare, so a wrong email answered in a millisecond and a wrong
       password in ~100: a stopwatch told an attacker which staff emails
       exist. A dummy compare evens the two out. */
    if (!admin) {
      await require('bcryptjs').compare(String(password || ''), DUMMY_HASH).catch(() => false);
      return next(new AppError('Incorrect email or password', 401));
    }
    if (!(await admin.correctPassword(String(password || ''), admin.password))) {
      return next(new AppError('Incorrect email or password', 401));
    }

    /* TWO-STEP VERIFICATION. The password alone opens nothing: the answer is
       a five-minute challenge, and the session is created only when the code
       from the authenticator app (or a backup code) comes back with it. */
    if (admin.twoFactor && admin.twoFactor.enabled) {
      return res.status(200).json({
        status: '2fa_required',
        message: 'Enter the 6-digit code from your authenticator app.',
        challenge: signChallenge(admin._id),
      });
    }

    return finishLogin(admin, req, res);
  } catch (err) {
    next(err);
  }
};

/** Everything after the admin has proved who they are. */
async function finishLogin(admin, req, res) {
    // Register this device as a session (enforces the per-role device cap;
    // for the main admin that means the previous device is signed out).
    const { sid, evicted, device, location, ip, isNewIp } = await registerSession(admin, req);

    logger.info(`Admin login: ${admin.email} (${device} · ${location} · ${ip})`);

    // Security alert to the MAIN admin email when the main admin signs in on a
    // new device (a previous session was evicted, or the IP is new). Best-effort
    // and fire-and-forget so a slow mail send never delays the login response.
    if (admin.role === 'admin' && (evicted > 0 || isNewIp) && emailEnabled()) {
      const alertTo = process.env.ADMIN_EMAIL || admin.email;
      sendNewDeviceLoginEmail({
        to: alertTo,
        name: admin.name,
        device,
        location,
        ip,
        time: new Date().toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' }),
        evicted: evicted > 0,
      }).catch((e) => logger.error(`New-device login alert failed: ${e.message}`));
    }

    sendTokenResponse(admin, sid, 200, res);
}

/* ── TWO-STEP VERIFICATION ────────────────────────────────────────────────── */

const CHALLENGE_TTL = '5m';
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60 * 1000;
const TWO_FA_FIELDS = '+twoFactor.secret +twoFactor.pendingSecret +twoFactor.backupCodes +twoFactor.lastStep +twoFactor.failures +twoFactor.lockedUntil';

/* A challenge is a short-lived token that says "this admin got the password
   right" and nothing more. It carries no session id, so middleware/auth.js
   refuses it as a session; its `purpose` keeps it out of anything else. */
function signChallenge(id) {
  return jwt.sign({ id, purpose: 'admin-2fa' }, process.env.JWT_SECRET, { expiresIn: CHALLENGE_TTL });
}
function readChallenge(token) {
  try {
    const d = jwt.verify(String(token || ''), process.env.JWT_SECRET);
    return d && d.purpose === 'admin-2fa' ? d : null;
  } catch (e) { return null; }
}

/**
 * Check a code against an admin loaded with TWO_FA_FIELDS. A six-digit code
 * is checked against the authenticator secret (the step either side allowed,
 * and never the same step twice); anything else is tried as a backup code,
 * which is struck off when used. Counts failures and locks the second step
 * for 15 minutes after five. Saves the admin. Returns { ok, why, usedBackup }.
 */
async function checkSecondFactor(admin, code, { secretField = 'secret' } = {}) {
  const tf = admin.twoFactor || {};
  if (tf.lockedUntil && tf.lockedUntil > new Date()) {
    const mins = Math.ceil((tf.lockedUntil - Date.now()) / 60000);
    return { ok: false, why: `Too many wrong codes. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`, locked: true };
  }
  const raw = String(code || '').trim();
  let ok = false;
  let usedBackup = false;
  if (/^\d{3}\s?\d{3}$/.test(raw)) {
    const secret = decrypt(tf[secretField]);
    const step = secret ? totp.verify(secret, raw.replace(/\s/g, '')) : -1;
    if (step !== -1 && !(typeof tf.lastStep === 'number' && step <= tf.lastStep)) {
      ok = true;
      admin.twoFactor.lastStep = step;
    }
  } else if (raw && secretField === 'secret') {
    const h = totp.hashBackup(raw);
    const left = (tf.backupCodes || []);
    if (left.includes(h)) {
      ok = true;
      usedBackup = true;
      admin.twoFactor.backupCodes = left.filter((x) => x !== h);
    }
  }
  if (ok) {
    admin.twoFactor.failures = 0;
    admin.twoFactor.lockedUntil = undefined;
  } else {
    admin.twoFactor.failures = (tf.failures || 0) + 1;
    if (admin.twoFactor.failures >= MAX_FAILURES) {
      admin.twoFactor.failures = 0;
      admin.twoFactor.lockedUntil = new Date(Date.now() + LOCK_MS);
      logger.warn(`Admin 2FA locked for 15 minutes after ${MAX_FAILURES} wrong codes: ${admin.email}`);
    }
  }
  admin.markModified('twoFactor');
  await admin.save({ validateBeforeSave: false });
  return ok ? { ok: true, usedBackup } : { ok: false, why: 'That code is not right. Check your authenticator app and try again.' };
}

/**
 * POST /api/admin/auth/login/2fa   { challenge, code }
 * The second step of signing in.
 */
exports.loginTwoFactor = async (req, res, next) => {
  try {
    const ch = readChallenge(req.body && req.body.challenge);
    if (!ch) return next(new AppError('Your sign-in timed out. Enter your email and password again.', 401));
    const admin = await Admin.findOne({ _id: ch.id, isActive: true }).select(TWO_FA_FIELDS);
    if (!admin || !admin.twoFactor || !admin.twoFactor.enabled) {
      return next(new AppError('Your sign-in timed out. Enter your email and password again.', 401));
    }
    const r = await checkSecondFactor(admin, req.body && req.body.code);
    if (!r.ok) return next(new AppError(r.why, r.locked ? 429 : 401));
    if (r.usedBackup) {
      logger.warn(`Admin signed in with a backup code: ${admin.email} (${(admin.twoFactor.backupCodes || []).length} left)`);
    }
    return finishLogin(admin, req, res);
  } catch (err) {
    next(err);
  }
};

/** GET /api/admin/auth/2fa: is it on, and how many backup codes are left. */
exports.twoFactorStatus = async (req, res, next) => {
  try {
    const admin = await Admin.findById(req.admin._id).select('+twoFactor.backupCodes');
    const tf = admin.twoFactor || {};
    res.json({ status: 'success', data: { enabled: !!tf.enabled, enabledAt: tf.enabledAt || null, backupCodesLeft: tf.enabled ? (tf.backupCodes || []).length : 0 } });
  } catch (err) { next(err); }
};

/**
 * POST /api/admin/auth/2fa/setup   { password }
 * A new secret, held as pending until a code from it comes back. The
 * password is asked again: a session left open on a desk must not be enough
 * to bind somebody else's phone to this account.
 */
exports.twoFactorSetup = async (req, res, next) => {
  try {
    const admin = await Admin.findById(req.admin._id).select('+password ' + TWO_FA_FIELDS);
    if (!(await admin.correctPassword(String((req.body && req.body.password) || ''), admin.password))) {
      return next(new AppError('Your password is not right.', 401));
    }
    if (admin.twoFactor && admin.twoFactor.enabled) {
      return next(new AppError('Two-step verification is already on. Turn it off first to move it to a new phone.', 409));
    }
    const secret = totp.newSecret();
    const sealed = encrypt(secret);
    if (!sealed) return next(new AppError('Two-step verification cannot be set up right now.', 500));
    admin.twoFactor = Object.assign({}, (admin.twoFactor && admin.twoFactor.toObject) ? admin.twoFactor.toObject() : {}, { pendingSecret: sealed });
    admin.markModified('twoFactor');
    await admin.save({ validateBeforeSave: false });
    const uri = totp.otpauthUri({ secret, account: admin.email });
    const qr = await require('qrcode').toDataURL(uri, { margin: 1, width: 240 });
    res.json({ status: 'success', data: { secret, otpauth: uri, qr } });
  } catch (err) { next(err); }
};

/**
 * POST /api/admin/auth/2fa/enable   { code }
 * Confirms the phone has the secret, switches the second step on, and
 * returns ten backup codes, shown this once. Every other device is signed
 * out: they signed in without the second step.
 */
exports.twoFactorEnable = async (req, res, next) => {
  try {
    const admin = await Admin.findById(req.admin._id).select(TWO_FA_FIELDS);
    if (!admin.twoFactor || !admin.twoFactor.pendingSecret) {
      return next(new AppError('Start the setup again: scan a new code first.', 400));
    }
    const r = await checkSecondFactor(admin, req.body && req.body.code, { secretField: 'pendingSecret' });
    if (!r.ok) return next(new AppError(r.why, r.locked ? 429 : 400));
    const codes = totp.newBackupCodes();
    admin.twoFactor.secret = admin.twoFactor.pendingSecret;
    admin.twoFactor.pendingSecret = undefined;
    admin.twoFactor.backupCodes = codes.map(totp.hashBackup);
    admin.twoFactor.enabled = true;
    admin.twoFactor.enabledAt = new Date();
    admin.sessions = (admin.sessions || []).filter((x) => x.sid === req.sessionId);
    admin.markModified('twoFactor');
    await admin.save({ validateBeforeSave: false });
    logger.info(`Admin 2FA turned on: ${admin.email}`);
    res.json({ status: 'success', message: 'Two-step verification is on.', data: { backupCodes: codes } });
  } catch (err) { next(err); }
};

/**
 * POST /api/admin/auth/2fa/disable   { password, code }
 * Both, so neither a borrowed session nor a stolen password alone can turn
 * the protection off.
 */
exports.twoFactorDisable = async (req, res, next) => {
  try {
    const admin = await Admin.findById(req.admin._id).select('+password ' + TWO_FA_FIELDS);
    if (!admin.twoFactor || !admin.twoFactor.enabled) return next(new AppError('Two-step verification is already off.', 400));
    if (!(await admin.correctPassword(String((req.body && req.body.password) || ''), admin.password))) {
      return next(new AppError('Your password is not right.', 401));
    }
    const r = await checkSecondFactor(admin, req.body && req.body.code);
    if (!r.ok) return next(new AppError(r.why, r.locked ? 429 : 400));
    admin.twoFactor = { enabled: false };
    admin.markModified('twoFactor');
    await admin.save({ validateBeforeSave: false });
    logger.warn(`Admin 2FA turned off: ${admin.email}`);
    res.json({ status: 'success', message: 'Two-step verification is off.' });
  } catch (err) { next(err); }
};

/** POST /api/admin/auth/2fa/backup-codes  { code }: ten new codes, the old ones void. */
exports.twoFactorNewBackupCodes = async (req, res, next) => {
  try {
    const admin = await Admin.findById(req.admin._id).select(TWO_FA_FIELDS);
    if (!admin.twoFactor || !admin.twoFactor.enabled) return next(new AppError('Turn on two-step verification first.', 400));
    const r = await checkSecondFactor(admin, req.body && req.body.code);
    if (!r.ok) return next(new AppError(r.why, r.locked ? 429 : 400));
    const codes = totp.newBackupCodes();
    admin.twoFactor.backupCodes = codes.map(totp.hashBackup);
    admin.markModified('twoFactor');
    await admin.save({ validateBeforeSave: false });
    res.json({ status: 'success', data: { backupCodes: codes } });
  } catch (err) { next(err); }
};

/**
 * POST /api/admin/team/:id/2fa/reset (main admin only)
 * A team member who lost their phone and their backup codes: the main admin
 * switches their second step off, and they set it up again on next sign-in.
 */
exports.twoFactorResetForMember = async (req, res, next) => {
  try {
    if (String(req.params.id) === String(req.admin._id)) {
      return next(new AppError('Use your own backup codes, or turn it off in your settings.', 400));
    }
    const target = await Admin.findById(req.params.id);
    if (!target) return next(new AppError('No such team member.', 404));
    target.twoFactor = { enabled: false };
    target.sessions = [];
    target.markModified('twoFactor');
    await target.save({ validateBeforeSave: false });
    logger.warn(`Admin 2FA reset for ${target.email} by ${req.admin.email}`);
    res.json({ status: 'success', message: `Two-step verification is off for ${target.name}, and they are signed out everywhere.` });
  } catch (err) { next(err); }
};

exports._totp = { signChallenge, readChallenge, checkSecondFactor };

/**
 * POST /api/admin/auth/logout
 */
exports.logout = async (req, res) => {
  // Remove just this device's session so its token can't be reused.
  try {
    if (req.admin && req.sessionId && Array.isArray(req.admin.sessions)) {
      req.admin.sessions = req.admin.sessions.filter((s) => s.sid !== req.sessionId);
      await req.admin.save({ validateBeforeSave: false });
    }
  } catch (_) { /* best-effort */ }

  res.cookie('jwt', 'loggedout', {
    expires: new Date(Date.now() + 5 * 1000),
    httpOnly: true,
  });
  res.status(200).json({ status: 'success', message: 'Logged out successfully' });
};

/**
 * GET /api/admin/auth/me
 */
exports.getMe = async (req, res, next) => {
  try {
    const admin = await Admin.findById(req.admin._id).select('-sessions');
    res.status(200).json({ status: 'success', data: { admin } });
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /api/admin/auth/change-password
 */
exports.changePassword = async (req, res, next) => {
  try {
    const currentPassword = typeof req.body.currentPassword === 'string' ? req.body.currentPassword : '';
    const newPassword = typeof req.body.newPassword === 'string' ? req.body.newPassword : '';
    const confirmPassword = typeof req.body.confirmPassword === 'string' ? req.body.confirmPassword : '';

    if (!currentPassword || !newPassword) {
      return next(new AppError('Please provide current and new password', 400));
    }
    if (newPassword.length < 8) {
      return next(new AppError('New password must be at least 8 characters', 400));
    }
    if (confirmPassword && newPassword !== confirmPassword) {
      return next(new AppError('New password and confirmation do not match', 400));
    }

    const admin = await Admin.findById(req.admin._id).select('+password');

    if (!(await admin.correctPassword(currentPassword, admin.password))) {
      return next(new AppError('Current password is incorrect', 401));
    }

    admin.password = newPassword;
    await admin.save();

    // Changing the password signs out every device; keep only this one.
    const { sid } = await registerSession(admin, req, { reset: true });

    logger.info(`Password changed for admin: ${admin.email}`);
    sendTokenResponse(admin, sid, 200, res);
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/admin/test-email
 * Admin – send a test email to confirm delivery is working. Returns the actual
 * delivery error message so the admin can diagnose (blocked port, bad key, etc.).
 */
exports.sendTestEmail = async (req, res, next) => {
  try {
    const emailConfigured =
      (process.env.EMAIL_HOST && process.env.EMAIL_USER) ||
      (String(process.env.EMAIL_PROVIDER).toLowerCase() === 'brevo' && process.env.BREVO_API_KEY);
    if (!emailConfigured) {
      return next(new AppError('Email is not configured on the server (.env EMAIL_* / EMAIL_PROVIDER).', 400));
    }

    let to = (req.body && req.body.to ? String(req.body.to).trim() : '') || req.admin.email;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      return next(new AppError('Please provide a valid recipient email address.', 422));
    }

    await sendTestEmail({ to });
    logger.info(`Test email sent to ${to} by admin ${req.admin.email}`);
    res.status(200).json({ status: 'success', message: `Test email sent to ${to}. Check the inbox (and spam/Promotions).` });
  } catch (err) {
    logger.error(`Test email failed: ${err.message}`);
    return next(new AppError(err.message || 'Failed to send test email.', 502));
  }
};

/**
 * POST /api/admin/auth/forgot-password
 * Generate a reset token and (optionally) email a reset link
 */
exports.forgotPassword = async (req, res, next) => {
  try {
    const email = typeof req.body.email === 'string' ? req.body.email : '';

    if (!email) {
      return next(new AppError('Please provide your email address', 400));
    }

    const admin = await Admin.findOne({ email: email.toLowerCase().trim(), isActive: true });

    // Always respond with the same message (prevents email enumeration)
    const successMsg = 'If that email is registered, a reset link has been sent.';

    if (!admin) {
      return res.status(200).json({ status: 'success', message: successMsg });
    }

    // Generate plain token (sent to admin) and its hash (stored in DB)
    const resetToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(resetToken).digest('hex');

    admin.passwordResetToken = tokenHash;
    admin.passwordResetExpires = Date.now() + 60 * 60 * 1000; // 1 hour
    await admin.save({ validateBeforeSave: false });

    // Build the full reset URL
    const resetURL = `${baseUrl(req)}/admin/reset-password?token=${resetToken}`;

    try {
      if (emailEnabled()) {
        await sendPasswordResetEmail({ name: admin.name, email: admin.email, resetURL });
      }

      const responseData = {
        status: 'success',
        message: successMsg,
      };

      // Only in an explicit development environment do we expose the reset URL
      // directly (no email configured). Fail-safe: if NODE_ENV is unset or
      // anything other than 'development', the link is NEVER returned in the
      // response — so a misconfigured deploy can't hand out password-reset links.
      if (process.env.NODE_ENV === 'development') {
        responseData.devResetURL = resetURL;
      }

      res.status(200).json(responseData);
    } catch (emailErr) {
      /* Roll the token back, and answer EXACTLY as for an unknown email. A
         500 here, against a 200 for an address with no account, told anybody
         which staff emails exist whenever the mail provider was down. */
      admin.passwordResetToken = undefined;
      admin.passwordResetExpires = undefined;
      await admin.save({ validateBeforeSave: false });
      logger.error(`Password reset email failed: ${emailErr.message}`);
      return res.status(200).json({ status: 'success', message: successMsg });
    }
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/admin/auth/reset-password/:token
 * Validate the token and set the new password
 */
exports.resetPassword = async (req, res, next) => {
  try {
    const { token } = req.params;
    const newPassword = typeof req.body.newPassword === 'string' ? req.body.newPassword : '';
    const confirmPassword = typeof req.body.confirmPassword === 'string' ? req.body.confirmPassword : '';

    if (!token) {
      return next(new AppError('Reset token is required', 400));
    }
    if (!newPassword) {
      return next(new AppError('New password is required', 400));
    }
    if (newPassword.length < 8) {
      return next(new AppError('Password must be at least 8 characters', 400));
    }
    if (confirmPassword && newPassword !== confirmPassword) {
      return next(new AppError('Passwords do not match', 400));
    }

    // Hash the incoming token and compare with DB
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

    const admin = await Admin.findOne({
      passwordResetToken: tokenHash,
      passwordResetExpires: { $gt: Date.now() },
    });

    if (!admin) {
      return next(new AppError('Reset link is invalid or has expired (links expire after 1 hour)', 400));
    }

    // Set new password and clear reset fields
    admin.password = newPassword;
    admin.passwordResetToken = undefined;
    admin.passwordResetExpires = undefined;
    await admin.save();

    logger.info(`Password reset successful for admin: ${admin.email}`);

    /* A RESET LINK IS NOT THE SECOND STEP. It used to sign the admin straight
       in, so anybody holding the admin's mailbox walked past two-step
       verification. Every device is signed out; with the second step on, the
       answer is a challenge, exactly as a sign-in. */
    if (admin.twoFactor && admin.twoFactor.enabled) {
      admin.sessions = [];
      await admin.save({ validateBeforeSave: false });
      return res.status(200).json({
        status: '2fa_required',
        message: 'Password changed. Enter the 6-digit code from your authenticator app to sign in.',
        challenge: signChallenge(admin._id),
      });
    }
    // A reset signs out every previously-active device; keep only this one.
    const { sid } = await registerSession(admin, req, { reset: true });
    sendTokenResponse(admin, sid, 200, res);
  } catch (err) {
    next(err);
  }
};
