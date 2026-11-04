// middleware/workerAuth.js
// Protects worker-portal routes. Verifies the worker JWT (Authorization header
// or the 'wjwt' cookie), confirms it's a worker-scoped token, and attaches the
// live Worker record to req.worker.

'use strict';

const jwt = require('jsonwebtoken');
const Worker = require('../models/Worker');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const RevokedToken = require('../models/RevokedToken');

exports.protectWorker = async (req, res, next) => {
  try {
    let token;
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
      token = req.headers.authorization.split(' ')[1];
    } else if (req.cookies && req.cookies.wjwt) {
      token = req.cookies.wjwt;
    }
    if (!token) {
      return next(new AppError('Please log in to your worker profile.', 401));
    }

    let decoded;
    try {
      // The algorithm is pinned: only the HMAC this server signs with.
      decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    } catch (err) {
      return next(new AppError('Your session has expired. Please log in again.', 401));
    }
    if (!decoded || decoded.kind !== 'worker') {
      return next(new AppError('Invalid worker session.', 401));
    }

    /* SIGNED OUT MEANS OVER. A token whose owner pressed Sign out is on the
       revoked list until it would have expired (models/RevokedToken.js).
       Tokens minted before sessions carried an id have no `jti`, and run out
       on their own within the week. */
    if (decoded.jti && await RevokedToken.exists({ jti: decoded.jti })) {
      return next(new AppError('You signed out. Please sign in again.', 401));
    }

    const worker = await Worker.findById(decoded.id);
    if (!worker || !worker.isActive || !worker.accessEnabled) {
      return next(new AppError('This worker account is no longer active.', 401));
    }
    // Issued before the PIN was last set: over (a second's grace for the
    // token minted in the same request as the change).
    if (worker.pinChangedAt && decoded.iat && decoded.iat * 1000 < worker.pinChangedAt.getTime() - 1000) {
      return next(new AppError('Your PIN was changed. Please sign in again.', 401));
    }

    req.worker = worker;
    // The session itself, so Sign out can revoke exactly this one.
    req.workerSession = { jti: decoded.jti || null, exp: decoded.exp || null };
    next();
  } catch (err) {
    logger.error(`Worker auth error: ${err.message}`);
    next(new AppError('Authentication failed.', 401));
  }
};
