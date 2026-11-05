// controllers/jobMessageController.js
// The job thread: a client and their assigned professional, talking about one
// booking. Both sides live here so the two halves cannot drift apart — the
// shape of a message, the length limit and the unread rule are stated once.
//
// See models/JobMessage.js for why this is async REST rather than a live
// messenger, and why the tracking code is deliberately not what authorises it.
//
// Authorisation, in one sentence each:
//   worker — a valid worker session AND the job is assigned to them.
//   client — a valid client session AND the booking matches their account by
//            the same rule GET /api/client/bookings uses.
//
// Neither side can read a thread by knowing a booking code, because the worker
// is given the booking code and a thread they can write both sides of is not
// evidence of anything.

'use strict';

const mongoose = require('mongoose');
const JobMessage = require('../models/JobMessage');
const ContactInquiry = require('../models/ContactInquiry');
const Worker = require('../models/Worker');
const Client = require('../models/Client');
const AppError = require('../utils/AppError');
const { avatarUrl, productImageUrl } = require('../utils/cloudinary');
const logger = require('../utils/logger');
const { notifyBooking, notifyWorker } = require('../utils/push');
const { storeChatPhoto } = require('../middleware/chatPhoto');

const MAX_BODY = 2000;
const PAGE_LIMIT = 200;

/** Messages stop when the job does. A closed job is a record, not a channel. */
const CLOSED_STAGES = ['closed', 'cancelled'];

/**
 * HOW LONG A THREAD STAYS OPEN AFTER THE WORK IS FINISHED.
 *
 * A job thread exists to get one job done. Left open indefinitely it becomes a
 * private line between a client and a professional who met through EBUTECH —
 * which is how the next job gets arranged off-platform, how a payment gets
 * asked for directly (CLAUDE.md rule 3, and the one thing the arrival code and
 * the payment flow both exist to prevent), and how a worker ends up being
 * messaged at eleven at night about a tap they fixed in March.
 *
 * Four hours from COMPLETION is the window: long enough to say "you left the
 * cupboard door open" or "thank you", short enough that the thread does not
 * become a relationship EBUTECH cannot see the far end of.
 *
 * ONE PLACE. The two `canSend` sites and both clients' copy all resolve
 * through `threadOpen()` below — a rule written twice is a rule that will
 * disagree with itself, and this one decides whether somebody standing in a
 * kitchen can still reach the person who was just in it.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE KNOWN HOLE, STATED SO NOBODY REDISCOVERS IT AS A BUG REPORT.
 *
 * The clock is anchored on `completedAt` — the moment the worker marks the work
 * done — because that is the rule as it was asked for. But `completedAt` is
 * also the moment the client is first shown the itemised bill and asked to pay:
 * completed → awaiting_payment → paid → closed. A client who finishes work at
 * six, goes back to their evening and pays at eleven loses the thread at ten,
 * with ₦5,000 of materials on a bill and nobody left to ask about it. That is
 * the one hour of the job's life when a client is most likely to have a
 * question, and it is the hour this rule can take away.
 *
 * If that turns out to bite, the fix is one line in `threadOpen()`: hold the
 * window open while `stage === 'awaiting_payment'`, and start the four hours
 * from `stageTimes.paidAt` instead. Everything else — both clients' copy, the
 * countdown, `closesAt` — follows from this function and needs no change.
 * ─────────────────────────────────────────────────────────────────────────────
 */
const OPEN_AFTER_COMPLETION_MS = 4 * 60 * 60 * 1000;

/**
 * Stages at which the WORK IS OVER, whatever the timestamps say.
 *
 * This exists because "is it finished" was being answered by the presence of a
 * date rather than by the stage, and the two can disagree. See finishedAt().
 */
const DONE_STAGES = ['completed', 'awaiting_payment', 'paid'];

/**
 * When this job finished, as a millisecond stamp, or null if it has not.
 *
 * THREE SOURCES, IN ORDER, AND THE REASON IS A REAL HOLE:
 *
 *  1. `stageTimes.completedAt` — what every job written since stageTimes
 *     existed carries, and the answer in every ordinary case.
 *  2. `completedAt` — the LEGACY top-level field. workerJobController still
 *     writes it alongside the new one and calls it legacy, which means jobs
 *     completed before the migration have ONLY this. `threadOpen` never read
 *     it, so for those jobs `done` was undefined, the function fell through to
 *     "not finished: still a live job", and the four-hour rule simply did not
 *     apply. Not for four extra hours: FOR EVER. The private line between a
 *     client and a professional that this whole rule exists to close stayed
 *     open on every job predating the field, and nothing said so.
 *  3. `updatedAt` — a last resort, used only when the STAGE says the work is
 *     over and neither stamp is readable. A job cannot be at `paid` and still
 *     be in progress; the absence of a date there is missing data, not an
 *     unfinished job, and treating it as unfinished is the same bug as (2).
 *
 *     IT DRIFTS, and that is accepted rather than overlooked: `updatedAt`
 *     moves on every save, so a finished job that is touched again (a rating
 *     written, an admin note) gets another four hours from the touch. That is
 *     more generous than the rule intends and it is still BOUNDED, which is
 *     the property that matters — the failure being fixed here was a thread
 *     that stayed open for ever. It only applies to a job carrying neither
 *     stamp, which no job written by the current code can be.
 *
 * FAILING OPEN IS STILL THE RULE where it belongs. A live job with an
 * unreadable date stays open, because cutting a client off from somebody
 * standing in their house over a bad timestamp is far worse than four extra
 * hours. What changed is that a job whose own stage says it is finished no
 * longer counts as live.
 */
function finishedAt(booking) {
  if (!booking) return null;
  const readable = (v) => {
    if (!v) return null;
    const t = new Date(v).getTime();
    return Number.isFinite(t) ? t : null;
  };

  const stamped = readable(booking.stageTimes && booking.stageTimes.completedAt)
    || readable(booking.completedAt);
  if (stamped) return stamped;

  // No usable stamp. Only the stage can say whether that means "not finished".
  if (!DONE_STAGES.includes(booking.stage)) return null;
  return readable(booking.updatedAt);
}

/**
 * Can this booking's thread still be written to?
 *
 * Needs `stage` and `stageTimes` on the booking — every query that feeds this
 * must select them, or the rule goes blind. See check-chat-window.js §3.
 */
function threadOpen(booking) {
  if (!booking) return false;
  if (CLOSED_STAGES.includes(booking.stage)) return false;
  const at = finishedAt(booking);
  if (at === null) return true;                 // not finished: still a live job
  return Date.now() - at < OPEN_AFTER_COMPLETION_MS;
}

/** When a thread closes, or null while the job is still running. Sent to both
 *  clients so they can say "closes at 14:20" rather than only "closed".
 *  Resolves through the SAME finishedAt() as threadOpen, so `canSend` and
 *  `closesAt` cannot disagree about which stamp they read. */
function threadClosesAt(booking) {
  const at = finishedAt(booking);
  if (at === null) return null;
  return new Date(at + OPEN_AFTER_COMPLETION_MS).toISOString();
}

/* Exported so every surface answers the same question with the same function.
   The tracker (`contactController.trackInquiry`) uses both to tell the account
   whether the "Message your professional" row still leads anywhere — a row
   offering something the API will refuse is worse than no row. */
exports.threadOpen = threadOpen;
exports.threadClosesAt = threadClosesAt;
exports.OPEN_AFTER_COMPLETION_MS = OPEN_AFTER_COMPLETION_MS;

/**
 * The booking-ownership rule for a signed-in client. Deliberately identical to
 * clientController.bookingQuery — if the two ever disagree, a client can see a
 * booking in one place and not the other, which reads as data loss.
 */
function clientOwns(booking, client) {
  // The one rule (utils/bookingScope.js): the booking's account, a VERIFIED
  // email, or a verified phone. Email alone used to be enough, which let an
  // account registered with a stranger's address into their job's chat.
  return require('../utils/bookingScope').ownsBooking(booking, client);
}

// Exposed so scripts/check-booking-ownership.js can compare this rule against
// the bookings-list query in clientController. They are two rules in two files
// that must give the same answer, and they did not: see that script.
exports.__clientOwns = clientOwns;

/** Shape a message for either side. Identical both ways — there is nothing to hide. */
/* A photo is sent at two delivery sizes off the one stored file: `thumb` for
   the bubble, `url` for the full-screen view. Both WebP/AVIF where the phone
   takes it (f_auto), quality chosen per size (q_auto). */
const imageView = (img) => (img && img.url ? {
  url: productImageUrl(img.url, 1280),
  thumb: productImageUrl(img.url, 640),
  width: img.width || null,
  height: img.height || null,
} : null);

const view = (m) => ({
  id: m._id,
  from: m.from,
  body: m.body || '',
  image: imageView(m.image),
  authorName: m.authorName || null,
  createdAt: m.createdAt,
});

/** Validate and normalise an incoming message body. Empty is allowed when a
 *  photo came with it (middleware/chatPhoto.js put it on req.chatPhoto). */
function readBody(req) {
  const body = String((req.body && req.body.body) || '').trim();
  if (!body && !req.file) throw new AppError('Type a message first.', 400);
  if (body.length > MAX_BODY) throw new AppError(`Keep it under ${MAX_BODY} characters.`, 400);
  return body;
}

/**
 * Load the thread and mark the other side's messages read.
 * `side` is who is asking, so we mark what THEY have now seen.
 */
async function loadThread(bookingId, side, afterId) {
  const filter = { booking: bookingId };
  if (afterId && mongoose.Types.ObjectId.isValid(afterId)) {
    filter._id = { $gt: new mongoose.Types.ObjectId(afterId) };
  }
  const messages = await JobMessage.find(filter).sort({ createdAt: 1 }).limit(PAGE_LIMIT).lean();

  // Reading the thread is what marks it read. Fire-and-forget: a failed
  // bookkeeping write must never stop someone seeing their messages.
  JobMessage.updateMany(
    { booking: bookingId, from: side === 'client' ? 'worker' : 'client', readAt: null },
    { $set: { readAt: new Date() } },
  ).catch(() => {});

  return messages.map(view);
}

/* ── Faces ───────────────────────────────────────────────────────────────────
   A chat list of grey initials is the tell that a product is a form with
   bubbles drawn on it. The photo is not stamped onto the booking — a worker who
   changes their photo should change it everywhere — so it is looked up.

   Both lookups are batched and both are best-effort: a face is a nicety, and
   nobody should lose their messages because a photo query failed. The two
   sources have different field names (`Worker.photoUrl`, `Client.avatarUrl`)
   and are normalised to one `photoUrl` here, so no client has to know which
   side it is rendering. */

async function workerPhotos(ids) {
  const unique = [...new Set(ids.map(String).filter(Boolean))];
  if (!unique.length) return new Map();
  try {
    const rows = await Worker.find({ _id: { $in: unique } }).select('photoUrl').lean();
    // Delivery-sized, not the stored original — see utils/cloudinary.js.
    // A chat header paints this at 38px and was downloading ~300KB for it.
    return new Map(rows.map((w) => [String(w._id), avatarUrl(w.photoUrl, 96)]));
  } catch (err) {
    logger.warn(`EBUCHAT: worker photo lookup failed: ${err.message}`);
    return new Map();
  }
}

/**
 * Clients are matched by email, which is what identifies an account. A booking
 * placed by someone with no account simply has no photo, which is correct — it
 * is initials because there is no profile behind it.
 */
async function clientPhotos(emails) {
  const unique = [...new Set(emails.map((e) => String(e || '').toLowerCase()).filter(Boolean))];
  if (!unique.length) return new Map();
  try {
    const rows = await Client.find({ email: { $in: unique } }).select('email avatarUrl').lean();
    return new Map(rows.map((c) => [String(c.email || '').toLowerCase(), avatarUrl(c.avatarUrl, 96)]));
  } catch (err) {
    logger.warn(`EBUCHAT: client photo lookup failed: ${err.message}`);
    return new Map();
  }
}

/**
 * WHO THE WORKER IS TALKING TO, in full: what a client sees of a worker
 * (photo, jobs done, rating) from the other end. Since when they have been
 * with EBUTECH, how many jobs they have had done, how many with THIS worker,
 * and their state. Counts only, never another booking's detail, and only on a
 * thread the worker is assigned to (loadOwnedJob). Read on the first page of a
 * thread, not on every poll.
 */
async function clientProfile(job, workerId) {
  const email = String(job.email || '').toLowerCase();
  const done = { $in: ['paid', 'closed'] };
  try {
    const [acct, jobsDone, withYou] = await Promise.all([
      email ? Client.findOne({ email }).select('createdAt avatarUrl').lean() : null,
      email ? ContactInquiry.countDocuments({ email: job.email, stage: done }) : 0,
      email ? ContactInquiry.countDocuments({ email: job.email, stage: done, 'assignedWorker.id': workerId }) : 0,
    ]);
    return {
      since: (acct && acct.createdAt) || null,
      jobsDone: jobsDone || 0,
      withYou: withYou || 0,
      state: job.state || null,
      photoLarge: acct && acct.avatarUrl ? avatarUrl(acct.avatarUrl, 400) : null,
    };
  } catch (err) {
    logger.warn(`EBUCHAT: client profile lookup failed: ${err.message}`);
    return {};
  }
}

/** How many messages the given side has not read yet. */
function unreadFor(bookingId, side) {
  return JobMessage.countDocuments({
    booking: bookingId,
    from: side === 'client' ? 'worker' : 'client',
    readAt: null,
  });
}

/* ════════════════════════════════════════════════════════════════════════
   WORKER SIDE  —  /api/worker/jobs/:id/messages
   ════════════════════════════════════════════════════════════════════════ */

async function loadOwnedJob(req) {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) throw new AppError('Job not found.', 404);
  const job = await ContactInquiry.findById(req.params.id);
  if (!job) throw new AppError('Job not found.', 404);
  const assigned = job.assignedWorker && job.assignedWorker.id;
  if (!assigned || String(assigned) !== String(req.worker._id)) {
    throw new AppError('This job is not assigned to you.', 403);
  }
  return job;
}

/** GET /api/worker/jobs/:id/messages?after=<messageId> */
exports.workerList = async (req, res, next) => {
  try {
    const job = await loadOwnedJob(req);
    const messages = await loadThread(job._id, 'worker', req.query.after);
    // The worker's counterpart travels with the thread, mirroring what the
    // client side already returns. It used to be read out of the inbox, so a
    // conversation opened straight from a job card had a header with no name
    // in it until a second request happened to land.
    const photos = await clientPhotos([job.email]);
    const profile = req.query.after ? {} : await clientProfile(job, req.worker._id);
    res.status(200).json({
      status: 'success',
      results: messages.length,
      data: {
        messages,
        unread: 0,
        canSend: threadOpen(job),
        // When it stops accepting messages, so a client is told before it
        // happens rather than by a composer that has quietly gone.
        closesAt: threadClosesAt(job),
        // WHY it is shut, not just that it is. A cancelled booking and a job
        // that ran its four hours out are two different sentences to read, and
        // a thread opened straight from a push has no inbox row to read a
        // stage off. One field spares both clients a second request.
        stage: job.stage || 'requested',
        client: {
          name: job.name || null,
          phone: job.phone || null,
          photoUrl: photos.get(String(job.email || '').toLowerCase()) || null,
          ...profile,
        },
      },
    });
  } catch (err) {
    next(err);
  }
};

/** POST /api/worker/jobs/:id/messages   { body } */
exports.workerSend = async (req, res, next) => {
  try {
    const job = await loadOwnedJob(req);
    if (!threadOpen(job)) {
      return next(new AppError(
        CLOSED_STAGES.includes(job.stage)
          ? 'This job is closed, so the thread is read-only now.'
          : 'This conversation closed four hours after the job was completed. '
            + 'Contact EBUTECH support if you still need something.',
        409,
      ));
    }
    const body = readBody(req);
    // Only now, with the job proved theirs and the thread open, is a photo stored.
    await storeChatPhoto(req);

    const msg = await JobMessage.create({
      booking: job._id,
      from: 'worker',
      body,
      image: req.chatPhoto || undefined,
      authorName: req.worker.fullName || null,
    });

    // No message text and no worker name in the push — it renders on a lock
    // screen in public. The app fetches the thread once the user taps in.
    notifyBooking(job, {
      title: 'New message',
      body: req.chatPhoto ? 'Your professional sent you a photo.' : 'Your professional sent you a message.',
      data: { type: 'job_message', code: job.trackingCode },
    }).catch(() => {});

    logger.info(`Job ${job.trackingCode}: message from worker ${req.worker.workerNumber}`);
    res.status(201).json({ status: 'success', data: view(msg) });
  } catch (err) {
    next(err);
  }
};

/* ════════════════════════════════════════════════════════════════════════
   CLIENT SIDE  —  /api/client/bookings/:code/messages
   ════════════════════════════════════════════════════════════════════════ */

async function loadOwnBooking(req) {
  const code = String(req.params.code || '').trim().toUpperCase();
  if (!/^EBU-[A-Z0-9]{6}$/.test(code)) throw new AppError('Please enter a valid booking code.', 400);
  const booking = await ContactInquiry.findOne({ trackingCode: code });
  // Same answer for "doesn't exist" and "not yours", so this can't be used to
  // find out which booking codes are real.
  if (!booking || !clientOwns(booking, req.client)) {
    throw new AppError('No booking found with that code on your account.', 404);
  }
  return booking;
}

/**
 * The live record behind the name in a chat header: rating and how many jobs
 * this professional has actually finished. Best-effort, like the photo — a
 * failed lookup renders a header without stars rather than losing the thread.
 */
async function workerStats(id) {
  if (!id) return null;
  try {
    return await Worker.findById(id).select('rating jobsCompleted').lean();
  } catch (err) {
    logger.warn(`EBUCHAT: worker stats lookup failed: ${err.message}`);
    return null;
  }
}

/** GET /api/client/bookings/:code/messages?after=<messageId> */
exports.clientList = async (req, res, next) => {
  try {
    const booking = await loadOwnBooking(req);
    const messages = await loadThread(booking._id, 'client', req.query.after);
    const assigned = booking.assignedWorker && booking.assignedWorker.id;
    const photos = assigned ? await workerPhotos([booking.assignedWorker.id]) : new Map();
    const stats = assigned ? await workerStats(booking.assignedWorker.id) : null;
    res.status(200).json({
      status: 'success',
      results: messages.length,
      data: {
        messages,
        unread: 0,
        // The thread needs someone on the other end of it.
        canSend: !!assigned && threadOpen(booking),
        closesAt: threadClosesAt(booking),
        stage: booking.stage || 'requested',
        /* WHO YOU ARE TALKING TO, in full. The header used to carry a name
           and a profession and nothing else, so a client messaging somebody
           who is about to come to their house had no way to see how many jobs
           that person has actually done or what anyone thought of them —
           which is the whole verification story this product is built on.

           `rating` and `jobsCompleted` are LIVE, read from the worker record
           rather than frozen onto the booking, for the same reason the photo
           is: a professional who finishes another job should show it
           everywhere. Rating is omitted entirely until somebody has actually
           rated them, so a new professional shows no stars rather than a
           damning zero. */
        worker: assigned ? {
          name: booking.assignedWorker.name,
          // The profession stamped on THIS booking — see utils/professionForJob.
          profession: booking.assignedWorker.profession,
          phone: booking.assignedWorker.phone,
          photoUrl: photos.get(String(booking.assignedWorker.id)) || null,
          rating: (stats && stats.rating && stats.rating.count > 0)
            ? { avg: stats.rating.avg, count: stats.rating.count } : null,
          jobsCompleted: (stats && stats.jobsCompleted) || 0,
        } : null,
      },
    });
  } catch (err) {
    next(err);
  }
};

/** POST /api/client/bookings/:code/messages   { body } */
exports.clientSend = async (req, res, next) => {
  try {
    const booking = await loadOwnBooking(req);
    if (!threadOpen(booking)) {
      return next(new AppError(
        CLOSED_STAGES.includes(booking.stage)
          ? 'This job is closed, so the thread is read-only now.'
          : 'This conversation closed four hours after the job was completed. '
            + 'Contact EBUTECH support if you still need something.',
        409,
      ));
    }
    if (!booking.assignedWorker || !booking.assignedWorker.id) {
      return next(new AppError('You can message your professional once one is assigned.', 409));
    }
    const body = readBody(req);
    // Only now, with the booking proved theirs and the thread open, is a photo stored.
    await storeChatPhoto(req);

    const msg = await JobMessage.create({
      booking: booking._id,
      from: 'client',
      body,
      image: req.chatPhoto || undefined,
      authorName: req.client.fullName || null,
    });

    // No message text and no client name — same rule, other direction.
    notifyWorker(booking.assignedWorker.id, {
      title: 'New message',
      body: req.chatPhoto ? 'A client sent you a photo about a job.' : 'A client sent you a message about a job.',
      data: { type: 'job_message', jobId: String(booking._id) },
    }).catch(() => {});

    logger.info(`Job ${booking.trackingCode}: message from client`);
    res.status(201).json({ status: 'success', data: view(msg) });
  } catch (err) {
    next(err);
  }
};

/* ════════════════════════════════════════════════════════════════════════
   CONVERSATION LISTS — the EBUCHAT inbox
   ════════════════════════════════════════════════════════════════════════ */

/**
 * Build an inbox from a set of bookings.
 *
 * One aggregate for the last message and one for the unread counts, rather
 * than a query per row: an inbox is drawn on every open, and a worker with
 * fifteen jobs should not cost thirty round trips to render fifteen lines.
 *
 * Bookings with no worker assigned are excluded — there is nobody on the other
 * end, so a conversation would be a row you cannot open.
 */
async function buildInbox(bookings, side) {
  /* A client opens a thread BY ITS BOOKING CODE, and the code is optional on
     the model (sparse): a booking without one cannot be opened from a
     client's inbox, and two of them came back as two rows with the same
     empty id, which the app reported as a "unique key" error the moment
     EBUCHAT opened. Left out of the client's list; the worker addresses a
     thread by job id, which always exists. */
  const withWorker = bookings.filter((b) => b.assignedWorker && b.assignedWorker.id
    && (side !== 'client' || b.trackingCode));
  if (!withWorker.length) return [];

  const ids = withWorker.map((b) => b._id);
  // One photo query for the whole inbox, alongside the two it already runs.
  const photos = side === 'client'
    ? await workerPhotos(withWorker.map((b) => b.assignedWorker.id))
    : await clientPhotos(withWorker.map((b) => b.email));
  const [lastRows, unreadRows] = await Promise.all([
    JobMessage.aggregate([
      { $match: { booking: { $in: ids } } },
      { $sort: { createdAt: -1 } },
      { $group: { _id: '$booking', last: { $first: '$$ROOT' } } },
    ]),
    JobMessage.aggregate([
      {
        $match: {
          booking: { $in: ids },
          from: side === 'client' ? 'worker' : 'client',
          readAt: null,
        },
      },
      { $group: { _id: '$booking', n: { $sum: 1 } } },
    ]),
  ]);

  const lastBy = new Map(lastRows.map((r) => [String(r._id), r.last]));
  const unreadBy = new Map(unreadRows.map((r) => [String(r._id), r.n]));

  return withWorker
    .map((b) => {
      const last = lastBy.get(String(b._id));
      return {
        // The client addresses a thread by booking code, the worker by job id —
        // each uses what its own endpoints already take.
        id: side === 'client' ? b.trackingCode : String(b._id),
        code: b.trackingCode,
        jobId: String(b._id),
        service: (b.specificService && b.specificService.name)
          || (b.serviceCategory && b.serviceCategory.name) || 'Service request',
        category: b.serviceCategory && b.serviceCategory.name,
        stage: b.stage || 'requested',
        isRemote: !!b.isRemote,
        // Who the other side is. A chat list is unusable without a name, and
        // reads as a form without a face. `photoUrl` is the same key both ways
        // so no client has to know which side it is drawing.
        counterpart: side === 'client'
          ? {
            name: b.assignedWorker.name,
            profession: b.assignedWorker.profession,
            phone: b.assignedWorker.phone,
            photoUrl: photos.get(String(b.assignedWorker.id)) || null,
          }
          : {
            name: b.name,
            phone: b.phone,
            photoUrl: photos.get(String(b.email || '').toLowerCase()) || null,
          },
        // `photo`: the last message was a picture, so a row can say "Photo"
        // when there is no caption to show.
        lastMessage: last
          ? { body: last.body || '', from: last.from, createdAt: last.createdAt, photo: !!(last.image && last.image.url) }
          : null,
        unread: unreadBy.get(String(b._id)) || 0,
        // Read-only once the job is done, so the UI can say so up front rather
        // than after someone has typed a message.
        canSend: threadOpen(b),
        closesAt: threadClosesAt(b),
        // Sorting key: a thread with no messages yet still belongs in the list,
        // ordered by when the job started.
        updatedAt: (last && last.createdAt) || b.updatedAt || b.createdAt,
      };
    })
    // Most recent activity first — the only ordering an inbox can sensibly have.
    .sort((a, z) => new Date(z.updatedAt) - new Date(a.updatedAt));
}

/** GET /api/client/conversations */
exports.clientConversations = async (req, res, next) => {
  try {
    // The bookings list's own rule (utils/bookingScope.js), never a copy.
    const scope = require('../utils/bookingScope').bookingQuery(req.client);

    const bookings = await ContactInquiry.find(scope)
      .sort({ createdAt: -1 })
      .limit(100)
      .select('trackingCode stage stageTimes completedAt isRemote serviceCategory specificService assignedWorker name phone email clientAccount createdAt updatedAt')
      .lean();

    const data = await buildInbox(bookings, 'client');
    res.status(200).json({ status: 'success', results: data.length, data });
  } catch (err) {
    next(err);
  }
};

/** GET /api/worker/conversations */
exports.workerConversations = async (req, res, next) => {
  try {
    const bookings = await ContactInquiry.find({ 'assignedWorker.id': req.worker._id })
      .sort({ createdAt: -1 })
      .limit(100)
      .select('trackingCode stage stageTimes completedAt isRemote serviceCategory specificService assignedWorker name phone email clientAccount createdAt updatedAt')
      .lean();

    const data = await buildInbox(bookings, 'worker');
    res.status(200).json({ status: 'success', results: data.length, data });
  } catch (err) {
    next(err);
  }
};

/* ════════════════════════════════════════════════════════════════════════
   UNREAD COUNTS — for the badges on a list of jobs/bookings
   ════════════════════════════════════════════════════════════════════════ */

/**
 * Unread counts for many bookings at once, keyed by booking id.
 * One aggregate rather than a query per row: a worker with fifteen jobs should
 * not cost fifteen round trips to draw fifteen badges.
 */
exports.unreadByBooking = async (bookingIds, side) => {
  if (!bookingIds || !bookingIds.length) return {};
  try {
    const rows = await JobMessage.aggregate([
      {
        $match: {
          booking: { $in: bookingIds.map((id) => new mongoose.Types.ObjectId(String(id))) },
          from: side === 'client' ? 'worker' : 'client',
          readAt: null,
        },
      },
      { $group: { _id: '$booking', n: { $sum: 1 } } },
    ]);
    return rows.reduce((acc, r) => { acc[String(r._id)] = r.n; return acc; }, {});
  } catch (err) {
    // A badge is a nicety. Never fail a job list over one.
    logger.warn(`Unread-count aggregate failed: ${err.message}`);
    return {};
  }
};

exports.unreadFor = unreadFor;
exports.clientOwns = clientOwns;
exports.MAX_BODY = MAX_BODY;
