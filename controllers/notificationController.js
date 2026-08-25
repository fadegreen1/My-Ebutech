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
  if (client.email) or.push({ email: String(client.email).trim().toLowerCase() });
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

/* ── Worker ─────────────────────────────────────────────────────────────── */

/** GET /api/worker/notifications */
exports.workerList = (req, res, next) =>
  listAndRead({ audience: 'worker', worker: req.worker._id }, res, next);

/** GET /api/worker/notifications/unread */
exports.workerUnread = (req, res, next) =>
  countOnly({ audience: 'worker', worker: req.worker._id }, res, next);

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
