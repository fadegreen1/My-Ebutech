// controllers/deviceController.js
// Push-device registration for the mobile apps.
//
// Two very different trust levels here, deliberately kept apart:
//   • Workers are authenticated (protectWorker), so their device hangs off
//     their account and there's no ambiguity about who registered it.
//   • Clients have no accounts, so their device hangs off the booking and the
//     tracking code is what authorises registration. That is a weaker boundary,
//     so the client route is rate-limited, capped at a few devices per booking,
//     and refuses bookings that are finished or cancelled.

'use strict';

const ContactInquiry = require('../models/ContactInquiry');
const Worker = require('../models/Worker');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const { isExpoPushToken, MAX_TOKENS_PER_BOOKING } = require('../utils/push');

const PLATFORMS = ['ios', 'android', 'web'];

function readToken(req) {
  const body = req.body || {};
  return String(body.expoPushToken || body.token || '').trim();
}
function readPlatform(req) {
  const p = String((req.body && req.body.platform) || '').trim().toLowerCase();
  return PLATFORMS.includes(p) ? p : undefined;
}

/**
 * POST /api/worker/devices   (protectWorker)
 * Body: { expoPushToken, platform? }
 * Idempotent: re-registering the same token just refreshes lastSeenAt.
 */
exports.registerWorkerDevice = async (req, res, next) => {
  try {
    const token = readToken(req);
    if (!isExpoPushToken(token)) {
      return next(new AppError('A valid Expo push token is required.', 400));
    }
    const platform = readPlatform(req);

    // Drop any existing copy first so this is a true upsert on `token`, then
    // push the fresh entry. Two steps because Mongo can't $pull and $push the
    // same array path in one update.
    await Worker.updateOne(
      { _id: req.worker._id },
      { $pull: { pushTokens: { token } } }
    );
    await Worker.updateOne(
      { _id: req.worker._id },
      { $push: { pushTokens: { token, platform, lastSeenAt: new Date() } } }
    );

    // A token can only belong to one worker at a time — if this device was
    // previously signed in as someone else, that registration is now stale.
    await Worker.updateMany(
      { _id: { $ne: req.worker._id }, 'pushTokens.token': token },
      { $pull: { pushTokens: { token } } }
    ).catch(() => {});

    res.status(200).json({ status: 'success', message: 'Device registered for notifications.' });
  } catch (err) {
    next(err);
  }
};

/**
 * DELETE /api/worker/devices/:token   (protectWorker)
 * The token may also be sent in the body — Expo tokens contain [ ] which are
 * awkward in a URL, so the app can use whichever is convenient.
 */
exports.unregisterWorkerDevice = async (req, res, next) => {
  try {
    const token = String(req.params.token || '').trim() || readToken(req);
    if (!token) return next(new AppError('No device token supplied.', 400));

    await Worker.updateOne(
      { _id: req.worker._id },
      { $pull: { pushTokens: { token } } }
    );
    res.status(200).json({ status: 'success', message: 'Device removed.' });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/contact/track/:code/devices
 * Body: { expoPushToken, platform? }
 * Public but tracking-code gated. Capped per booking, and refused once the job
 * is over so a stale code can't be used to keep subscribing devices forever.
 */
exports.registerBookingDevice = async (req, res, next) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!/^EBU-[A-Z0-9]{6}$/.test(code)) {
      return next(new AppError('Please enter a valid booking code, e.g. EBU-K7M2QP.', 400));
    }
    const token = readToken(req);
    if (!isExpoPushToken(token)) {
      return next(new AppError('A valid Expo push token is required.', 400));
    }
    const platform = readPlatform(req);

    const inquiry = await ContactInquiry.findOne({ trackingCode: code }).select('+pushTokens');
    if (!inquiry) {
      return next(new AppError('No booking found with that code.', 404));
    }
    // Nothing left to notify anyone about.
    if (['closed', 'cancelled'].includes(inquiry.stage)) {
      return next(new AppError('This booking is closed.', 409));
    }

    const existing = (inquiry.pushTokens || []).filter((t) => t.token !== token);
    if (existing.length >= MAX_TOKENS_PER_BOOKING) {
      // Keep the most recent devices; drop the oldest to make room.
      existing.sort((a, b) => new Date(a.lastSeenAt || 0) - new Date(b.lastSeenAt || 0));
      existing.splice(0, existing.length - (MAX_TOKENS_PER_BOOKING - 1));
    }
    existing.push({ token, platform, lastSeenAt: new Date() });
    inquiry.pushTokens = existing;
    await inquiry.save();

    res.status(200).json({ status: 'success', message: 'You will be notified about this booking.' });
  } catch (err) {
    next(err);
  }
};

/** Clear a booking's devices once it's over. Best-effort, never throws. */
exports.clearBookingDevices = async (jobId) => {
  try {
    await ContactInquiry.updateOne({ _id: jobId }, { $set: { pushTokens: [] } });
  } catch (e) {
    logger.error(`clearBookingDevices failed: ${e.message}`);
  }
};
