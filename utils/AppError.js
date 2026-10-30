// utils/AppError.js
// Custom error class for operational (expected) errors

class AppError extends Error {
  /**
   * @param {string} message     the sentence the user reads — never empty
   * @param {number} statusCode
   * @param {string} [code]      a stable machine-readable reason, when the
   *                             caller has to tell several refusals apart
   *
   * `code` exists because a status code is sometimes not enough. Three
   * different things can go wrong when a client picks a professional off the
   * ring — the candidate was taken by another booking, the candidate is no
   * longer eligible, the booking can no longer be chosen for — and every one of
   * them is a 409 and a different sentence in the app. Matching on the message
   * text would tie the app to English prose it does not control.
   *
   * Optional and additive: an AppError without one behaves exactly as before,
   * and `code` only reaches the response when it is a string (Mongo's duplicate
   * key error sets a NUMERIC `code`, which must never be echoed as a reason).
   */
  constructor(message, statusCode, code) {
    super(message);
    this.statusCode = statusCode;
    this.status = `${statusCode}`.startsWith('4') ? 'fail' : 'error';
    this.isOperational = true; // Distinguishes from unexpected bugs
    if (typeof code === 'string' && code) this.code = code;

    Error.captureStackTrace(this, this.constructor);
  }
}

module.exports = AppError;
