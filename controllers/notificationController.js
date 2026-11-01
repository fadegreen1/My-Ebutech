// controllers/notificationController.js
// Reading back the record of what EBUTECH told someone.
//
// Written by utils/push.js at the moment a notification is sent — see
// models/Notification.js for why it is recorded there and why the record
// survives a push that never went out.
//
// Both sides live in this file so the two halves cannot drift: the shape of a
// row, the page size, and what "read" means are each stated once.

'use strict';

const mongoose = require('mongoose');
const Notification = require('../models/Notification');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');

const PAGE_LIMIT = 50;

/** Identical both ways. A notification is a record; there is nothing to hide. */
const view = (n) => ({
  id: n._id,
  type: n.type || 'general',
  title: n.title || '',
  body: n.body || '',
  // What a push payload would have carried, so tapping a row lands in the same
  // place tapping the notification would have.
  data: n.data || {},
  code: (n.data && n.data.code) || null,
  jobId: (n.data && n.data.jobId) || (n.booking ? String(n.booking) : null),
  read: !!n.readAt,
  createdAt: n.createdAt,
});

/**
 * The addressing rule for a signed-in client.
 *
 * Deliberately identical to jobMessageController.clientOwns and to the bookings
 * list: email, or a phone that has actually been VERIFIED. An unverified phone
 * proves nothing — anyone can type a number into a booking form — and matching
 * on one would hand someone else's notifications to whoever claimed the number.
 */
function clientFilter(client) {
  const or = [];
  // The account itself: proof by session (NEW-68, utils/bookingScope.js).
  if (client && client._id) or.push({ client: client._id });
  // A VERIFIED email only (NEW-64): an unproved address is anybody's.
  if (client.email && client.emailVerifiedAt) or.push({ email: String(client.email).trim().toLowerCase() });
  if (client.phoneVerifiedAt) {
    const last10 = String(client.phone || '').replace(/\D/g, '').slice(-10);
    if (last10.length === 10) or.push({ phone10: last10 });
  }
  return or;
}

/**
 * List, then mark what was listed as read.
 *
 * Opening the feed IS reading it — the alternative is a badge that survives the
 * one action that should clear it. `unread` is counted before the write, so the
 * screen can still say "3 new" on the load that clears them.
 */
async function listAndRead(filter, res, next) {
  try {
    const [rows, unread] = await Promise.all([
      Notification.find(filter).sort({ createdAt: -1 }).limit(PAGE_LIMIT).lean(),
      Notification.countDocuments(Object.assign({ readAt: null }, filter)),
    ]);

    // Fire-and-forget: a failed bookkeeping write must never stop someone
    // seeing what they were told.
    Notification.updateMany(
      Object.assign({ readAt: null }, filter),
      { $set: { readAt: new Date() } },
    ).catch((e) => logger.warn(`Marking notifications read failed: ${e.message}`));

    res.status(200).json({
      status: 'success',
      results: rows.length,
      unread,
      data: rows.map(view),
    });
  } catch (err) {
    next(err);
  }
}

/** Just the number, for a badge — no rows, and nothing is marked read. */
async function countOnly(filter, res, next) {
  try {
    const unread = await Notification.countDocuments(Object.assign({ readAt: null }, filter));
    res.status(200).json({ status: 'success', data: { unread } });
  } catch (err) {
    next(err);
  }
}

/**
 * Mark SOME of them read, and answer with what is left.
 *
 * WHY THIS EXISTS
 * ---------------
 * Listing the feed was the only way anything became read. That is right for
 * the feed and wrong for everything else, because the feed is not how anybody
 * actually reads a notification: they tap the one on their lock screen, land
 * on the message, read it, and get on with their day. The record stayed
 * unread, so the bell kept a dot for something they had already dealt with,
 * and the only way to put it out was to open a screen they had no reason to
 * open.
 *
 * BY BOOKING, NOT BY ROW. Three messages about one job produce three rows.
 * Reading the thread deals with all three, and clearing only the one that was
 * tapped would leave a badge saying 2 for messages that have just been read.
 * So a caller says WHAT THEY READ — this booking, this job, or this kind of
 * thing — rather than which row they happened to tap.
 *
 * Three selectors, and at least one is required. An empty body is refused
 * rather than treated as "everything": "mark all read" is a decision somebody
 * makes on purpose, and a bug that sends `{}` must not silently clear a feed.
 *
 *   { ids: [...] }     specific rows, for a caller that has them
 *   { jobId } / { code }  everything about one booking
 *   { types: [...] }   everything of a kind, for the notifications that belong
 *                      to no booking at all (payouts, wallet top-ups)
 *
 * SCOPED TO THE CALLER'S OWN FILTER, exactly like removeOne: an id, a code or
 * a job from somebody else's feed matches nothing and marks nothing. It cannot
 * be used to probe whether a notification exists either, because the answer is
 * the caller's own remaining count and never what was found.
 */
const MAX_IDS = 100;

async function markRead(filter, body, res, next) {
  try {
    const b = body || {};
    const and = [];

    const ids = Array.isArray(b.ids)
      ? b.ids.filter((id) => mongoose.Types.ObjectId.isValid(id)).slice(0, MAX_IDS)
      : [];
    if (ids.length) and.push({ _id: { $in: ids } });

    // The worker addresses a booking by job id, the client by tracking code —
    // each uses what its own endpoints already take. `booking` is set on the
    // record itself for the worker side; the client's code lives in the push
    // payload, which is what `data.code` is.
    const jobId = String(b.jobId || '').trim();
    if (jobId) {
      if (!mongoose.Types.ObjectId.isValid(jobId)) {
        return next(new AppError('That job id is not valid.', 400));
      }
      and.push({ $or: [{ booking: jobId }, { 'data.jobId': jobId }] });
    }

    const code = String(b.code || '').trim().toUpperCase();
    if (code) {
      if (!/^EBU-[A-Z0-9]{6}$/.test(code)) {
        return next(new AppError('That booking reference is not valid.', 400));
      }
      and.push({ 'data.code': code });
    }

    const types = Array.isArray(b.types)
      ? b.types.filter((t) => typeof t === 'string' && /^[a-z_]{1,40}$/.test(t)).slice(0, 20)
      : [];
    if (types.length) and.push({ type: { $in: types } });

    if (!and.length) {
      return next(new AppError('Say which notifications to mark read.', 400));
    }

    /* One $or across the selectors: a caller naming both a job and a type means
       "either of these", which is what a screen showing both kinds of thing
       actually read.

       The CLIENT's own filter is already a $or (email, or a verified phone), and
       an object cannot hold two `$or` keys — the second silently wins, which
       here would mean dropping the ownership rule and marking read across every
       account that had a matching notification. So when the filter brings one,
       both go under $and. */
    const scope = Object.assign({ readAt: null }, filter);
    if (scope.$or) {
      scope.$and = [{ $or: scope.$or }, { $or: and }];
      delete scope.$or;
    } else {
      scope.$or = and;
    }

    await Notification.updateMany(scope, { $set: { readAt: new Date() } });

    // What is LEFT, so a badge can be set from the answer rather than guessed
    // at or refetched.
    const unread = await Notification.countDocuments(Object.assign({ readAt: null }, filter));
    res.status(200).json({ status: 'success', data: { unread } });
  } catch (err) {
    next(err);
  }
}

/* ── Worker ─────────────────────────────────────────────────────────────── */

/** GET /api/worker/notifications */
exports.workerList = (req, res, next) =>
  listAndRead({ audience: 'worker', worker: req.worker._id }, res, next);

/** GET /api/worker/notifications/unread */
exports.workerUnread = (req, res, next) =>
  countOnly({ audience: 'worker', worker: req.worker._id }, res, next);

/** POST /api/worker/notifications/read   { ids?, jobId?, types? } */
exports.workerMarkRead = (req, res, next) =>
  markRead({ audience: 'worker', worker: req.worker._id }, req.body, res, next);

/* ── Client ─────────────────────────────────────────────────────────────── */

/** GET /api/client/notifications */
exports.clientList = (req, res, next) => {
  const or = clientFilter(req.client);
  // Never match everything. An account with no email and no verified phone
  // matches nothing, which is correct — the same guard the bookings list uses.
  if (!or.length) {
    return res.status(200).json({ status: 'success', results: 0, unread: 0, data: [] });
  }
  return listAndRead({ audience: 'client', $or: or }, res, next);
};

/** GET /api/client/notifications/unread */
exports.clientUnread = (req, res, next) => {
  const or = clientFilter(req.client);
  if (!or.length) {
    return res.status(200).json({ status: 'success', data: { unread: 0 } });
  }
  return countOnly({ audience: 'client', $or: or }, res, next);
};

/** POST /api/client/notifications/read   { ids?, code?, types? } */
exports.clientMarkRead = (req, res, next) => {
  const or = clientFilter(req.client);
  // Nothing addressed to this account, so nothing to mark. Answers the same
  // shape as a successful call rather than an error: an account with no email
  // and no verified phone is a normal state, not a fault.
  if (!or.length) {
    return res.status(200).json({ status: 'success', data: { unread: 0 } });
  }
  return markRead({ audience: 'client', $or: or }, req.body, res, next);
};

/* ── Both ───────────────────────────────────────────────────────────────── */

/**
 * DELETE /api/{worker,client}/notifications/:id
 * Clearing one row off your own feed. Scoped to the caller's own filter, so an
 * id from someone else's feed is a 404 rather than a delete.
 */
function removeOne(filter) {
  return async (req, res, next) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        return next(new AppError('Notification not found.', 404));
      }
      const gone = await Notification.findOneAndDelete(
        Object.assign({ _id: req.params.id }, filter),
      );
      if (!gone) return next(new AppError('Notification not found.', 404));
      res.status(200).json({ status: 'success', data: {} });
    } catch (err) {
      next(err);
    }
  };
}

exports.workerRemove = (req, res, next) =>
  removeOne({ audience: 'worker', worker: req.worker._id })(req, res, next);

exports.clientRemove = (req, res, next) => {
  const or = clientFilter(req.client);
  if (!or.length) return next(new AppError('Notification not found.', 404));
  return removeOne({ audience: 'client', $or: or })(req, res, next);
};
