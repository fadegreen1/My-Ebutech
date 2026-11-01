// models/Notification.js
// The record of everything EBUTECH told someone.
//
// WHY THIS EXISTS
// ---------------
// Push was the only way anyone found out a job had moved. A push that is missed
// is gone: the phone was off, the notification was swiped away, the app was
// reinstalled, the battery died on the way to the job. There was no record, so
// "nobody told me the worker was coming" had no answer.
//
// So every notification is written here as well as pushed, and the two portals
// and the app read it back as a feed.
//
// WRITTEN WHERE IT IS ALREADY SENT
// --------------------------------
// utils/push.js `notifyWorker` / `notifyBooking` are the two chokepoints every
// lifecycle event already goes through. Recording there means the feed cannot
// drift from what was actually sent, and nobody adding a new event has to
// remember a second call.
//
// The record is written even when the push is NOT sent — push disabled, no
// device registered, or the recipient has that category switched off. A
// notification preference is about whether to interrupt someone, not about
// whether they are allowed to know. Turning pushes off should cost you the
// buzz, not the information.
//
// ADDRESSING
// ----------
// A worker has an account, so their notifications are keyed by worker id.
// A CLIENT MAY NOT: bookings can be placed with no account at all. So the
// client side is addressed exactly the way a booking is — by the email or the
// phone on it — and the feed query mirrors the ownership rule used by the
// bookings list and by jobMessageController.clientOwns. If those two ever
// disagree, someone sees a notification for a booking they cannot open.

'use strict';

const mongoose = require('mongoose');

const notificationSchema = new mongoose.Schema(
  {
    audience: {
      type: String,
      enum: ['worker', 'client'],
      required: true,
    },

    // ── Worker side ──
    worker: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Worker',
      default: null,
    },

    // ── Client side ──
    // Denormalised from the booking so the feed can be queried without a join,
    // and so a client with no account still has their notifications addressed.
    email: { type: String, lowercase: true, trim: true, default: null },
    // Last 10 digits only — the same normalisation the bookings query uses, so
    // 08012345678 and +2348012345678 are one person.
    phone10: { type: String, trim: true, default: null },
    /* THE ACCOUNT IT WAS FOR, when there is one. The feed matches a VERIFIED
       email or phone only (NEW-64), so a client who had not verified yet was
       sent a push about their paid order and found nothing behind the bell.
       The account id is proof by session, the same rule bookings follow
       (utils/bookingScope.js). */
    client: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', default: null, index: true },

    // What it was about. Null for anything not tied to one job.
    booking: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ContactInquiry',
      default: null,
    },

    /** Matches the push payload's `type`: job_message, job_assigned, payment… */
    type: { type: String, trim: true, default: 'general' },

    title: { type: String, trim: true, maxlength: 120 },
    body: { type: String, trim: true, maxlength: 400 },

    /** The push payload, so tapping a feed row lands where a push would have. */
    data: { type: Object, default: {} },

    readAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// The three ways a feed is read. Each is (recipient, newest first), which is
// the only ordering a feed has.
notificationSchema.index({ worker: 1, createdAt: -1 });
notificationSchema.index({ email: 1, createdAt: -1 });
notificationSchema.index({ phone10: 1, createdAt: -1 });

// Six months, then gone. A feed is a record of what you were told recently, not
// an archive — the booking itself is the archive, and it is kept. Without this
// the collection only ever grows, and it grows fastest for the busiest workers.
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 180 * 24 * 60 * 60 });

module.exports = mongoose.model('Notification', notificationSchema);
