// models/JobMessage.js
// The job thread — a client and their assigned professional talking about one
// booking.
//
// WHY THIS EXISTS AT ALL
// ----------------------
// A remote job (web development, design, consulting) is mostly conversation:
// requirements, links, revisions, "can you make the logo bigger". On an on-site
// job the client and the worker meet, and a phone call covers the rest. Give
// remote work only a phone number and the whole relationship moves to WhatsApp
// on day one — which loses EBUTECH the record of what was agreed when a client
// later disputes it, and loses EBUTECH the next job entirely.
//
// WHY IT IS ASYNC AND NOT A LIVE MESSENGER
// ----------------------------------------
// Plain documents polled over REST, not websockets. A two-week web build is
// asynchronous by nature — nobody is waiting on a typing indicator — and this
// way the same endpoints serve the app and the website with no new
// infrastructure to run or keep alive. If real-time is ever wanted, it can be
// added in front of this without changing the data.
//
// WHO CAN POST
// ------------
// Exactly two parties, each proven by their own session: the assigned worker
// (worker JWT + the job is theirs) and the client (client JWT + the booking
// matches their account). Deliberately NOT the booking's tracking code: the
// assigned worker is given that code, so a thread gated on it would be a thread
// the worker could write both sides of.
//
// A guest who booked without an account therefore has no thread. They still get
// the worker's phone number on the tracker, and the UI invites them to make an
// account. That is the same line Bolt and Uber draw, and it is drawn here for
// the same reason: there is nobody to attribute an anonymous message to.

'use strict';

const mongoose = require('mongoose');

const jobMessageSchema = new mongoose.Schema(
  {
    booking: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ContactInquiry',
      required: true,
      index: true,
    },

    // Which side wrote it. There is no 'admin' — an admin stepping into a
    // client/worker conversation unannounced is a surprise nobody asked for,
    // and support has its own channels.
    from: {
      type: String,
      enum: ['client', 'worker'],
      required: true,
    },

    // The words. Optional only when the message is a photo (a caption is not
    // required); the validator below refuses a message with neither.
    body: {
      type: String,
      trim: true,
      default: '',
      maxlength: [2000, 'That message is too long'],
    },

    /* A PHOTO, when there is one: a LINK to Cloudinary and its size, never
       the picture itself (middleware/chatPhoto.js says why). One per
       message, like most chat apps; send two and they are two messages. */
    image: {
      url: { type: String, default: null },
      publicId: { type: String, default: null },
      width: { type: Number, default: null },
      height: { type: Number, default: null },
    },

    // Snapshot of the sender's display name. Denormalised on purpose: a worker
    // who leaves, or a client who changes their name, must not blank out the
    // history of a conversation that already happened.
    authorName: { type: String, trim: true, maxlength: 120 },

    // When the OTHER side read it. Drives the unread badge and nothing else —
    // it is not shown to the sender as a read receipt, because a read receipt
    // on a job thread invites "you saw this two hours ago" arguments that help
    // no one.
    readAt: { type: Date, default: null },
  },
  { timestamps: true },
);

jobMessageSchema.pre('validate', function requireContent(next) {
  if (!String(this.body || '').trim() && !(this.image && this.image.url)) {
    this.invalidate('body', 'A message cannot be empty');
  }
  next();
});

// Every query is "this booking's messages, oldest first", or "…since X".
jobMessageSchema.index({ booking: 1, createdAt: 1 });

const JobMessage = mongoose.model('JobMessage', jobMessageSchema);
module.exports = JobMessage;
