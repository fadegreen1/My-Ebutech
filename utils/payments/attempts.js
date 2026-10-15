// utils/payments/attempts.js — moving a payment attempt between states, what
// the client is told about it, and recording money that needs a person.
//
// EVERY MOVE IS CONDITIONAL. move() filters on the states the target may be
// reached from (utils/payments/states.js), so two writers racing on one
// attempt cannot both move it, and nothing can move it somewhere the table
// forbids: a paid attempt cannot be "rejected" by a late failure event, and an
// expired one cannot be quietly treated as paid without verified money.

'use strict';

const crypto = require('crypto');
const PaymentAttempt = require('../../models/PaymentAttempt');
const S = require('./states');

const naira = (kobo) => `₦${(Math.round(Number(kobo) || 0) / 100).toLocaleString('en-NG')}`;

/** `EBUT-` (a transfer) or `EBUX-` (recorded from outside), twelve unambiguous characters. */
function newReference(prefix = 'EBUT') {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const b = crypto.randomBytes(12);
  let s = '';
  for (let i = 0; i < 12; i += 1) s += A[b[i] % A.length];
  return `${prefix}-${s}`;
}

/**
 * Move an attempt to `to`, from any of `from` that the table allows. Returns
 * the updated attempt, or null if it was not in one of those states (somebody
 * else moved it first, or it never was).
 */
async function move(id, from, to, {
  set = {}, unset = {}, by = 'system', note = '', session = null, extra = {},
} = {}) {
  const allowed = [].concat(from).filter((f) => S.canTransition(f, to));
  if (!allowed.length) {
    throw Object.assign(new Error(`No allowed move to ${to} from ${[].concat(from).join('|')}`), { code: 'BAD_TRANSITION' });
  }
  const leavingOpen = !S.OPEN.includes(to);
  const update = {
    $set: { ...set, status: to },
    $push: { history: { from: allowed.length === 1 ? allowed[0] : allowed.join('|'), to, at: new Date(), by, note: String(note || '').slice(0, 300) } },
  };
  const toUnset = { ...unset, ...(leavingOpen ? { openKey: '' } : {}) };
  if (Object.keys(toUnset).length) update.$unset = toUnset;
  return PaymentAttempt.findOneAndUpdate(
    { _id: id, status: { $in: allowed }, ...extra },
    update,
    { new: true, ...(session ? { session } : {}) },
  );
}

/**
 * Move an attempt to `to` from whatever state it is in now, if the table
 * allows it. For a writer that holds the attempt's lock (pass its token in
 * `extra`) and does not mind which of several states it was in, without
 * writing a vague "from" into the audit history.
 */
async function moveFromCurrent(id, to, opts = {}) {
  for (let i = 0; i < 3; i += 1) {
    const q = PaymentAttempt.findById(id).select('status');
    const cur = await (opts.session ? q.session(opts.session) : q);
    if (!cur || !S.canTransition(cur.status, to)) return null;
    const moved = await move(id, cur.status, to, opts);
    if (moved) return moved;
  }
  return null;
}

/* ── What the client is told ─────────────────────────────────────────────
   Written ONCE, here, so the app and the website say the same thing about
   the same payment. Never a promise that has not been kept: a refund is
   "on its way" only after Paystack accepted it, and "refunded" only after
   Paystack said it was processed. */
/* A manual payment (a bank transfer to EBUTECH's company account, checked by
   staff: utils/payments/manual.js) says different things at every step: there
   is no Paystack, no countdown, and a person, not a webhook, confirms it.
   `mode` is how clients pay right now (utils/paymentMode.js): with Paystack
   back on, nobody is told to send money to the company account. */
const WHAT_FOR = { job: 'booking', order: 'order', request: 'payment request', charge: 'extra charge' };

function manualWordsFor(a, mode) {
  const e = naira(a.expectedKobo);
  const r = naira(a.receivedKobo);
  const m = a.manual || {};
  const payer = m.payerName || 'you';
  const what = WHAT_FOR[a.purpose] || 'bill';
  const done = { order: 'Your order is paid', job: 'Your booking is paid' }[a.purpose] || 'Payment confirmed';
  const manualOn = mode === 'manual';
  switch (a.status) {
    case 'pending':
      return manualOn
        ? { headline: `Send ${e} to EBUTECH`,
          detail: `Send exactly ${e} in one transfer to the account below, from a bank account in your own name, ${payer}. Write ${m.narration || a.target} as the description. Then tap I have sent it. EBUTECH staff confirm it by hand.` }
        : { headline: 'Pay online instead',
          detail: 'Online payment is back on, so do not send money to the EBUTECH bank account for this. Go back and pay online. If you already sent it, tap I have sent it so staff can find it.' };
    case 'processing':
      return { headline: 'Checking your transfer',
        detail: `You told us you sent ${e}. EBUTECH staff are checking the company account for a transfer of exactly ${e} from ${payer}, and will confirm it, usually within a few working hours. This page changes when they do. Do not send it again.` };
    case 'paid':
      return { headline: done, detail: a.note || `Your transfer of ${r} is confirmed.` };
    case 'review_required':
      return { headline: 'We are checking this payment',
        detail: a.note || `We received ${r}. EBUTECH staff are checking it and will contact you within one working day. Nothing is lost.` };
    case 'refund_pending':
      return { headline: 'Your refund is on its way',
        detail: `EBUTECH is returning ${naira((a.refund && a.refund.amountKobo) || a.receivedKobo)} to your bank.` };
    case 'refunded':
      return { headline: 'Refunded',
        detail: `${naira((a.refund && a.refund.amountKobo) || ((a.settlement || {}).refundedKobo) || a.receivedKobo)} has been returned to your bank.` };
    case 'expired':
      return manualOn
        ? { headline: 'We have not received it yet',
          detail: `EBUTECH has not found a transfer of ${e} from ${payer} in its account yet. If you have sent it, tap I have sent it and staff will look again. If you have not, send it now to the account below.` }
        : { headline: 'We have not received it yet',
          detail: `EBUTECH has not found a transfer of ${e} from ${payer} yet. If you sent it, tap I have sent it and staff will look again. If you have not, do not send it: online payment is back on, so pay from your ${what}.` };
    case 'rejected':
    default:
      if (a.error && a.error.code === 'BILL_PAID') {
        return { headline: 'Already paid', detail: `This ${what} was paid another way, so there is nothing to send here.` };
      }
      return { headline: 'Nothing to pay', detail: `This ${what} can no longer be paid, so there is nothing to send here. If you sent money for it, contact EBUTECH with your bank receipt.` };
  }
}

function wordsFor(a, { mode } = {}) {
  if (a.source === 'manual') return manualWordsFor(a, mode);
  const e = naira(a.expectedKobo);
  const r = naira(a.receivedKobo);
  const st = a.settlement || {};
  const done = {
    wallet: `${naira(st.walletKobo || a.receivedKobo)} added to EBUPAY`,
    order: 'Your order is paid',
    job: 'Your booking is paid',
  }[a.purpose] || 'Payment confirmed';
  switch (a.status) {
    case 'initiating':
      return { headline: 'Getting your account number',
        detail: 'This takes a few seconds. Do not send any money until an account number appears here.' };
    case 'pending':
      if (a.providerNotice && a.providerNotice.code === 'TRANSFER_REJECTED') {
        return { headline: 'Paystack did not accept your transfer',
          detail: `It was not exactly ${e}, or Paystack flagged it, so Paystack is returning it to your bank. To pay, send exactly ${e} to the same account before it expires.` };
      }
      return { headline: 'Waiting for your transfer',
        detail: `Send exactly ${e} in one transfer to the account below, before the time runs out. Paystack does not accept a different amount or a late transfer: it returns that money to your bank. This page changes on its own when your transfer arrives.` };
    case 'processing':
      return { headline: 'Confirming your transfer',
        detail: 'Paystack has your transfer and is confirming it. This usually takes a minute.' };
    case 'paid':
      return { headline: done, detail: a.note || `Your transfer of ${r} is confirmed.` };
    case 'review_required':
      return {
        headline: (st.appliedKobo || 0) > 0 ? `${done}, with money to sort out` : 'We are checking this payment',
        detail: a.note || `We received ${r}. EBUTECH staff are checking it and will contact you within one working day. Nothing is lost.`,
      };
    case 'refund_pending':
      return { headline: 'Your refund is on its way',
        detail: `Paystack is returning ${naira((a.refund && a.refund.amountKobo) || a.receivedKobo)} to your bank. Banks can take up to 10 working days.` };
    case 'refunded':
      return { headline: 'Refunded',
        detail: `${naira((a.refund && a.refund.amountKobo) || (st.refundedKobo) || a.receivedKobo)} has been returned to your bank.` };
    case 'rejected':
      return { headline: 'Payment not completed',
        detail: 'Paystack did not complete this payment, so EBUTECH has not charged you. If money left your bank account for it, send us your bank receipt and we will trace it with Paystack.' };
    case 'expired':
    default:
      return { headline: 'This account has expired',
        detail: 'Do not send money to it: Paystack returns a transfer made after the time ran out. If you sent the money before it expired, it will show here within a few minutes. If it does not, contact us with your bank receipt.' };
  }
}

const RETURN_TO = { wallet: 'ebupay', order: 'order', job: 'booking', request: 'booking', charge: 'booking' };

/** The booking a request's or a charge's reference belongs to (EBU-XXXXXX-P...). */
const bookingOf = (ref) => String(ref || '').split('-').slice(0, 2).join('-');

/**
 * Pending, Processing, Paid: the three steps every payment shows, with when
 * each happened (from the attempt's own history) and what became of the last
 * one when it was not simply "paid".
 *   state: 'done' | 'current' | 'todo' | 'attention' | 'ended'
 */
function timelineFor(a) {
  const when = (to) => {
    const h = (a.history || []).find((x) => x.to === to);
    return h ? h.at : null;
  };
  const start = { step: 'pending', label: 'Pending', at: a.createdAt || when(a.status === 'initiating' ? 'initiating' : 'pending') };
  const mid = { step: 'processing', label: 'Processing', at: (a.manual && a.manual.sentAt) || when('processing') };
  const end = { step: 'paid', label: 'Paid', at: when('paid') };
  const S3 = (x, y, z) => [{ ...start, state: x }, { ...mid, state: y }, { ...end, state: z }];
  switch (a.status) {
    case 'initiating':
    case 'pending': return S3('current', 'todo', 'todo');
    case 'processing': return S3('done', 'current', 'todo');
    case 'paid': return S3('done', 'done', 'done');
    case 'review_required': {
      const t = S3('done', 'done', 'attention');
      t[2] = { ...t[2], label: 'Being checked', at: (a.review && a.review.openedAt) || when('review_required') };
      return t;
    }
    case 'refund_pending': {
      const t = S3('done', 'done', 'attention');
      t[2] = { ...t[2], label: 'Refund on its way', at: (a.refund && a.refund.requestedAt) || when('refund_pending') };
      return t;
    }
    case 'refunded': {
      const t = S3('done', 'done', 'ended');
      t[2] = { ...t[2], label: 'Refunded', at: (a.refund && a.refund.processedAt) || when('refunded') };
      return t;
    }
    case 'expired': {
      const t = S3('current', 'todo', 'todo');
      t[0] = { ...t[0], label: a.source === 'manual' ? 'Not received yet' : 'Expired' };
      return t;
    }
    case 'rejected':
    default: {
      const t = S3('done', 'ended', 'todo');
      t[1] = { ...t[1], label: a.source === 'manual' && a.error && a.error.code === 'BILL_PAID' ? 'Paid another way' : 'Not completed', at: when('rejected') };
      return t;
    }
  }
}

/**
 * The client's view of an attempt. Only what the payer needs. `pay` is how
 * clients pay right now ({ mode, account } from utils/paymentMode.js); it
 * decides whether a manual payment shows EBUTECH's company account. Without
 * it, the last known answer is used.
 */
function viewFor(a, { pay } = {}) {
  const manual = a.source === 'manual';
  const now = manual ? (pay || require('../paymentMode').cachedMode()) : null;
  /* A MANUAL PAYMENT SHOWS THE COMPANY ACCOUNT only while clients are meant
     to pay into it (Paystack off, an account verified), and only while there
     is something to send: never once the client said they sent it, and never
     a copy kept on the attempt (the company account can change). */
  const manualAccount = manual && now && now.mode === 'manual' && now.account
    && ['pending', 'expired'].includes(a.status) ? now.account : null;
  const payable = manual ? !!manualAccount : S.PAYABLE.includes(a.status);
  const w = wordsFor(a, { mode: now ? now.mode : null });
  const st = a.settlement || {};
  const account = manual
    ? (manualAccount ? { bank: manualAccount.bankName, accountName: manualAccount.accountName, accountNumber: manualAccount.accountNumber } : null)
    : (payable && a.account && a.account.accountNumber ? {
      bank: a.account.bank, accountName: a.account.accountName, accountNumber: a.account.accountNumber,
    } : null);
  const billOf = a.purpose === 'request' || a.purpose === 'charge' ? bookingOf(a.target) : a.target;
  return {
    reference: a.reference,
    /* 'transfer' (a Paystack account for this one payment), 'manual' (the
       company account, confirmed by staff) or 'card' (a card payment held
       for review). */
    method: manual ? 'manual' : (a.source === 'transfer' ? 'transfer' : 'card'),
    purpose: a.purpose,
    target: a.purpose === 'wallet' || a.purpose === 'unknown' ? null : a.target,
    status: a.status,
    /* live: an account is being set up or can be paid into; poll quickly.
       watch: nothing to pay, but it can still change on its own (a late
       success after expiry, a refund being processed, staff confirming a
       manual transfer); poll slowly. */
    live: manual ? false : S.OPEN.includes(a.status),
    watch: manual
      ? ['pending', 'processing', 'expired', 'refund_pending'].includes(a.status)
      : a.status === 'expired' || a.status === 'refund_pending',
    final: ['paid', 'review_required', 'rejected', 'refunded'].includes(a.status),
    canRestart: manual ? false : (a.status === 'expired' || a.status === 'rejected'),
    currency: 'NGN',
    amountNaira: Math.round(a.expectedKobo / 100),
    amountKobo: a.expectedKobo,
    receivedNaira: Math.round((a.receivedKobo || 0) / 100),
    appliedNaira: Math.round((st.appliedKobo || 0) / 100),
    walletNaira: Math.round((st.walletKobo || 0) / 100),
    heldNaira: Math.round((st.heldKobo || 0) / 100),
    refundedNaira: Math.round((st.refundedKobo || 0) / 100),
    /* THE ACCOUNT ONLY WHILE IT CAN BE PAID. An expired or settled account
       number left on screen is one somebody sends money to next week. */
    account,
    expiresAt: manual ? null : a.expiresAt,
    headline: w.headline,
    detail: w.detail,
    /* What a manual payment is checked against: the name the transfer must
       come from, and the description to write on it. */
    manual: manual ? {
      payerName: (a.manual && a.manual.payerName) || '',
      narration: (a.manual && a.manual.narration) || a.target,
      sentAt: (a.manual && a.manual.sentAt) || null,
      canMarkSent: ['pending', 'expired'].includes(a.status),
    } : null,
    timeline: timelineFor(a),
    returnTo: {
      view: RETURN_TO[a.purpose] || 'ebupay',
      param: ['order', 'job', 'request', 'charge'].includes(a.purpose) ? billOf : null,
    },
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
}

/**
 * Record verified money that arrived OUTSIDE a transfer attempt and needs a
 * person: a second card payment for a bill already paid, a card payment of
 * the wrong amount, a payment nobody can match. Idempotent on Paystack's
 * transaction id (or its reference when there is no id), so hearing about
 * the same money twice records it once.
 */
async function recordForReview({
  channel = 'card', source = 'card_webhook', client = null, purpose = 'unknown', target = '',
  expectedKobo = 0, appliedKobo = 0, data = {}, code, reason, note,
}) {
  const txId = data && data.id != null ? String(data.id) : null;
  const providerReference = String((data && data.reference) || '') || null;
  const receivedKobo = Math.round(Number(data && data.amount) || 0);
  /* Part of it may already have paid the bill (an overpaid card checkout):
     only the rest is held. */
  const applied = Math.max(0, Math.min(receivedKobo, Math.round(Number(appliedKobo) || 0)));
  const existing = await PaymentAttempt.findOne(txId
    ? { providerTransactionId: txId }
    : { providerReference, 'review.code': code });
  if (existing) return { attempt: existing, created: false };
  try {
    const a = await PaymentAttempt.create({
      reference: newReference('EBUX'),
      channel, source, client, purpose, target,
      expectedKobo: Math.max(0, Math.round(Number(expectedKobo) || 0)),
      receivedKobo,
      receivedCurrency: (data && data.currency) || null,
      providerTransactionId: txId || undefined,
      providerReference,
      providerStatus: String((data && data.status) || 'success'),
      status: 'review_required',
      settlement: {
        state: 'held', appliedKobo: applied, heldKobo: receivedKobo - applied,
        ...(applied > 0 ? { appliedAt: new Date() } : {}),
      },
      review: { code, reason: String(reason || code).slice(0, 500), openedAt: new Date() },
      note: String(note || '').slice(0, 500),
      history: [{ from: '', to: 'review_required', at: new Date(), by: 'webhook', note: String(code) }],
    });
    return { attempt: a, created: true };
  } catch (e) {
    if (e && e.code === 11000) {
      const again = await PaymentAttempt.findOne(txId ? { providerTransactionId: txId } : { providerReference, 'review.code': code });
      return { attempt: again, created: false };
    }
    throw e;
  }
}

/**
 * Record verified money from a Paystack event for a person, and raise the
 * alert once. `data` is the (sanitised) event data. The card and shop
 * webhook paths use this for every payment they cannot apply.
 */
async function holdForReview(data, {
  client = null, purpose = 'unknown', target = '', expectedKobo = 0, appliedKobo = 0, code, reason,
}) {
  const { alert, attemptLines } = require('./alerts');
  const { attempt, created } = await recordForReview({
    channel: data.channel === 'bank_transfer' || data.channel === 'dedicated_nuban' ? 'bank_transfer' : 'card',
    source: purpose === 'unknown' ? 'unmatched_webhook' : 'card_webhook',
    client, purpose, target, expectedKobo, appliedKobo, data, code, reason,
    note: code === 'OVERPAID'
      ? `Your ${purpose === 'order' ? 'order' : 'booking'} is paid. You paid more than it cost: EBUTECH staff will contact you within one working day about the difference.`
      : 'We received a payment we could not apply automatically. EBUTECH staff will contact you within one working day. Nothing is lost.',
  });
  if (created) {
    alert(attempt.reference, 'Payment needs review', attemptLines(attempt)).catch(() => {});
    PaymentAttempt.updateOne({ _id: attempt._id }, { $set: { 'review.alertedAt': new Date() } }).catch(() => {});
  }
  return attempt;
}

module.exports = {
  newReference, move, moveFromCurrent, wordsFor, viewFor, timelineFor, recordForReview, holdForReview, naira,
};
