// utils/payments/refunds.js — giving held money back. ALWAYS A PERSON'S CALL.
//
// Nothing in this codebase refunds on its own. Money held for review
// (`review_required`) is returned only when an admin decides to, by one of
// two routes:
//
//   requestRefund       through Paystack's Refund API, to the card or bank
//                       account the money came from
//   recordManualRefund  staff refunded it some other way (a bank transfer
//                       from EBUTECH's account) and record the reference
//
// THE STATE IS NEVER AHEAD OF THE MONEY. `refund_pending` means Paystack
// accepted the request, nothing more; `refunded` only when Paystack sends
// refund.processed (or staff record a refund made outside). A failure goes
// back to `review_required` with an alert, never to a silent `refunded`.
//
// ONE REQUEST, EVER, PER DECISION. The attempt is moved to refund_pending
// BEFORE Paystack is called (a conditional update, so a double click cannot
// send two). If the call times out we do not ask again: reconciliation lists
// Paystack's refunds for the transaction and records what it finds. A second
// request for part of a payment would be a second refund.

'use strict';

const PaymentAttempt = require('../../models/PaymentAttempt');
const paystack = require('../paystack');
const logger = require('../logger');
const { move, moveFromCurrent, naira } = require('./attempts');
const { alert, attemptLines } = require('./alerts');

/** Nobody else (an admin crediting EBUPAY, a settle) holds the attempt. */
const LOCK_FREE = () => ({ $or: [{ lockUntil: null }, { lockUntil: { $lt: new Date() } }] });

/** How long an unconfirmed refund request waits before a person is told. */
const UNCONFIRMED_AFTER_MS = 15 * 60 * 1000;

function actorOf(admin) {
  return String((admin && (admin.email || admin._id)) || 'admin').slice(0, 120);
}

/**
 * Ask Paystack to refund held money. `amountKobo` defaults to everything
 * held, and can never be more. Returns { ok, attempt, error }.
 */
async function requestRefund(attempt, { amountKobo, admin, note }) {
  if (!attempt || attempt.status !== 'review_required') return { ok: false, error: 'Only a payment held for review can be refunded here.' };
  const held = Math.round(Number(attempt.settlement && attempt.settlement.heldKobo) || 0);
  const amount = amountKobo == null || amountKobo === '' ? held : Math.round(Number(amountKobo));
  if (!Number.isSafeInteger(amount) || amount <= 0) return { ok: false, error: 'Enter an amount to refund.' };
  if (amount > held) return { ok: false, error: `At most ${naira(held)} is held on this payment.` };
  /* A BANK TRANSFER TO THE COMPANY ACCOUNT never passed through Paystack:
     there is nothing there to refund, and asking would name a transaction
     that is not this money. It is returned from the bank and recorded. */
  if (attempt.source === 'manual') {
    return { ok: false, error: 'This money came straight to the company bank account, not through Paystack. Return it from the bank, then record the refund with the bank\'s reference.' };
  }
  const transaction = attempt.providerTransactionId || attempt.providerReference || attempt.reference;
  if (!transaction) return { ok: false, error: 'This payment has no Paystack transaction to refund.' };
  if (!paystack.paystackEnabled()) return { ok: false, error: 'Paystack is not configured here.' };
  const by = actorOf(admin);

  /* THE CLAIM, before any money is asked for. */
  const claimed = await move(attempt._id, 'review_required', 'refund_pending', {
    set: {
      'refund.amountKobo': amount,
      'refund.status': 'requesting',
      /* A new request is a new refund: an earlier one's id (a refund that
         failed and was decided again) must not stand in for it. */
      'refund.providerRefundId': null,
      'refund.processedAt': null,
      'refund.requestedBy': by,
      'refund.requestedAt': new Date(),
      'review.note': String(note || '').slice(0, 500),
    },
    by,
    note: `refund of ${naira(amount)} requested`,
    extra: LOCK_FREE(),
  });
  if (!claimed) return { ok: false, error: 'Somebody else has just acted on this payment. Reload it.' };

  try {
    const r = await paystack.createRefund({
      transaction,
      amountKobo: amount,
      merchantNote: `EBUTECH ${attempt.reference}: ${String(note || 'refund of held payment').slice(0, 120)}`,
      customerNote: 'Refund from EBUTECH',
    });
    const updated = await PaymentAttempt.findOneAndUpdate({ _id: attempt._id, status: 'refund_pending' }, {
      $set: {
        'refund.providerRefundId': r && r.id != null ? String(r.id) : undefined,
        'refund.status': String((r && r.status) || 'pending').slice(0, 40),
      },
    }, { new: true });
    logger.info(`PAYMENTS: refund of ${naira(amount)} on ${attempt.reference} accepted by Paystack (by ${by})`);
    return { ok: true, attempt: updated };
  } catch (e) {
    if (e.uncertain) {
      /* Paystack may have it. Do NOT ask again: reconciliation looks it up. */
      await PaymentAttempt.updateOne({ _id: attempt._id, status: 'refund_pending' },
        { $set: { 'refund.status': 'unconfirmed' } });
      logger.warn(`PAYMENTS: refund request for ${attempt.reference} did not answer; will look it up, not resend`);
      return { ok: true, attempt: await PaymentAttempt.findById(attempt._id), warning: 'Paystack did not answer. EBUTECH will check whether the refund was accepted; do not request it again.' };
    }
    const back = await move(attempt._id, 'refund_pending', 'review_required', {
      set: { 'refund.status': 'refused', 'review.note': `Paystack refused the refund: ${String(e.paystackMessage || e.message).slice(0, 200)}` },
      by: 'system',
      note: 'refund refused by Paystack',
    });
    return { ok: false, attempt: back, error: `Paystack refused the refund: ${e.paystackMessage || e.message}` };
  }
}

/** Staff refunded it outside Paystack's API. A reference is required. */
async function recordManualRefund(attempt, { externalReference, amountKobo, admin, note }) {
  if (!attempt || attempt.status !== 'review_required') return { ok: false, error: 'Only a payment held for review can be marked refunded.' };
  const ref = String(externalReference || '').trim();
  if (ref.length < 4) return { ok: false, error: 'Enter the reference of the refund you made (from your bank or Paystack).' };
  const held = Math.round(Number(attempt.settlement && attempt.settlement.heldKobo) || 0);
  const amount = amountKobo == null || amountKobo === '' ? held : Math.round(Number(amountKobo));
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > held) return { ok: false, error: `Enter an amount up to ${naira(held)}.` };
  const by = actorOf(admin);
  const done = await move(attempt._id, 'review_required', 'refunded', {
    set: {
      'refund.amountKobo': amount,
      'refund.status': 'processed',
      'refund.externalReference': ref.slice(0, 120),
      'refund.requestedBy': by,
      'refund.requestedAt': new Date(),
      'refund.processedAt': new Date(),
      'settlement.refundedKobo': amount,
      'settlement.heldKobo': held - amount,
      'settlement.state': 'refunded',
      'review.resolvedAt': new Date(),
      'review.resolvedBy': by,
      'review.resolution': 'manual_refund',
      'review.note': String(note || '').slice(0, 500),
    },
    by,
    note: `refunded outside Paystack (${ref.slice(0, 40)})`,
    extra: LOCK_FREE(),
  });
  if (!done) return { ok: false, error: 'Somebody else has just acted on this payment. Reload it.' };
  return { ok: true, attempt: done };
}

/** Find the attempt a refund event is about. */
async function attemptForRefund(data) {
  const refundId = data.id != null ? String(data.id) : null;
  if (refundId) {
    const byId = await PaymentAttempt.findOne({ 'refund.providerRefundId': refundId });
    if (byId) return byId;
  }
  const txRef = String(data.transaction_reference || (data.transaction && data.transaction.reference) || '');
  const txId = data.transaction && data.transaction.id ? String(data.transaction.id) : null;
  const or = [];
  if (txId) or.push({ providerTransactionId: txId });
  if (txRef) or.push({ reference: txRef.toUpperCase() }, { providerReference: txRef });
  if (!or.length) return null;
  return PaymentAttempt.findOne({ $or: or, status: { $in: ['refund_pending', 'review_required', 'refunded'] } });
}

/**
 * refund.pending | processing | needs-attention | failed | processed.
 * Only `processed` makes an attempt `refunded`; only `failed` puts it back
 * in front of a person. Returns an outcome for the event row.
 */
async function onRefundEvent(event, data = {}) {
  const a = await attemptForRefund(data);
  if (!a) {
    /* Most often a refund staff made on the Paystack dashboard for an
       ordinary card payment: nothing of ours to update. */
    logger.info(`PAYMENTS: ${event} for ${data.transaction_reference || data.id || 'unknown'} matches no held payment`);
    return 'ignored:no_attempt';
  }
  const word = event.replace(/^refund\./, '');
  const set = { 'refund.status': word };
  if (data.id != null && !a.refund.providerRefundId) set['refund.providerRefundId'] = String(data.id);

  if (word === 'processed') {
    if (a.status === 'refunded') return 'refund:already_recorded';
    const amount = Math.round(Number(data.amount) || (a.refund && a.refund.amountKobo) || 0);
    const held = Math.round(Number(a.settlement && a.settlement.heldKobo) || 0);
    /* From review_required too: staff may have refunded a held payment on
       the Paystack dashboard directly. Paystack saying it is done is the
       truth either way. */
    const done = await moveFromCurrent(a._id, 'refunded', {
      set: {
        ...set,
        'refund.processedAt': new Date(),
        'settlement.refundedKobo': amount,
        'settlement.heldKobo': Math.max(0, held - amount),
        'settlement.state': 'refunded',
        'review.resolvedAt': new Date(),
        'review.resolvedBy': (a.refund && a.refund.requestedBy) || 'admin',
        'review.resolution': 'paystack_refund',
      },
      by: 'webhook',
      note: 'refund processed by Paystack',
    });
    if (done && done.client) {
      require('../push').notifyClient(done.client, {
        title: 'EBUTECH', body: 'Your refund from EBUTECH has been processed.', data: { type: 'transfer', ref: done.reference },
      }).catch(() => {});
    }
    return done ? 'refund:processed' : 'refund:not_open';
  }

  if (word === 'failed') {
    const back = await move(a._id, 'refund_pending', 'review_required', {
      set: { ...set, 'review.note': 'Paystack could not complete the refund. Decide again.' },
      by: 'webhook',
      note: 'refund failed at Paystack',
    });
    alert(`refund-failed-${a.reference}`, 'A refund failed at Paystack', attemptLines(a)).catch(() => {});
    return back ? 'refund:failed_back_to_review' : 'refund:failed_not_pending';
  }

  /* pending, processing, needs-attention: Paystack is still working on it. */
  await PaymentAttempt.updateOne({ _id: a._id, status: 'refund_pending' }, { $set: set });
  if (word === 'needs-attention') {
    /* Paystack needs the customer's bank details (common for a bank-transfer
       payment). Staff supply them on the Paystack dashboard. */
    alert(`refund-attention-${a.reference}`, 'A refund needs the customer\'s bank details on Paystack', attemptLines(a)).catch(() => {});
  }
  return `refund:${word}`;
}

/**
 * A refund request that timed out: look it up at Paystack, never resend.
 * Called by reconciliation for refund_pending attempts with no refund id.
 */
async function reconcileUnconfirmed(a) {
  const transaction = a.providerTransactionId || a.providerReference || a.reference;
  try {
    const list = await paystack.listRefunds({ transaction });
    /* THIS request's refund, not an earlier one for the same payment: an
       earlier refund that failed (and was decided again) is still listed. */
    const askedAt = a.refund && a.refund.requestedAt ? new Date(a.refund.requestedAt).getTime() : 0;
    const found = (Array.isArray(list) ? list : []).find((r) => r && r.id != null
      && String(r.status || '').toLowerCase() !== 'failed'
      && (!a.refund || !a.refund.amountKobo || Math.round(Number(r.amount)) === a.refund.amountKobo)
      && (!r.createdAt || new Date(r.createdAt).getTime() >= askedAt - 2 * 60 * 1000));
    if (found) {
      await PaymentAttempt.updateOne({ _id: a._id, status: 'refund_pending' }, {
        $set: { 'refund.providerRefundId': String(found.id), 'refund.status': String(found.status || 'pending').slice(0, 40) },
      });
      if (String(found.status) === 'processed') await onRefundEvent('refund.processed', { id: found.id, amount: found.amount });
      return 'found';
    }
  } catch (e) {
    logger.warn(`PAYMENTS: listing refunds for ${a.reference} failed: ${e.message}`);
    return 'unknown';
  }
  const asked = a.refund && a.refund.requestedAt ? new Date(a.refund.requestedAt).getTime() : 0;
  if (Date.now() - asked > UNCONFIRMED_AFTER_MS) {
    /* Paystack has no record of it: the request never arrived. Back to a
       person, who checks the Paystack dashboard before asking again. */
    await move(a._id, 'refund_pending', 'review_required', {
      set: { 'refund.status': 'not_found', 'review.note': 'Paystack has no record of the refund request. Check the Paystack dashboard before requesting it again.' },
      by: 'reconcile',
      note: 'refund request not found at Paystack',
    });
    alert(`refund-unconfirmed-${a.reference}`, 'A refund request was not found at Paystack', attemptLines(a)).catch(() => {});
    return 'not_found';
  }
  return 'waiting';
}

module.exports = { requestRefund, recordManualRefund, onRefundEvent, reconcileUnconfirmed, UNCONFIRMED_AFTER_MS };
