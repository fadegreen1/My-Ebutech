// middleware/clientAuth.js
// Protects client-account routes. Mirrors middleware/workerAuth.js but with a
// 'client'-scoped token, so a worker token can never be replayed against a
// client endpoint (or the reverse).

'use strict';

const jwt = require('jsonwebtoken');
const Client = require('../models/Client');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
/* Rule 1: the sign-in and account paths come from the one file that defines
   every URL, never from a string here. */
const { LINKS } = require('../utils/siteConfig');

function readToken(req) {
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    return req.headers.authorization.split(' ')[1];
  }
  if (req.cookies && req.cookies.cjwt) return req.cookies.cjwt;
  return null;
}

/* A session issued before the password was last set is over. A second's
   grace, because the token minted in the same request as the change carries
   a whole-second `iat` that can read just under `passwordChangedAt`. */
function issuedBeforePasswordChange(client, decoded) {
  if (!client.passwordChangedAt || !decoded || !decoded.iat) return false;
  return decoded.iat * 1000 < client.passwordChangedAt.getTime() - 1000;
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
    if (issuedBeforePasswordChange(client, decoded)) {
      return next(new AppError('Your password was changed. Please sign in again.', 401));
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
      if (client && client.isActive && !issuedBeforePasswordChange(client, decoded)) req.client = client;
    }
  } catch (_) { /* anonymous is fine here */ }
  next();
};

/**
 * Gate a PAGE, not an API route.
 *
 * ⚠️  THE BUG THIS FIXES. `/account` — the whole signed-in web app — was served
 * to anybody. The HTML rendered, the shell painted, and `account-page.js` then
 * called `/api/client/auth/me` and redirected to /login when it failed. So a
 * stranger opening the link SAW THE INSIDE OF THE APP: the shell, the tabs, the
 * empty EBUPAY card, the booking screens, for as long as that round trip took.
 * On a slow Nigerian connection that is a second or more of somebody else's
 * account furniture, and on a throttled one it never redirected at all.
 *
 * A client-side check cannot fix that, because the content it is trying to hide
 * has already been sent. This refuses before `res.render`, so an unauthenticated
 * request receives a redirect and nothing else — no markup, no screen names, no
 * shape of the product.
 *
 * It verifies the SIGNATURE rather than merely noting a cookie exists: a
 * cookie is attacker-controlled, and "has a cjwt header" is not authentication.
 * It deliberately does NOT hit the database. This runs before every page paint,
 * and a Mongo round trip in front of the account would make the slowest screen
 * in the product slower; the endpoints behind it all use `protectClient`, which
 * does load and check the account. The worst this can do is let a deleted
 * client reach a shell whose every request then 401s — which is exactly where
 * the client-side gate takes over.
 *
 * `next` carries them back after signing in, so a tapped link or a bookmark
 * does not dump them on the account root having lost where they were going.
 */
function hasClientSession(req) {
  const token = readToken(req);
  if (!token) return false;
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    return !!(decoded && decoded.kind === 'client');
  } catch (err) {
    /* Expired or tampered with. Same answer as no token at all — telling
       somebody WHICH it was is free information about whether an account
       exists (rule 7). */
    return false;
  }
}

exports.requireClientPage = (req, res, next) => {
  if (hasClientSession(req)) return next();
  const wanted = req.originalUrl && req.originalUrl !== '/' ? req.originalUrl : LINKS.account;
  return res.redirect(302, `${LINKS.login}?next=${encodeURIComponent(wanted)}`);
};

/* A signed token, checked the same way as the gate above and with the same
   limits (no database): the public shop page (/shop) asks it only to decide
   whether to draw the guest shell. Nothing private is served on its answer. */
exports.hasClientSession = hasClientSession;
