// utils/push.js
// Expo push notifications — the only channel that actually interrupts the two
// people holding the app (the worker and the client).
//
// Same graceful-fallback shape as utils/sms.js and utils/paystack.js: this
// never throws into a lifecycle transition. A failed push must never roll back
// a job that really did move to the next stage.
//
// Expo's push service needs no API key, so this is ON by default — with no
// registered devices it simply sends nothing. Set PUSH_ENABLED=false to switch
// it off entirely.
//
// Env:
//   PUSH_ENABLED       'false' to disable (default: enabled)
//   EXPO_ACCESS_TOKEN  optional; set it if you enable Expo's "enhanced security"
//                      push setting, otherwise leave unset
//
// PRIVACY (see docs/BACKEND-REQUESTS.md P0-1): notification titles/bodies are
// generic. No client name, phone or address; no worker name. Notifications
// render on locked screens in public places. The payload carries only
// { type, jobId } or { type, code } and the app fetches detail over the API
// once the user taps in.

'use strict';

const logger = require('./logger');

const EXPO_ENDPOINT = 'https://exp.host/--/api/v2/push/send';
const BATCH_SIZE = 100;   // Expo accepts up to 100 messages per request
const TIMEOUT_MS = 10000;
const MAX_TOKENS_PER_BOOKING = 3;

function pushEnabled() {
  return String(process.env.PUSH_ENABLED || '').toLowerCase() !== 'false';
}

/** Expo tokens look like ExponentPushToken[xxxxxxxx] (or ExpoPushToken[...]). */
function isExpoPushToken(token) {
  return /^Expo(nent)?PushToken\[[^\]\s]+\]$/.test(String(token || '').trim());
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * Low-level transport: send one notification to many tokens.
 * Never throws. Returns { sent, invalid } where `invalid` holds tokens Expo
 * reported as DeviceNotRegistered so callers can prune them.
 */
async function sendPush(tokens, { title, body, data } = {}) {
  const list = (Array.isArray(tokens) ? tokens : [tokens])
    .map((t) => String(t || '').trim())
    .filter(isExpoPushToken);
  const unique = [...new Set(list)];

  if (!pushEnabled()) {
    logger.warn('Push disabled (PUSH_ENABLED=false), skipping notification.');
    return { sent: 0, invalid: [] };
  }
  if (unique.length === 0) return { sent: 0, invalid: [] };

  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (process.env.EXPO_ACCESS_TOKEN) {
    headers.Authorization = `Bearer ${process.env.EXPO_ACCESS_TOKEN}`;
  }

  let sent = 0;
  const invalid = [];

  for (const group of chunk(unique, BATCH_SIZE)) {
    const messages = group.map((to) => ({
      to,
      title,
      body,
      data: data || {},
      sound: 'default',
      priority: 'high',
      channelId: 'default',
    }));

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      const res = await fetch(EXPO_ENDPOINT, {
        method: 'POST',
        headers,
        body: JSON.stringify(messages),
        signal: controller.signal,
      });
      clearTimeout(timer);

      const payload = await res.json().catch(() => null);
      if (!res.ok) {
        logger.error(`Push send failed (${res.status}): ${JSON.stringify(payload || {}).slice(0, 300)}`);
        continue;
      }

      // Expo replies with a ticket per message, positionally matched to input.
      const tickets = (payload && payload.data) || [];
      tickets.forEach((ticket, i) => {
        if (ticket && ticket.status === 'ok') { sent += 1; return; }
        const err = ticket && ticket.details && ticket.details.error;
        if (err === 'DeviceNotRegistered') {
          invalid.push(group[i]);            // app uninstalled / token rotated
        } else if (ticket && ticket.message) {
          logger.warn(`Push ticket error: ${ticket.message}`);
        }
      });
    } catch (e) {
      logger.error(`Push send error: ${e.message}`);
    }
  }

  if (invalid.length) logger.info(`Push: ${invalid.length} dead token(s) to prune.`);
  return { sent, invalid };
}

// ── Model-aware helpers ─────────────────────────────────────────────────────
// These load the recipient's tokens, send, and prune anything Expo rejected so
// the arrays don't grow unboundedly. All best-effort: they resolve rather than
// reject so callers can fire-and-forget.

/**
 * Which preference switch governs a given push, by its `data.type`.
 *
 * A type that isn't listed is deliberately unconditional. `job_cancelled` is
 * the one that matters: a worker may already be travelling to an address that
 * no longer wants them, and a client whose booking falls through has to be
 * told. Neither is something a preference should be able to swallow.
 */
const CLIENT_CATEGORY = {
  worker_assigned: 'jobUpdates',
  job_accepted: 'jobUpdates',
  // The ring: somebody is available to pick, and the search started over after
  // a decline. Both are job updates — a client who has switched those off has
  // said they will look for themselves.
  candidates_ready: 'jobUpdates',
  search_resumed: 'jobUpdates',
  worker_reassigning: 'jobUpdates',   // pre-R-4 name, still in old feed rows
  worker_en_route: 'jobUpdates',
  worker_arrived: 'jobUpdates',
  job_started: 'jobUpdates',
  job_message: 'messages',
  payment_requested: 'payments',
  payment_confirmed: 'payments',
  offer: 'offers',
};

const WORKER_CATEGORY = {
  job_assigned: 'newJobs',
  /* Being ASKED about a job outside your own specialty (M-3). Under `newJobs`
     with the assignment itself, because it is the same kind of interruption and
     a worker who silenced new work has silenced this too. */
  job_offered: 'newJobs',
  job_message: 'messages',
  payout_processing: 'payouts',
  payout_paid: 'payouts',
};

/**
 * True when the recipient has switched this category off.
 * Unknown categories and missing preference objects always allow the send —
 * an account created before this field existed must not go silent.
 */
function optedOut(prefs, map, message) {
  const type = message && message.data && message.data.type;
  const key = map[type];
  if (!key || !prefs) return false;
  return prefs[key] === false;
}


/**
 * Write the notification to the feed.
 *
 * Deliberately BEFORE the push and outside every early return, so the record
 * survives all the reasons a push does not happen: push disabled, no device
 * registered, the recipient has that category switched off. A preference is
 * about whether to interrupt someone, not about whether they may know.
 *
 * Never throws and is never awaited by the caller's critical path — a feed row
 * failing to write must not roll back a job that really did advance, exactly
 * like the push itself.
 */
function record(fields, message) {
  try {
    const Notification = require('../models/Notification');
    return Notification.create(Object.assign({
      type: (message && message.data && message.data.type) || 'general',
      title: message && message.title,
      body: message && message.body,
      data: (message && message.data) || {},
    }, fields)).catch((e) => {
      logger.warn(`Notification feed write failed: ${e.message}`);
    });
  } catch (e) {
    logger.warn(`Notification feed write failed: ${e.message}`);
    return Promise.resolve();
  }
}

/** Notify a worker on every device they've registered. */
async function notifyWorker(workerId, message) {
  try {
    if (!workerId) return { sent: 0 };

    // The feed first, and unconditionally — see record() above.
    record({
      audience: 'worker',
      worker: workerId,
      booking: (message && message.data && message.data.jobId) || null,
    }, message);

    if (!pushEnabled()) return { sent: 0 };
    const Worker = require('../models/Worker');
    const w = await Worker.findById(workerId).select('+pushTokens notificationPrefs').lean();
    if (optedOut(w && w.notificationPrefs, WORKER_CATEGORY, message)) return { sent: 0, skipped: true };
    const tokens = (w && w.pushTokens || []).map((t) => t.token);
    if (!tokens.length) return { sent: 0 };

    const { sent, invalid } = await sendPush(tokens, message);
    if (invalid.length) {
      await Worker.updateOne(
        { _id: workerId },
        { $pull: { pushTokens: { token: { $in: invalid } } } }
      ).catch(() => {});
    }
    return { sent };
  } catch (e) {
    logger.error(`notifyWorker failed: ${e.message}`);
    return { sent: 0 };
  }
}

/**
 * Notify the client of a booking. Clients have no accounts, so their devices
 * are registered against the booking itself.
 * Accepts a job document/id.
 */
async function notifyBooking(job, message) {
  try {
    if (!job) return { sent: 0 };
    const ContactInquiry = require('../models/ContactInquiry');
    const id = job._id || job;

    /* Booking-scoped devices — the ones a signed-out client registered against
       this code, which for a product where clients need no account is most of
       them.
       ⚠️  THE TEST IS `.length`, NOT `Array.isArray`, AND THAT IS THE WHOLE
       POINT OF THIS COMMENT.

       `pushTokens` is `select: false`. On a LEAN read or a plain object it is
       therefore absent, and `undefined` correctly falls through to the lookup
       below. On a HYDRATED mongoose document it is not absent — mongoose
       materialises an unselected array path as `[]`. So the old test,
       `job.pushTokens && Array.isArray(job.pushTokens)`, was TRUE for every
       caller in this codebase, all of which pass a document they loaded without
       `+pushTokens`: assignWorker, cancelBooking, and every stage change in
       workerJobController. Each of them took the first branch, read zero tokens
       out of an empty array mongoose had invented, and skipped the read that
       would have found the real ones.

       The effect was invisible and total: account-scoped devices still got
       everything (they are found further down, off `job.phone`/`job.email`), so
       anyone testing while signed in saw notifications working perfectly. A
       client tracking a booking by code with no account got nothing, ever.

       An empty array now means "go and look", which costs one indexed read on a
       booking that genuinely has no devices registered — and there is nothing to
       send to in that case anyway. */
    let doc = null;
    let tokens = [];
    if (Array.isArray(job.pushTokens) && job.pushTokens.length) {
      tokens = job.pushTokens.map((t) => t.token);
    } else {
      /* ITS OWN CATCH, and the reason is the line forty rows below this one:
         `record()` is documented as writing the feed row "outside every early
         return, so the record survives all the reasons a push does not happen".
         It did not survive THIS one. A throw here — a Mongo blip, a stale id, a
         cold connection on a free-tier instance — left the function through the
         outer catch before `record()` was ever reached, and the client lost the
         row as well as the push: nothing on their phone, and nothing in the
         feed to find when they next opened the app.

         Nobody had met it before, because the old truthiness bug meant hydrated
         callers never took this branch at all. Fixing that bug is what put every
         one of them through a database read, so the read now has to be allowed
         to fail on its own. Degrading to "no booking-scoped devices" still
         reaches the account, and still writes the row. */
      try {
        doc = await ContactInquiry.findById(id).select('+pushTokens phone email clientAccount').lean();
        tokens = (doc && doc.pushTokens || []).map((t) => t.token);
      } catch (e) {
        logger.warn(`Could not read booking devices for ${id}: ${e.message}`);
      }
    }

    // Account-scoped devices: if this booking's client has an EBUTECH account,
    // reach every device they're signed into — not just the one that happened
    // to register against this booking code.
    const phone = job.phone || (doc && doc.phone);
    const email = job.email || (doc && doc.email);

    // The feed, before the push gate. A client with no account still gets a
    // record, addressed by the email/phone on the booking — the same way the
    // booking itself is.
    record({
      audience: 'client',
      booking: id,
      // The booking's own account (NEW-64), so the feed finds it by session.
      client: job.clientAccount || (doc && doc.clientAccount) || null,
      email: email ? String(email).trim().toLowerCase() : null,
      phone10: String(phone || '').replace(/\D/g, '').slice(-10) || null,
    }, message);

    if (!pushEnabled()) return { sent: 0 };
    const account = await findAccountTokens(phone, email);

    let accountTokens = account.tokens;
    if (optedOut(account.prefs, CLIENT_CATEGORY, message)) {
      // The account has this category off. Dropping only the account-scoped
      // tokens is not enough: the same phone has usually ALSO registered
      // against the booking itself, so that copy would still arrive and the
      // switch would look broken. Suppress those device tokens too.
      //
      // Booking tokens that DON'T belong to the account still go out. They are
      // signed-out devices tracking by code — someone the account holder shared
      // the booking with — and they have no preference to express.
      const blocked = new Set(accountTokens);
      tokens = tokens.filter((t) => !blocked.has(t));
      accountTokens = [];
    }

    const all = [...new Set([...tokens, ...accountTokens])];
    if (!all.length) return { sent: 0 };

    const { sent, invalid } = await sendPush(all, message);
    if (invalid.length) {
      await ContactInquiry.updateOne(
        { _id: id },
        { $pull: { pushTokens: { token: { $in: invalid } } } }
      ).catch(() => {});
      if (account.clientId) {
        const Client = require('../models/Client');
        await Client.updateOne(
          { _id: account.clientId },
          { $pull: { pushTokens: { token: { $in: invalid } } } }
        ).catch(() => {});
      }
    }
    return { sent };
  } catch (e) {
    logger.error(`notifyBooking failed: ${e.message}`);
    return { sent: 0 };
  }
}

/**
 * Find the client account behind a booking, if there is one, and return its
 * device tokens. Matched on the last 10 digits of the phone (bookings store it
 * as typed) or the account email. Best-effort — an account is optional.
 */
async function findAccountTokens(phone, email) {
  try {
    const Client = require('../models/Client');
    const last10 = String(phone || '').replace(/\D/g, '').slice(-10);
    const or = [];
    if (last10.length === 10) or.push({ phone: new RegExp(last10 + '$') });
    if (email) or.push({ email: String(email).trim().toLowerCase() });
    if (!or.length) return { tokens: [], clientId: null, prefs: null };

    const c = await Client.findOne({ $or: or, isActive: true })
      .select('+pushTokens notificationPrefs').lean();
    if (!c) return { tokens: [], clientId: null, prefs: null };
    return {
      tokens: (c.pushTokens || []).map((t) => t.token),
      clientId: c._id,
      prefs: c.notificationPrefs || null,
    };
  } catch (_) {
    return { tokens: [], clientId: null, prefs: null };
  }
}

/**
 * Notify a CLIENT ACCOUNT directly — by account id, not by booking.
 *
 * WHY THIS DID NOT EXIST UNTIL NOW. Every client notification in this product
 * has belonged to a booking, because a booking can be placed with no account
 * at all — so `notifyBooking` addresses the booking and then, as a bonus,
 * reaches the account behind it. EBUPAY is the first thing a client can do
 * that belongs to no booking: money landing in a wallet has no job attached to
 * it, and there was nothing here that could say so.
 *
 * It shares `record()` and the opt-out check with notifyBooking rather than
 * reimplementing either, so a client who has switched a category off is
 * respected the same way on both paths — that rule existing in two places is
 * how one of them ends up wrong.
 *
 * Rule 5 still applies to the caller: the title and body render on a locked
 * screen in public, so they carry no amount, no name and no account number.
 */
async function notifyClient(clientId, message) {
  try {
    if (!clientId) return { sent: 0 };
    const Client = require('../models/Client');

    const c = await Client.findById(clientId)
      .select('+pushTokens notificationPrefs email phone isActive').lean();
    if (!c || c.isActive === false) return { sent: 0 };

    // The feed first, and independently of push: a client with notifications
    // switched off at the OS level must still be able to find out what
    // happened by opening the app.
    /* ADDRESSED BY EMAIL AND PHONE, not by account id — because that is how
       the Notification model addresses a client and how the client's feed
       queries it (a client may have no account when the notification is
       written). Writing a `client` field here would be a field the model does
       not have and the feed would never read. */
    record({
      audience: 'client',
      client: c._id,
      email: c.email ? String(c.email).trim().toLowerCase() : null,
      phone10: String(c.phone || '').replace(/\D/g, '').slice(-10) || null,
    }, message);

    if (!pushEnabled()) return { sent: 0 };
    if (optedOut(c.notificationPrefs, CLIENT_CATEGORY, message)) return { sent: 0 };

    const tokens = (c.pushTokens || []).map((t) => t.token).filter(isExpoPushToken);
    if (!tokens.length) return { sent: 0 };
    return sendPush(tokens, message);
  } catch (e) {
    // Rule 6: a failed notification never rolls back the thing that happened.
    logger.warn(`notifyClient failed for ${clientId}: ${e.message}`);
    return { sent: 0 };
  }
}

module.exports = {
  pushEnabled,
  isExpoPushToken,
  sendPush,
  notifyWorker,
  notifyBooking,
  notifyClient,
  MAX_TOKENS_PER_BOOKING,
};
