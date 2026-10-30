// middleware/errorHandler.js
// Centralised error handling for all Express errors

const AppError = require('../utils/AppError');
const logger = require('../utils/logger');

// ── Mongoose-specific error handlers ──────────────────────────────────────────

const handleCastErrorDB = (err) => {
  const message = `Invalid ${err.path}: ${err.value}.`;
  return new AppError(message, 400);
};

const handleDuplicateFieldsDB = (err) => {
  const field = Object.keys(err.keyValue)[0];
  const value = err.keyValue[field];
  const message = `Duplicate field value: "${value}" for field "${field}". Please use another value.`;
  return new AppError(message, 400);
};

const handleValidationErrorDB = (err) => {
  const errors = Object.values(err.errors).map((el) => el.message);
  const message = `Invalid input data: ${errors.join('. ')}`;
  return new AppError(message, 400);
};

// ── JWT error handlers ─────────────────────────────────────────────────────────

const handleJWTError = () =>
  new AppError('Invalid token. Please log in again.', 401);

const handleJWTExpiredError = () =>
  new AppError('Your token has expired. Please log in again.', 401);

// ── Response senders ──────────────────────────────────────────────────────────

/* A stable machine-readable reason, when the caller set one.
   STRING ONLY: Mongo's duplicate-key error carries a NUMERIC `code` (11000),
   and echoing that as a reason would hand clients a number that means something
   else entirely. See the note on AppError's constructor. */
const reasonOf = (err) => (typeof err.code === 'string' && err.code ? { code: err.code } : {});

const sendErrorDev = (err, res) => {
  res.status(err.statusCode).json({
    status: err.status,
    error: err,
    message: err.message,
    ...reasonOf(err),
    stack: err.stack,
  });
};

const sendErrorProd = (err, res) => {
  // Operational, trusted errors: send message to client
  if (err.isOperational) {
    return res.status(err.statusCode).json({
      status: err.status,
      ...reasonOf(err),
      /* NEVER AN EMPTY MESSAGE, whatever happened upstream.
         An empty string is falsy, so both clients fall through it to their own
         "Request failed (400)." placeholder and the user is shown a status
         code. That is exactly how the clone above lost every message in
         production for as long as it existed, and a second way to arrive at
         the same place should not be one line away. A vague sentence is a poor
         answer; a number is not an answer at all. */
      message: err.message || 'That did not work. Please try again.',
    });
  }

  // Programming or unknown error: don't leak details
  logger.error('UNEXPECTED ERROR:', err);
  return res.status(500).json({
    status: 'error',
    message: 'Something went wrong. Please try again later.',
  });
};

// ── Main error handler ─────────────────────────────────────────────────────────

module.exports = (err, req, res, next) => {
  err.statusCode = err.statusCode || 500;
  err.status = err.status || 'error';

  // A 4xx is a client mistake, not an application fault — most of them are
  // internet noise (bots probing /.env, /wp-admin, etc). Log 404s at info,
  // other 4xx at warn, and reserve `error` for genuine server-side breakage
  // (5xx). This stops routine scanner traffic from painting the Render log
  // red and drowning out real problems.
  const line = `${err.statusCode} – ${err.message} – ${req.originalUrl} – ${req.method} – ${req.ip}`;
  if (err.statusCode >= 500) {
    logger.error(line);
  } else if (err.statusCode === 404) {
    logger.info(line);
  } else {
    logger.warn(line);
  }

  if (process.env.NODE_ENV === 'development') {
    return sendErrorDev(err, res);
  }

  /* ═══════════════════════════════════════════════════════════════════════
     NO CLONE. THE CLONE ATE EVERY ERROR MESSAGE IN PRODUCTION.

     This line used to read:

         let error = Object.assign(Object.create(Object.getPrototypeOf(err)), err);

     `Object.assign` copies OWN ENUMERABLE properties, and `Error.message` is
     an own property that is NOT enumerable — `super(message)` defines it that
     way, and every AppError goes through `super(message)`. So the copy
     inherited `Error.prototype.message`, which is the empty string, while
     `statusCode`, `status` and `isOperational` (assigned normally) all copied
     across perfectly. The result passed every eye test: right status, right
     shape, `isOperational` true, and `message: ""`.

     What both clients then did with an empty message is fall back to their own
     placeholder, so a worker who mistyped an arrival code was told
     "Request failed (400)." instead of "That code does not match. Please check
     with the client and try again." Every carefully written sentence in this
     codebase was being thrown away between the controller and the user.

     IT WAS INVISIBLE IN DEVELOPMENT, because sendErrorDev sends the ORIGINAL
     `err`, message intact. It only ever happened in production, which is where
     nobody is reading the response body by hand.

     The clone existed to avoid mutating `err` while deriving a friendlier
     error from it. It was never needed: every handler below RETURNS A NEW
     AppError rather than editing the one it was given, so working from `err`
     directly mutates nothing. `else if`, not four `if`s, because these are
     five mutually exclusive kinds of error and re-testing `error.name` after
     reassigning `error` was reading the NEW error's name.
     ═══════════════════════════════════════════════════════════════════════ */
  let error = err;

  if (err.name === 'CastError') error = handleCastErrorDB(err);
  else if (err.code === 11000) error = handleDuplicateFieldsDB(err);
  else if (err.name === 'ValidationError') error = handleValidationErrorDB(err);
  else if (err.name === 'JsonWebTokenError') error = handleJWTError();
  else if (err.name === 'TokenExpiredError') error = handleJWTExpiredError();

  sendErrorProd(error, res);
};
