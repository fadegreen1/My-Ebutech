// utils/AppError.js
// Custom error class for operational (expected) errors

class AppError extends Error {
  constructor(message, statusCode) {
    super(message);
    this.statusCode = statusCode;
    this.status = `${statusCode}`.startsWith('4') ? 'fail' : 'error';
    this.isOperational = true; // Distinguishes from unexpected bugs

    Error.captureStackTrace(this, this.constructor);
  }
}

module.exports = AppError;
