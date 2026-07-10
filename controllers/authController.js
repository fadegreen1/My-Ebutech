// controllers/authController.js
// Admin authentication: login, logout, me, change-password, forgot/reset password

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const Admin = require('../models/Admin');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const baseUrl = require('../utils/baseUrl');
const { sendPasswordResetEmail, sendTestEmail, emailEnabled } = require('../utils/email');

// ── Helpers ───────────────────────────────────────────────────────────────────

const signToken = (id) => {
  return jwt.sign({ id }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });
};

const sendTokenResponse = (admin, statusCode, res) => {
  const token = signToken(admin._id);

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

    admin.lastLogin = Date.now();
    await admin.save({ validateBeforeSave: false });

    logger.info(`Admin login: ${admin.email}`);
    sendTokenResponse(admin, 200, res);
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/admin/auth/logout
 */
exports.logout = (req, res) => {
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
    const admin = await Admin.findById(req.admin._id);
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

    logger.info(`Password changed for admin: ${admin.email}`);
    sendTokenResponse(admin, 200, res);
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
    const resetURL = `${baseUrl(req)}/admin-reset-password.html?token=${resetToken}`;

    try {
      if (emailEnabled()) {
        await sendPasswordResetEmail({ name: admin.name, email: admin.email, resetURL });
      }

      const responseData = {
        status: 'success',
        message: successMsg,
      };

      // In development, expose the reset URL directly (no email configured)
      if (process.env.NODE_ENV !== 'production') {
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

    logger.info(`Password reset successful for admin: ${admin.email}`);
    sendTokenResponse(admin, 200, res);
  } catch (err) {
    next(err);
  }
};
