// utils/payments/manual.js — paying EBUTECH's company account by bank
// transfer while the main admin has Paystack switched off, and staff
// confirming that money by hand.
//
// WHY IT IS STRICT. With Paystack, Paystack tells us money arrived and from
// whom. Here a person reads EBUTECH's bank statement, so the record has to
// carry everything that person checks against, and the server refuses to
// call anything paid unless all of it agrees:
//
//   THE AMOUNT    exactly the bill, to the kobo. A short or long transfer is
//                 HELD for review (money recorded, nothing paid), never
//                 applied, and returned from the bank.
//   THE PAYER     the transfer must come from a bank account in the client's
//                 own name: the profile name when the payment was started
//                 (snapshotted, so editing the profile later changes
//                 nothing). A different name is held, never applied.
//   THE BANK REF  one bank transfer can confirm one payment, ever: it is kept
//                 as the attempt's unique `providerTransactionId`
//                 (`manual:<REF>`), so the same alert cannot pay two bills.
//   THE BILL      paid through its own conditional claim, so a card payment
//                 and a confirmed transfer landing together cannot both pay
//                 it: the loser is held as PAID_ELSEWHERE, never absorbed.
//
// THE CLIENT SEES pending (started) -> processing (they said "I have sent
// it") -> paid (staff confirmed). "I have sent it" proves nothing: it only
// puts the payment in front of staff. Only a staff confirmation that passed
// every check above is a payment.
//
// THE STATES are the ordinary ones (utils/payments/states.js). `expired` on a
// manual attempt means "not found in the bank yet" (staff looked, or the
// client never said they sent it): it can still be confirmed, and the client
// can say "I have sent it" again. `rejected` means there is nothing to pay
// any more (the bill was paid another way, or cancelled) before any money
// was recorded on it.
//
// MONEY IS INTEGER KOBO, NGN.

'use strict';

const crypto = require('crypto');
const PaymentAttempt = require('../../models/PaymentAttempt');
const ContactInquiry = require('../../models/ContactInquiry');
const ShopOrder = require('../../models/ShopOrder');
const Client = require('../../models/Client');
const walletEngine = require('../wallet');
const logger = require('../logger');
const S = require('./states');
const { newReference, move, naira } = require('./attempts');

const LOCK_MS = 2 * 60 * 1000;
/** A manual attempt that can still become paid. */
const OPEN_MANUAL = ['pending', 'processing', 'expired'];
/** How long a sent order keeps its units while staff check the bank. */
const SENT_ORDER_HOLD_MS = (Number(process.env.SHOP_MANUAL_HOLD_MIN) || 48 * 60) * 60 * 1000;

const WHAT = { job: 'booking', order: 'order', request: 'payment request', charge: 'extra charge' };

/* ══ Names, PURE ══════════════════════════════════════════════════════════
 *
 * A bank statement writes a name its own way: capitals, surname first, a
 * middle name added or dropped, an initial for a first name. So a name is a
 * set of words, and the sender's must contain at least two of the payer's
 * (all of them when the payer gave fewer), at least one in full, with a
 * single letter allowed to stand for a word it starts. "OKAFOR CHIEF",
 * "CHIEF OKAFOR E" and "OKAFOR C" all match "Okafor Chief"; "OKAFOR JOHN"
 * and "JOHN CHIEF" do not.
 */
function nameWords(n) {
  return String(n || '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toUpperCase().replace(/[^A-Z ]+/g, ' ')
    .split(/\s+/).filter(Boolean);
}

/** Two or more different words of two letters or more: a name a bank can be checked against. */
function usableName(n) {
  return new Set(nameWords(n).filter((w) => w.length >= 2)).size >= 2;
}

function nameCheck(expected, sender) {
  const want = [...new Set(nameWords(expected).filter((w) => w.length >= 2))];
  const words = nameWords(sender);
  const full = new Set(words.filter((w) => w.length >= 2));
  const initials = words.filter((w) => w.length === 1);
  const needed = Math.min(2, want.length);
  if (!want.length || !words.length) return { ok: false, full: 0, initials: 0, needed: needed || 2 };
  const fullHits = want.filter((w) => full.has(w));
  const left = want.filter((w) => !full.has(w));
  /* Each initial may stand for one word it starts, once. */
  const pool = initials.slice();
  let initialHits = 0;
  left.forEach((w) => {
    const i = pool.indexOf(w[0]);
    if (i !== -1) { pool.splice(i, 1); initialHits += 1; }
  });
  return {
    ok: fullHits.length >= 1 && fullHits.length + initialHits >= needed,
    full: fullHits.length,
    initials: initialHits,
    needed,
  };
}

/** A bank's reference, as one key: capitals, no spaces. */
function bankKey(ref) {
  return String(ref || '').toUpperCase().replace(/\s+/g, '').slice(0, 80);
}

/** The words the client is shown, and staff check against. */
function payerOf(a) {
  return (a && a.manual && a.manual.payerName) || '';
}

/* ══ Who should have paid ═════════════════════════════════════════════════ */

/**
 * The name a transfer for this bill must come from, when nobody started the
 * payment from a signed-in account (a guest booking paid from an email, a
 * mid-job request): the account holder's profile name where the booking's
 * email has an account with one, otherwise the name on the booking.
 */
async function payerNameFor({ job = null, order = null } = {}) {
  if (order) {
    const c = order.client ? await Client.findById(order.client).select('fullName').lean().catch(() => null) : null;
    return String((c && c.fullName) || (order.delivery && order.delivery.name) || '').trim();
  }
  if (job) {
    const email = String(job.email || '').trim().toLowerCase();
    const c = email ? await Client.findOne({ email }).select('fullName').lean().catch(() => null) : null;
    return String((c && c.fullName) || job.name || '').trim();
  }
  return '';
}

async function clientIdFor({ job = null, order = null } = {}) {
  if (order) return order.client || null;
  const email = String((job && job.email) || '').trim().toLowerCase();
  if (!email) return null;
  const c = await Client.findOne({ email }).select('_id').lean().catch(() => null);
  return c ? c._id : null;
}

/* ══ The bill, as it is now ═══════════════════════════════════════════════ */

const bookingOf = (ref) => String(ref || '').split('-').slice(0, 2).join('-');

/**
 * { exists, doc, job, item, dueKobo, paid, paidByThis, payable, label } for
 * the bill an attempt (or a purpose and target) is for.
 */
async function readBill({ purpose, target, reference = null }) {
  if (purpose === 'order') {
    const o = await ShopOrder.findOne({ number: target });
    if (!o) return { exists: false };
    const paid = !!(o.payment && o.payment.status === 'paid');
    return {
      exists: true, doc: o, dueKobo: walletEngine.nairaToKobo(o.totalNaira),
      paid, paidByThis: paid && !!reference && o.payment.gatewayReference === reference,
      payable: ['pending_payment', 'cancelled'].includes(o.status), label: `order ${o.number}`,
    };
  }
  if (purpose === 'job') {
    const j = await ContactInquiry.findOne({ trackingCode: target });
    if (!j) return { exists: false };
    const p = j.payment || {};
    const paid = p.status === 'paid';
    const cancelled = j.stage === 'cancelled' || j.status === 'cancelled';
    return {
      exists: true, doc: j, job: j, dueKobo: walletEngine.nairaToKobo(p.amount || 0),
      paid, paidByThis: paid && !!reference && p.gatewayReference === reference,
      payable: !cancelled && Number(p.amount) > 0, label: `booking ${j.trackingCode}`,
    };
  }
  if (purpose === 'request' || purpose === 'charge') {
    const field = purpose === 'request' ? 'paymentRequests' : 'issues';
    const j = await ContactInquiry.findOne({ [`${field}.charge.reference`]: target });
    const item = j && (j[field] || []).find((x) => x.charge && x.charge.reference === target);
    if (!item) return { exists: false };
    const paid = item.status === 'paid';
    return {
      exists: true, doc: j, job: j, item, dueKobo: walletEngine.nairaToKobo(item.amount || 0),
      paid, paidByThis: paid && !!reference && item.charge.gatewayReference === reference,
      payable: purpose === 'request' ? item.status === 'awaiting_payment' : item.status === 'approved',
      label: `${WHAT[purpose]} ${target} (booking ${j.trackingCode})`,
    };
  }
  return { exists: false };
}

/** Pay it, through the bill's own claim. 'paid' (by this), 'ours' (already, by this) or 'elsewhere'. */
async function payBill(a, bill, req) {
  const gatewayReference = a.reference;
  const channel = 'bank_transfer_manual';
  let now = false;
  if (a.purpose === 'order') {
    const out = await require('../../controllers/shopController').markOrderPaid(bill.doc,
      { channel, gatewayReference, amountKobo: bill.dueKobo });
    if (!out.ok) throw Object.assign(new Error(`order ${a.target} would not settle (${out.reason})`), { code: 'BILL_REFUSED' });
    now = !out.already;
  } else if (a.purpose === 'job') {
    const job = await require('../../controllers/paymentController').settleJobAsPaid(bill.doc, { channel, gatewayReference, req });
    now = !!(job && job.settledNow);
  } else if (a.purpose === 'request') {
    const job = await require('../../controllers/paymentRequestController').settleRequest(a.target, { channel, gatewayReference });
    now = !!(job && job.settledNow);
  } else if (a.purpose === 'charge') {
    const job = await require('../../controllers/jobIssueController').settleAdditionalCharge(a.target, { channel, gatewayReference });
    now = !!(job && job.settledNow);
  }
  if (now) return 'paid';
  const after = await readBill({ purpose: a.purpose, target: a.target, reference: a.reference });
  return after.paidByThis ? 'ours' : 'elsewhere';
}

/* ══ Telling people ═══════════════════════════════════════════════════════ */

/** Staff, by email. Best effort: a failed email never undoes anything. */
function tellStaff(title, lines) {
  try {
    const { sendPaymentSettingsNoticeEmail } = require('../email');
    const { LINKS } = require('../siteConfig');
    const origin = String(process.env.APP_BASE_URL || '').replace(/\/+$/, '');
    sendPaymentSettingsNoticeEmail({ title, lines, adminUrl: origin ? origin + LINKS.adminManualPayments : null })
      .catch((e) => logger.warn(`Manual payment notice email failed: ${e.message}`));
  } catch (e) {
    logger.warn(`Manual payment notice could not be sent: ${e.message}`);
  }
}

/** The client, by push. Rule 5: no amount, no name on a locked screen. */
function tellClient(a, body) {
  if (!a || !a.client) return;
  require('../push').notifyClient(a.client, {
    title: 'EBUTECH', body, data: { type: 'transfer', ref: a.reference },
  }).catch(() => {});
}

/* ══ Starting one (the client) ════════════════════════════════════════════ */

function err(http, code, message) { return { http, error: { code, message } }; }

/** { purpose, target, kobo } for a request the client owns and still owes, or { error }. */
async function resolveRequest(client, body = {}) {
  const ref = String(body.request || '').trim().toUpperCase();
  if (!/^EBU-[A-Z0-9]{6}-P[A-Z0-9]{4,14}$/.test(ref)) return { error: [404, 'We could not find that payment request.'] };
  const own = require('../bookingScope').bookingQuery(client);
  const j = await ContactInquiry.findOne({ 'paymentRequests.charge.reference': ref, ...own }).lean();
  const r = j && (j.paymentRequests || []).find((x) => x.charge && x.charge.reference === ref);
  if (!r) return { error: [404, 'We could not find that payment request.'] };
  if (r.status === 'paid') return { error: [409, 'This is already paid.', 'ALREADY_PAID'] };
  if (r.status !== 'awaiting_payment') return { error: [409, 'This request cannot be paid now.'] };
  if (j.stage === 'cancelled' || j.status === 'cancelled') return { error: [409, 'This booking was cancelled, so there is nothing to pay.'] };
  const kobo = walletEngine.nairaToKobo(r.amount || 0);
  try { walletEngine.assertAmount(kobo, 'request'); } catch (e) { return { error: [409, 'This request cannot be paid now.'] }; }
  return { purpose: 'request', target: ref, kobo };
}

/**
 * Start, or find again, the client's manual payment for a booking, an
 * order or a payment request. Only while Paystack is switched off. Returns { http, attempt } or
 * { http, error }.
 */
async function start(client, body = {}, { by = 'client' } = {}) {
  const { paymentMode } = require('../paymentMode');
  const pm = await paymentMode();
  if (pm.mode !== 'manual') return err(409, 'NOT_MANUAL', 'Paying by bank transfer to EBUTECH is not on right now. Pay from your booking or order.');
  const purpose = String(body.purpose || '');
  if (purpose === 'wallet') return err(409, 'PAYSTACK_OFF', 'Adding money to EBUPAY is paused for now. You can still pay bookings and orders by bank transfer to EBUTECH.');
  if (purpose !== 'job' && purpose !== 'order' && purpose !== 'request') return err(400, 'NOT_PAYABLE', 'Say what the payment is for.');

  /* A PAYMENT REQUEST (materials, workmanship, extra work, a balance) is
     paid to the company account the same way as the bill, quoting the
     request's own reference, and staff confirm it the same way: readBill and
     payBill above already know `request`. Before this, the client was shown
     the bank details with nothing to press, so nothing told EBUTECH a
     transfer had been made. */
  const p = purpose === 'request'
    ? await resolveRequest(client, body)
    : await require('./transfers').resolvePurpose(client, body);
  if (p.error) return err(p.error[0], p.error[2] || 'NOT_PAYABLE', p.error[1]);

  /* THE NAME THE MONEY MUST COME FROM, fixed now. */
  const payerName = String(client.fullName || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  if (!usableName(payerName)) {
    return err(409, 'NAME_REQUIRED', 'Add the name on your bank account first.');
  }

  const mine = { source: 'manual', purpose: p.purpose, target: p.target };
  /* The one already under way for this bill: the latest that can still be
     paid. Somebody else's (a second account matching the same booking) is
     not shown to this client. */
  const open = await PaymentAttempt.findOne({ ...mine, status: { $in: OPEN_MANUAL } }).sort({ createdAt: -1 });
  if (open) {
    if (String(open.client || '') !== String(client._id)) {
      return err(409, 'IN_PROGRESS', 'A payment for this is already with EBUTECH. Contact us if you have paid.');
    }
    /* The bill changed before anything was sent: ask for what it costs now. */
    if (open.status !== 'processing' && open.expectedKobo !== p.kobo) {
      const fixed = await PaymentAttempt.findOneAndUpdate(
        { _id: open._id, status: { $in: ['pending', 'expired'] } },
        {
          $set: { expectedKobo: p.kobo },
          $push: { history: { from: open.status, to: open.status, at: new Date(), by, note: `amount now ${naira(p.kobo)} (was ${naira(open.expectedKobo)})` } },
        },
        { new: true },
      );
      return { http: 200, attempt: fixed || open };
    }
    return { http: 200, attempt: open };
  }

  try {
    const a = await PaymentAttempt.create({
      reference: newReference('EBUM'),
      provider: 'manual',
      channel: 'bank_transfer',
      source: 'manual',
      client: client._id,
      purpose: p.purpose,
      target: p.target,
      expectedKobo: p.kobo,
      status: 'pending',
      openKey: `manual:${p.purpose}:${p.target}`,
      manual: { payerName, narration: p.target },
      history: [{ from: '', to: 'pending', at: new Date(), by, note: 'bank transfer to EBUTECH started' }],
    });
    return { http: 201, attempt: a };
  } catch (e) {
    if (e && e.code === 11000) {
      const other = await PaymentAttempt.findOne({ ...mine, status: { $in: OPEN_MANUAL } }).sort({ createdAt: -1 });
      if (other && String(other.client || '') === String(client._id)) return { http: 200, attempt: other };
      if (other) return err(409, 'IN_PROGRESS', 'A payment for this is already with EBUTECH. Contact us if you have paid.');
    }
    throw e;
  }
}

/**
 * Nothing to pay any more (the bill was paid another way, cancelled, or is
 * gone) on an attempt no money was recorded against: close it, so the
 * client's history does not say "pending" for ever. Never touches one the
 * client said they sent (staff decide that) or one with money on it.
 */
async function tidy(a) {
  if (!a || a.source !== 'manual' || !['pending', 'expired'].includes(a.status) || (a.receivedKobo || 0) > 0) return a;
  const bill = await readBill({ purpose: a.purpose, target: a.target, reference: a.reference });
  let code = null;
  if (!bill.exists) code = 'BILL_GONE';
  else if (bill.paid && !bill.paidByThis) code = 'BILL_PAID';
  else if (!bill.paid && !bill.payable) code = 'BILL_GONE';
  if (!code) return a;
  const moved = await move(a._id, a.status, 'rejected', {
    set: { 'error.code': code, 'error.message': code === 'BILL_PAID' ? 'Paid another way' : 'Nothing to pay any more' },
    by: 'system',
    note: code === 'BILL_PAID' ? 'the bill was paid another way' : 'the bill is no longer payable',
    extra: { receivedKobo: { $in: [0, null] }, $or: [{ lockUntil: null }, { lockUntil: { $lt: new Date() } }] },
  });
  return moved || PaymentAttempt.findById(a._id);
}

/**
 * "I have sent it". Moves pending (or not-found-yet) to processing and puts
 * the payment in front of staff. Proves nothing. Works in any mode: money a
 * client sent before Paystack came back on still has to be found.
 */
async function markSent(client, reference, { by = 'client' } = {}) {
  let a = await PaymentAttempt.findOne({ reference, client: client._id, source: 'manual' });
  if (!a) return err(404, 'NOT_FOUND', 'We could not find that payment.');
  if (a.status === 'processing') return { http: 200, attempt: a };
  a = await tidy(a);
  if (a.status === 'rejected') return err(409, 'NOTHING_TO_PAY', 'There is nothing to pay on this any more. If you sent money for it, contact EBUTECH with your bank receipt.');
  if (!['pending', 'expired'].includes(a.status)) return err(409, 'NOT_OPEN', 'This payment cannot be marked as sent now.');

  const { paymentMode, publicAccount, loadSettings } = require('../paymentMode');
  const pm = await paymentMode();
  /* WHERE THEY WERE TOLD TO SEND IT, kept with the payment: staff check
     that account, even if the company account changes later. */
  const acct = pm.account || publicAccount(await loadSettings());
  const moved = await move(a._id, a.status, 'processing', {
    set: {
      'manual.sentAt': new Date(),
      ...(acct ? { account: { bank: acct.bankName, bankSlug: '', accountName: acct.accountName, accountNumber: acct.accountNumber } } : {}),
    },
    by,
    note: 'client says the transfer was sent',
  });
  if (!moved) {
    const now = await PaymentAttempt.findById(a._id);
    if (now && now.status === 'processing') return { http: 200, attempt: now };
    return err(409, 'NOT_OPEN', 'This payment changed a moment ago. Reload it.');
  }

  /* AN ORDER KEEPS ITS UNITS while staff look for the money: a client who
     has paid must not lose the item to the lapse sweep. */
  if (a.purpose === 'order') {
    const until = new Date(Date.now() + SENT_ORDER_HOLD_MS);
    await ShopOrder.updateOne(
      { number: a.target, status: 'pending_payment', expiresAt: { $lt: until } },
      { $set: { expiresAt: until } },
    ).catch((e) => logger.warn(`Manual: could not extend the hold on ${a.target}: ${e.message}`));
  }

  logger.info(`PAYMENTS: ${moved.reference} marked sent by the client (${a.purpose} ${a.target}, ${naira(moved.expectedKobo)})`);
  tellStaff('A client says they sent a bank transfer', [
    `Payment: ${moved.reference}`,
    `For: ${WHAT[moved.purpose] || moved.purpose} ${moved.target}`,
    `Amount to look for: exactly ${naira(moved.expectedKobo)}`,
    `From an account named: ${payerOf(moved)}`,
    `Description: ${moved.manual && moved.manual.narration}`,
    'Confirm it only when the exact amount is in the company account from that name. Anything else: hold it for review.',
  ]);
  return { http: 200, attempt: moved };
}

/* ══ Staff ════════════════════════════════════════════════════════════════ */

const KIND_TO_PURPOSE = { booking: 'job', order: 'order', request: 'request', charge: 'charge' };

/**
 * The manual attempt staff act on for a bill. The one the client said they
 * sent first, then the latest open one; when the client never started one
 * (a guest booking, a mid-job request paid from an email), one is made now,
 * against the name that bill's payer was told to pay from.
 */
async function attemptForBill({ kind, target, by }) {
  const purpose = KIND_TO_PURPOSE[kind];
  if (!purpose) return err(422, 'BAD_KIND', 'Say what was paid: a booking, an order, a payment request or an extra charge.');
  const t = String(target || '').trim().toUpperCase();
  if (!t) return err(422, 'NO_TARGET', 'Enter the booking code, order number or reference the client wrote as the description.');
  const q = { source: 'manual', purpose, target: t };
  const sent = await PaymentAttempt.findOne({ ...q, status: 'processing' }).sort({ createdAt: 1 });
  if (sent) return { attempt: sent };
  const open = await PaymentAttempt.findOne({ ...q, status: { $in: ['pending', 'expired'] } }).sort({ createdAt: -1 });
  if (open) return { attempt: open };

  const bill = await readBill({ purpose, target: t });
  if (!bill.exists) return err(404, 'NO_BILL', `Nothing has the reference ${t}. Check the description on the transfer.`);
  const payerName = (await payerNameFor({ job: bill.job || null, order: purpose === 'order' ? bill.doc : null })).slice(0, 120);
  try {
    const a = await PaymentAttempt.create({
      reference: newReference('EBUM'),
      provider: 'manual',
      channel: 'bank_transfer',
      source: 'manual',
      client: await clientIdFor({ job: bill.job || null, order: purpose === 'order' ? bill.doc : null }),
      purpose,
      target: t,
      expectedKobo: bill.dueKobo,
      status: 'pending',
      openKey: `manual:${purpose}:${t}`,
      manual: { payerName, narration: t },
      history: [{ from: '', to: 'pending', at: new Date(), by, note: 'recorded by staff from the bank statement' }],
    });
    return { attempt: a };
  } catch (e) {
    if (e && e.code === 11000) {
      const other = await PaymentAttempt.findOne({ ...q, status: { $in: OPEN_MANUAL } }).sort({ createdAt: -1 });
      if (other) return { attempt: other };
    }
    throw e;
  }
}

/** What staff typed, checked. Returns { values } or { error }. */
function readInput(body = {}, { needNote = false } = {}) {
  const amountKobo = Math.round(Number(String(body.amount == null ? '' : body.amount).replace(/[^0-9.]/g, '')) * 100);
  const senderName = String(body.senderName || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  const bankReference = String(body.bankReference || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  const note = String(body.note || '').trim().slice(0, 300);
  if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) return err(422, 'NO_AMOUNT', 'Enter the amount that arrived, from the bank statement.');
  if (nameWords(senderName).length < 1 || senderName.length < 3) return err(422, 'NO_SENDER', 'Enter the sender\'s name exactly as the bank statement shows it.');
  if (bankKey(bankReference).length < 4) return err(422, 'NO_BANK_REF', 'Enter the bank\'s reference for the transfer (from the statement or the alert).');
  if (needNote && note.length < 4) return err(422, 'NO_NOTE', 'Say why. It is kept with the decision.');
  return { values: { amountKobo, senderName, bankReference, note } };
}

/**
 * Take the attempt for this one staff action, recording the bank transfer on
 * it. The bank reference goes on as the unique `providerTransactionId` in the
 * same write, so a reference already used anywhere refuses here.
 */
async function claim(a, { amountKobo, senderName, bankReference, by }) {
  const key = `manual:${bankKey(bankReference)}`;
  const token = crypto.randomBytes(12).toString('hex');
  const now = new Date();
  let claimed;
  try {
    claimed = await PaymentAttempt.findOneAndUpdate(
      {
        _id: a._id,
        source: 'manual',
        status: { $in: OPEN_MANUAL },
        $and: [
          { $or: [{ lockUntil: null }, { lockUntil: { $lt: now } }] },
          /* A retry after a crash carries the same reference; a different
             one on an attempt that already has money recorded is refused. */
          { $or: [{ providerTransactionId: null }, { providerTransactionId: { $exists: false } }, { providerTransactionId: key }] },
        ],
      },
      {
        $set: {
          lockUntil: new Date(now.getTime() + LOCK_MS),
          lockToken: token,
          providerTransactionId: key,
          providerReference: bankReference,
          providerStatus: 'seen_by_staff',
          receivedKobo: amountKobo,
          receivedCurrency: 'NGN',
          'manual.senderName': senderName,
          'manual.bankReference': bankReference,
          'manual.confirmedBy': by,
          'manual.confirmedAt': now,
        },
      },
      { new: true },
    );
  } catch (e) {
    if (e && e.code === 11000) {
      const prior = await PaymentAttempt.findOne({ providerTransactionId: key }).select('reference purpose target').lean();
      return err(409, 'BANK_REF_USED', `That bank reference was already used for ${prior ? `${WHAT[prior.purpose] || prior.purpose} ${prior.target} (${prior.reference})` : 'another payment'}. One transfer can only be recorded once.`);
    }
    throw e;
  }
  if (!claimed) {
    const cur = await PaymentAttempt.findById(a._id).lean();
    if (cur && cur.status === 'paid') return err(409, 'ALREADY_CONFIRMED', 'This payment is already confirmed.');
    if (cur && cur.providerTransactionId && cur.providerTransactionId !== key) {
      return err(409, 'OTHER_BANK_REF', 'A different bank transfer is already recorded on this payment. Open it in Payments review.');
    }
    return err(409, 'BUSY', 'Somebody else is acting on this payment, or it changed. Reload it.');
  }
  return { attempt: claimed, token };
}

async function release(a, token, e) {
  await PaymentAttempt.updateOne({ _id: a._id, lockToken: token }, {
    $set: { lockUntil: null, lockToken: null, 'reconcile.lastError': String((e && e.message) || e || '').slice(0, 300) },
  }).catch(() => {});
}

/**
 * Confirm the transfer: the exact amount, from the payer's name, under a bank
 * reference never used before. Pays the bill. Returns { http, attempt } or
 * { http, error }. Anything that does not agree is refused with what to do
 * instead (hold it for review).
 */
async function confirm(a, input, { by = 'admin', req = null } = {}) {
  const { amountKobo, senderName, bankReference } = input;
  if (!a || a.source !== 'manual') return err(404, 'NOT_FOUND', 'No manual payment with that reference.');
  if (a.status === 'paid') return err(409, 'ALREADY_CONFIRMED', 'This payment is already confirmed.');
  if (!OPEN_MANUAL.includes(a.status)) return err(409, 'NOT_OPEN', `This payment is ${a.status.replace('_', ' ')} and cannot be confirmed here.`);

  const bill = await readBill({ purpose: a.purpose, target: a.target, reference: a.reference });
  if (!bill.exists) return err(409, 'NO_BILL', `The ${WHAT[a.purpose] || 'bill'} ${a.target} no longer exists. Hold the transfer for review and return it.`);
  if (bill.paid && !bill.paidByThis) return err(409, 'PAID_ELSEWHERE', `The ${bill.label} was already paid another way. Hold this transfer for review and return it: it paid nothing.`);
  if (!bill.paidByThis && !bill.payable) return err(409, 'NOT_PAYABLE', `The ${bill.label} cannot take a payment now (cancelled). Hold this transfer for review and return it.`);
  if (amountKobo !== bill.dueKobo) {
    return err(422, 'AMOUNT_MISMATCH', `The ${bill.label} is ${naira(bill.dueKobo)}; ${naira(amountKobo)} arrived. Only the exact amount is confirmed. Hold it for review and return it, so the client can send the exact amount.`);
  }
  const payer = payerOf(a);
  const nc = nameCheck(payer, senderName);
  if (!nc.ok) {
    return err(422, 'NAME_MISMATCH', `This payment must come from an account in the name ${payer || '(no name on record)'}. "${senderName}" does not match, so it is not confirmed. Hold it for review and return it.`);
  }

  const c = await claim(a, { amountKobo, senderName, bankReference, by });
  if (c.error) return c;
  const { token } = c;
  let cur = c.attempt;
  try {
    if (cur.status !== 'processing') {
      /* The client never said they sent it: the timeline still reads
         pending, processing, paid, with staff as the ones who found it. */
      cur = await move(cur._id, cur.status, 'processing', {
        by, note: 'transfer found in the bank by staff', extra: { lockToken: token },
      });
      if (!cur) throw Object.assign(new Error('attempt moved under us'), { code: 'LOST_ATTEMPT' });
    }
    const outcome = bill.paidByThis ? 'ours' : await payBill(cur, bill, req);
    let done;
    if (outcome === 'elsewhere') {
      done = await move(cur._id, 'processing', 'review_required', {
        set: {
          'settlement.state': 'held', 'settlement.heldKobo': amountKobo, 'settlement.appliedKobo': 0,
          'review.code': 'PAID_ELSEWHERE',
          'review.reason': `${bill.label} was paid another way a moment before this ${naira(amountKobo)} bank transfer was confirmed`,
          'review.openedAt': new Date(), 'review.alertedAt': new Date(),
          note: `This was already paid, so we'll return your ${naira(amountKobo)} within one working day.`,
          lockUntil: null, lockToken: null,
        },
        by, note: 'PAID_ELSEWHERE', extra: { lockToken: token },
      });
      if (done) tellClient(done, 'Your transfer to EBUTECH needs a check. Open the app to see why.');
    } else {
      done = await move(cur._id, 'processing', 'paid', {
        set: {
          'settlement.state': 'applied', 'settlement.appliedKobo': amountKobo, 'settlement.appliedAt': new Date(),
          note: `${naira(amountKobo)} received.`,
          lockUntil: null, lockToken: null,
        },
        by, note: input.note ? `confirmed: ${input.note}`.slice(0, 300) : 'confirmed by staff', extra: { lockToken: token },
      });
      /* A booking and an order send their own receipts when they settle. */
      if (done && (a.purpose === 'request' || a.purpose === 'charge')) tellClient(done, 'Your transfer to EBUTECH is confirmed.');
    }
    if (!done) throw Object.assign(new Error('attempt moved while locked'), { code: 'LOST_ATTEMPT' });
    logger.info(`PAYMENTS: ${done.reference} ${done.status} by ${by} (${a.purpose} ${a.target}, ${naira(amountKobo)}, bank ref recorded)`);
    return { http: 200, attempt: done, outcome };
  } catch (e) {
    logger.error(`PAYMENTS: confirming ${a.reference} stopped part-way: ${e.code || ''} ${e.message}`);
    await release(cur || a, token, e);
    throw e;
  }
}

/**
 * The money arrived, but something does not agree (the name, the amount, a
 * bill already paid): RECORD IT and hold it for a person, paying nothing.
 * The way out is Payments review: returned from the bank (recorded with the
 * bank's reference) or, for a client on EBUPAY, credited there.
 */
async function hold(a, input, { by = 'admin' } = {}) {
  const { amountKobo, senderName, bankReference, note } = input;
  if (!a || a.source !== 'manual') return err(404, 'NOT_FOUND', 'No manual payment with that reference.');
  if (!OPEN_MANUAL.includes(a.status)) return err(409, 'NOT_OPEN', `This payment is ${a.status.replace('_', ' ')} and cannot be held here.`);
  const bill = await readBill({ purpose: a.purpose, target: a.target, reference: a.reference });
  const payer = payerOf(a);
  let code = 'OTHER';
  let reason = note;
  let clientNote = 'We\'ll contact you within one working day. Nothing is lost.';
  if (!bill.exists || (bill.paid && !bill.paidByThis) || !bill.payable) {
    code = 'PAID_ELSEWHERE';
    reason = `${bill.exists ? bill.label : a.target} could not take this payment (${bill.exists ? (bill.paid ? 'already paid' : 'not payable') : 'gone'})`;
    clientNote = `This was already paid, so we'll return your ${naira(amountKobo)} within one working day.`;
  } else if (amountKobo !== bill.dueKobo) {
    code = 'AMOUNT_MISMATCH';
    reason = `${naira(amountKobo)} arrived; the ${bill.label} is ${naira(bill.dueKobo)}`;
    clientNote = `We got ${naira(amountKobo)}, not ${naira(bill.dueKobo)}. We'll return it so you can send the exact amount.`;
  } else if (!nameCheck(payer, senderName).ok) {
    code = 'NAME_MISMATCH';
    reason = `sent from "${senderName}", expected ${payer || '(no name on record)'}`;
    clientNote = `It didn't come from an account in your name (${payer}). We'll return it within one working day.`;
  }

  const c = await claim(a, { amountKobo, senderName, bankReference, by });
  if (c.error) return c;
  const done = await move(c.attempt._id, c.attempt.status, 'review_required', {
    set: {
      'settlement.state': 'held', 'settlement.heldKobo': amountKobo, 'settlement.appliedKobo': 0,
      'review.code': code,
      'review.reason': `${code}: ${reason}`.slice(0, 500),
      'review.note': String(note || '').slice(0, 500),
      'review.openedAt': new Date(), 'review.alertedAt': new Date(),
      note: clientNote,
      lockUntil: null, lockToken: null,
    },
    by, note: `held: ${code}`, extra: { lockToken: c.token },
  });
  if (!done) {
    await release(c.attempt, c.token, 'hold did not apply');
    return err(409, 'BUSY', 'This payment changed a moment ago. Reload it.');
  }
  logger.info(`PAYMENTS: ${done.reference} held for review by ${by} (${code}, ${naira(amountKobo)})`);
  tellClient(done, 'Your transfer to EBUTECH needs a check. Open the app to see why.');
  return { http: 200, attempt: done };
}

/**
 * Staff looked and the money is not in the account. Back to "not found yet"
 * (expired), not closed: a slow transfer can still be confirmed when it
 * lands, and the client can say they sent it again.
 */
async function notReceived(a, { note = '', by = 'admin' } = {}) {
  if (!a || a.source !== 'manual') return err(404, 'NOT_FOUND', 'No manual payment with that reference.');
  if (a.status !== 'processing') return err(409, 'NOT_SENT', 'Only a payment the client said they sent can be marked not received.');
  const done = await move(a._id, 'processing', 'expired', {
    set: { note: 'Not in our account yet.' },
    by, note: `not received${note ? `: ${note}` : ''}`.slice(0, 300),
    extra: { receivedKobo: { $in: [0, null] }, $or: [{ lockUntil: null }, { lockUntil: { $lt: new Date() } }] },
  });
  if (!done) return err(409, 'BUSY', 'This payment changed a moment ago. Reload it.');
  tellClient(done, 'EBUTECH has not found your transfer yet. Open the app to check it.');
  return { http: 200, attempt: done };
}

/* ══ The admin's view ═════════════════════════════════════════════════════ */

function staffView(a) {
  const st = a.settlement || {};
  const m = a.manual || {};
  return {
    reference: a.reference,
    purpose: a.purpose,
    kind: Object.keys(KIND_TO_PURPOSE).find((k) => KIND_TO_PURPOSE[k] === a.purpose) || a.purpose,
    target: a.target,
    booking: a.purpose === 'request' || a.purpose === 'charge' ? bookingOf(a.target) : (a.purpose === 'job' ? a.target : null),
    status: a.status,
    expectedNaira: (a.expectedKobo || 0) / 100,
    receivedNaira: (a.receivedKobo || 0) / 100,
    heldNaira: (st.heldKobo || 0) / 100,
    payerName: m.payerName || '',
    narration: m.narration || a.target,
    sentAt: m.sentAt || null,
    senderName: m.senderName || null,
    bankReference: m.bankReference || null,
    confirmedBy: m.confirmedBy || null,
    confirmedAt: m.confirmedAt || null,
    /* The company account the client was shown when they said they sent it. */
    sentTo: a.account && a.account.accountNumber
      ? { bank: a.account.bank, accountName: a.account.accountName, accountNumber: a.account.accountNumber } : null,
    review: a.review && a.review.code ? { code: a.review.code, reason: a.review.reason || '' } : null,
    history: (a.history || []).slice(-8).map((h) => ({ from: h.from, to: h.to, at: h.at, by: h.by, note: h.note || '' })),
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
}

/* ══ The sweep ════════════════════════════════════════════════════════════ */

/** Close manual attempts with nothing left to pay. Bounded, idempotent. */
async function sweep({ limit = 20 } = {}) {
  const rows = await PaymentAttempt.find({
    source: 'manual', status: { $in: ['pending', 'expired'] }, receivedKobo: { $in: [0, null] },
  }).sort({ updatedAt: 1 }).limit(limit);
  let closed = 0;
  for (const a of rows) {
    const after = await tidy(a).catch(() => a);
    if (after && after.status === 'rejected') closed += 1;
    else await PaymentAttempt.updateOne({ _id: a._id }, { $set: { 'reconcile.lastCheckedAt': new Date() } }).catch(() => {});
  }
  return closed;
}

/** A manual order the client says they paid is not let lapse by the shop sweep. */
async function orderAwaitingCheck(number) {
  return !!(await PaymentAttempt.exists({ source: 'manual', purpose: 'order', target: number, status: 'processing' }));
}

module.exports = {
  start, markSent, tidy, attemptForBill, readInput, confirm, hold, notReceived,
  staffView, sweep, orderAwaitingCheck, payerNameFor, readBill,
  nameCheck, nameWords, usableName, bankKey,
  OPEN_MANUAL, KIND_TO_PURPOSE,
};
