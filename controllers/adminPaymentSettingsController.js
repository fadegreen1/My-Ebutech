// controllers/adminPaymentSettingsController.js — the Paystack switch, the
// company account clients pay while it is off, and confirming those bank
// transfers by hand.
//
// WHO. Reading is for every admin (support needs to tell a client where to
// pay). Changing anything here moves where EBUTECH's money goes, so it is the
// main admin's alone (routes/adminRoutes.js, restrictTo('admin')), and a new
// company account additionally needs a code from the company mailbox
// (ADMIN_EMAIL): an admin password on its own is not enough to redirect money.
//
// THE NAME MUST BE EBUTECH'S. Typed, and where Paystack can ask the bank,
// confirmed against the bank's own record. A personal account, however it is
// labelled, is refused.

'use strict';

const crypto = require('crypto');
const PaymentSettings = require('../models/PaymentSettings');
const PaymentAttempt = require('../models/PaymentAttempt');
const ContactInquiry = require('../models/ContactInquiry');
const ShopOrder = require('../models/ShopOrder');
const AppError = require('../utils/AppError');
const logger = require('../utils/logger');
const paystack = require('../utils/paystack');
const baseUrl = require('../utils/baseUrl');
const { LINKS, url } = require('../utils/siteConfig');
const { bankList, findBank } = require('../utils/banks');
const { emailEnabled, sendPaymentAccountVerifyEmail, sendPaymentSettingsNoticeEmail } = require('../utils/email');
const Client = require('../models/Client');
const { loadSettings, invalidate, modeOf, publicAccount } = require('../utils/paymentMode');
const manual = require('../utils/payments/manual');

const VERIFY_MINUTES = 30;
const MAX_TRIES = 5;
const HISTORY_KEEP = 50;

const who = (req) => String((req.admin && (req.admin.email || req.admin._id)) || 'admin').slice(0, 120);
const mask = (n) => {
  const d = String(n || '').replace(/\D/g, '');
  return d.length > 4 ? `${'*'.repeat(d.length - 4)}${d.slice(-4)}` : d;
};
const normName = (n) => String(n || '').toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
/** EBUTECH's, or not. "EBUTECH GLOBAL HUB INNOVATION" yes; "JOHN EBUTE" no. */
const isEbutechName = (n) => /(^| )EBUTECH( |$)/.test(normName(n)) || /^EBUTECH/.test(normName(n).replace(/ /g, ''));

/** A keyed hash, so a database copy does not give the 6-digit code away. */
function digest(value) {
  const key = process.env.JWT_SECRET || process.env.APP_ENCRYPTION_KEY || 'ebutech-payment-settings';
  return crypto.createHmac('sha256', key).update(String(value)).digest('hex');
}
function sameDigest(a, b) {
  const x = Buffer.from(String(a || ''), 'hex');
  const y = Buffer.from(String(b || ''), 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

function keysKind() {
  const k = String(process.env.PAYSTACK_SECRET_KEY || '');
  if (!k) return 'none';
  return k.startsWith('sk_live_') ? 'live' : k.startsWith('sk_test_') ? 'test' : 'set';
}

function settingsView(s) {
  const a = s.account;
  const p = s.pending && s.pending.expiresAt && new Date(s.pending.expiresAt) > new Date() ? s.pending : null;
  return {
    paystackOn: s.paystackOn !== false,
    mode: modeOf(s),
    paystackKeys: keysKind(),
    switchedAt: s.switchedAt || null,
    switchedBy: s.switchedBy || null,
    account: a && a.accountNumber ? {
      bankName: a.bankName, bankCode: a.bankCode, accountNumber: a.accountNumber, accountName: a.accountName,
      resolvedName: a.resolvedName || null, bankVerified: !!a.bankVerified,
      verifiedAt: a.verifiedAt || null, verifiedBy: a.verifiedBy || null,
    } : null,
    pending: p ? {
      bankName: p.bankName, accountNumber: mask(p.accountNumber), accountName: p.accountName,
      resolvedName: p.resolvedName || null, bankVerified: !!p.bankVerified,
      requestedBy: p.requestedBy, requestedAt: p.requestedAt, expiresAt: p.expiresAt,
      triesLeft: Math.max(0, MAX_TRIES - (p.attempts || 0)),
    } : null,
    canSwitchOff: !!publicAccount(s),
    emailReady: emailEnabled() && !!process.env.ADMIN_EMAIL,
    history: (s.history || []).slice(-20).reverse(),
  };
}

async function settingsDoc() {
  await PaymentSettings.updateOne({ _id: 'payments' }, { $setOnInsert: { paystackOn: true } }, { upsert: true })
    .catch((e) => { if (!(e && e.code === 11000)) throw e; });
  return PaymentSettings.findById('payments').lean();
}

function notice(title, lines, req) {
  sendPaymentSettingsNoticeEmail({ title, lines, adminUrl: url(LINKS.adminPaymentSettings, req) })
    .catch((e) => logger.warn(`Payment settings notice email failed: ${e.message}`));
}

/* GET /api/admin/payment-settings */
exports.get = async (req, res, next) => {
  try {
    res.json({ status: 'success', data: settingsView(await settingsDoc()) });
  } catch (e) { next(e); }
};

/* GET /api/admin/payment-settings/banks */
exports.banks = async (req, res, next) => {
  try {
    const out = await bankList();
    res.json({ status: 'success', data: out });
  } catch (e) { next(e); }
};

/* POST /api/admin/payment-settings/account  { bankCode, accountNumber, accountName }
   Checks it, then emails ADMIN_EMAIL a code and a link. Nothing changes yet. */
exports.requestAccountChange = async (req, res, next) => {
  try {
    const b = req.body || {};
    const accountNumber = String(b.accountNumber || '').replace(/\s+/g, '');
    const accountName = String(b.accountName || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    if (!/^\d{10}$/.test(accountNumber)) return next(new AppError('Enter the 10-digit account number.', 422));
    if (!accountName) return next(new AppError('Enter the account name exactly as the bank shows it.', 422));
    if (!isEbutechName(accountName)) {
      return next(new AppError('The account name must be EBUTECH\'s. A personal or other business account cannot be used.', 422));
    }
    const bank = await findBank(b.bankCode);
    if (!bank) return next(new AppError('Choose the bank from the list.', 422));
    if (!emailEnabled() || !process.env.ADMIN_EMAIL) {
      return next(new AppError('Email is not set up on the server, so the account cannot be confirmed. Set EMAIL and ADMIN_EMAIL first.', 503));
    }

    /* ASK THE BANK, where Paystack can. A name the bank does not hold is a
       refusal; Paystack being unable to ask is not, but the email says so. */
    let resolvedName = null;
    let bankVerified = false;
    if (paystack.paystackEnabled()) {
      try {
        const r = await paystack.resolveAccount({ accountNumber, bankCode: bank.code });
        resolvedName = r && r.account_name ? String(r.account_name).trim() : null;
        if (resolvedName) {
          if (!isEbutechName(resolvedName)) {
            return next(new AppError(`The bank says this account belongs to "${resolvedName}", not EBUTECH. It cannot be used.`, 422));
          }
          bankVerified = true;
        }
      } catch (e) {
        if (e && (e.status === 422 || e.status === 400) && /could not resolve|invalid|not found/i.test(String(e.paystackMessage || e.message))) {
          return next(new AppError(`The bank could not find account ${accountNumber} at ${bank.name}. Check the number and the bank.`, 422));
        }
        logger.warn(`Company account: Paystack could not resolve (${e.status || 0}): ${e.paystackMessage || e.message}`);
      }
    }

    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const token = crypto.randomBytes(32).toString('hex');
    const by = who(req);
    const pending = {
      bankName: bank.name, bankCode: bank.code, accountNumber, accountName,
      resolvedName, bankVerified,
      codeHash: digest(`code:${code}`), tokenHash: digest(`token:${token}`),
      expiresAt: new Date(Date.now() + VERIFY_MINUTES * 60 * 1000),
      attempts: 0, requestedBy: by, requestedAt: new Date(),
    };
    await settingsDoc();
    await PaymentSettings.updateOne({ _id: 'payments' }, {
      $set: { pending },
      $push: { history: { $each: [{ at: new Date(), by, action: 'account_requested', detail: `${bank.name} ${mask(accountNumber)} ${accountName}` }], $slice: -HISTORY_KEEP } },
    });

    const link = `${baseUrl(req)}${LINKS.adminVerifyPaymentAccount}?token=${token}`;
    try {
      await sendPaymentAccountVerifyEmail({
        code, link, bankName: bank.name, accountNumber, accountName, bankVerified, requestedBy: by, minutes: VERIFY_MINUTES,
      });
    } catch (e) {
      // No email, no way to confirm: take the pending change back.
      await PaymentSettings.updateOne({ _id: 'payments' }, { $set: { pending: null } });
      logger.error(`Company account verification email failed: ${e.message}`);
      return next(new AppError('The confirmation email could not be sent. Nothing was changed. Try again.', 502));
    }
    logger.info(`PAYMENTS: company account change requested by ${by} (${bank.name} ${mask(accountNumber)})`);
    const s = await PaymentSettings.findById('payments').lean();
    res.status(202).json({
      status: 'success',
      data: { settings: settingsView(s), verifyPath: LINKS.adminVerifyPaymentAccount, emailedTo: mask(process.env.ADMIN_EMAIL).length ? 'the company email' : null },
    });
  } catch (e) { next(e); }
};

/* GET /api/admin/payment-settings/pending
   What the verification page shows: the full details, for a signed-in admin. */
exports.pending = async (req, res, next) => {
  try {
    const s = await settingsDoc();
    const p = s.pending;
    if (!p || !p.expiresAt) return res.json({ status: 'success', data: { pending: null } });
    const expired = new Date(p.expiresAt) <= new Date();
    res.json({
      status: 'success',
      data: {
        pending: expired ? null : {
          bankName: p.bankName, accountNumber: p.accountNumber, accountName: p.accountName,
          resolvedName: p.resolvedName || null, bankVerified: !!p.bankVerified,
          requestedBy: p.requestedBy, requestedAt: p.requestedAt, expiresAt: p.expiresAt,
          triesLeft: Math.max(0, MAX_TRIES - (p.attempts || 0)),
        },
        expired,
        current: s.account && s.account.accountNumber
          ? { bankName: s.account.bankName, accountNumber: mask(s.account.accountNumber), accountName: s.account.accountName } : null,
      },
    });
  } catch (e) { next(e); }
};

/* POST /api/admin/payment-settings/account/confirm  { token } or { code } */
exports.confirmAccountChange = async (req, res, next) => {
  try {
    const token = String((req.body && req.body.token) || '').trim();
    const code = String((req.body && req.body.code) || '').replace(/\D/g, '');
    if (!token && code.length !== 6) return next(new AppError('Enter the 6-digit code from the email.', 422));
    const s = await settingsDoc();
    const p = s.pending;
    if (!p || !p.codeHash) return next(new AppError('There is no account change waiting to be confirmed.', 404));
    if (new Date(p.expiresAt) <= new Date()) {
      await PaymentSettings.updateOne({ _id: 'payments', 'pending.codeHash': p.codeHash }, { $set: { pending: null } });
      return next(new AppError('This confirmation has expired. Enter the account again to get a new code.', 410));
    }
    if ((p.attempts || 0) >= MAX_TRIES) {
      await PaymentSettings.updateOne({ _id: 'payments', 'pending.codeHash': p.codeHash }, { $set: { pending: null } });
      return next(new AppError('Too many wrong codes. The change was cancelled. Enter the account again.', 429));
    }
    const ok = token ? sameDigest(digest(`token:${token}`), p.tokenHash) : sameDigest(digest(`code:${code}`), p.codeHash);
    if (!ok) {
      const after = await PaymentSettings.findOneAndUpdate(
        { _id: 'payments', 'pending.codeHash': p.codeHash },
        { $inc: { 'pending.attempts': 1 } },
        { new: true },
      ).lean();
      const left = Math.max(0, MAX_TRIES - ((after && after.pending && after.pending.attempts) || MAX_TRIES));
      return next(new AppError(left ? `That code is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'That code is not right, and no tries are left.', 422));
    }

    const by = who(req);
    const account = {
      bankName: p.bankName, bankCode: p.bankCode, accountNumber: p.accountNumber, accountName: p.accountName,
      resolvedName: p.resolvedName || null, bankVerified: !!p.bankVerified, verifiedAt: new Date(), verifiedBy: by,
    };
    /* ONCE: conditional on the very pending change that was checked, so two
       confirmations at once cannot both apply. */
    const done = await PaymentSettings.findOneAndUpdate(
      { _id: 'payments', 'pending.codeHash': p.codeHash },
      {
        $set: { account, pending: null },
        $push: { history: { $each: [{ at: new Date(), by, action: 'account_confirmed', detail: `${p.bankName} ${mask(p.accountNumber)} ${p.accountName}` }], $slice: -HISTORY_KEEP } },
      },
      { new: true },
    ).lean();
    if (!done) return next(new AppError('This change was already confirmed or cancelled.', 409));
    invalidate();
    logger.info(`PAYMENTS: company account confirmed by ${by} (${p.bankName} ${mask(p.accountNumber)})`);
    notice('The company account was changed', [
      `New account: ${p.bankName}, ending ${mask(p.accountNumber)}, ${p.accountName}`,
      `Bank confirmed the name: ${p.bankVerified ? 'yes' : 'no (Paystack could not ask)'}`,
      `Requested by ${p.requestedBy}, confirmed by ${by}`,
      `Clients see it only while Paystack is switched off (now: ${done.paystackOn === false ? 'off' : 'on'}).`,
    ], req);
    res.json({ status: 'success', data: settingsView(done) });
  } catch (e) { next(e); }
};

/* DELETE /api/admin/payment-settings/account/pending */
exports.cancelAccountChange = async (req, res, next) => {
  try {
    await settingsDoc();
    const s = await PaymentSettings.findOneAndUpdate(
      { _id: 'payments', pending: { $ne: null } },
      { $set: { pending: null }, $push: { history: { $each: [{ at: new Date(), by: who(req), action: 'account_cancelled', detail: '' }], $slice: -HISTORY_KEEP } } },
      { new: true },
    ).lean();
    res.json({ status: 'success', data: settingsView(s || await settingsDoc()) });
  } catch (e) { next(e); }
};

/* PATCH /api/admin/payment-settings/paystack  { on: boolean } */
exports.setPaystack = async (req, res, next) => {
  try {
    if (typeof (req.body && req.body.on) !== 'boolean') return next(new AppError('Say whether Paystack is on or off.', 422));
    const on = req.body.on;
    const s = await settingsDoc();
    if (!on && !publicAccount(s)) {
      return next(new AppError('Add and confirm the company account first, so clients have somewhere to pay while Paystack is off.', 409));
    }
    if (on && !paystack.paystackEnabled()) {
      return next(new AppError('There are no Paystack keys on the server. Add PAYSTACK_SECRET_KEY in Render first.', 409));
    }
    if ((s.paystackOn !== false) === on) return res.json({ status: 'success', data: settingsView(s) });
    const by = who(req);
    const done = await PaymentSettings.findOneAndUpdate(
      { _id: 'payments', paystackOn: on ? false : { $ne: false } },
      {
        $set: { paystackOn: on, switchedAt: new Date(), switchedBy: by },
        $push: { history: { $each: [{ at: new Date(), by, action: on ? 'paystack_on' : 'paystack_off', detail: `keys: ${keysKind()}` }], $slice: -HISTORY_KEEP } },
      },
      { new: true },
    ).lean();
    if (!done) return res.json({ status: 'success', data: settingsView(await settingsDoc()) });
    invalidate();
    logger.info(`PAYMENTS: Paystack switched ${on ? 'ON' : 'OFF'} by ${by}`);
    notice(on ? 'Paystack payments were switched on' : 'Paystack payments were switched off', [
      `By ${by}`,
      on ? `Clients pay through Paystack again (keys: ${keysKind()}). Bills raised while it was off get a Paystack checkout now.`
        : `Clients now pay by bank transfer to ${done.account.bankName}, ending ${mask(done.account.accountNumber)}, and staff confirm each one.`,
    ], req);
    if (on) backfillCheckouts(req).catch((e) => logger.error(`Checkout backfill failed: ${e.message}`));
    res.json({ status: 'success', data: settingsView(done) });
  } catch (e) { next(e); }
};

/**
 * Paystack is back: bills raised while it was off have no checkout. Give them
 * one, quietly (no new emails), so the card works on them again. Bounded and
 * best effort: a bill it misses still has Pay with Transfer (pilot) and the
 * admin's request-payment button.
 */
async function backfillCheckouts(req) {
  const { createJobCheckout } = require('./paymentController');
  const jobs = await ContactInquiry.find({
    stage: 'awaiting_payment', 'payment.status': 'pending', 'payment.provider': 'manual',
  }).limit(200);
  /* NOT for a booking whose client says they already sent a bank transfer:
     a card checkout on top of it is an invitation to pay twice. Staff
     confirm or reject that transfer first (it stays in Bank transfers). */
  const sent = new Set((await PaymentAttempt.find({
    source: 'manual', purpose: 'job', status: 'processing', target: { $in: jobs.map((j) => j.trackingCode) },
  }).select('target').lean()).map((a) => a.target));
  let made = 0;
  for (const job of jobs) {
    if (sent.has(job.trackingCode)) continue;
    try { await createJobCheckout(job, req); made += 1; } catch (e) {
      logger.warn(`Checkout backfill for ${job.trackingCode} failed: ${e.message}`);
    }
  }
  if (jobs.length) logger.info(`PAYMENTS: Paystack back on; ${made} of ${jobs.length} unpaid bookings given a checkout`);
}

/* ══ CONFIRMING A BANK TRANSFER BY HAND ════════════════════════════════════
 *
 * The rules live in utils/payments/manual.js. In short, a transfer is
 * confirmed only when ALL of these agree, and otherwise it is HELD (recorded,
 * paying nothing) for Payments review, where it is returned from the bank:
 *
 *   · the AMOUNT is the bill's, to the naira
 *   · the SENDER'S NAME on the bank statement is the payer's (the client's
 *     profile name when they started the payment; the booking's otherwise)
 *   · the BANK REFERENCE has never been used (unique, so one transfer cannot
 *     pay two bills)
 *   · the bill is still unpaid (its own claim decides, whoever else acts)
 */

const REF = /^EBUM-[A-Z0-9]{12}$/;

/** The manual attempt a request is about: by its reference, or by the bill. */
async function manualTarget(req) {
  const b = req.body || {};
  const ref = String(req.params.ref || b.reference || '').trim().toUpperCase();
  if (ref) {
    const a = REF.test(ref) ? await PaymentAttempt.findOne({ reference: ref, source: 'manual' }) : null;
    return a ? { attempt: a } : { http: 404, error: { code: 'NOT_FOUND', message: 'No manual payment with that reference.' } };
  }
  return manual.attemptForBill({ kind: String(b.kind || ''), target: b.target, by: who(req) });
}

function answer(res, next, out, status = 200) {
  if (out.error) return next(new AppError(out.error.message, out.http || 409));
  return res.status(status).json({ status: 'success', data: { payment: manual.staffView(out.attempt), outcome: out.outcome || null } });
}

/* GET /api/admin/payments/manual
   What is waiting on a bank transfer, the payments clients say they sent
   (oldest first: the longest wait), what is held, and what was confirmed. */
exports.manualQueue = async (req, res, next) => {
  try {
    const [sent, open, held, recent, jobs, orders, withItems] = await Promise.all([
      PaymentAttempt.find({ source: 'manual', status: 'processing' }).sort({ 'manual.sentAt': 1, createdAt: 1 }).limit(100),
      PaymentAttempt.find({ source: 'manual', status: { $in: ['pending', 'expired'] } }).sort({ createdAt: -1 }).limit(200).lean(),
      PaymentAttempt.find({ source: 'manual', status: { $in: ['review_required', 'refund_pending'] } }).sort({ updatedAt: -1 }).limit(50),
      PaymentAttempt.find({ source: 'manual', status: { $in: ['paid', 'refunded'] } }).sort({ updatedAt: -1 }).limit(20),
      ContactInquiry.find({ stage: 'awaiting_payment', 'payment.status': { $in: ['pending', 'unpaid'] } })
        .select('trackingCode name email payment.amount payment.requestedAt').sort({ 'payment.requestedAt': 1 }).limit(100).lean(),
      ShopOrder.find({ status: 'pending_payment', 'payment.status': 'unpaid' })
        .select('number client delivery.name totalNaira createdAt expiresAt').sort({ createdAt: 1 }).limit(100).lean(),
      ContactInquiry.find({ $or: [{ 'paymentRequests.status': 'awaiting_payment' }, { 'issues.status': 'approved' }] })
        .select('trackingCode name email paymentRequests issues').limit(100).lean(),
    ]);

    /* The name each bill's payer was told to pay from: the account's profile
       name where the booking's email has one, else the booking's own. One
       query for all of them. */
    const emails = [...new Set([...jobs, ...withItems].map((j) => String(j.email || '').toLowerCase()).filter(Boolean))];
    const clientIds = [...new Set(orders.map((o) => String(o.client || '')).filter(Boolean))];
    const clients = await Client.find({ $or: [{ email: { $in: emails } }, { _id: { $in: clientIds } }] }).select('email fullName').lean();
    const byEmail = new Map(clients.filter((c) => c.email).map((c) => [String(c.email).toLowerCase(), c.fullName || '']));
    const byId = new Map(clients.map((c) => [String(c._id), c.fullName || '']));
    const openFor = new Map(open.map((a) => [`${a.purpose}:${a.target}`, a]));
    const startedOf = (purpose, target) => {
      const a = openFor.get(`${purpose}:${target}`);
      return a ? { reference: a.reference, status: a.status, payerName: (a.manual && a.manual.payerName) || '' } : null;
    };

    const waiting = [];
    jobs.forEach((j) => {
      const started = startedOf('job', j.trackingCode);
      waiting.push({
        kind: 'booking', target: j.trackingCode, booking: j.trackingCode,
        amount: j.payment && j.payment.amount,
        payerName: (started && started.payerName) || byEmail.get(String(j.email || '').toLowerCase()) || j.name || '',
        since: j.payment && j.payment.requestedAt, started,
      });
    });
    orders.forEach((o) => {
      const started = startedOf('order', o.number);
      waiting.push({
        kind: 'order', target: o.number, booking: null, amount: o.totalNaira,
        payerName: (started && started.payerName) || byId.get(String(o.client)) || (o.delivery && o.delivery.name) || '',
        since: o.createdAt, expiresAt: o.expiresAt, started,
      });
    });
    withItems.forEach((j) => {
      const name = byEmail.get(String(j.email || '').toLowerCase()) || j.name || '';
      (j.paymentRequests || []).forEach((r) => {
        if (r.status === 'awaiting_payment' && r.charge && r.charge.reference) {
          waiting.push({ kind: 'request', target: r.charge.reference, booking: j.trackingCode, purpose: r.purpose,
            amount: r.amount, payerName: name, since: r.charge.requestedAt, started: startedOf('request', r.charge.reference) });
        }
      });
      (j.issues || []).forEach((x) => {
        if (x.status === 'approved' && x.charge && x.charge.reference) {
          waiting.push({ kind: 'charge', target: x.charge.reference, booking: j.trackingCode,
            amount: x.amount, payerName: name, since: x.charge.requestedAt, started: startedOf('charge', x.charge.reference) });
        }
      });
    });

    const s = await loadSettings();
    res.json({
      status: 'success',
      data: {
        mode: modeOf(s),
        account: publicAccount(s),
        sent: sent.map(manual.staffView),
        waiting,
        held: held.map(manual.staffView),
        recent: recent.map(manual.staffView),
      },
    });
  } catch (e) { next(e); }
};

/* POST /api/admin/payments/manual/confirm
   { reference } or { kind: 'booking'|'order'|'request'|'charge', target },
   plus { amount, senderName, bankReference, note } from the bank statement. */
exports.confirmManual = async (req, res, next) => {
  try {
    const input = manual.readInput(req.body || {});
    if (input.error) return next(new AppError(input.error.message, input.http));
    const t = await manualTarget(req);
    if (t.error) return next(new AppError(t.error.message, t.http || 422));
    const out = await manual.confirm(t.attempt, input.values, { by: who(req), req });
    return answer(res, next, out);
  } catch (e) { next(e); }
};

/* POST /api/admin/payments/manual/hold — the money arrived but does not
   agree (name, amount, already paid). Recorded and held; pays nothing.
   Same body as confirm; `note` is required. */
exports.holdManual = async (req, res, next) => {
  try {
    const input = manual.readInput(req.body || {}, { needNote: true });
    if (input.error) return next(new AppError(input.error.message, input.http));
    const t = await manualTarget(req);
    if (t.error) return next(new AppError(t.error.message, t.http || 422));
    const out = await manual.hold(t.attempt, input.values, { by: who(req) });
    return answer(res, next, out);
  } catch (e) { next(e); }
};

/* POST /api/admin/payments/manual/:ref/not-received  { note } */
exports.notReceived = async (req, res, next) => {
  try {
    const t = await manualTarget(req);
    if (t.error) return next(new AppError(t.error.message, t.http || 422));
    const out = await manual.notReceived(t.attempt, { note: String((req.body && req.body.note) || '').trim().slice(0, 200), by: who(req) });
    return answer(res, next, out);
  } catch (e) { next(e); }
};

exports._isEbutechName = isEbutechName;
exports._digest = digest;
