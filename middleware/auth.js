// middleware/auth.js
// JWT-based authentication & role-based authorization for admin routes

const jwt = require('jsonwebtoken');
const Admin = require('../models/Admin');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');

/**
 * Verify JWT and attach admin to request
 */
exports.protect = async (req, res, next) => {
  try {
    let token;

    // 1. Check Authorization header
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
      token = req.headers.authorization.split(' ')[1];
    }
    // 2. Fallback: check HttpOnly cookie
    else if (req.cookies && req.cookies.jwt) {
      token = req.cookies.jwt;
    }

    if (!token) {
      return next(new AppError('You are not logged in. Please log in to access this resource.', 401));
    }

    // Verify token
    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
      // A two-step challenge proves a password, not a session.
      if (decoded && decoded.purpose) return next(new AppError('Invalid authentication token.', 401));
    } catch (err) {
      if (err.name === 'TokenExpiredError') {
        return next(new AppError('Your session has expired. Please log in again.', 401));
      }
      return next(new AppError('Invalid authentication token.', 401));
    }

    // Check admin still exists and is active
    const currentAdmin = await Admin.findById(decoded.id).select('+passwordChangedAt');
    if (!currentAdmin || !currentAdmin.isActive) {
      return next(new AppError('The account associated with this token no longer exists.', 401));
    }

    // Check if password was changed after token was issued
    if (currentAdmin.changedPasswordAfter(decoded.iat)) {
      return next(new AppError('Password was recently changed. Please log in again.', 401));
    }

    // Device/session enforcement: the token's session id must still be in the
    // account's active sessions. If it was evicted (e.g. this admin signed in on
    // another device, or a sub-admin exceeded the 3-device cap), the session is
    // gone and the token is no longer valid — forcing a fresh login.
    const sid = decoded.sid;
    const sessions = Array.isArray(currentAdmin.sessions) ? currentAdmin.sessions : [];
    const activeSession = sid ? sessions.find((s) => s.sid === sid) : null;
    if (!activeSession) {
      return next(new AppError('Your session has ended — you may have signed in on another device. Please log in again.', 401));
    }

    // Touch lastSeen (best-effort; don't block the request on it)
    activeSession.lastSeen = new Date();
    currentAdmin.save({ validateBeforeSave: false }).catch(() => {});

    req.admin = currentAdmin;
    req.sessionId = sid;

    /* THE SUPPORT ROLE SEES SUPPORT AND NOTHING ELSE, enforced here rather
       than route by route. Dozens of admin routes are `protect` alone (open
       to any signed-in admin), so a new role given to a support hire would
       otherwise inherit all of them. A support account reaches its inbox and
       its own sign-in routes; every other admin route answers 403. */
    if (currentAdmin.role === 'support') {
      const path = `${req.baseUrl || ''}${req.path || ''}`;
      if (!/^\/api\/admin\/(support(\/|$)|auth\/(me|logout|change-password|2fa(\/(setup|enable|disable|backup-codes))?)$)/.test(path)) {
        return next(new AppError('Your account can only use EBUTECH Support.', 403));
      }
    }
    next();
  } catch (err) {
    logger.error(`Auth middleware error: ${err.message}`);
    next(new AppError('Authentication failed.', 401));
  }
};

/**
 * Role-based access control
 * Usage: restrictTo('admin')  — 'admin' = full access, 'subadmin' = restricted
 */
exports.restrictTo = (...roles) => {
  return (req, res, next) => {
    if (!roles.includes(req.admin.role)) {
      return next(
        new AppError('You do not have permission to perform this action.', 403)
      );
    }
    next();
  };
};
