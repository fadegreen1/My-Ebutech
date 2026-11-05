// scripts/check-manual-payments.js — the Paystack switch, the company account
// and bank transfers confirmed by hand, against a REAL MongoDB replica set.
//
// Run:  MONGO_TEST_URI='mongodb://127.0.0.1:27027/ebt_manual_check?replicaSet=rs0&directConnection=true' \
//       node scripts/check-manual-payments.js
// (docs/PAYMENTS-RUNBOOK.md, "Running the payments checks", starts one.)
// Without a reachable replica set this prints BLOCKED and exits 2: it never
// reports a check it did not run.
//
// What it proves is the owner's brief for paying by hand while Paystack is
// unverified: "make sure users don't lose money using this manual method, and
// we don't lose money either". So, beyond each screen's happy path:
//
//   · a new company account is saved only with the code from the company
//     email, only if it is EBUTECH's, and a guessed code runs out of tries
//   · a transfer is confirmed only for the EXACT amount, only from the
//     payer's own name, and one bank reference can confirm one payment ever
//   · money that does not match is RECORDED and HELD, never applied and
//     never dropped, and it is returned from the bank, not through Paystack
//   · a bill is paid once whoever else is paying it at the same moment
//   · the client sees Pending, Processing, Paid, in that order
//
// Its own database, dropped first and last. Paystack is a fake. No real
// money, no production credentials, no email leaves the process.

'use strict';

process.env.NODE_ENV = 'test';
process.env.PAYSTACK_SECRET_KEY = 'sk_test_manual_check_only';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'manual-check-only-secret';
process.env.ADMIN_EMAIL = 'company@example.com';
process.env.APP_BASE_URL = 'https://ebutech.example';
process.env.EBUPAY_ALLOWED_EMAILS = 'owner@example.com';

const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');

const ROOT = path.resolve(__dirname, '..');
const req = (p) => require(path.join(ROOT, p));
const URI = process.env.MONGO_TEST_URI
  || 'mongodb://127.0.0.1:27027/ebt_manual_check?replicaSet=rs0&directConnection=true';

/* ── Quiet, and watch what would be said ───────────────────────────────── */
const logger = req('utils/logger');
const LOG = [];
['info', 'warn', 'debug', 'error', 'http'].forEach((k) => { logger[k] = (m) => LOG.push(`${k.toUpperCase()} ${m}`); });
/* EVERY email the code could send is captured, BEFORE anything requires the
   module, so destructured imports get the capture too. */
const email = req('utils/email');
const MAILS = [];
Object.keys(email).forEach((k) => {
  if (/^send/.test(k)) email[k] = async (x) => { MAILS.push({ kind: k, ...(x || {}) }); };
});
email.emailEnabled = () => true;
const push = req('utils/push');
const PUSHES = [];
push.notifyClient = async (id, m) => { PUSHES.push(m); return { sent: 0 }; };
push.notifyWorker = async () => ({ sent: 0 });
push.notifyBooking = async () => ({ sent: 0 });
const clientNotify = req('utils/clientNotify');
clientNotify.notifyClientEventInBackground = () => {};
const sms = req('utils/sms');
if (sms.sendSms) sms.sendSms = async () => ({ sent: false });

/* ── Fake Paystack: the bank lookup and the bank list only ─────────────── */
const paystack = req('utils/paystack');
const BANK_NAMES = { '5012345678': 'EBUTECH GLOBAL HUB LTD', '5099999999': 'CHUKWU EMEKA' };
paystack.resolveAccount = async ({ accountNumber }) => {
  if (!BANK_NAMES[accountNumber]) throw Object.assign(new Error('Could not resolve account name'), { status: 422, paystackMessage: 'Could not resolve account name' });
  return { account_number: accountNumber, account_name: BANK_NAMES[accountNumber] };
};
paystack.listBanks = async () => [{ name: 'Moniepoint MFB', code: '50515', active: true }, { name: 'Zenith Bank', code: '057', active: true }];
paystack.createRefund = async () => { throw new Error('Paystack must never be asked to refund a manual transfer'); };

/* ── The code under test ───────────────────────────────────────────────── */
const PaymentAttempt = req('models/PaymentAttempt');
const PaymentSettings = req('models/PaymentSettings');
const Client = req('models/Client');
const ShopOrder = req('models/ShopOrder');
const ContactInquiry = req('models/ContactInquiry');
const pm = req('utils/paymentMode');
const manual = req('utils/payments/manual');
const { viewFor, wordsFor } = req('utils/payments/attempts');
const refunds = req('utils/payments/refunds');
const reconcile = req('utils/payments/reconcile');
const settingsCtl = req('controllers/adminPaymentSettingsController');
const transferCtl = req('controllers/transferController');
const paymentCtl = req('controllers/paymentController');
const requestCtl = req('controllers/paymentRequestController');

/* ── A tiny harness ────────────────────────────────────────────────────── */
let passed = 0; let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok    ${name}`);
  } catch (e) {
    failed += 1;
    console.log(`  FAIL  ${name}\n        ${e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n        ') : e}`);
  }
}
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }
function yes(v, msg) { if (!v) throw new Error(msg); }

function fakeRes() {
  const r = { code: 200, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}
/** Call a controller as Express would. Resolves { code, body } or { error }. */
async function call(fn, reqObj) {
  const res = fakeRes();
  let error = null;
  await fn({ query: {}, params: {}, body: {}, headers: {}, protocol: 'https', get: () => 'ebutech.example', ...reqObj }, res, (e) => { error = e; });
  return error ? { error, code: error.statusCode || 500 } : res;
}
const ADMIN = { _id: new mongoose.Types.ObjectId(), email: 'boss@example.com', role: 'admin' };

/* ── Fixtures ──────────────────────────────────────────────────────────── */
let seq = 0;
const code6 = () => { seq += 1; return `M${String(seq).padStart(5, '0')}`; };
async function mkClient(emailAddr, fullName = 'Okafor Chief') {
  const _id = new mongoose.Types.ObjectId();
  await Client.collection.insertOne({ _id, email: emailAddr, fullName, emailVerifiedAt: new Date(), createdAt: new Date() });
  return Client.findById(_id);
}
async function mkJob(c, amountNaira, over = {}) {
  const trackingCode = `EBU-${code6()}`;
  await ContactInquiry.collection.insertOne({
    trackingCode, email: c ? c.email : 'guest@example.com', name: c ? c.fullName : 'Tunde Bakare', phone: '08030000000',
    stage: 'awaiting_payment', status: 'in-progress',
    payment: { status: 'pending', amount: amountNaira, provider: 'manual', requestedAt: new Date() },
    stageTimes: {}, isDeleted: false, createdAt: new Date(), ...over,
  });
  return trackingCode;
}
async function mkOrder(c, totalNaira) {
  const number = `EBS-${code6()}`;
  await ShopOrder.collection.insertOne({
    number, client: c._id, totalNaira, subtotalNaira: totalNaira, deliveryNaira: 0,
    status: 'pending_payment', payment: { status: 'unpaid' }, items: [], stockHeld: true,
    expiresAt: new Date(Date.now() + 2 * 3600 * 1000), history: [], createdAt: new Date(),
  });
  return number;
}
async function startFor(c, body) {
  return call(transferCtl.startTransfer, { client: c, body });
}
async function sent(c, ref) { return call(transferCtl.markSent, { client: c, params: { ref } }); }
async function confirmBy(body) { return call(settingsCtl.confirmManual, { admin: ADMIN, body }); }
async function holdBy(body) { return call(settingsCtl.holdManual, { admin: ADMIN, body }); }
const job = (code) => ContactInquiry.findOne({ trackingCode: code }).lean();
const attempt = (ref) => PaymentAttempt.findOne({ reference: ref }).lean();

(async () => {
  try {
    /* Indexes are built AFTER the drop below, not on connect: building them
       while the database is being dropped fails at random. */
    await mongoose.connect(URI, { serverSelectionTimeoutMS: 4000, autoIndex: false });
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    if (!hello.setName) throw new Error('not a replica set');
  } catch (e) {
    console.log(`BLOCKED: no MongoDB replica set at ${URI.replace(/\/\/[^@]*@/, '//***@')} (${e.message}).`);
    try { await mongoose.disconnect(); } catch (_) { /* nothing */ }
    process.exit(2);
  }
  await mongoose.connection.db.dropDatabase();
  for (const m of [PaymentAttempt, PaymentSettings, ShopOrder, ContactInquiry, Client]) await m.createIndexes();

  /* ════════════════════════════════════════════════════════════════════ */
  console.log('A. Names, read the way a bank statement writes them');
  await check('the owner\'s example: "Okafor Chief" is paid from "OKAFOR CHIEF"', () => {
    yes(manual.nameCheck('Okafor Chief', 'OKAFOR CHIEF').ok, 'exact');
    yes(manual.nameCheck('Okafor Chief', 'CHIEF OKAFOR').ok, 'reordered');
    yes(manual.nameCheck('Okafor Chief', 'okafor chief emeka').ok, 'a middle name added');
    yes(manual.nameCheck('Okafor Chief', 'OKAFOR C').ok, 'an initial');
    yes(manual.nameCheck('Okafor Chief Emeka', 'EMEKA OKAFOR').ok, 'a middle name dropped');
  });
  await check('anybody else is not', () => {
    yes(!manual.nameCheck('Okafor Chief', 'OKAFOR JOHN').ok, 'one shared surname');
    yes(!manual.nameCheck('Okafor Chief', 'JOHN CHIEF').ok, 'one shared word');
    yes(!manual.nameCheck('Okafor Chief', 'O C').ok, 'initials alone');
    yes(!manual.nameCheck('Okafor Chief', 'CHUKWU EMEKA').ok, 'a stranger');
    yes(!manual.nameCheck('Okafor Chief', '').ok, 'nothing');
    yes(!manual.nameCheck('', 'OKAFOR CHIEF').ok, 'no payer on record');
  });
  await check('a profile name needs two words to be checked against', () => {
    yes(manual.usableName('Okafor Chief'), 'two words');
    yes(!manual.usableName('Okafor'), 'one word');
    yes(!manual.usableName('O. C.'), 'initials');
  });
  await check('a bank reference is one key however it is typed', () => {
    eq(manual.bankKey(' 0000 1325 1015 '), manual.bankKey('000013251015'), 'spaces');
    eq(manual.bankKey('ft2310abc'), 'FT2310ABC', 'case');
  });

  /* ════════════════════════════════════════════════════════════════════ */
  console.log('\nB. The company account, and the switch');
  await check('with no settings, Paystack is on (how EBUTECH has always run)', async () => {
    pm.invalidate();
    eq((await pm.paymentMode()).mode, 'paystack', 'mode');
  });
  await check('Paystack cannot be switched off before there is a company account', async () => {
    const r = await call(settingsCtl.setPaystack, { admin: ADMIN, body: { on: false } });
    eq(r.code, 409, 'refused');
  });
  await check('an account that is not EBUTECH\'s is refused, typed or as the bank says', async () => {
    let r = await call(settingsCtl.requestAccountChange, { admin: ADMIN, body: { bankCode: '50515', accountNumber: '5099999999', accountName: 'Chukwu Emeka' } });
    eq(r.code, 422, 'typed name');
    r = await call(settingsCtl.requestAccountChange, { admin: ADMIN, body: { bankCode: '50515', accountNumber: '5099999999', accountName: 'EBUTECH LTD' } });
    eq(r.code, 422, 'the bank says CHUKWU EMEKA');
    yes(/CHUKWU EMEKA/.test(r.error.message), 'says whose it is');
    r = await call(settingsCtl.requestAccountChange, { admin: ADMIN, body: { bankCode: '50515', accountNumber: '12345', accountName: 'EBUTECH LTD' } });
    eq(r.code, 422, 'not ten digits');
    r = await call(settingsCtl.requestAccountChange, { admin: ADMIN, body: { bankCode: '999', accountNumber: '5012345678', accountName: 'EBUTECH GLOBAL HUB LTD' } });
    eq(r.code, 422, 'a bank not on the list');
    const s = await PaymentSettings.findById('payments').lean();
    yes(!s || !s.account, 'nothing saved');
  });
  let CODE = null; let LINK = null;
  await check('EBUTECH\'s account is checked, then waits for the code emailed to the company', async () => {
    MAILS.length = 0;
    const r = await call(settingsCtl.requestAccountChange, { admin: ADMIN, body: { bankCode: '50515', accountNumber: '5012345678', accountName: 'Ebutech Global Hub Ltd' } });
    eq(r.code, 202, r.error && r.error.message);
    const mail = MAILS.find((m) => m.kind === 'sendPaymentAccountVerifyEmail');
    yes(mail && /^\d{6}$/.test(mail.code), 'a six-digit code was emailed');
    CODE = mail.code; LINK = mail.link;
    yes(/\/admin\/payment-account\/verify\?token=[a-f0-9]{64}$/.test(LINK), 'the link opens the separate verification page');
    yes(mail.bankVerified === true, 'the bank was asked');
    const s = await PaymentSettings.findById('payments').lean();
    yes(!s.account, 'nothing saved yet');
    yes(s.pending && s.pending.codeHash && !JSON.stringify(s.pending).includes(CODE), 'only a keyed hash of the code is stored');
    eq((await pm.paymentMode()).mode, 'paystack', 'still Paystack');
  });
  await check('a wrong code counts down, and the right one saves it once', async () => {
    const wrong = String((Number(CODE) + 1) % 1000000).padStart(6, '0');
    let r = await call(settingsCtl.confirmAccountChange, { admin: ADMIN, body: { code: wrong } });
    eq(r.code, 422, 'wrong code');
    yes(/4 tries left/.test(r.error.message), r.error.message);
    const [a, b] = await Promise.all([
      call(settingsCtl.confirmAccountChange, { admin: ADMIN, body: { code: CODE } }),
      call(settingsCtl.confirmAccountChange, { admin: ADMIN, body: { code: CODE } }),
    ]);
    const wins = [a, b].filter((x) => x.code === 200).length;
    eq(wins, 1, 'exactly one of two simultaneous confirmations applies');
    const s = await PaymentSettings.findById('payments').lean();
    eq(s.account.accountNumber, '5012345678', 'saved');
    yes(s.account.verifiedAt && s.account.bankVerified, 'verified');
    eq(s.pending, null, 'the pending change is gone');
    yes(MAILS.some((m) => m.kind === 'sendPaymentSettingsNoticeEmail'), 'the company is told it changed');
  });
  await check('five wrong codes cancel a change; an expired one cannot be confirmed', async () => {
    await call(settingsCtl.requestAccountChange, { admin: ADMIN, body: { bankCode: '50515', accountNumber: '5012345678', accountName: 'EBUTECH GLOBAL HUB LTD' } });
    for (let i = 0; i < 5; i += 1) await call(settingsCtl.confirmAccountChange, { admin: ADMIN, body: { code: '000000' === CODE ? '111111' : '000000' } });
    const r = await call(settingsCtl.confirmAccountChange, { admin: ADMIN, body: { code: '000000' } });
    yes(r.code === 429 || r.code === 404, `no more tries (${r.code})`);
    await call(settingsCtl.requestAccountChange, { admin: ADMIN, body: { bankCode: '50515', accountNumber: '5012345678', accountName: 'EBUTECH GLOBAL HUB LTD' } });
    const mail = MAILS.filter((m) => m.kind === 'sendPaymentAccountVerifyEmail').pop();
    await PaymentSettings.updateOne({ _id: 'payments' }, { $set: { 'pending.expiresAt': new Date(Date.now() - 1000) } });
    const late = await call(settingsCtl.confirmAccountChange, { admin: ADMIN, body: { code: mail.code } });
    eq(late.code, 410, 'expired');
  });
  await check('the emailed link confirms by itself (the token), once', async () => {
    await call(settingsCtl.requestAccountChange, { admin: ADMIN, body: { bankCode: '50515', accountNumber: '5012345678', accountName: 'EBUTECH GLOBAL HUB LTD' } });
    const mail = MAILS.filter((m) => m.kind === 'sendPaymentAccountVerifyEmail').pop();
    const token = mail.link.split('token=')[1];
    eq((await call(settingsCtl.confirmAccountChange, { admin: ADMIN, body: { token } })).code, 200, 'token');
    eq((await call(settingsCtl.confirmAccountChange, { admin: ADMIN, body: { token } })).code, 404, 'used up');
  });
  await check('switching Paystack off makes the verified company account the way to pay', async () => {
    const r = await call(settingsCtl.setPaystack, { admin: ADMIN, body: { on: false } });
    eq(r.code, 200, r.error && r.error.message);
    const mode = await pm.paymentMode();
    eq(mode.mode, 'manual', 'mode');
    eq(mode.account.accountNumber, '5012345678', 'the account clients see');
  });
  await check('only a main admin can change any of it (the routes say so)', () => {
    const src = fs.readFileSync(path.join(ROOT, 'routes/adminRoutes.js'), 'utf8');
    const writes = src.split('\n').filter((l) => /router\.(post|patch|delete)\('\/(payment-settings|payments\/manual)/.test(l));
    yes(writes.length >= 7, `found ${writes.length} write routes`);
    writes.forEach((l) => yes(/restrictTo\('admin'\)/.test(l), `not main-admin only: ${l.trim()}`));
    yes(/router\.get\('\/payment-settings\/pending', protect, restrictTo\('admin'\)/.test(src), 'the full pending account is main-admin only');
  });

  /* ════════════════════════════════════════════════════════════════════ */
  console.log('\nC. A client starts one');
  const ada = await mkClient('ada@example.com', 'Okafor Chief');
  const J1 = await mkJob(ada, 45000);
  let R1 = null;
  await check('adding money to EBUPAY is paused, by bank transfer or otherwise', async () => {
    const r = await startFor(ada, { purpose: 'wallet', amount: 5000 });
    eq(r.code, 409, 'refused');
    eq(r.body.code, 'PAYSTACK_OFF', 'code');
  });
  await check('a profile with no full name is asked for one first', async () => {
    const noName = await mkClient('noname@example.com', 'Ada');
    const j = await mkJob(noName, 1000);
    const r = await startFor(noName, { purpose: 'job', code: j });
    eq(r.code, 409, 'refused');
    eq(r.body.code, 'NAME_REQUIRED', 'code');
  });
  await check('a booking: Pending, the company account, the exact amount, the code, the name', async () => {
    const r = await startFor(ada, { purpose: 'job', code: J1 });
    eq(r.code, 201, JSON.stringify(r.body));
    const v = r.body.data;
    R1 = v.reference;
    yes(/^EBUM-[A-Z0-9]{12}$/.test(R1), 'reference');
    eq(v.method, 'manual', 'method');
    eq(v.status, 'pending', 'status');
    eq(v.amountNaira, 45000, 'amount from the bill');
    eq(v.account.accountNumber, '5012345678', 'the company account');
    eq(v.expiresAt, null, 'no countdown');
    eq(v.manual.payerName, 'Okafor Chief', 'payer');
    eq(v.manual.narration, J1, 'description');
    yes(v.manual.canMarkSent, 'can say sent');
    eq(v.timeline.map((x) => `${x.label}:${x.state}`).join(' '), 'Pending:current Processing:todo Paid:todo', 'timeline');
    yes(/Okafor Chief/.test(v.detail), 'the words name whose account it must come from');
    yes(v.detail.split(/\s+/).length <= 12 && v.headline.split(/\s+/).length <= 4, `short words: "${v.headline}" "${v.detail}"`);
    yes(!/—/.test(v.headline + v.detail), 'no em dash on screen');
  });
  await check('asking again gives the same payment, not a second', async () => {
    const r = await startFor(ada, { purpose: 'job', code: J1 });
    eq(r.body.data.reference, R1, 'same');
    eq(await PaymentAttempt.countDocuments({ source: 'manual', target: J1 }), 1, 'one');
  });
  await check('the name is fixed when it starts: editing the profile changes nothing', async () => {
    await Client.updateOne({ _id: ada._id }, { $set: { fullName: 'Somebody Else' } });
    const r = await call(transferCtl.getTransfer, { client: ada, params: { ref: R1 } });
    eq(r.body.data.manual.payerName, 'Okafor Chief', 'payer');
    await Client.updateOne({ _id: ada._id }, { $set: { fullName: 'Okafor Chief' } });
  });
  await check('a bill revised before anything was sent asks for what it costs now', async () => {
    await ContactInquiry.updateOne({ trackingCode: J1 }, { $set: { 'payment.amount': 46000 } });
    const r = await startFor(ada, { purpose: 'job', code: J1 });
    eq(r.body.data.amountNaira, 46000, 'updated');
    await ContactInquiry.updateOne({ trackingCode: J1 }, { $set: { 'payment.amount': 45000 } });
    await startFor(ada, { purpose: 'job', code: J1 });
  });
  await check('another client cannot see it', async () => {
    const eve = await mkClient('eve@example.com', 'Eve Adams');
    const r = await call(transferCtl.getTransfer, { client: eve, params: { ref: R1 } });
    eq(r.code, 404, 'same answer as not existing');
  });

  /* ════════════════════════════════════════════════════════════════════ */
  console.log('\nD. "I have sent it"');
  await check('Pending to Processing, staff are told, and it proves nothing', async () => {
    MAILS.length = 0;
    const r = await sent(ada, R1);
    eq(r.code, 200, JSON.stringify(r.body));
    const v = r.body.data;
    eq(v.status, 'processing', 'status');
    yes(v.manual.sentAt, 'when');
    eq(v.account, null, 'the account is not shown again once sent');
    eq(v.timeline.map((x) => x.state).join(' '), 'done current todo', 'timeline');
    const a = await attempt(R1);
    eq(a.account.accountNumber, '5012345678', 'where they were told to send it is kept');
    eq(a.receivedKobo, 0, 'no money recorded');
    eq((await job(J1)).payment.status, 'pending', 'the bill is not paid');
    yes(MAILS.some((m) => m.kind === 'sendTransferSentEmail' && /₦/.test(m.amount) && m.target), 'staff told: a headline, the amount, what for');
  });
  await check('saying it twice is the same as once', async () => {
    const r = await sent(ada, R1);
    eq(r.body.data.status, 'processing', 'still processing');
    eq((await attempt(R1)).history.filter((h) => h.to === 'processing').length, 1, 'one move');
  });

  /* ════════════════════════════════════════════════════════════════════ */
  console.log('\nE. Staff confirm it');
  await check('the wrong amount is refused, and nothing is recorded', async () => {
    const r = await confirmBy({ reference: R1, amount: '44000', senderName: 'OKAFOR CHIEF', bankReference: '000013251015093012' });
    eq(r.code, 422, 'refused');
    yes(/exact amount/i.test(r.error.message), r.error.message);
    const a = await attempt(R1);
    eq(a.status, 'processing', 'unchanged');
    yes(!a.providerTransactionId, 'the bank reference is not used up');
  });
  await check('money from another name is refused, and nothing is recorded', async () => {
    const r = await confirmBy({ reference: R1, amount: '45000', senderName: 'CHUKWU EMEKA', bankReference: '000013251015093012' });
    eq(r.code, 422, 'refused');
    yes(/Okafor Chief/.test(r.error.message), r.error.message);
    eq((await attempt(R1)).status, 'processing', 'unchanged');
  });
  await check('the exact amount from the payer\'s name pays the booking, once', async () => {
    const r = await confirmBy({ reference: R1, amount: '45,000', senderName: 'OKAFOR CHIEF EMEKA', bankReference: '0000 1325 1015 0930 12', note: 'GTB alert' });
    eq(r.code, 200, r.error && r.error.message);
    eq(r.body.data.payment.status, 'paid', 'paid');
    const j = await job(J1);
    eq(j.payment.status, 'paid', 'the booking');
    eq(j.payment.gatewayReference, R1, 'paid by THIS transfer');
    eq(j.payment.channel, 'bank_transfer_manual', 'channel');
    yes(j.payment.receiptNumber, 'a receipt');
    const a = await attempt(R1);
    eq(a.receivedKobo, 4500000, 'received, integer kobo');
    eq(a.settlement.appliedKobo, 4500000, 'applied');
    eq(a.providerTransactionId, 'manual:00001325101509301 2'.replace(' ', ''), 'the bank reference, as one key');
    eq(a.manual.senderName, 'OKAFOR CHIEF EMEKA', 'who it came from');
    eq(a.manual.confirmedBy, 'boss@example.com', 'who confirmed it');
    const v = viewFor(a, { pay: await pm.paymentMode() });
    eq(v.timeline.map((x) => `${x.label}:${x.state}`).join(' '), 'Pending:done Processing:done Paid:done', 'Pending, Processing, Paid');
    eq(v.headline, 'Your booking is paid', 'headline');
  });
  await check('confirming it again does nothing', async () => {
    const r = await confirmBy({ reference: R1, amount: '45000', senderName: 'OKAFOR CHIEF', bankReference: '000013251015093012' });
    eq(r.code, 409, 'refused');
  });
  await check('one bank transfer cannot confirm a second bill', async () => {
    const J2 = await mkJob(ada, 45000);
    const s = await startFor(ada, { purpose: 'job', code: J2 });
    const r = await confirmBy({ reference: s.body.data.reference, amount: '45000', senderName: 'OKAFOR CHIEF', bankReference: '000013251015093012' });
    eq(r.code, 409, 'refused');
    yes(/already used/i.test(r.error.message), r.error.message);
    eq((await job(J2)).payment.status, 'pending', 'the second bill is not paid');
  });
  await check('an order: Pending, Processing (the hold is extended), Paid', async () => {
    const N1 = await mkOrder(ada, 98000);
    const s = await startFor(ada, { purpose: 'order', order: N1 });
    eq(s.code, 201, JSON.stringify(s.body));
    const before = (await ShopOrder.findOne({ number: N1 }).lean()).expiresAt;
    await sent(ada, s.body.data.reference);
    const after = (await ShopOrder.findOne({ number: N1 }).lean()).expiresAt;
    yes(new Date(after) > new Date(before), 'the items are held while staff look');
    const r = await confirmBy({ reference: s.body.data.reference, amount: '98000', senderName: 'Chief Okafor', bankReference: 'FT-ORDER-0001' });
    eq(r.code, 200, r.error && r.error.message);
    const o = await ShopOrder.findOne({ number: N1 }).lean();
    eq(o.payment.status, 'paid', 'paid');
    eq(o.payment.gatewayReference, s.body.data.reference, 'by this transfer');
  });

  /* ════════════════════════════════════════════════════════════════════ */
  console.log('\nF. What does not match is held, never applied, never lost');
  let RH = null;
  await check('a transfer from another name is recorded and held', async () => {
    const J3 = await mkJob(ada, 30000);
    const s = await startFor(ada, { purpose: 'job', code: J3 });
    RH = s.body.data.reference;
    await sent(ada, RH);
    const noNote = await holdBy({ reference: RH, amount: '30000', senderName: 'CHUKWU EMEKA', bankReference: 'FT-HOLD-0001' });
    eq(noNote.code, 422, 'a hold needs a reason');
    const r = await holdBy({ reference: RH, amount: '30000', senderName: 'CHUKWU EMEKA', bankReference: 'FT-HOLD-0001', note: 'sent by a stranger' });
    eq(r.code, 200, r.error && r.error.message);
    const a = await attempt(RH);
    eq(a.status, 'review_required', 'held');
    eq(a.review.code, 'NAME_MISMATCH', 'why');
    eq(a.settlement.heldKobo, 3000000, 'all of it held');
    eq(a.settlement.appliedKobo, 0, 'nothing applied');
    eq((await job(J3)).payment.status, 'pending', 'the bill is not paid');
    yes(/Okafor Chief/.test(wordsFor(a, { mode: 'manual' }).detail), 'the client is told why');
  });
  await check('a short transfer is held too, with what arrived', async () => {
    const J4 = await mkJob(ada, 20000);
    const s = await startFor(ada, { purpose: 'job', code: J4 });
    const r = await holdBy({ reference: s.body.data.reference, amount: '15000', senderName: 'OKAFOR CHIEF', bankReference: 'FT-SHORT-1', note: 'paid 15k of 20k' });
    eq(r.code, 200, r.error && r.error.message);
    const a = await attempt(s.body.data.reference);
    eq(a.review.code, 'AMOUNT_MISMATCH', 'why');
    eq(a.receivedKobo, 1500000, 'what arrived');
  });
  await check('held bank money is never sent to Paystack to refund', async () => {
    const a = await PaymentAttempt.findOne({ reference: RH });
    const out = await refunds.requestRefund(a, { admin: ADMIN, note: 'return it' });
    yes(!out.ok, 'refused');
    yes(/bank/i.test(out.error), out.error);
    eq((await attempt(RH)).status, 'review_required', 'still held');
  });
  await check('it is returned from the bank and recorded with the bank\'s reference', async () => {
    const a = await PaymentAttempt.findOne({ reference: RH });
    const out = await refunds.recordManualRefund(a, { externalReference: 'GTB-RETURN-77', admin: ADMIN, note: 'returned to sender' });
    yes(out.ok, out.error);
    eq(out.attempt.status, 'refunded', 'refunded');
    eq(out.attempt.settlement.refundedKobo, 3000000, 'all of it');
  });

  /* ════════════════════════════════════════════════════════════════════ */
  console.log('\nG. Not found in the bank yet');
  await check('staff did not find it: back to "not received yet", nothing closed', async () => {
    const J5 = await mkJob(ada, 12000);
    const s = await startFor(ada, { purpose: 'job', code: J5 });
    const ref = s.body.data.reference;
    await sent(ada, ref);
    const r = await call(settingsCtl.notReceived, { admin: ADMIN, params: { ref }, body: { note: 'not on statement' } });
    eq(r.code, 200, r.error && r.error.message);
    let v = (await call(transferCtl.getTransfer, { client: ada, params: { ref } })).body.data;
    eq(v.status, 'expired', 'not received yet');
    yes(v.manual.canMarkSent && v.account, 'can be sent, and the account is shown again');
    eq(v.headline, 'Not received yet', 'words');
    await sent(ada, ref);
    const c = await confirmBy({ reference: ref, amount: '12000', senderName: 'OKAFOR CHIEF', bankReference: 'FT-LATE-0001' });
    eq(c.code, 200, c.error && c.error.message);
    v = (await call(transferCtl.getTransfer, { client: ada, params: { ref } })).body.data;
    eq(v.status, 'paid', 'a slow transfer still lands');
  });

  /* ════════════════════════════════════════════════════════════════════ */
  console.log('\nH. Paid another way');
  await check('a started payment whose bill was paid by card closes itself: "Already paid"', async () => {
    const J6 = await mkJob(ada, 9000);
    const s = await startFor(ada, { purpose: 'job', code: J6 });
    await ContactInquiry.updateOne({ trackingCode: J6 }, { $set: { 'payment.status': 'paid', 'payment.gatewayReference': 'CARD-1' } });
    const v = (await call(transferCtl.getTransfer, { client: ada, params: { ref: s.body.data.reference } })).body.data;
    eq(v.status, 'rejected', 'closed');
    eq(v.headline, 'Already paid', 'words');
    eq(v.account, null, 'no account to send money to');
  });
  await check('one the client said they sent is NOT closed by it: staff decide', async () => {
    const J7 = await mkJob(ada, 9000);
    const s = await startFor(ada, { purpose: 'job', code: J7 });
    await sent(ada, s.body.data.reference);
    await ContactInquiry.updateOne({ trackingCode: J7 }, { $set: { 'payment.status': 'paid', 'payment.gatewayReference': 'CARD-2' } });
    await reconcile.sweep();
    eq((await attempt(s.body.data.reference)).status, 'processing', 'still with staff');
    const r = await confirmBy({ reference: s.body.data.reference, amount: '9000', senderName: 'OKAFOR CHIEF', bankReference: 'FT-DOUBLE-1' });
    eq(r.code, 409, 'not confirmed');
    eq(r.error.message.includes('Hold this transfer'), true, r.error.message);
    const h = await holdBy({ reference: s.body.data.reference, amount: '9000', senderName: 'OKAFOR CHIEF', bankReference: 'FT-DOUBLE-1', note: 'paid twice' });
    eq(h.code, 200, h.error && h.error.message);
    const a = await attempt(s.body.data.reference);
    eq(a.review.code, 'PAID_ELSEWHERE', 'held as paid elsewhere');
    eq(a.settlement.heldKobo, 900000, 'the second payment is kept, to be returned');
  });
  await check('a card and a confirmed transfer at the same moment: the bill is paid ONCE, the other is held', async () => {
    for (let i = 0; i < 4; i += 1) {
      const J = await mkJob(ada, 7000);
      const s = await startFor(ada, { purpose: 'job', code: J });
      await sent(ada, s.body.data.reference);
      const doc = await ContactInquiry.findOne({ trackingCode: J });
      const [, card] = await Promise.all([
        confirmBy({ reference: s.body.data.reference, amount: '7000', senderName: 'OKAFOR CHIEF', bankReference: `FT-RACE-${i}` }),
        paymentCtl.settleJobAsPaid(doc, { channel: 'card', gatewayReference: `CARD-RACE-${i}` }),
      ]);
      const j = await job(J);
      const a = await attempt(s.body.data.reference);
      eq(j.payment.status, 'paid', 'paid');
      if (j.payment.gatewayReference === s.body.data.reference) {
        eq(a.status, 'paid', 'the transfer won and is recorded as paid');
        eq(card.settledNow, false, 'the card did not settle it again');
      } else {
        yes(card.settledNow, 'the card won');
        yes(a.status !== 'paid', `the transfer must not also be "paid" (${a.status})`);
        if (a.receivedKobo > 0) eq(a.status, 'review_required', 'money recorded is held');
      }
    }
  });
  await check('two staff confirming the same payment at once: one wins', async () => {
    const J = await mkJob(ada, 5000);
    const s = await startFor(ada, { purpose: 'job', code: J });
    await sent(ada, s.body.data.reference);
    const out = await Promise.all([
      confirmBy({ reference: s.body.data.reference, amount: '5000', senderName: 'OKAFOR CHIEF', bankReference: 'FT-TWO-A' }),
      confirmBy({ reference: s.body.data.reference, amount: '5000', senderName: 'OKAFOR CHIEF', bankReference: 'FT-TWO-B' }),
    ]);
    eq(out.filter((x) => x.code === 200).length, 1, 'one confirmation');
    const j = await job(J);
    eq(j.payment.gatewayReference, s.body.data.reference, 'paid by the transfer');
    eq(await PaymentAttempt.countDocuments({ providerTransactionId: { $in: ['manual:FT-TWO-A', 'manual:FT-TWO-B'] } }), 1, 'one bank reference used');
  });

  /* ════════════════════════════════════════════════════════════════════ */
  console.log('\nI. Bills nobody started from an account');
  await check('a guest booking is confirmed from the bank statement, against the booking\'s name', async () => {
    const G = await mkJob(null, 18500);
    const bad = await confirmBy({ kind: 'booking', target: G, amount: '18500', senderName: 'OKAFOR CHIEF', bankReference: 'FT-GUEST-1' });
    eq(bad.code, 422, 'not the booking\'s name');
    const r = await confirmBy({ kind: 'booking', target: G, amount: '18500', senderName: 'BAKARE TUNDE', bankReference: 'FT-GUEST-1' });
    eq(r.code, 200, r.error && r.error.message);
    const a = await attempt(r.body.data.payment.reference);
    eq(a.client, null, 'no account to hang it on');
    eq(a.manual.payerName, 'Tunde Bakare', 'the booking\'s name');
    eq(a.history.map((h) => h.to).join(' '), 'pending processing paid', 'still Pending, Processing, Paid');
    eq((await job(G)).payment.status, 'paid', 'paid');
  });
  await check('a mid-job payment request is paid once, by its own reference', async () => {
    const J = await mkJob(ada, 10000, { stage: 'in_progress' });
    const ref = `${J}-PTEST1`;
    await ContactInquiry.updateOne({ trackingCode: J }, { $push: { paymentRequests: {
      _id: new mongoose.Types.ObjectId(), purpose: 'materials', amount: 62000, status: 'awaiting_payment', items: [],
      charge: { reference: ref, requestedAt: new Date() },
    } } });
    const r = await confirmBy({ kind: 'request', target: ref, amount: '62000', senderName: 'OKAFOR CHIEF', bankReference: 'FT-REQ-1' });
    eq(r.code, 200, r.error && r.error.message);
    const j = await job(J);
    const pr = j.paymentRequests.find((x) => x.charge.reference === ref);
    eq(pr.status, 'paid', 'paid');
    eq(pr.charge.gatewayReference, r.body.data.payment.reference, 'by this transfer');
    eq(j.payment.status, 'pending', 'the job\'s own bill is untouched');
    const again = await requestCtl.settleRequest(ref, { channel: 'card', gatewayReference: 'CARD-LATE' });
    eq(again.settledNow, false, 'a late card payment does not pay it again');
  });

  /* ════════════════════════════════════════════════════════════════════ */
  console.log('\nJ. What staff and clients see');
  await check('the staff queue lists what was sent, what is waiting, what is held', async () => {
    const r = await call(settingsCtl.manualQueue, { admin: ADMIN });
    eq(r.code, 200, r.error && r.error.message);
    const d = r.body.data;
    eq(d.mode, 'manual', 'mode');
    yes(Array.isArray(d.sent) && Array.isArray(d.waiting) && d.held.length >= 1 && d.recent.length >= 1, 'all four lists');
    yes(d.waiting.every((w) => 'payerName' in w), 'each with the name to look for');
  });
  await check('the history lists every payment with its steps, and no account numbers', async () => {
    const r = await call(transferCtl.listTransfers, { client: ada });
    eq(r.code, 200, 'ok');
    const rows = r.body.data.payments;
    yes(rows.length >= 5, `${rows.length} rows`);
    yes(rows.every((x) => x.account === null && Array.isArray(x.timeline)), 'no account, a timeline each');
  });
  await check('with Paystack back on, nobody is shown the company account', async () => {
    const J = await mkJob(ada, 4000);
    const s = await startFor(ada, { purpose: 'job', code: J });
    eq((await call(settingsCtl.setPaystack, { admin: ADMIN, body: { on: true } })).code, 200, 'switched on');
    const v = (await call(transferCtl.getTransfer, { client: ada, params: { ref: s.body.data.reference } })).body.data;
    eq(v.account, null, 'no account');
    yes(v.manual.canMarkSent, 'but somebody who already sent it can still say so');
    eq(v.headline, 'Pay online instead', 'words');
    const view = await call(paymentCtl.getPaymentStatus, { params: { code: J } });
    eq(view.body.data.payment.manual, null, 'the booking does not show it either');
    await call(settingsCtl.setPaystack, { admin: ADMIN, body: { on: false } });
  });
  await check('Paystack back on: an unpaid booking gets a Paystack checkout, unless its transfer was sent', async () => {
    /* Fake Paystack's checkout for this one check: the real call would
       leave the machine. The dedicated account is best effort and left to
       fail, as it may in production. */
    const made = [];
    paystack.initializeTransaction = async ({ reference }) => { made.push(reference); return { authorization_url: `https://checkout.paystack.com/${reference}` }; };
    paystack.createCustomer = async () => { throw new Error('dedicated accounts are not part of this check'); };
    const unpaid = await mkJob(ada, 5000);
    const sentJob = await mkJob(ada, 6000);
    const s2 = await startFor(ada, { purpose: 'job', code: sentJob });
    eq((await sent(ada, s2.body.data.reference)).code, 200, 'the client said they sent one');
    eq((await call(settingsCtl.setPaystack, { admin: ADMIN, body: { on: true } })).code, 200, 'switched on');
    /* The backfill runs after the switch answers: wait for it. */
    let j = null;
    for (let i = 0; i < 40; i += 1) {
      j = await job(unpaid);
      if (j.payment && j.payment.checkoutUrl) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    eq(j.payment.provider, 'paystack', 'the unpaid booking moved to Paystack');
    yes(/^https:\/\/checkout\.paystack\.com\//.test(j.payment.checkoutUrl || ''), 'with a Paystack checkout');
    const view = (await call(paymentCtl.getPaymentStatus, { params: { code: unpaid } })).body.data.payment;
    eq(view.method, 'paystack', 'the client is told to pay through Paystack');
    yes(/^https:\/\/checkout\.paystack\.com\//.test(view.checkoutUrl || ''), 'and handed that checkout');
    eq(view.manual, null, 'and not the company account');
    const sj = await job(sentJob);
    eq(sj.payment.provider, 'manual', 'the booking whose transfer was sent is left for staff');
    yes(!sj.payment.checkoutUrl, 'with no checkout, so nobody pays twice');
    yes(!made.some((r) => r.startsWith(sentJob)), 'Paystack was never asked for it');
    await call(settingsCtl.setPaystack, { admin: ADMIN, body: { on: false } });
  });
  await check('no log line carries the company account number or a payer\'s name', async () => {
    const bad = LOG.find((l) => /5012345678/.test(l) || /Okafor Chief|OKAFOR CHIEF/.test(l) || /Tunde Bakare/.test(l));
    yes(!bad, `leaked in: ${bad}`);
  });
  await check('no push carries an amount or a name (rule 5)', () => {
    const bad = PUSHES.find((p) => /₦|\d{3,}|Okafor|Chief/.test(`${p.title} ${p.body}`));
    yes(!bad, `leaked in: ${bad && bad.body}`);
  });
  await check('nothing closed still holds an open key', async () => {
    eq(await PaymentAttempt.countDocuments({ status: { $nin: ['initiating', 'pending', 'processing'] }, openKey: { $type: 'string' } }), 0, 'leaked openKey');
  });

  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(async (e) => {
  console.log(`CRASHED: ${e && e.stack}`);
  try { await mongoose.disconnect(); } catch (_) { /* nothing */ }
  process.exit(1);
});
