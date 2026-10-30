// utils/payments/settle.js — VERIFIED money, applied exactly once.
//
// The one function here, applyVerified(), is the only place a Pay with
// Transfer payment ever becomes a paid order, a paid booking or EBUPAY money.
// It is called with a transaction Paystack itself vouched for (a verify call,
// or a signed charge.success whose figures we then verified), never with a
// client's say-so, a countdown reaching zero or an "I have sent it" button.
//
// ONCE, HOWEVER MANY TIMES IT IS CALLED. The webhook, the page polling and the
// reconciliation sweep can all learn of the same money at the same moment.
//
//   1. A CLAIM. A conditional update takes a two-minute lock on the attempt,
//      only while it is in a state money can still be applied in. Everyone
//      else matches nothing and reads what the winner did.
//   2. THE BILL HAS ITS OWN CLAIM. markOrderPaid and settleJobAsPaid each pay
//      a bill with one conditional update, so a card payment and a transfer
//      landing on the same order together cannot both pay it. The loser's
//      money is held, never absorbed.
//   3. EVERY LEDGER ROW HAS A FIXED REFERENCE (`PSK:<attempt ref>`, and
//      `PSK:<ref>:excess` for an overpayment's remainder), unique in the
//      database, and a reused one is checked to be the same movement.
//   4. WALLET MONEY AND THE ATTEMPT MOVE TOGETHER, in one MongoDB transaction
//      where the deployment has them (utils/payments/txn.js).
//
// A crash anywhere leaves the attempt in its old state with the lock running
// out, and the next caller finishes the job: every step above is safe to
// repeat. Nothing here calls Paystack; the caller verified first.
//
// WHAT HAPPENS TO MONEY THAT DOES NOT FIT (utils/payments/policy.js): it is
// HELD FOR A PERSON (review_required), or with PAYMENT_SURPLUS_POLICY=wallet
// credited to the payer's EBUPAY when they have it. A bill is never settled
// with less than it costs, and nothing is ever refunded automatically.

'use strict';

const PaymentAttempt = require('../../models/PaymentAttempt');
const WalletEntry = require('../../models/WalletEntry');
const ShopOrder = require('../../models/ShopOrder');
const ContactInquiry = require('../../models/ContactInquiry');
const Client = require('../../models/Client');
const walletEngine = require('../wallet');
const logger = require('../logger');
const S = require('./states');
const { withTxn } = require('./txn');
const crypto = require('crypto');
const { moveFromCurrent, recordForReview, naira } = require('./attempts');
const { mayAutoCreditWallet } = require('./policy');
const { alert, attemptLines } = require('./alerts');

const LOCK_MS = 2 * 60 * 1000;

const isDuplicate = (e) => Boolean(e && (e.code === 11000 || e.code === 11001));

/* ══ The decision, PURE ═══════════════════════════════════════════════════
 *
 * Given what was asked, what Paystack verified and the bill as it is NOW,
 * where does the money go. No database, no network: scripts/check-payments-core
 * runs every branch of it.
 *
 *   bill: null for a top-up; otherwise
 *     { exists, dueKobo, paid, paidByThis, payable }
 *   mayCredit: may unapplied money go to the payer's EBUPAY without a person
 *
 * Returns { applyKobo, walletKobo, heldKobo, code, note }:
 *   applyKobo   to pay the bill with (0 or exactly dueKobo, never part of it)
 *   walletKobo  to credit to EBUPAY
 *   heldKobo    to hold for a person (then `code` says why)
 */
function decide({ purpose, expectedKobo, receivedKobo, currency, bill, mayCredit }) {
  const r = naira(receivedKobo);
  const what = purpose === 'order' ? 'order' : 'booking';
  const unapplied = (kobo, code, why) => (mayCredit
    ? { applyKobo: 0, walletKobo: kobo, heldKobo: 0, code: null, why: code,
      note: `${why} The ${naira(kobo)} is in your EBUPAY.` }
    : { applyKobo: 0, walletKobo: 0, heldKobo: kobo, code, why: code,
      note: `${why} EBUTECH staff will contact you within one working day to return it or keep it in EBUPAY for you. Nothing is lost.` });

  if (!Number.isSafeInteger(receivedKobo) || receivedKobo <= 0) {
    return { applyKobo: 0, walletKobo: 0, heldKobo: Math.max(0, Math.round(Number(receivedKobo) || 0)),
      code: 'BAD_AMOUNT', note: 'We are checking this payment.' };
  }
  /* NAIRA ONLY. A different currency is never converted in code. */
  if (String(currency || '').toUpperCase() !== 'NGN') {
    return { applyKobo: 0, walletKobo: 0, heldKobo: receivedKobo, code: 'WRONG_CURRENCY',
      note: 'This payment arrived in a currency EBUTECH does not take. Staff will contact you.' };
  }

  if (purpose === 'wallet') {
    const out = S.amountOutcome(expectedKobo, receivedKobo);
    if (out === 'exact') return { applyKobo: 0, walletKobo: receivedKobo, heldKobo: 0, code: null, note: `${r} is in your EBUPAY.` };
    const why = out === 'over'
      ? `You sent ${r}, more than the ${naira(expectedKobo)} you chose.`
      : `You sent ${r}, less than the ${naira(expectedKobo)} you chose.`;
    /* A top-up's whole point is EBUPAY, so the policy decides only whether a
       person looks first. */
    return mayCredit
      ? { applyKobo: 0, walletKobo: receivedKobo, heldKobo: 0, code: null, note: `${why} All ${r} is in your EBUPAY.` }
      : { applyKobo: 0, walletKobo: 0, heldKobo: receivedKobo, code: out === 'over' ? 'OVERPAID' : 'UNDERPAID',
        note: `${why} EBUTECH staff will check it and add it to EBUPAY or return it within one working day. Nothing is lost.` };
  }

  if (!bill || !bill.exists) {
    return unapplied(receivedKobo, 'TARGET_GONE', `We could not find this ${what}, so nothing was paid with your ${r}.`);
  }
  if (bill.paidByThis) {
    /* Our own earlier run paid it and stopped before recording that. Finish
       the record; the bill is not paid a second time. */
    const extra = receivedKobo - bill.dueKobo;
    if (extra <= 0) {
      return { applyKobo: 0, appliedKobo: bill.dueKobo, walletKobo: 0, heldKobo: 0, code: null,
        note: `Your transfer of ${r} is confirmed.` };
    }
    const rest = unapplied(extra, 'OVERPAID', `You sent ${naira(extra)} more than this ${what} cost.`);
    return { ...rest, applyKobo: 0, appliedKobo: bill.dueKobo, note: `Your ${what} is paid. ${rest.note}` };
  }
  if (bill.paid) {
    return unapplied(receivedKobo, 'PAID_ELSEWHERE', `This ${what} had already been paid another way, so nothing was paid with your ${r}.`);
  }
  if (!bill.payable) {
    return unapplied(receivedKobo, 'TARGET_NOT_PAYABLE', `This ${what} can no longer be paid, so nothing was paid with your ${r}.`);
  }
  if (receivedKobo < bill.dueKobo) {
    /* SHORT: a bill is never settled with part of its price. */
    return unapplied(receivedKobo, 'UNDERPAID',
      `You sent ${r}, ${naira(bill.dueKobo - receivedKobo)} less than this ${what} costs (${naira(bill.dueKobo)}), so it is not paid yet.`);
  }
  const extra = receivedKobo - bill.dueKobo;
  if (extra === 0) return { applyKobo: bill.dueKobo, walletKobo: 0, heldKobo: 0, code: null, note: `Your transfer of ${r} is confirmed.` };
  const rest = unapplied(extra, 'OVERPAID', `You sent ${naira(extra)} more than this ${what} cost.`);
  return { ...rest, applyKobo: bill.dueKobo, note: `Your ${what} is paid. ${rest.note}` };
}

/* ══ Reading the bill as it is now ════════════════════════════════════════ */

async function readBill(a) {
  if (a.purpose === 'order') {
    const o = await ShopOrder.findOne({ number: a.target, client: a.client }).lean();
    if (!o) return { exists: false };
    const paid = !!(o.payment && o.payment.status === 'paid');
    return {
      exists: true,
      doc: o,
      dueKobo: Math.round(Number(o.totalNaira) * 100),
      paid,
      paidByThis: paid && o.payment.gatewayReference === a.reference,
      /* The shop's own rule (shopController.markOrderPaid): an order that
         lapsed or was cancelled is still honoured when it is paid. Anything
         past that (already shipped, refunded) is not payable. */
      payable: ['pending_payment', 'cancelled'].includes(o.status),
    };
  }
  if (a.purpose === 'job') {
    const j = await ContactInquiry.findOne({ trackingCode: a.target });
    if (!j) return { exists: false };
    const p = j.payment || {};
    const paid = p.status === 'paid';
    const cancelled = j.stage === 'cancelled' || j.status === 'cancelled';
    return {
      exists: true,
      doc: j,
      dueKobo: walletEngine.nairaToKobo(p.amount || 0),
      paid,
      paidByThis: paid && p.gatewayReference === a.reference,
      /* A cancelled booking is not paid by a transfer that arrives later:
         nobody did the work. The money is held instead. */
      payable: !cancelled && Number(p.amount) > 0,
    };
  }
  return null;
}

/** Pay the bill. Returns 'paid' (by us), 'ours' (we had already) or 'elsewhere'. */
async function payBill(a, bill, req) {
  if (a.purpose === 'order') {
    const out = await require('../../controllers/shopController').markOrderPaid(bill.doc,
      { channel: 'bank_transfer', gatewayReference: a.reference, amountKobo: bill.dueKobo });
    if (!out.ok) throw Object.assign(new Error(`order ${a.target} would not settle (${out.reason})`), { code: 'BILL_REFUSED' });
    if (!out.already) return 'paid';
  } else {
    const job = await require('../../controllers/paymentController').settleJobAsPaid(bill.doc,
      { channel: 'bank_transfer', gatewayReference: a.reference, req });
    if (job && job.settledNow) return 'paid';
  }
  /* Somebody else's claim won. Whose? Read it, do not assume. */
  const now = await readBill(a);
  return now && now.paidByThis ? 'ours' : 'elsewhere';
}

/* ══ Moving the money ═════════════════════════════════════════════════════ */

/**
 * Credit EBUPAY and move the attempt, together. Inside a transaction where
 * there is one; otherwise the credit's own idempotency carries a retry.
 */
async function creditAndMove(a, { walletKobo, suffix, note, moveTo, set, by, token }) {
  const w = await walletEngine.getOrCreateWallet(a.client);
  const reference = `PSK:${a.reference}${suffix ? `:${suffix}` : ''}`;
  const args = {
    walletId: w._id,
    clientId: a.client,
    amountKobo: walletKobo,
    reference,
    kind: 'topup',
    channel: 'bank_transfer',
    source: 'paystack_transfer',
    paymentAttempt: a._id,
    gatewayReference: a.reference,
    note,
  };
  for (let tries = 0; tries < 2; tries += 1) {
    /* A row already written under this reference (our own earlier run that
       stopped short) is checked to be the same movement, then not repeated. */
    const prior = await WalletEntry.findOne({ reference });
    if (prior) {
      if (!(String(prior.wallet) === String(w._id) && Number(prior.amountKobo) === walletKobo && prior.kind === 'topup')) {
        throw Object.assign(new Error(`Ledger conflict on ${reference}`), { code: 'LEDGER_CONFLICT' });
      }
    }
    try {
      return await withTxn(async (session) => {
        if (!prior || prior.status !== 'posted') {
          if (session) await walletEngine.credit({ ...args, session });
          else await walletEngine.credit(args);
        }
        /* Only while our lock is still ours: if it lapsed and somebody else
           took over, this aborts the transaction and the credit with it. */
        const moved = await moveFromCurrent(a._id, moveTo, {
          set, by, note: note.slice(0, 200), session, extra: { lockToken: token },
        });
        if (!moved) throw Object.assign(new Error('attempt moved under us'), { code: 'LOST_ATTEMPT' });
        return moved;
      });
    } catch (e) {
      if (isDuplicate(e) && tries === 0) continue; // somebody wrote it a moment ago; check it and go again
      throw e;
    }
  }
  throw new Error('unreachable');
}

/* ══ The one entry point ══════════════════════════════════════════════════ */

/**
 * Apply a VERIFIED Paystack success to the attempt it belongs to.
 *
 * @param {ObjectId|string} attemptId
 * @param {object} tx  Paystack's transaction: { id, status, amount, currency, reference, fees }
 * @returns the attempt as it stands afterwards
 */
async function applyVerified(attemptId, tx, { by = 'system', req = null } = {}) {
  const current = await PaymentAttempt.findById(attemptId);
  if (!current) throw new Error('No such attempt');
  if (!tx || String(tx.status).toLowerCase() !== 'success') throw new Error('applyVerified needs a successful transaction');
  if (String(tx.reference || '').toUpperCase() !== current.reference) {
    throw Object.assign(new Error(`Reference ${tx.reference} is not ${current.reference}`), { code: 'REFERENCE_MISMATCH' });
  }
  const txId = tx.id != null ? String(tx.id) : null;
  const receivedKobo = Math.round(Number(tx.amount));
  const currency = String(tx.currency || '').toUpperCase() || null;
  if (!Number.isSafeInteger(receivedKobo) || receivedKobo <= 0) {
    /* A "success" with no usable amount is not something to apply or to
       guess at. Loud, and retried (the caller's event fails). */
    alert(`bad-amount-${current.reference}`, 'Paystack reported a success with no usable amount', [`Reference: ${current.reference}`]).catch(() => {});
    throw Object.assign(new Error(`Verified success for ${current.reference} has no usable amount`), { code: 'BAD_AMOUNT' });
  }

  /* MONEY ON AN ATTEMPT THAT CAN NO LONGER TAKE IT: a success after
     Paystack itself said this charge failed. Rare, and never dropped: it is
     recorded on its own for a person. */
  if (current.status === 'rejected') {
    const { attempt, created } = await recordForReview({
      channel: 'bank_transfer', source: 'transfer', client: current.client, purpose: current.purpose,
      target: current.target, expectedKobo: current.expectedKobo, data: tx,
      code: 'SUCCESS_AFTER_REJECTED',
      reason: `Paystack reported success on ${current.reference} after it had reported the charge failed.`,
      note: 'We received a payment we did not expect. EBUTECH staff will contact you within one working day. Nothing is lost.',
    });
    if (created) alert(attempt.reference, 'Payment needs review', attemptLines(attempt)).catch(() => {});
    return current;
  }
  if (!S.SETTLEABLE.includes(current.status)) return current; // done already

  /* 1. THE CLAIM. */
  const now = new Date();
  const token = crypto.randomBytes(12).toString('hex');
  let a;
  try {
    a = await PaymentAttempt.findOneAndUpdate(
      {
        _id: current._id,
        status: { $in: S.SETTLEABLE },
        $or: [{ lockUntil: null }, { lockUntil: { $lt: now } }],
        providerTransactionId: { $in: [null, txId] },
      },
      {
        $set: {
          lockUntil: new Date(now.getTime() + LOCK_MS),
          lockToken: token,
          receivedKobo,
          receivedCurrency: currency,
          providerTransactionId: txId || undefined,
          providerStatus: 'success',
          feesKobo: Number.isFinite(Number(tx.fees)) ? Math.round(Number(tx.fees)) : null,
          'reconcile.lastCheckedAt': now,
        },
      },
      { new: true },
    );
  } catch (e) {
    if (!isDuplicate(e)) throw e;
    /* Paystack's transaction id is already on ANOTHER attempt. One payment,
       two records: stop and shout rather than apply it twice. */
    logger.error(`PAYMENTS: transaction ${txId} for ${current.reference} is already recorded on another attempt; not applied`);
    alert(`dup-tx-${txId}`, 'One Paystack payment on two records', [`Reference: ${current.reference}`, `Paystack id: ${txId}`]).catch(() => {});
    return current;
  }
  if (!a) return PaymentAttempt.findById(current._id); // somebody else holds it, or it is done

  try {
    /* 2. WHERE IT GOES. */
    let client = null;
    if (a.client) client = await Client.findById(a.client).select('email emailVerifiedAt').lean().catch(() => null);
    const mayCredit = !!a.client && mayAutoCreditWallet(client);
    let bill = a.purpose === 'wallet' ? null : await readBill(a);
    let plan = decide({ purpose: a.purpose, expectedKobo: a.expectedKobo, receivedKobo, currency, bill, mayCredit });

    /* 3. PAY THE BILL, through its own claim. */
    let appliedKobo = plan.appliedKobo || 0;
    if (plan.applyKobo > 0) {
      const outcome = await payBill(a, bill, req);
      if (outcome === 'elsewhere') {
        // Lost the race to another rail: the whole transfer is unapplied.
        bill = await readBill(a);
        plan = decide({ purpose: a.purpose, expectedKobo: a.expectedKobo, receivedKobo, currency,
          bill: { ...bill, paidByThis: false, paid: true }, mayCredit });
      } else {
        appliedKobo = plan.applyKobo;
      }
    }

    /* 4. RECORD IT, with any EBUPAY credit in the same breath. */
    const settlement = {
      'settlement.appliedKobo': appliedKobo,
      'settlement.walletKobo': plan.walletKobo,
      'settlement.heldKobo': plan.heldKobo,
      'settlement.appliedAt': appliedKobo > 0 ? new Date() : undefined,
      'settlement.state': plan.heldKobo > 0 ? 'held' : (plan.walletKobo > 0 && appliedKobo === 0 ? 'credited' : 'applied'),
      note: plan.note,
      lockUntil: null,
      lockToken: null,
      'reconcile.nextCheckAt': null,
    };
    if (!settlement['settlement.appliedAt']) delete settlement['settlement.appliedAt'];
    const mine = { lockToken: token };
    let done;
    if (plan.heldKobo > 0) {
      /* Nothing goes to EBUPAY when money is held: `unapplied` puts a sum in
         one place or the other, never both. */
      const set = {
        ...settlement,
        'review.code': plan.code,
        'review.reason': `${plan.code}: asked ${naira(a.expectedKobo)}, received ${naira(receivedKobo)}${bill && bill.exists ? `, bill ${naira(bill.dueKobo)}` : ''}`,
        'review.openedAt': new Date(),
      };
      done = await moveFromCurrent(a._id, 'review_required', { set, by, note: plan.code, extra: mine });
    } else if (plan.walletKobo > 0) {
      done = await creditAndMove(a, {
        walletKobo: plan.walletKobo,
        suffix: appliedKobo > 0 ? 'excess' : '',
        note: plan.note,
        moveTo: 'paid',
        set: settlement,
        by,
        token,
      });
    } else {
      done = await moveFromCurrent(a._id, 'paid', { set: settlement, by, note: 'applied', extra: mine });
    }
    if (!done) {
      // Should not happen while we hold the lock; never pretend it did.
      throw Object.assign(new Error('attempt moved while locked'), { code: 'LOST_ATTEMPT' });
    }
    logger.info(`PAYMENTS: ${a.reference} ${done.status} (${a.purpose}${a.target && a.purpose !== 'wallet' ? ` ${a.target}` : ''}): `
      + `received ${naira(receivedKobo)}, applied ${naira(appliedKobo)}, EBUPAY ${naira(plan.walletKobo)}, held ${naira(plan.heldKobo)}`);

    /* 5. TELL PEOPLE. After the money is recorded, and never able to undo it. */
    if (done.status === 'review_required') {
      alert(done.reference, 'Payment needs review', attemptLines(done)).catch(() => {});
      PaymentAttempt.updateOne({ _id: done._id }, { $set: { 'review.alertedAt': new Date() } }).catch(() => {});
    }
    /* Rule 5: no amount and no name on a locked screen. A booking or an
       order that settled sends its own notice; a top-up, and anything that
       did not simply pay the bill, is this page's to tell. */
    if (a.client && (a.purpose === 'wallet' || done.status !== 'paid' || plan.walletKobo > 0)) {
      require('../push').notifyClient(a.client, {
        title: 'EBUTECH',
        body: done.status === 'paid' && plan.heldKobo === 0
          ? 'Your transfer to EBUTECH is confirmed.'
          : 'Your transfer to EBUTECH has arrived. Open the app to see where it went.',
        data: { type: 'transfer', ref: done.reference },
      }).catch(() => {});
    }
    return done;
  } catch (e) {
    /* Let go, and let the next caller (the page, the webhook's retry, the
       sweep) finish it. Every step above is safe to repeat. */
    logger.error(`PAYMENTS: ${a.reference} verified ${naira(receivedKobo)} and did not finish settling: ${e.code || ''} ${e.message}`);
    await PaymentAttempt.updateOne({ _id: a._id, lockToken: token }, {
      $set: {
        lockUntil: null,
        lockToken: null,
        'reconcile.nextCheckAt': new Date(Date.now() + 30 * 1000),
        'reconcile.lastError': String(e.message || e).slice(0, 300),
      },
      $inc: { 'reconcile.attempts': 1 },
    }).catch(() => {});
    if (e.code === 'LEDGER_CONFLICT' || e.code === 'BILL_REFUSED') {
      alert(`stuck-${a.reference}`, 'A verified payment could not be settled', [...attemptLines(a), `Error: ${e.code}`]).catch(() => {});
    }
    throw e;
  }
}

module.exports = { applyVerified, decide, readBill, LOCK_MS };
