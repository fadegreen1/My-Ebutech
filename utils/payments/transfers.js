// utils/payments/transfers.js — Pay with Transfer: asking Paystack for an
// account number, and finding out what became of it.
//
// STARTING ONE (initiate). The amount is read from the bill on the server
// (a top-up is the one case where the client chooses it). The attempt is
// WRITTEN FIRST, as `initiating`, under a reference we made and a unique
// `openKey` per bill, and only then is Paystack asked. So:
//
//   two taps at once      the second loses on openKey and is shown the first
//   Paystack times out    the attempt stays `initiating`. We do NOT ask again
//                         with a new reference: we ask Paystack about the SAME
//                         one (GET /charge/:reference) from ten seconds on,
//                         which is Paystack's documented recovery. A second
//                         account for the same bill is a second place for the
//                         same money to go.
//   Paystack says no      `rejected`, with a code; the client is offered the
//                         card instead (TRANSFER_UNAVAILABLE)
//   rate limited          the same, with a sentence that says try again soon
//
// FINDING OUT (refresh). The page polls; the server asks Paystack at most once
// every few seconds per attempt, whoever is asking (a conditional claim on
// `reconcile.lastCheckedAt`). A `success` is VERIFIED and handed to
// utils/payments/settle.js. A countdown reaching zero is not proof of
// anything: an expired attempt keeps being checked for a day, and money that
// arrives late still lands (or is held for a person).

'use strict';

const PaymentAttempt = require('../../models/PaymentAttempt');
const ContactInquiry = require('../../models/ContactInquiry');
const ShopOrder = require('../../models/ShopOrder');
const paystack = require('../paystack');
const walletEngine = require('../wallet');
const logger = require('../logger');
const S = require('./states');
const { newReference, move, moveFromCurrent, naira } = require('./attempts');
const { applyVerified } = require('./settle');
const { alert, attemptLines } = require('./alerts');

/** How long we ask an account to live. Paystack accepts 15 minutes to 8
 *  hours (and sets 8 hours when none is given); its help centre still says
 *  30 minutes. We ask for 30 and show ONLY the expiry Paystack answers with. */
const TTL_MIN = Math.min(Math.max(Number(process.env.TRANSFER_TTL_MIN) || 30, 15), 60);
/** Reuse an open account only if it has at least this long left. */
const REUSE_MIN_LEFT_MS = 3 * 60 * 1000;
/** Paystack: wait at least ten seconds before checking a charge that timed out. */
const CHECK_CHARGE_AFTER_MS = 10 * 1000;
/** How often anybody may make the server ask Paystack about one live attempt. */
const CHECK_EVERY_MS = 6 * 1000;
/** And about an expired one. */
const CHECK_EXPIRED_EVERY_MS = 60 * 1000;
/** How long after expiry a late success is still looked for. */
const LATE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** An attempt still `initiating` this long after it began is given up on. */
const INITIATING_GIVE_UP_MS = 30 * 60 * 1000;

/* ══ What is being paid ═══════════════════════════════════════════════════ */

function bookingQuery(client) {
  return require('../../controllers/walletController').bookingQuery(client);
}

/**
 * What the transfer is for, how much, and whether it can be paid now. The
 * amount is the bill's, read here; a request body's figure is only ever the
 * size of a top-up.
 */
async function resolvePurpose(client, body = {}) {
  const purpose = String(body.purpose || '');
  if (purpose === 'wallet') {
    const w = await walletEngine.getOrCreateWallet(client._id);
    if (w.status === 'frozen') return { error: [403, 'Your EBUPAY wallet is paused. Contact EBUTECH to have it opened again.'] };
    const kobo = Math.round(Number(body.amount) * 100);
    try { walletEngine.assertAmount(kobo, 'amount'); } catch (e) { return { error: [400, 'Enter an amount to add.'] }; }
    if (kobo < walletEngine.MIN_TOPUP_KOBO) {
      return { error: [400, `The smallest top-up is ${naira(walletEngine.MIN_TOPUP_KOBO)}.`] };
    }
    return { purpose, target: String(w._id), kobo };
  }
  if (purpose === 'order') {
    const number = String(body.order || '').trim().toUpperCase();
    const o = /^EBS-[A-Z0-9]{6}$/.test(number)
      ? await ShopOrder.findOne({ number, client: client._id }).lean() : null;
    if (!o) return { error: [404, 'We could not find that order.'] };
    if (o.payment && o.payment.status === 'paid') return { error: [409, 'This order is already paid.', 'ALREADY_PAID'] };
    if (o.status !== 'pending_payment') return { error: [409, 'This order cannot be paid now.'] };
    const kobo = Math.round(Number(o.totalNaira) * 100);
    try { walletEngine.assertAmount(kobo, 'order'); } catch (e) { return { error: [409, 'This order cannot be paid now.'] }; }
    return { purpose, target: o.number, kobo };
  }
  if (purpose === 'job') {
    const code = String(body.code || '').trim().toUpperCase();
    const job = /^EBU-[A-Z0-9]{6}$/.test(code)
      ? await ContactInquiry.findOne({ trackingCode: code, ...bookingQuery(client) }).lean() : null;
    if (!job) return { error: [404, 'We could not find that booking.'] };
    if (job.payment && job.payment.status === 'paid') return { error: [409, 'This booking is already paid.', 'ALREADY_PAID'] };
    if (job.stage === 'cancelled' || job.status === 'cancelled') return { error: [409, 'This booking was cancelled, so there is nothing to pay.'] };
    if (!job.payment || !job.payment.amount) {
      return { error: [409, 'This booking has no bill yet. Your professional submits it when the work is done.'] };
    }
    const kobo = walletEngine.nairaToKobo(job.payment.amount);
    try { walletEngine.assertAmount(kobo, 'booking'); } catch (e) { return { error: [409, 'This booking cannot be paid now.'] }; }
    return { purpose, target: code, kobo };
  }
  return { error: [400, 'Say what the transfer is for.'] };
}

/* ══ Reading Paystack's answer ════════════════════════════════════════════ */

/**
 * The account in a /charge or /charge/:reference answer, CHECKED. Anything
 * we cannot show a person with confidence is refused: a number that is not
 * ten digits, no bank, an expiry in the past. Returns null when the answer
 * carries no account at all (still being made), or { bad: reason }.
 */
function accountFrom(data, reference) {
  if (!data || typeof data !== 'object') return null;
  const acct = data.account_number ? data : (data.bank_transfer && data.bank_transfer.account_number ? data.bank_transfer : null);
  if (!acct) return null;
  if (data.reference && String(data.reference).toUpperCase() !== reference) return { bad: 'REFERENCE_MISMATCH' };
  const number = String(acct.account_number || '').trim();
  if (!/^\d{10}$/.test(number)) return { bad: 'MALFORMED_ACCOUNT' };
  const bank = acct.bank && (acct.bank.name || acct.bank.slug);
  if (!bank) return { bad: 'NO_BANK' };
  const exp = acct.account_expires_at ? new Date(acct.account_expires_at) : null;
  if (exp && Number.isNaN(exp.getTime())) return { bad: 'BAD_EXPIRY' };
  if (exp && exp.getTime() <= Date.now()) return { bad: 'ALREADY_EXPIRED' };
  return {
    bank: String(acct.bank.name || acct.bank.slug).slice(0, 80),
    bankSlug: String(acct.bank.slug || '').slice(0, 80),
    accountName: String(acct.account_name || '').slice(0, 120),
    accountNumber: number,
    expiresAt: exp,
  };
}

/** Put a checked account on an `initiating` attempt: it becomes payable. */
async function giveAccount(a, acct, providerStatus, by) {
  const fallbackExpiry = new Date(new Date(a.createdAt || Date.now()).getTime() + TTL_MIN * 60 * 1000);
  const moved = await move(a._id, 'initiating', 'pending', {
    set: {
      account: { bank: acct.bank, bankSlug: acct.bankSlug, accountName: acct.accountName, accountNumber: acct.accountNumber },
      expiresAt: acct.expiresAt || fallbackExpiry,
      providerStatus: String(providerStatus || 'pending_bank_transfer').slice(0, 40),
      'reconcile.nextCheckAt': new Date(Date.now() + 60 * 1000),
    },
    by,
    note: 'account issued',
  });
  return moved || PaymentAttempt.findById(a._id);
}

async function rejectAttempt(a, code, message, by) {
  const moved = await moveFromCurrent(a._id, 'rejected', {
    set: { 'error.code': code, 'error.message': String(message || '').slice(0, 300), 'reconcile.nextCheckAt': null },
    by,
    note: code,
  });
  return moved || PaymentAttempt.findById(a._id);
}

/* ══ Starting one ═════════════════════════════════════════════════════════ */

/**
 * Start (or resume) a transfer for this client. Returns
 * { http, attempt } on success or { http, error: { code, message } }.
 */
async function initiate(client, body, { by = 'client' } = {}) {
  const email = String(client.email || '').trim().toLowerCase();
  if (!email) return { http: 400, error: { code: 'EMAIL_REQUIRED', message: 'Add an email to your account first. Your receipt is sent to it.' } };

  const p = await resolvePurpose(client, body);
  if (p.error) return { http: p.error[0], error: { code: p.error[2] || 'NOT_PAYABLE', message: p.error[1] } };

  const openKey = `${client._id}:${p.purpose}:${p.target}`;

  /* THE SAME ACCOUNT AGAIN for somebody who left the page and came back, not
     a new one: a second account for the same bill is a second place for the
     same money to go. */
  const open = await PaymentAttempt.findOne({ openKey });
  if (open) {
    const left = open.expiresAt ? new Date(open.expiresAt).getTime() - Date.now() : Infinity;
    if (open.status === 'initiating') return { http: 202, attempt: open };
    if (open.status === 'processing') return { http: 200, attempt: open };
    if (open.expectedKobo === p.kobo && left > REUSE_MIN_LEFT_MS) return { http: 200, attempt: open };
    /* A different amount (a top-up changed, a bill revised) or an account
       about to lapse: the new one replaces it as THE open attempt. The old
       one is not cancelled (Paystack has no such call), so it is still
       watched until it expires, and anything paid into it still lands. */
    await PaymentAttempt.updateOne({ _id: open._id, openKey }, {
      $unset: { openKey: '' },
      $push: { history: { from: open.status, to: open.status, at: new Date(), by, note: 'replaced by a new account' } },
    });
  }

  const reference = newReference('EBUT');
  let a;
  try {
    a = await PaymentAttempt.create({
      reference,
      channel: 'bank_transfer',
      source: 'transfer',
      client: client._id,
      purpose: p.purpose,
      target: p.target,
      expectedKobo: p.kobo,
      status: 'initiating',
      openKey,
      reconcile: { nextCheckAt: new Date(Date.now() + CHECK_CHARGE_AFTER_MS + 2000) },
      history: [{ from: '', to: 'initiating', at: new Date(), by, note: '' }],
    });
  } catch (e) {
    if (e && e.code === 11000) {
      // Two taps at once: the other one is the attempt.
      const other = await PaymentAttempt.findOne({ openKey });
      if (other) return { http: other.status === 'initiating' ? 202 : 200, attempt: other };
    }
    throw e;
  }

  let charge;
  try {
    charge = await paystack.chargeBankTransfer({
      email,
      amountKobo: p.kobo,
      reference,
      expiresAt: new Date(Date.now() + TTL_MIN * 60 * 1000),
      metadata: { ebutech: 'transfer', purpose: p.purpose, target: p.target, clientId: String(client._id), attempt: String(a._id) },
    });
  } catch (e) {
    if (e.uncertain) {
      /* NO ANSWER IS NOT A NO. Paystack may have made the account. Keep the
         attempt and ask about this same reference in ten seconds. */
      logger.warn(`PAYMENTS: ${reference} charge did not answer (${e.message}); will check the same reference`);
      await PaymentAttempt.updateOne({ _id: a._id }, {
        $set: { 'reconcile.nextCheckAt': new Date(Date.now() + CHECK_CHARGE_AFTER_MS + 2000), 'reconcile.lastError': String(e.message).slice(0, 300) },
      });
      return { http: 202, attempt: await PaymentAttempt.findById(a._id) };
    }
    const code = e.rateLimited ? 'PROVIDER_BUSY' : 'PROVIDER_REFUSED';
    logger.error(`PAYMENTS: Paystack would not issue an account for ${reference} (${p.purpose}): ${e.status} ${e.paystackMessage || e.message}`);
    await rejectAttempt(a, code, e.paystackMessage || e.message, 'system');
    return {
      http: 503,
      error: {
        code: 'TRANSFER_UNAVAILABLE',
        message: e.rateLimited
          ? 'Paystack is busy. Try paying by transfer again in a minute, or pay by card now.'
          : 'Paying by transfer is not available right now. You can pay by card instead.',
      },
    };
  }

  const acct = accountFrom(charge, reference);
  if (!acct) {
    /* Paystack answered without an account. If it is still making one
       (`pending`), the check after ten seconds picks it up; anything else is
       a refusal. */
    const st = String((charge && charge.status) || '');
    if (st === 'pending' || st === 'pending_bank_transfer') {
      return { http: 202, attempt: await PaymentAttempt.findById(a._id) };
    }
    logger.error(`PAYMENTS: ${reference} charge answered '${st}' with no account`);
    await rejectAttempt(a, 'NO_ACCOUNT', `Paystack answered ${st} with no account`, 'system');
    return { http: 503, error: { code: 'TRANSFER_UNAVAILABLE', message: 'Paying by transfer is not available right now. You can pay by card instead.' } };
  }
  if (acct.bad) {
    /* An answer we cannot trust is never shown to anybody, so nothing can be
       paid into it. Loud, because it means Paystack's contract changed. */
    await rejectAttempt(a, acct.bad, 'Paystack answer failed validation', 'system');
    alert(`bad-account-${acct.bad}`, 'Paystack returned an account we could not trust', [`Reference: ${reference}`, `Problem: ${acct.bad}`]).catch(() => {});
    return { http: 503, error: { code: 'TRANSFER_UNAVAILABLE', message: 'Paying by transfer is not available right now. You can pay by card instead.' } };
  }
  const issued = await giveAccount(a, acct, charge && charge.status, 'system');
  logger.info(`PAYMENTS: ${reference} account issued for ${p.purpose} (${naira(p.kobo)}), expires ${issued.expiresAt && issued.expiresAt.toISOString()}`);
  return { http: 201, attempt: issued };
}

/* ══ Finding out ══════════════════════════════════════════════════════════ */

/** Claim the right to ask Paystack now. Returns the attempt, or null if somebody asked a moment ago. */
async function claimCheck(a, everyMs) {
  const now = new Date();
  return PaymentAttempt.findOneAndUpdate(
    {
      _id: a._id,
      status: a.status,
      $or: [{ 'reconcile.lastCheckedAt': null }, { 'reconcile.lastCheckedAt': { $lt: new Date(now.getTime() - everyMs) } }],
    },
    { $set: { 'reconcile.lastCheckedAt': now }, $inc: { 'reconcile.attempts': 1 } },
    { new: true },
  );
}

const backoff = (n) => Math.min(10 * 1000 * (2 ** Math.min(n, 6)), 5 * 60 * 1000);

/** An `initiating` attempt: did Paystack make the account? */
async function refreshInitiating(a, by) {
  const age = Date.now() - new Date(a.createdAt).getTime();
  if (age < CHECK_CHARGE_AFTER_MS) return a;
  const claimed = await claimCheck(a, CHECK_CHARGE_AFTER_MS);
  if (!claimed) return a;
  try {
    const data = await paystack.checkCharge(a.reference);
    const acct = accountFrom(data, a.reference);
    if (acct && !acct.bad) return giveAccount(claimed, acct, data.status, by);
    if (acct && acct.bad) return rejectAttempt(claimed, acct.bad, 'Paystack answer failed validation', by);
    const st = String((data && data.status) || '');
    if (st === 'success') return verifyAndApply(claimed, by);
    if (st === 'failed') return rejectAttempt(claimed, 'PROVIDER_REFUSED', 'Paystack reported the charge failed', by);
  } catch (e) {
    if (!e.uncertain && (e.status === 404 || e.status === 400)) {
      /* Paystack has no such charge: it never made one, so nothing can be
         paid into it. The client can start again. */
      return rejectAttempt(claimed, 'NOT_CREATED', 'Paystack has no charge under this reference', by);
    }
    logger.warn(`PAYMENTS: check charge ${a.reference} failed: ${e.message}`);
    await PaymentAttempt.updateOne({ _id: a._id }, { $set: { 'reconcile.lastError': String(e.message).slice(0, 300) } });
  }
  if (age > INITIATING_GIVE_UP_MS) {
    /* Half an hour without an account anybody could see: nobody can have
       paid into it, because nobody was shown the number. Should Paystack
       ever report money on it, settle.js records that for a person. */
    return rejectAttempt(claimed, 'UNCONFIRMED', 'No account could be confirmed with Paystack', by);
  }
  await PaymentAttempt.updateOne({ _id: a._id, status: 'initiating' },
    { $set: { 'reconcile.nextCheckAt': new Date(Date.now() + backoff(claimed.reconcile.attempts || 1)) } });
  return PaymentAttempt.findById(a._id);
}

/**
 * Ask Paystack for the transaction and act on its word. `success` is applied
 * (settle.js); `failed` and `reversed` reject an attempt that has not been
 * applied; `processing` and `queued` say the money is being confirmed;
 * anything else changes nothing.
 */
async function verifyAndApply(a, by, { req } = {}) {
  let tx;
  try {
    tx = await paystack.verifyTransaction(a.reference);
  } catch (e) {
    if (!e.uncertain && (e.status === 404 || e.status === 400)) return PaymentAttempt.findById(a._id); // nothing yet
    throw e;
  }
  const word = String((tx && tx.status) || '').toLowerCase();
  if (word === 'success') {
    if (String(tx.reference || '').toUpperCase() !== a.reference) {
      logger.error(`PAYMENTS: verify for ${a.reference} answered for ${tx.reference}; ignored`);
      return PaymentAttempt.findById(a._id);
    }
    return applyVerified(a._id, tx, { by, req });
  }
  const to = S.stateForProviderStatus(word);
  if (to === 'rejected') {
    const moved = await moveFromCurrent(a._id, 'rejected', {
      set: { providerStatus: word, 'error.code': word === 'reversed' ? 'REVERSED' : 'FAILED', 'reconcile.nextCheckAt': null },
      by,
      note: `paystack: ${word}`,
      extra: { $or: [{ lockUntil: null }, { lockUntil: { $lt: new Date() } }] },
    });
    return moved || PaymentAttempt.findById(a._id);
  }
  if (to === 'processing' && a.status !== 'processing') {
    const moved = await moveFromCurrent(a._id, 'processing', { set: { providerStatus: word }, by, note: `paystack: ${word}` });
    return moved || PaymentAttempt.findById(a._id);
  }
  if (word && word !== a.providerStatus) {
    await PaymentAttempt.updateOne({ _id: a._id }, { $set: { providerStatus: word.slice(0, 40) } });
  }
  return PaymentAttempt.findById(a._id);
}

/**
 * Bring an attempt up to date. Safe to call as often as anyone likes: it asks
 * Paystack only when that is due, and only one caller at a time does.
 */
async function refresh(attempt, { by = 'client', req = null, force = false } = {}) {
  let a = attempt;
  if (!a) return a;
  if (!paystack.paystackEnabled()) return a;

  if (a.status === 'initiating') return refreshInitiating(a, by);

  const now = Date.now();
  const exp = a.expiresAt ? new Date(a.expiresAt).getTime() : null;

  /* A settle that stopped half-way (money verified, lock lapsed): finish it. */
  const stranded = S.SETTLEABLE.includes(a.status) && a.receivedKobo > 0
    && a.lockUntil && new Date(a.lockUntil).getTime() < now;

  if (a.status === 'pending' || a.status === 'processing' || stranded) {
    const claimed = await claimCheck(a, force ? 2000 : CHECK_EVERY_MS);
    if (claimed) {
      try {
        a = await verifyAndApply(claimed, by, { req });
      } catch (e) {
        // Rule 6: a check that fails is a check that did not happen.
        logger.warn(`PAYMENTS: verify ${a.reference} failed: ${e.message}`);
        a = await PaymentAttempt.findById(a._id);
      }
    }
  } else if (a.status === 'expired' && exp && now - exp < LATE_WINDOW_MS) {
    const claimed = await claimCheck(a, CHECK_EXPIRED_EVERY_MS);
    if (claimed) {
      try { a = await verifyAndApply(claimed, by, { req }); } catch (e) {
        logger.warn(`PAYMENTS: late verify ${a.reference} failed: ${e.message}`);
        a = await PaymentAttempt.findById(a._id);
      }
    }
  }

  /* THE ACCOUNT LAPSED with nothing verified. Only from `pending`: money
     Paystack is already confirming (`processing`) is not given up on. And
     only while nobody holds the settle lock. */
  if (a && a.status === 'pending' && exp && now > exp) {
    const moved = await move(a._id, 'pending', 'expired', {
      set: { 'reconcile.nextCheckAt': new Date(now + 5 * 60 * 1000) },
      by,
      note: 'account lapsed',
      extra: { $or: [{ lockUntil: null }, { lockUntil: { $lt: new Date() } }] },
    });
    a = moved || await PaymentAttempt.findById(a._id);
  }
  return a;
}

/* ══ The webhook's door ═══════════════════════════════════════════════════ */

/**
 * A signed charge.success whose reference is ours (EBUT-). The signature
 * proves Paystack sent it; we still VERIFY the transaction by its reference
 * and apply what verification says, not what the event body said.
 * Throws on anything transient, so the stored event is retried.
 */
async function onChargeSuccess(data, { req = null } = {}) {
  const ref = String((data && data.reference) || '').toUpperCase();
  const a = await PaymentAttempt.findOne({ reference: ref });
  const tx = await paystack.verifyTransaction(ref); // throws: the event is retried
  const word = String((tx && tx.status) || '').toLowerCase();
  if (word !== 'success') {
    logger.warn(`PAYMENTS: charge.success for ${ref} did not verify (Paystack says ${word}); not applied`);
    return `not_success_on_verify:${word}`;
  }
  if (String(tx.reference || '').toUpperCase() !== ref) throw new Error(`verify for ${ref} answered for ${tx.reference}`);
  if (data && data.amount != null && Math.round(Number(data.amount)) !== Math.round(Number(tx.amount))) {
    // The event and the verification disagree. Verification wins; say so.
    logger.error(`PAYMENTS: ${ref} event amount ${data.amount} differs from verified ${tx.amount}; using verified`);
  }
  if (!a) {
    /* An EBUT- reference with no attempt: never guessed into a bill. */
    const { recordForReview } = require('./attempts');
    const { attempt, created } = await recordForReview({
      channel: 'bank_transfer', source: 'unmatched_webhook', data: tx,
      code: 'UNMATCHED', reason: `Verified payment under our reference ${ref} with no attempt on record`,
    });
    if (created) alert(attempt.reference, 'Unmatched payment', attemptLines(attempt)).catch(() => {});
    return 'unmatched_recorded';
  }
  const done = await applyVerified(a._id, tx, { by: 'webhook', req });
  if (done && S.SETTLEABLE.includes(done.status) && done.receivedKobo > 0) {
    // Somebody else holds the settle lock; make sure this is looked at again.
    throw Object.assign(new Error(`${ref} is being settled by another worker`), { retry: true });
  }
  return `applied:${done && done.status}`;
}

/**
 * `bank.transfer.rejected`: Paystack refused a transfer into one of our
 * accounts (not the exact amount, or its fraud system flagged the payer) and
 * is refunding it to the sender itself. NO MONEY IS OURS and nothing moves:
 * the attempt keeps its state, because the customer can still send the right
 * amount to the same account before it expires. The page says what happened.
 * The payload's exact shape is not in Paystack's published schema, so the
 * reference is looked for where Paystack puts it on its other events.
 */
async function onTransferRejected(data) {
  const ref = [
    data && data.reference,
    data && data.transaction_reference,
    data && data.metadata && data.metadata.reference,
    data && data.transaction && data.transaction.reference,
  ].map((r) => String(r || '').toUpperCase()).find((r) => /^EBUT-[A-Z0-9]{12}$/.test(r));
  if (!ref) return 'ignored:no_reference_of_ours';
  const amount = Math.round(Number(data && data.amount));
  const res = await PaymentAttempt.updateOne(
    { reference: ref },
    {
      $set: {
        'providerNotice.code': 'TRANSFER_REJECTED',
        'providerNotice.at': new Date(),
        ...(Number.isSafeInteger(amount) && amount > 0 ? { 'providerNotice.amountKobo': amount } : {}),
      },
      $inc: { 'providerNotice.count': 1 },
      $push: { history: { from: '', to: '', at: new Date(), by: 'webhook', note: 'Paystack refused a transfer into this account (refunded by Paystack)' } },
    },
  );
  if (!res || !res.matchedCount) return 'ignored:no_attempt';
  logger.warn(`PAYMENTS: Paystack refused a transfer into ${ref}${Number.isSafeInteger(amount) ? ` (${naira(amount)})` : ''}; Paystack refunds it`);
  return 'noted';
}

module.exports = {
  resolvePurpose,
  initiate,
  refresh,
  verifyAndApply,
  onChargeSuccess,
  onTransferRejected,
  accountFrom,
  TTL_MIN,
  LATE_WINDOW_MS,
  CHECK_EVERY_MS,
};
