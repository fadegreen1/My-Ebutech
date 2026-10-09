// utils/clientNotify.js
// One table, one gate, for everything EBUTECH tells a client.
//
// THE ASYMMETRY THIS FILE CLOSES
// ------------------------------
// `utils/push.js` has a policy table: each type maps to a preference key, and a
// client who switched that off does not get interrupted. Email had no
// equivalent — a controller imported a helper and called it. So a client who
// deliberately muted job updates still received all seven emails a booking
// sends, and the switch they had used did nothing.
//
// That is a trust problem before it is a cost problem. The switch was there,
// they used it, and it was ignored.
//
// Everything else follows from closing it. A controller now says "this booking
// reached `worker_en_route`" and the table decides whether that is an email, a
// push, both or neither. No controller imports a client email helper.
//
// THE RULE THE CLASSIFICATION FOLLOWS
// -----------------------------------
// An email is for something the client needs when the app is NOT in their hand,
// or needs a durable record of. Everything else is a push.
//
// That removes two of the seven a booking used to send, and they are the two
// with the shortest useful life: "on the way" (useful for ten minutes,
// worthless after) and the rating request (the app already asks at the end of
// the job, in the ring). The five that remain are each money, the door, or the
// way back in.
//
// WHAT IS EXEMPT, AND WHY IT IS MARKED HERE
// -----------------------------------------
// Security email ignores preferences: verification, password reset, wallet PIN
// reset, new device login, and the bookings-recovery list. Two of those are how
// somebody recovers an account they cannot get into, and all of them are often
// the only channel. They are flagged `exempt: true` IN THE TABLE rather than
// routed around it, so the exemption is visible to whoever reads this next
// instead of being an absence they have to notice.

'use strict';

const logger = require('./logger');
const email = require('./email');
const { notifyBooking, notifyClient } = require('./push');

/* ── A BACKSTOP, NOT A PRODUCT RULE (E-4) ────────────────────────────────────
 * Correctly classified, a booking sends five. This is what stops a retry loop,
 * a redelivered webhook or a confused admin from sending twenty — a ceiling
 * nobody should ever reach, logged loudly when it bites so the cause gets
 * found rather than absorbed.
 *
 * Eight, not five: an arrival code legitimately gets re-issued and an admin can
 * legitimately re-request a payment, and a cap that fires on normal operations
 * is a cap that gets raised without being read. */
const MAX_EMAILS_PER_BOOKING = 8;

/**
 * Per event: the email helper, the push type, the preference that gates it.
 *
 *   mail    the function in utils/email.js, or null for "never email this"
 *   push    the `data.type` to send, or null for "never push this". Those types
 *           are the ones utils/push.js already knows, so this introduces no new
 *           app surface — and the per-type push preference stays THERE rather
 *           than being restated here, because a rule in two places is a rule
 *           one of them gets wrong.
 *   pref    the client preference key that gates the EMAIL
 *   exempt  security mail: sent regardless of preference
 *   once    only ever once per booking, however many times it is asked for
 *   why     the reason, for the next person who wonders
 */
const POLICY = Object.freeze({
  // ── A booking's own lifecycle ──────────────────────────────────────────────
  booking_received: {
    mail: 'sendClientAutoReply',
    push: null,
    pref: 'jobUpdates',
    once: true,
    why: 'Carries the tracking code. A client who booked from the website signed '
       + 'out has no other way back to it.',
  },
  worker_assigned: {
    mail: 'sendClientAssignmentEmail',
    push: 'worker_assigned',
    pref: 'jobUpdates',
    // Not `once`: a worker declines, somebody else is assigned, and the client
    // has to be told about the person actually coming.
    why: 'The one the product is about.',
  },
  worker_en_route: {
    mail: null,
    push: 'worker_en_route',
    pref: 'jobUpdates',
    why: 'PUSH ONLY (E-2). The timeliest event in the product and the least '
       + 'durable: useful for ten minutes, worthless after. It is the one that '
       + 'most looks like activity and least justifies a credit.',
  },
  arrival_code: {
    mail: 'sendClientArrivalCodeEmail',
    // The push says a code exists; rule 5 means it can never carry one.
    push: 'worker_arrived',
    pref: 'jobUpdates',
    why: 'Needed at the door, and rule 5 means a push can never carry the code '
       + 'itself. Re-issuable, so not `once`.',
  },
  payment_requested: {
    mail: 'sendClientPaymentRequestEmail',
    push: 'payment_requested',
    pref: 'payments',
    why: 'Money owed, with the account details on it. An admin can legitimately '
       + 're-request, so not `once`.',
  },
  receipt: {
    mail: 'sendClientPaymentReceiptEmail',
    push: 'payment_confirmed',
    pref: 'payments',
    once: true,
    why: 'Proof of payment. `once` because a payment is confirmed once — and '
       + 'because Paystack redelivers webhooks, which is a real way to send a '
       + 'second receipt for one payment.',
  },
  additional_charge: {
    mail: 'sendClientAdditionalChargeEmail',
    push: 'payment_requested',
    pref: 'payments',
    /* NOT `once`. An admin can legitimately approve a second piece of extra
       work on a long job, and each one is its own charge with its own
       reference — capping this at one would silently drop the second. */
    why: 'Money owed, on a job the client thought was finished. The hardest '
       + 'message in the product: it has to say what the extra work was, that '
       + 'EBUTECH approved it rather than the worker demanding it, and how to '
       + 'query it. Under `payments` because somebody who muted job updates has '
       + 'not agreed to stop being told what they owe.',
  },
  price_adjustment: {
    mail: 'sendClientPriceAdjustmentEmail',
    push: 'payment_requested',
    pref: 'payments',
    /* NOT `once`, but the controller allows only ONE adjustment per job
       anyway, so this can never fire twice on a booking. Left off the `once`
       list deliberately rather than as an oversight: the cap belongs to the
       rule, not to the notifier, and duplicating it here would be a second
       place for it to drift. */
    why: 'The client has to ANSWER this one before anybody travels, so it is '
       + 'the rare notification that blocks the job until it is read. Under '
       + '`payments` because it is a figure, and always emailed because the '
       + "worker's reason is what the client is deciding on and a push cannot "
       + 'carry it (rule 5).',
  },
  work_payment_request: {
    mail: 'sendClientWorkPaymentRequestEmail',
    push: 'payment_requested',
    pref: 'payments',
    /* NOT `once`. A job can legitimately need materials AND workmanship, and a
       long job can need materials twice — each is its own request with its own
       reference, so capping this at one would silently drop the second and
       leave a worker waiting on money the client was never asked for. */
    why: 'Money owed on a job in progress, raised by the worker standing in the '
       + "building. Under `payments` rather than `jobUpdates` because somebody "
       + 'who muted job updates has not agreed to stop being told what they '
       + 'owe. The email has to carry the ITEMISED list — that list is what '
       + 'makes an honest request obviously honest, and it is the difference '
       + 'between this and the phone call asking for a transfer that rule 3 '
       + 'exists to stamp out.',
  },
  refund_decision: {
    mail: 'sendClientRefundDecisionEmail',
    push: 'payment_confirmed',
    pref: 'payments',
    /* NOT `once` either: a client can raise more than one report on a long
       job, and each decision is its own answer. */
    why: 'EBUTECH answering a client who said they were overcharged, charged '
       + 'for work not done, or similar. Always emailed: this is a money '
       + 'decision somebody may need to forward or keep, and a push that '
       + 'disappears off a lock screen is not a record. Refunds themselves are '
       + 'MANUAL — this message says what was decided, never that money has '
       + 'moved on its own.',
  },
  rating_request: {
    /* NEITHER, and that is the whole of this entry.
       It fired from two places — paymentController and workerJobController — so
       a client who completed and then paid could be asked twice. But the fix is
       not "ask once by email": the app already asks at the end of the job, in
       the ring, and the website's tracker shows the rating form as soon as the
       booking is rateable. An email a day later is a second ask for something
       already asked, and a second push would be a third.

       Kept in the table rather than deleted, because an event that exists and
       sends nothing is a decision, and an event that is missing is an
       oversight. `once` as well, so that if anybody ever gives this a channel
       again the duplicate cannot come back with it. */
    mail: null,
    push: null,
    pref: 'jobUpdates',
    once: true,
    why: 'PUSH-ONLY per E-2, and in practice NEITHER: the completion moment in '
       + 'the app and the rateable tracker already ask. Was sent twice.',
  },

  // ── Account and security. Exempt, and marked exempt here on purpose. ──────
  email_verification: {
    mail: 'sendClientEmailVerification', push: null, exempt: true,
    why: 'Often the only channel, and the gate into the account.',
  },
  password_reset: {
    mail: 'sendClientPasswordResetCode', push: null, exempt: true,
    why: 'How somebody gets back into an account they cannot open.',
  },
  wallet_pin_reset: {
    mail: 'sendClientWalletPinResetEmail', push: null, exempt: true,
    why: 'Same, for the money half.',
  },
  bookings_list: {
    mail: 'sendClientBookingsList', push: null, exempt: true,
    why: 'The way back in after a reinstall, and the client asked for it in the '
       + 'same moment. Never gated.',
  },
});

/* ── TWO THINGS DELIBERATELY NOT IN THE TABLE ────────────────────────────────
 *
 * `sendNewDeviceLoginEmail` is named in E-2's security list, and it is NOT a
 * client email: it goes to the MAIN ADMIN when an admin signs in from a new
 * device (controllers/authController.js). Putting it here would imply this gate
 * governs it, which would be a lie about where that decision lives.
 *
 * `sendClientWelcomeEmail` exists in utils/email.js and is called from nowhere.
 * It is left out rather than given an entry, because an event nothing emits is
 * noise — and if anybody ever wires it, the gate refuses an unknown event and
 * logs it, which is a much better prompt than a stale row here.
 *
 * Worker and admin email are out of scope throughout: the worker's assignment
 * email, payout notices, login setup, and the admin's new-request notification
 * are not gated on a client's preferences and do not count against a client's
 * booking. */

/** Every event name, for the check script. */
const EVENTS = Object.freeze(Object.keys(POLICY));

/**
 * The client's preferences, found the way push.js finds their devices: by the
 * email or the last ten digits of the phone on the booking, because a client
 * may have no account at all.
 *
 * Null when there is no account, and null means SEND — an account created
 * before a preference existed, or no account at all, must not go silent.
 */
async function prefsFor({ clientEmail, clientPhone }) {
  try {
    const Client = require('../models/Client');
    const or = [];
    const last10 = String(clientPhone || '').replace(/\D/g, '').slice(-10);
    if (last10.length === 10) or.push({ phone: new RegExp(`${last10}$`) });
    if (clientEmail) or.push({ email: String(clientEmail).trim().toLowerCase() });
    if (!or.length) return null;
    const c = await Client.findOne({ $or: or, isActive: true })
      .select('notificationPrefs').lean();
    return (c && c.notificationPrefs) || null;
  } catch (e) {
    // Rule 6, pointing the permissive way: a lookup failure must not silence a
    // client who never asked to be silenced.
    logger.warn(`Notification preference lookup failed: ${e.message}`);
    return null;
  }
}

/** Has the client switched this category off? Unknown keys always allow. */
function mutedBy(prefs, key) {
  if (!prefs || !key) return false;
  return prefs[key] === false;
}

/**
 * Tell a client something happened.
 *
 * @param {string} event              a key of POLICY
 * @param {object} opts
 * @param {object} [opts.booking]     the ContactInquiry, when there is one.
 *                                    Carries the once-per-booking marks, the
 *                                    cap, and the address to reach.
 * @param {object} [opts.mail]        the argument object for the email helper
 * @param {object} [opts.push]        `{ title, body, data }`
 * @param {string} [opts.clientEmail] when there is no booking
 * @param {string} [opts.clientPhone] when there is no booking
 * @param {*}      [opts.clientId]    an account to push to directly
 * @returns {Promise<{emailed: boolean, pushed: boolean, reason?: string}>}
 *
 * Never throws (rule 6). A notification that did not go out must never roll
 * back the thing it was about.
 */
async function notifyClientEvent(event, opts = {}) {
  const out = { emailed: false, pushed: false };
  try {
    const policy = POLICY[event];
    if (!policy) {
      /* THE TABLE IS THE GATE, so an event missing from it sends nothing — and
         says so loudly, because the alternative (sending anyway) is how the
         table stops being the gate one commit at a time. */
      logger.error(`clientNotify: no policy for event "${event}" — nothing sent. Add it to POLICY.`);
      out.reason = 'unknown_event';
      return out;
    }

    const booking = opts.booking || null;
    const clientEmail = opts.clientEmail || (booking && booking.email);
    const clientPhone = opts.clientPhone || (booking && booking.phone);

    // ── The push half. push.js owns the per-type preference, so this does not
    //    restate it — it only decides whether there is a push at all.
    if (policy.push && opts.push) {
      const message = {
        ...opts.push,
        data: { ...(opts.push.data || {}), type: policy.push },
      };
      if (booking) {
        await notifyBooking(booking, message);
        out.pushed = true;
      } else if (opts.clientId) {
        await notifyClient(opts.clientId, message);
        out.pushed = true;
      }
    }

    // ── The email half.
    if (!policy.mail || !opts.mail) return out;
    if (!email.emailEnabled()) { out.reason = 'email_disabled'; return out; }

    const send = email[policy.mail];
    if (typeof send !== 'function') {
      logger.error(`clientNotify: utils/email has no "${policy.mail}" for event "${event}".`);
      out.reason = 'missing_helper';
      return out;
    }

    /* ── E-3 COMES FIRST, AND THE ORDER IS LOAD-BEARING ───────────────────
     * The preference is read BEFORE the claim below, not after. Claiming first
     * meant a muted client's email consumed a slot off the ceiling and — far
     * worse — stamped `notified.sent[event]`, so a `once` event was recorded as
     * sent when nothing had gone out. A client who muted job updates, missed
     * their booking confirmation, and then switched the setting back on would
     * never have received it: the mark said it had already been sent. */
    if (!policy.exempt) {
      const prefs = await prefsFor({ clientEmail, clientPhone });
      if (mutedBy(prefs, policy.pref)) {
        logger.info(`clientNotify: "${event}" suppressed — client muted ${policy.pref}.`);
        out.reason = 'muted';
        return out;
      }
    }

    /* ONCE PER BOOKING, AND THE CEILING, in one conditional write — so two
       requests arriving together (a worker completing while a webhook
       redelivers, say) cannot both decide they are the first, and neither can
       race past the cap.

       Every booking-scoped event goes through this, because the ceiling applies
       to all of them; `once` only adds a clause to the same filter. */
    if (booking) {
      const ContactInquiry = require('../models/ContactInquiry');
      const filter = { _id: booking._id };
      if (policy.once) {
        filter[`notified.sent.${event}`] = { $in: [null, undefined] };
      }
      // The ceiling, checked in the same conditional write so it cannot be
      // raced past either.
      filter['notified.count'] = { $not: { $gte: MAX_EMAILS_PER_BOOKING } };

      const claimed = await ContactInquiry.updateOne(filter, {
        $set: { [`notified.sent.${event}`]: new Date() },
        $inc: { 'notified.count': 1 },
      });

      if (!(claimed && (claimed.modifiedCount || claimed.nModified))) {
        /* Either already sent, or the cap bit. Tell them apart, because one is
           routine and the other is a bug somewhere upstream. */
        const fresh = await ContactInquiry.findById(booking._id).select('notified').lean().catch(() => null);
        const count = (fresh && fresh.notified && fresh.notified.count) || 0;
        if (count >= MAX_EMAILS_PER_BOOKING) {
          logger.warn(
            `EMAIL CEILING HIT on ${booking.trackingCode}: ${count} already sent, refusing `
            + `"${event}". This is a backstop — a booking should send five. Something upstream `
            + 'is retrying.',
          );
          out.reason = 'cap_reached';
        } else {
          logger.info(`clientNotify: "${event}" already sent for ${booking.trackingCode}, skipping.`);
          out.reason = 'already_sent';
        }
        return out;
      }
    }

    await send(opts.mail);
    out.emailed = true;
    return out;
  } catch (err) {
    logger.error(`clientNotify("${event}") failed: ${err.message}`);
    out.reason = 'error';
    return out;
  }
}

/** Fire and forget, for a caller whose own work must not wait on this. */
function notifyClientEventInBackground(event, opts) {
  notifyClientEvent(event, opts).catch(() => {});
}

module.exports = {
  POLICY,
  EVENTS,
  MAX_EMAILS_PER_BOOKING,
  notifyClientEvent,
  notifyClientEventInBackground,
  // Exported for scripts/check-client-notify.js.
  __prefsFor: prefsFor,
  __mutedBy: mutedBy,
};
