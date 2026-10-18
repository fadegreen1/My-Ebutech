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

  admin.password = undefined;
  admin.sessions = undefined; // never leak the session list to the client

  res.status(statusCode).json({
    status: 'success',
    token,
    data: { admin },
  });
};

// ── Controllers ───────────────────────────────────────────────────────────────

/**
 * POST /api/admin/auth/login
 */
exports.login = async (req, res, next) => {
  try {
    const { email, password } = req.body;

    const admin = await Admin.findOne({ email, isActive: true }).select('+password');

    if (!admin || !(await admin.correctPassword(password, admin.password))) {
      return next(new AppError('Incorrect email or password', 401));
    }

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
  } catch (err) {
    next(err);
  }
};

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
    const { currentPassword, newPassword, confirmPassword } = req.body;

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
    const { email } = req.body;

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
      // Roll back token if email send failed
      admin.passwordResetToken = undefined;
      admin.passwordResetExpires = undefined;
      await admin.save({ validateBeforeSave: false });
      logger.error(`Password reset email failed: ${emailErr.message}`);
      return next(new AppError('Failed to send reset email. Please try again.', 500));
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
    const { newPassword, confirmPassword } = req.body;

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

    // A reset signs out every previously-active device; keep only this one.
    const { sid } = await registerSession(admin, req, { reset: true });

    logger.info(`Password reset successful for admin: ${admin.email}`);
    sendTokenResponse(admin, sid, 200, res);
  } catch (err) {
    next(err);
  }
};
