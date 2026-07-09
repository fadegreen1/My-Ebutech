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

    req.admin = currentAdmin;
    next();
  } catch (err) {
    logger.error(`Auth middleware error: ${err.message}`);
    next(new AppError('Authentication failed.', 401));
  }
};

/**
 * Role-based access control
 * Usage: restrictTo('superadmin')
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
