// middleware/clientAuth.js
// Protects client-account routes. Mirrors middleware/workerAuth.js but with a
// 'client'-scoped token, so a worker token can never be replayed against a
// client endpoint (or the reverse).

'use strict';

const jwt = require('jsonwebtoken');
const Client = require('../models/Client');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');

function readToken(req) {
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    return req.headers.authorization.split(' ')[1];
  }
  if (req.cookies && req.cookies.cjwt) return req.cookies.cjwt;
  return null;
}

exports.protectClient = async (req, res, next) => {
  try {
    const token = readToken(req);
    if (!token) return next(new AppError('Please sign in to continue.', 401));

    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (err) {
      return next(new AppError('Your session has expired. Please sign in again.', 401));
    }
    if (!decoded || decoded.kind !== 'client') {
      return next(new AppError('Invalid session.', 401));
    }

    // `passwordHash` is select:false, but clientView reports `hasPassword` from
    // it. Without this the flag reads false for every account, so the app would
    // offer "set a password" to people who already have one. The hash is never
    // serialised — clientView only ever emits the boolean.
    const client = await Client.findById(decoded.id).select('+passwordHash');
    if (!client || !client.isActive) {
      return next(new AppError('This account is no longer active.', 401));
    }

    req.client = client;
    next();
  } catch (err) {
    logger.error(`Client auth error: ${err.message}`);
    next(new AppError('Authentication failed.', 401));
  }
};

/**
 * Same as protectClient but never fails: attaches req.client when a valid token
 * is present and simply continues when it isn't. For endpoints that work both
 * signed-in and signed-out.
 */
exports.attachClient = async (req, res, next) => {
  try {
    const token = readToken(req);
    if (!token) return next();
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (decoded && decoded.kind === 'client') {
      // `passwordHash` is select:false, but clientView reports `hasPassword` from
    // it. Without this the flag reads false for every account, so the app would
    // offer "set a password" to people who already have one. The hash is never
    // serialised — clientView only ever emits the boolean.
    const client = await Client.findById(decoded.id).select('+passwordHash');
      if (client && client.isActive) req.client = client;
    }
  } catch (_) { /* anonymous is fine here */ }
  next();
};
