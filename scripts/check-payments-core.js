// scripts/check-payments-core.js — the payments core against a REAL MongoDB
// replica set (transactions on), with Paystack replaced by a scripted fake.
//
// Run:  MONGO_TEST_URI='mongodb://127.0.0.1:27027/ebt_payments_check?replicaSet=rs0&directConnection=true' \
//       node scripts/check-payments-core.js
// (docs/PAYMENTS-RUNBOOK.md, "Running the payments checks", shows how to start
// a one-node replica set in Docker.) Without a reachable replica set this
// prints BLOCKED and exits 2: it never reports a check it did not run.
//
// It uses its own database, drops it first and last, and never talks to
// Paystack: every Paystack call goes to the fake below. No real money, no
// production credentials.

'use strict';

process.env.NODE_ENV = 'test';
process.env.PAYSTACK_SECRET_KEY = 'sk_test_payments_core_only';
process.env.PAYSTACK_TRANSFER_ENABLED = 'true';
process.env.EBUPAY_ALLOWED_EMAILS = 'owner@example.com';
delete process.env.PAYMENT_SURPLUS_POLICY;

const crypto = require('crypto');
const path = require('path');
const mongoose = require('mongoose');

const ROOT = path.resolve(__dirname, '..');
const req = (p) => require(path.join(ROOT, p));

const URI = process.env.MONGO_TEST_URI
  || 'mongodb://127.0.0.1:27027/ebt_payments_check?replicaSet=rs0&directConnection=true';

/* ── Quiet, and watch what would be raised ─────────────────────────────── */
const logger = req('utils/logger');
const LOG = [];
['info', 'warn', 'debug', 'error', 'http'].forEach((k) => { logger[k] = (m) => LOG.push(`${k.toUpperCase()} ${m}`); });
const email = req('utils/email');
const ALERTS = [];
email.sendPaymentsAlertEmail = async (x) => { ALERTS.push(x); };
email.emailEnabled = () => false;
const push = req('utils/push');
const PUSHES = [];
push.notifyClient = async (id, m) => { PUSHES.push(m); return { sent: 0 }; };
push.notifyWorker = async () => ({ sent: 0 });
push.notifyBooking = async () => ({ sent: 0 });
const clientNotify = req('utils/clientNotify');
clientNotify.notifyClientEventInBackground = () => {};

/* ── The fake Paystack ─────────────────────────────────────────────────── */
const paystack = req('utils/paystack');
const PS = {
  calls: { charge: 0, check: 0, verify: 0, refund: 0, listRefunds: 0 },
  chargeMode: 'ok',        // ok | timeout | refuse | busy | badnumber | expired | pending
  checkMode: 'ok',         // ok | notfound | timeout
  verifyMode: 'ok',        // ok | timeout
  refundMode: 'ok',        // ok | timeout | refuse
  tx: new Map(),           // reference -> { status, amount, currency, id }
  charges: new Map(),      // reference -> charge answer
  refunds: [],
  nextId: 9000,
};
const netErr = () => Object.assign(new Error('Paystack did not answer (timeout)'), { uncertain: true, status: 0 });
const httpErr = (status, msg) => Object.assign(new Error(msg), { status, paystackMessage: msg, uncertain: status >= 500, rateLimited: status === 429 });
paystack.chargeBankTransfer = async ({ amountKobo, reference }) => {
  PS.calls.charge += 1;
  const answer = {
    status: 'pending_bank_transfer', display_text: 'Please make a transfer', reference,
    account_name: 'PAYSTACK CHECKOUT', account_number: '0123456789',
    bank: { slug: 'test-bank', name: 'Test Bank', id: 1 },
    account_expires_at: new Date(Date.now() + 30 * 60000).toISOString(),
  };
  if (PS.chargeMode === 'badnumber') answer.account_number = '12345';
  if (PS.chargeMode === 'expired') answer.account_expires_at = new Date(Date.now() - 1000).toISOString();
  PS.charges.set(reference, answer);
  PS.tx.set(reference, { status: 'ongoing', amount: amountKobo, currency: 'NGN', id: PS.nextId++, reference });
  if (PS.chargeMode === 'timeout') throw netErr();
  if (PS.chargeMode === 'refuse') { PS.charges.delete(reference); PS.tx.delete(reference); throw httpErr(400, 'Channel not active'); }
  if (PS.chargeMode === 'busy') { PS.charges.delete(reference); PS.tx.delete(reference); throw httpErr(429, 'Too many requests'); }
  if (PS.chargeMode === 'pending') return { status: 'pending', reference };
  return answer;
};
paystack.checkCharge = async (reference) => {
  PS.calls.check += 1;
  if (PS.checkMode === 'timeout') throw netErr();
  if (PS.checkMode === 'notfound' || !PS.charges.has(reference)) throw httpErr(404, 'Charge not found');
  return PS.charges.get(reference);
};
paystack.verifyTransaction = async (reference) => {
  PS.calls.verify += 1;
  if (PS.verifyMode === 'timeout') throw netErr();
  const t = PS.tx.get(reference);
  if (!t) throw httpErr(400, 'Transaction reference not found');
  return { ...t, reference, fees: 10000 };
};
paystack.createRefund = async ({ transaction, amountKobo }) => {
  PS.calls.refund += 1;
  if (PS.refundMode === 'timeout') throw netErr();
  if (PS.refundMode === 'refuse') throw httpErr(400, 'Refund not possible');
  const r = { id: PS.nextId++, transaction, amount: amountKobo, status: 'pending', createdAt: new Date().toISOString() };
  PS.refunds.push(r);
  return r;
};
paystack.listRefunds = async ({ transaction }) => {
  PS.calls.listRefunds += 1;
  return PS.refunds.filter((r) => String(r.transaction) === String(transaction));
};
/** The customer sends money: Paystack's transaction becomes a success. */
function pay(reference, amountKobo, { currency = 'NGN' } = {}) {
  const t = PS.tx.get(reference);
  if (!t) throw new Error(`no fake charge ${reference}`);
  Object.assign(t, { status: 'success', amount: amountKobo, currency });
  return { event: 'charge.success', data: { id: t.id, reference, amount: amountKobo, currency, status: 'success', channel: 'bank_transfer' } };
}

/* ── The code under test (after the fakes are in place) ───────────────── */
const PaymentAttempt = req('models/PaymentAttempt');
const WebhookEvent = req('models/WebhookEvent');
const Wallet = req('models/Wallet');
const WalletEntry = req('models/WalletEntry');
const Client = req('models/Client');
const ShopOrder = req('models/ShopOrder');
const ContactInquiry = req('models/ContactInquiry');
const S = req('utils/payments/states');
const { decide, applyVerified } = req('utils/payments/settle');
const transfers = req('utils/payments/transfers');
const { viewFor } = req('utils/payments/attempts');
const webhooks = req('utils/payments/webhooks');
const review = req('utils/payments/review');
const refunds = req('utils/payments/refunds');
const reconcile = req('utils/payments/reconcile');
const walletEngine = req('utils/wallet');
const { txnStatus } = req('utils/payments/txn');
const transferCtl = req('controllers/transferController');
const paymentCtl = req('controllers/paymentController');

/* ── A tiny harness ────────────────────────────────────────────────────── */
let passed = 0; let failed = 0;
const results = [];
async function check(name, fn) {
  try {
    await fn();
    passed += 1; results.push(['PASS', name]);
    console.log(`  ok    ${name}`);
  } catch (e) {
    failed += 1; results.push(['FAIL', name]);
    console.log(`  FAIL  ${name}\n        ${e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n        ') : e}`);
  }
}
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }
function yes(v, msg) { if (!v) throw new Error(msg); }

/* ── Fixtures, written raw (the real documents' required fields belong to
      flows this check is not about) ─────────────────────────────────────── */
let seq = 0;
const code6 = () => { seq += 1; return String(seq).padStart(6, '0').replace(/^0/, 'A'); };
async function mkClient(emailAddr, verified = true) {
  const _id = new mongoose.Types.ObjectId();
  await Client.collection.insertOne({ _id, email: emailAddr, fullName: 'Test Client', emailVerifiedAt: verified ? new Date() : null, createdAt: new Date() });
  return Client.findById(_id);
}
async function mkOrder(client, totalNaira, over = {}) {
  const number = `EBS-${code6()}`;
  await ShopOrder.collection.insertOne({
    number, client: client._id, totalNaira, subtotalNaira: totalNaira, deliveryNaira: 0,
    status: 'pending_payment', payment: { status: 'unpaid', reference: `EBUS-${number}` }, items: [], stockHeld: true,
    history: [], createdAt: new Date(), ...over,
  });
  return number;
}
async function mkJob(client, amountNaira, over = {}) {
  const trackingCode = `EBU-${code6()}`;
  await ContactInquiry.collection.insertOne({
    trackingCode, email: client.email, name: 'Test Client', stage: 'awaiting_payment', status: 'in-progress',
    payment: { status: 'pending', amount: amountNaira, reference: `${trackingCode}-CARD1`, provider: 'paystack' },
    stageTimes: {}, isDeleted: false, createdAt: new Date(), ...over,
  });
  return trackingCode;
}
function fakeRes() {
  const r = { code: 200, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.sendStatus = (c) => { r.code = c; return r; };
  return r;
}
async function start(client, body) {
  const res = fakeRes();
  let err = null;
  await transferCtl.startTransfer({ client, body, query: {}, params: {} }, res, (e) => { err = e; });
  if (err) throw err;
  return res;
}
async function poll(client, ref, check = false) {
  const res = fakeRes();
  let err = null;
  await transferCtl.getTransfer({ client, params: { ref }, query: check ? { check: '1' } : {} }, res, (e) => { err = e; });
  if (err) throw err;
  return res;
}
const signed = (obj) => {
  const raw = Buffer.from(JSON.stringify(obj));
  return { raw, sig: crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(raw).digest('hex') };
};
async function deliver(obj, { sig } = {}) {
  const s = signed(obj);
  const res = fakeRes();
  await paymentCtl.handleWebhook({ body: s.raw, headers: { 'x-paystack-signature': sig === undefined ? s.sig : sig } }, res);
  return res;
}
/** Wait for the background processing a delivery starts. */
async function settleDown() {
  for (let i = 0; i < 50; i += 1) {
    const busy = await WebhookEvent.countDocuments({ status: { $in: ['received', 'processing'] } });
    if (!busy) return;
    await new Promise((r) => setTimeout(r, 40));
  }
}
const attempt = (ref) => PaymentAttempt.findOne({ reference: ref });
async function backdate(ref, ms) {
  const a = await attempt(ref);
  await PaymentAttempt.collection.updateOne({ _id: a._id }, {
    $set: { createdAt: new Date(Date.now() - ms), 'reconcile.lastCheckedAt': new Date(Date.now() - ms), 'reconcile.nextCheckAt': new Date(Date.now() - 1000) },
  });
}
async function drift() {
  const ws = await Wallet.find({}).lean();
  for (const w of ws) {
    const ledger = await walletEngine.deriveBalanceKobo(w._id);
    if (ledger !== w.balanceKobo) return `${w._id}: balance ${w.balanceKobo} vs ledger ${ledger}`;
  }
  return null;
}
async function balanceOf(client) {
  const w = await Wallet.findOne({ client: client._id }).lean();
  return w ? w.balanceKobo : 0;
}

(async () => {
  try {
    await mongoose.connect(URI, { serverSelectionTimeoutMS: 4000 });
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    if (!hello.setName) throw new Error('not a replica set');
  } catch (e) {
    console.log(`BLOCKED: no MongoDB replica set at ${URI.replace(/\/\/[^@]*@/, '//***@')} (${e.message}).`);
    console.log('Nothing was run. See docs/PAYMENTS-RUNBOOK.md, "Running the payments checks".');
    process.exit(2);
  }
  await mongoose.connection.db.dropDatabase();
  await Promise.all([PaymentAttempt, WebhookEvent, Wallet, WalletEntry, Client, ShopOrder, ContactInquiry].map((m) => m.syncIndexes()));

  const owner = await mkClient('owner@example.com');
  const other = await mkClient('someone@example.com');
  const unverifiedOwner = await mkClient('owner@example.com.unverified', false);

  console.log('\nA. The state table and the decision (pure)');
  await check('nothing leaves rejected or refunded; paid only to refund_pending', async () => {
    eq(S.TRANSITIONS.rejected.length, 0, 'rejected moves');
    eq(S.TRANSITIONS.refunded.length, 0, 'refunded moves');
    eq(JSON.stringify(S.TRANSITIONS.paid), '["refund_pending"]', 'paid moves');
    yes(!S.canTransition('expired', 'pending'), 'expired went back to pending');
    yes(!S.canTransition('paid', 'rejected'), 'a late failure could reverse a verified success');
  });
  await check('a bill is never settled with less than it costs, and money is never in two places', async () => {
    const bill = { exists: true, dueKobo: 500000, paid: false, paidByThis: false, payable: true };
    const cases = [
      [499999, false], [499999, true], [500000, false], [500001, false], [500001, true], [1, false],
    ];
    for (const [got, mayCredit] of cases) {
      const p = decide({ purpose: 'order', expectedKobo: 500000, receivedKobo: got, currency: 'NGN', bill, mayCredit });
      if (got < 500000) eq(p.applyKobo, 0, `short ${got} applied`);
      eq((p.applyKobo || 0) + p.walletKobo + p.heldKobo, got, `money for ${got}/${mayCredit} does not add up`);
      yes(!(p.walletKobo > 0 && p.heldKobo > 0), 'money credited and held at once');
    }
    const w = decide({ purpose: 'order', expectedKobo: 1, receivedKobo: 100, currency: 'USD', bill, mayCredit: true });
    eq(w.code, 'WRONG_CURRENCY', 'a dollar payment was not held');
    eq(w.walletKobo, 0, 'a dollar payment was credited as naira');
  });

  console.log('\nB. Who may start a transfer (the pilot gate)');
  await check('somebody not on EBUPAY_ALLOWED_EMAILS is told to pay by card (503 TRANSFER_UNAVAILABLE)', async () => {
    const before = PS.calls.charge;
    const r = await start(other, { purpose: 'wallet', amount: 5000 });
    eq(r.code, 503, 'status'); eq(r.body.code, 'TRANSFER_UNAVAILABLE', 'code');
    eq(PS.calls.charge, before, 'Paystack was asked anyway');
  });
  await check('an UNVERIFIED address on the list is not enough', async () => {
    const c = await mkClient('owner2@example.com', false);
    process.env.EBUPAY_ALLOWED_EMAILS = 'owner@example.com,owner2@example.com';
    const r = await start(c, { purpose: 'wallet', amount: 5000 });
    process.env.EBUPAY_ALLOWED_EMAILS = 'owner@example.com';
    eq(r.code, 503, 'an unverified address got an account');
  });
  await check('with PAYSTACK_TRANSFER_ENABLED off, even the owner is offered card', async () => {
    process.env.PAYSTACK_TRANSFER_ENABLED = 'false';
    const r = await start(owner, { purpose: 'wallet', amount: 5000 });
    process.env.PAYSTACK_TRANSFER_ENABLED = 'true';
    eq(r.code, 503, 'status');
  });
  void unverifiedOwner;

  console.log('\nC. Starting one');
  let topRef;
  await check('a top-up gets ONE account, at the server-side amount, under our reference', async () => {
    const before = PS.calls.charge;
    const r = await start(owner, { purpose: 'wallet', amount: 5000 });
    eq(r.code, 201, 'status'); eq(r.body.data.status, 'pending', 'state');
    eq(r.body.data.account.accountNumber, '0123456789', 'account shown');
    eq(r.body.data.amountKobo, 500000, 'amount');
    yes(/^EBUT-[A-Z0-9]{12}$/.test(r.body.data.reference), 'reference shape');
    eq(PS.calls.charge, before + 1, 'Paystack calls');
    topRef = r.body.data.reference;
  });
  await check('coming back to the same top-up shows the same account, without asking Paystack again', async () => {
    const before = PS.calls.charge;
    const r = await start(owner, { purpose: 'wallet', amount: 5000 });
    eq(r.code, 200, 'status'); eq(r.body.data.reference, topRef, 'a second account for the same top-up');
    eq(PS.calls.charge, before, 'Paystack was asked again');
  });
  await check('five taps at once on a new bill make ONE account', async () => {
    const order = await mkOrder(owner, 12000);
    const before = PS.calls.charge;
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => start(owner, { purpose: 'order', order, amount: 1 })));
    const refs = new Set(rs.map((r) => r.body.data && r.body.data.reference));
    eq(refs.size, 1, 'distinct attempts');
    eq(PS.calls.charge - before, 1, 'Paystack charges');
    eq(rs[0].body.data.amountKobo, 1200000, 'the order total, not the body amount');
    eq(await PaymentAttempt.countDocuments({ purpose: 'order', target: order }), 1, 'attempt rows');
  });
  await check('a booking is charged its bill; a cancelled one cannot be paid', async () => {
    const j = await mkJob(owner, 7500);
    const r = await start(owner, { purpose: 'job', code: j });
    eq(r.body.data.amountKobo, 750000, 'job amount');
    const c = await mkJob(owner, 7500, { stage: 'cancelled' });
    const r2 = await start(owner, { purpose: 'job', code: c });
    eq(r2.code, 409, 'a cancelled booking got an account');
  });
  await check('somebody else\'s order or booking is not found (and the answer is the same)', async () => {
    const o = await mkOrder(other, 5000);
    const r = await start(owner, { purpose: 'order', order: o });
    eq(r.code, 404, 'status');
  });
  await check('a Paystack TIMEOUT keeps the attempt and never asks for a second account', async () => {
    PS.chargeMode = 'timeout';
    const before = PS.calls.charge;
    const r = await start(owner, { purpose: 'wallet', amount: 3000 });
    PS.chargeMode = 'ok';
    eq(r.code, 202, 'status'); eq(r.body.data.status, 'initiating', 'state'); eq(r.body.data.account, null, 'an account shown');
    const again = await start(owner, { purpose: 'wallet', amount: 3000 });
    eq(again.body.data.reference, r.body.data.reference, 'a second attempt');
    eq(PS.calls.charge - before, 1, 'Paystack asked twice');
    // Too soon to check: nothing asked.
    const checks = PS.calls.check;
    await poll(owner, r.body.data.reference);
    eq(PS.calls.check, checks, 'checked the charge before ten seconds');
    await backdate(r.body.data.reference, 15000);
    const p = await poll(owner, r.body.data.reference);
    eq(p.body.data.status, 'pending', 'the account Paystack did make was not picked up');
    eq(p.body.data.account.accountNumber, '0123456789', 'account');
    eq(PS.calls.charge - before, 1, 'Paystack charged again');
  });
  await check('a timed-out charge Paystack never received is rejected, and the client can start again', async () => {
    PS.chargeMode = 'timeout';
    const r = await start(owner, { purpose: 'wallet', amount: 3500 });
    PS.chargeMode = 'ok';
    PS.charges.delete(r.body.data.reference);
    await backdate(r.body.data.reference, 15000);
    const p = await poll(owner, r.body.data.reference);
    eq(p.body.data.status, 'rejected', 'state'); eq(p.body.data.canRestart, true, 'restart offered');
    const again = await start(owner, { purpose: 'wallet', amount: 3500 });
    yes(again.body.data.reference !== r.body.data.reference, 'restart reused a dead attempt');
  });
  await check('Paystack refusing (channel off) or busy (429) is a 503 with a card fallback, and the attempt is closed', async () => {
    PS.chargeMode = 'refuse';
    const r = await start(owner, { purpose: 'wallet', amount: 4000 });
    eq(r.code, 503, 'status'); eq(r.body.code, 'TRANSFER_UNAVAILABLE', 'code');
    PS.chargeMode = 'busy';
    const b = await start(owner, { purpose: 'wallet', amount: 4100 });
    yes(/in a minute/.test(b.body.message), 'busy message');
    PS.chargeMode = 'ok';
    eq(await PaymentAttempt.countDocuments({ status: 'rejected', 'error.code': { $in: ['PROVIDER_REFUSED', 'PROVIDER_BUSY'] } }), 2, 'closed attempts');
  });
  await check('an account we cannot trust (bad number, already expired) is never shown', async () => {
    PS.chargeMode = 'badnumber';
    const r = await start(owner, { purpose: 'wallet', amount: 4200 });
    PS.chargeMode = 'expired';
    const r2 = await start(owner, { purpose: 'wallet', amount: 4300 });
    PS.chargeMode = 'ok';
    eq(r.code, 503, 'bad number'); eq(r2.code, 503, 'expired');
    eq(await PaymentAttempt.countDocuments({ 'error.code': { $in: ['MALFORMED_ACCOUNT', 'ALREADY_EXPIRED'] } }), 2, 'recorded');
  });

  console.log('\nD. The webhook');
  await check('a bad signature is refused with 401 and nothing is stored', async () => {
    const before = await WebhookEvent.countDocuments();
    const r = await deliver({ event: 'charge.success', data: { reference: topRef, amount: 500000 } }, { sig: 'deadbeef' });
    eq(r.code, 401, 'status'); eq(await WebhookEvent.countDocuments(), before, 'stored');
  });
  await check('a verified transfer is stored, acknowledged, and credits EBUPAY exactly once however often it arrives', async () => {
    const ev = pay(topRef, 500000);
    const before = await balanceOf(owner);
    const rs = await Promise.all([deliver(ev), deliver(ev), deliver(ev)]);
    rs.forEach((r) => eq(r.code, 200, 'ack'));
    await settleDown();
    eq(await WebhookEvent.countDocuments({ reference: topRef }), 1, 'event rows');
    eq(await balanceOf(owner) - before, 500000, 'credited');
    const a = await attempt(topRef);
    eq(a.status, 'paid', 'state'); eq(a.settlement.walletKobo, 500000, 'settlement');
    eq(await WalletEntry.countDocuments({ reference: `PSK:${topRef}` }), 1, 'ledger rows');
    eq(txnStatus().supported, true, 'transactions were not used');
  });
  await check('the page and the webhook racing on one payment settle it once', async () => {
    const r = await start(owner, { purpose: 'wallet', amount: 2000 });
    const ref = r.body.data.reference;
    const ev = pay(ref, 200000);
    const before = await balanceOf(owner);
    await Promise.all([deliver(ev), poll(owner, ref, true), poll(owner, ref, true),
      applyVerified((await attempt(ref))._id, { ...PS.tx.get(ref), reference: ref })]);
    await settleDown();
    for (let i = 0; i < 3 && (await attempt(ref)).status !== 'paid'; i += 1) {
      await backdate(ref, 10000); await poll(owner, ref, true);
    }
    eq((await attempt(ref)).status, 'paid', 'state');
    eq(await balanceOf(owner) - before, 200000, 'credited');
  });
  await check('an event Paystack\'s verify does not confirm is not applied', async () => {
    const r = await start(owner, { purpose: 'wallet', amount: 2100 });
    const ref = r.body.data.reference;
    const ev = { event: 'charge.success', data: { id: 1, reference: ref, amount: 210000, currency: 'NGN', status: 'success' } };
    await deliver(ev); await settleDown();
    const row = await WebhookEvent.findOne({ reference: ref });
    yes(/not_success_on_verify/.test(row.outcome), `outcome ${row.outcome}`);
    eq((await attempt(ref)).status, 'pending', 'applied anyway');
  });
  await check('verify failing is retried with backoff, then applied', async () => {
    const r = await start(owner, { purpose: 'wallet', amount: 2200 });
    const ref = r.body.data.reference;
    const ev = pay(ref, 220000);
    PS.verifyMode = 'timeout';
    await deliver(ev); await settleDown();
    let row = await WebhookEvent.findOne({ reference: ref });
    eq(row.status, 'failed', 'state after a failed verify'); yes(row.nextAttemptAt > new Date(), 'no backoff');
    PS.verifyMode = 'ok';
    await WebhookEvent.updateOne({ _id: row._id }, { $set: { nextAttemptAt: new Date(Date.now() - 1000) } });
    await webhooks.processDue();
    row = await WebhookEvent.findById(row._id);
    eq(row.status, 'processed', 'not retried'); eq((await attempt(ref)).status, 'paid', 'attempt');
  });
  await check('an event stored and then abandoned mid-way (a restart) is picked up by the sweep', async () => {
    const r = await start(owner, { purpose: 'wallet', amount: 2300 });
    const ref = r.body.data.reference;
    const ev = pay(ref, 230000);
    const { doc } = await webhooks.ingest(ev);
    await WebhookEvent.updateOne({ _id: doc._id }, { $set: { status: 'processing', lockUntil: new Date(Date.now() - 1000) } });
    await reconcile.sweep();
    eq((await WebhookEvent.findById(doc._id)).status, 'processed', 'event');
    eq((await attempt(ref)).status, 'paid', 'attempt');
  });
  await check('if the event cannot be stored, Paystack is answered 500 (so it retries)', async () => {
    const orig = WebhookEvent.create;
    WebhookEvent.create = async () => { throw new Error('disk full'); };
    const r = await deliver({ event: 'charge.success', data: { id: 77, reference: 'EBUT-ZZZZZZZZZZZZ', amount: 100 } });
    WebhookEvent.create = orig;
    eq(r.code, 500, 'status');
  });
  await check('a payment under our reference with no attempt is held for review, not guessed', async () => {
    const ref = 'EBUT-UNMATCHED2345';
    PS.tx.set(ref, { status: 'success', amount: 99900, currency: 'NGN', id: PS.nextId++, reference: ref });
    await deliver({ event: 'charge.success', data: { id: PS.tx.get(ref).id, reference: ref, amount: 99900 } });
    await settleDown();
    const a = await PaymentAttempt.findOne({ 'review.code': 'UNMATCHED', providerReference: ref });
    yes(a, 'not recorded'); eq(a.status, 'review_required', 'state'); eq(a.settlement.heldKobo, 99900, 'held');
  });
  await check('bank.transfer.rejected (wrong amount) is noted, nothing moves, and the account stays payable', async () => {
    const r = await start(owner, { purpose: 'wallet', amount: 2400 });
    const ref = r.body.data.reference;
    await deliver({ event: 'bank.transfer.rejected', data: { reference: ref, amount: 100000 } });
    await settleDown();
    const p = await poll(owner, ref);
    eq(p.body.data.status, 'pending', 'state'); yes(p.body.data.account, 'account hidden');
    yes(/did not accept/.test(p.body.data.headline), `headline ${p.body.data.headline}`);
  });
  await check('an event we do not handle is acknowledged and ignored', async () => {
    const r = await deliver({ event: 'subscription.create', data: { id: 5 } });
    await settleDown();
    eq(r.code, 200, 'status');
  });

  console.log('\nE. Where the money goes');
  await check('a top-up of a different amount is HELD (default policy), not credited', async () => {
    const r = await start(owner, { purpose: 'wallet', amount: 1000 });
    const ref = r.body.data.reference;
    const before = await balanceOf(owner);
    await deliver(pay(ref, 150000)); await settleDown();
    const a = await attempt(ref);
    eq(a.status, 'review_required', 'state'); eq(a.review.code, 'OVERPAID', 'code');
    eq(a.settlement.heldKobo, 150000, 'held'); eq(await balanceOf(owner), before, 'credited');
    yes(ALERTS.some((x) => (x.lines || []).join(' ').includes(ref)), 'no alert raised');
    yes(!viewFor(a).account, 'account still shown after settling');
  });
  await check('with PAYMENT_SURPLUS_POLICY=wallet, the same goes to EBUPAY', async () => {
    process.env.PAYMENT_SURPLUS_POLICY = 'wallet';
    const r = await start(owner, { purpose: 'wallet', amount: 1100 });
    const ref = r.body.data.reference;
    const before = await balanceOf(owner);
    await deliver(pay(ref, 100000)); await settleDown();
    delete process.env.PAYMENT_SURPLUS_POLICY;
    const a = await attempt(ref);
    eq(a.status, 'paid', 'state'); eq(await balanceOf(owner) - before, 100000, 'credited');
  });
  await check('an order paid exactly is paid by this transfer', async () => {
    const order = await mkOrder(owner, 8000);
    const r = await start(owner, { purpose: 'order', order });
    await deliver(pay(r.body.data.reference, 800000)); await settleDown();
    const o = await ShopOrder.findOne({ number: order }).lean();
    eq(o.payment.status, 'paid', 'order'); eq(o.payment.gatewayReference, r.body.data.reference, 'paid by');
    eq((await attempt(r.body.data.reference)).status, 'paid', 'attempt');
  });
  await check('an order overpaid is paid, and only the excess is held', async () => {
    const order = await mkOrder(owner, 8000);
    const r = await start(owner, { purpose: 'order', order });
    await deliver(pay(r.body.data.reference, 900000)); await settleDown();
    const a = await attempt(r.body.data.reference);
    eq((await ShopOrder.findOne({ number: order }).lean()).payment.status, 'paid', 'order');
    eq(a.status, 'review_required', 'state'); eq(a.settlement.appliedKobo, 800000, 'applied'); eq(a.settlement.heldKobo, 100000, 'held');
  });
  await check('an order UNDERPAID stays unpaid and all of it is held', async () => {
    const order = await mkOrder(owner, 8000);
    const r = await start(owner, { purpose: 'order', order });
    await deliver(pay(r.body.data.reference, 700000)); await settleDown();
    const a = await attempt(r.body.data.reference);
    eq((await ShopOrder.findOne({ number: order }).lean()).payment.status, 'unpaid', 'a short payment paid the order');
    eq(a.review.code, 'UNDERPAID', 'code'); eq(a.settlement.heldKobo, 700000, 'held'); eq(a.settlement.appliedKobo, 0, 'applied');
  });
  await check('a booking paid by card first: the transfer is held, the booking is not paid twice', async () => {
    const j = await mkJob(owner, 6000);
    const r = await start(owner, { purpose: 'job', code: j });
    await deliver({ event: 'charge.success', data: { id: PS.nextId++, reference: `${j}-CARD1`, amount: 600000, currency: 'NGN', channel: 'card' } });
    await settleDown();
    const paidBy = (await ContactInquiry.findOne({ trackingCode: j }).lean()).payment.gatewayReference;
    await deliver(pay(r.body.data.reference, 600000)); await settleDown();
    const job = await ContactInquiry.findOne({ trackingCode: j }).lean();
    eq(job.payment.gatewayReference, paidBy, 'the receipt was rewritten');
    const a = await attempt(r.body.data.reference);
    eq(a.status, 'review_required', 'state'); eq(a.review.code, 'PAID_ELSEWHERE', 'code');
  });
  await check('a card payment and a transfer landing on one booking AT ONCE: exactly one pays it', async () => {
    const j = await mkJob(owner, 6100);
    const r = await start(owner, { purpose: 'job', code: j });
    const tEv = pay(r.body.data.reference, 610000);
    const cEv = { event: 'charge.success', data: { id: PS.nextId++, reference: `${j}-CARD1`, amount: 610000, currency: 'NGN', channel: 'card' } };
    await Promise.all([deliver(tEv), deliver(cEv)]); await settleDown();
    const held = await PaymentAttempt.countDocuments({ target: j, status: 'review_required', 'review.code': 'PAID_ELSEWHERE' });
    const t = await attempt(r.body.data.reference);
    const job = await ContactInquiry.findOne({ trackingCode: j }).lean();
    eq(job.payment.status, 'paid', 'job');
    if (job.payment.gatewayReference === r.body.data.reference) { eq(t.status, 'paid', 'transfer'); eq(held, 1, 'the card payment was not held'); } else { eq(t.status, 'review_required', 'transfer'); eq(held, 1, 'held rows'); }
  });
  await check('a booking cancelled before the money arrived is not marked paid; the money is held', async () => {
    const j = await mkJob(owner, 6200);
    const r = await start(owner, { purpose: 'job', code: j });
    await ContactInquiry.collection.updateOne({ trackingCode: j }, { $set: { stage: 'cancelled' } });
    await deliver(pay(r.body.data.reference, 620000)); await settleDown();
    eq((await ContactInquiry.findOne({ trackingCode: j }).lean()).payment.status, 'pending', 'a cancelled booking was paid');
    eq((await attempt(r.body.data.reference)).review.code, 'TARGET_NOT_PAYABLE', 'code');
  });
  await check('a payment in another currency is held, never treated as naira', async () => {
    const r = await start(owner, { purpose: 'wallet', amount: 1200 });
    const before = await balanceOf(owner);
    await deliver(pay(r.body.data.reference, 120000, { currency: 'USD' })); await settleDown();
    eq((await attempt(r.body.data.reference)).review.code, 'WRONG_CURRENCY', 'code');
    eq(await balanceOf(owner), before, 'credited');
  });
  await check('an account that expired, then a late success: it still lands', async () => {
    const r = await start(owner, { purpose: 'wallet', amount: 1300 });
    const ref = r.body.data.reference;
    const a = await attempt(ref);
    await PaymentAttempt.collection.updateOne({ _id: a._id }, { $set: { expiresAt: new Date(Date.now() - 60000) } });
    eq((await poll(owner, ref)).body.data.status, 'expired', 'not expired');
    eq((await poll(owner, ref)).body.data.account, null, 'expired account still shown');
    pay(ref, 130000);
    await backdate(ref, 120000);
    await reconcile.sweep();
    eq((await attempt(ref)).status, 'paid', 'a late success was lost');
  });
  await check('money arriving on an attempt Paystack failed is recorded separately, never dropped', async () => {
    const r = await start(owner, { purpose: 'wallet', amount: 1400 });
    const ref = r.body.data.reference;
    PS.tx.get(ref).status = 'failed';
    await backdate(ref, 10000);
    eq((await poll(owner, ref, true)).body.data.status, 'rejected', 'state');
    await deliver(pay(ref, 140000)); await settleDown();
    yes(await PaymentAttempt.findOne({ 'review.code': 'SUCCESS_AFTER_REJECTED' }), 'not recorded');
  });
  await check('a settle interrupted half-way (bill paid, attempt not recorded) finishes without paying twice', async () => {
    const order = await mkOrder(owner, 5000);
    const r = await start(owner, { purpose: 'order', order });
    const ref = r.body.data.reference;
    pay(ref, 500000);
    // The bill is paid by this reference, and the attempt is left with a lapsed lock.
    await ShopOrder.collection.updateOne({ number: order }, { $set: { status: 'paid', 'payment.status': 'paid', 'payment.gatewayReference': ref } });
    const a = await attempt(ref);
    await PaymentAttempt.collection.updateOne({ _id: a._id }, { $set: { receivedKobo: 500000, lockUntil: new Date(Date.now() - 1000), 'reconcile.lastCheckedAt': new Date(0) } });
    await reconcile.sweep();
    const done = await attempt(ref);
    eq(done.status, 'paid', 'state'); eq(done.settlement.appliedKobo, 500000, 'applied');
  });
  await check('a reused ledger reference with a different amount is refused (LEDGER_CONFLICT)', async () => {
    const w = await walletEngine.getOrCreateWallet(owner._id);
    await walletEngine.credit({ walletId: w._id, clientId: owner._id, amountKobo: 1000, reference: 'TEST:CONFLICT' });
    let code = null;
    try { await walletEngine.credit({ walletId: w._id, clientId: owner._id, amountKobo: 2000, reference: 'TEST:CONFLICT' }); } catch (e) { code = e.code; }
    eq(code, 'LEDGER_CONFLICT', 'conflict');
  });
  await check('a pending account that lapses becomes expired; one Paystack is confirming does not', async () => {
    const r = await start(owner, { purpose: 'wallet', amount: 1500 });
    const ref = r.body.data.reference;
    PS.tx.get(ref).status = 'processing';
    await backdate(ref, 10000);
    eq((await poll(owner, ref, true)).body.data.status, 'processing', 'processing');
    const a = await attempt(ref);
    await PaymentAttempt.collection.updateOne({ _id: a._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    eq((await poll(owner, ref)).body.data.status, 'processing', 'money being confirmed was given up on');
  });

  console.log('\nF. Card payments, as before, and what used to be dropped');
  await check('a card payment for a booking settles it (unchanged)', async () => {
    const j = await mkJob(owner, 3000);
    await deliver({ event: 'charge.success', data: { id: PS.nextId++, reference: `${j}-CARD1`, amount: 300000, currency: 'NGN', channel: 'card' } });
    await settleDown();
    const job = await ContactInquiry.findOne({ trackingCode: j }).lean();
    eq(job.payment.status, 'paid', 'job'); yes(job.payment.receiptNumber, 'receipt');
  });
  await check('a short card payment leaves the booking unpaid and is held (it used to be a log line)', async () => {
    const j = await mkJob(owner, 3000);
    await deliver({ event: 'charge.success', data: { id: PS.nextId++, reference: `${j}-CARD1`, amount: 100000, currency: 'NGN', channel: 'card' } });
    await settleDown();
    eq((await ContactInquiry.findOne({ trackingCode: j }).lean()).payment.status, 'pending', 'paid');
    yes(await PaymentAttempt.findOne({ target: j, 'review.code': 'UNDERPAID' }), 'not held');
  });
  await check('an overpaid card payment settles the booking and holds the excess', async () => {
    const j = await mkJob(owner, 3000);
    await deliver({ event: 'charge.success', data: { id: PS.nextId++, reference: `${j}-CARD1`, amount: 350000, currency: 'NGN', channel: 'card' } });
    await settleDown();
    eq((await ContactInquiry.findOne({ trackingCode: j }).lean()).payment.status, 'paid', 'job');
    const a = await PaymentAttempt.findOne({ target: j, 'review.code': 'OVERPAID' });
    yes(a, 'not held'); eq(a.settlement.heldKobo, 50000, 'held'); eq(a.settlement.appliedKobo, 300000, 'applied');
  });
  await check('a shop card payment pays the order; a second, different one is held', async () => {
    const order = await mkOrder(owner, 4000);
    const o = await ShopOrder.findOne({ number: order }).lean();
    await deliver({ event: 'charge.success', data: { id: PS.nextId++, reference: `EBUS-${order}`, amount: 400000, currency: 'NGN', channel: 'card', metadata: { orderId: String(o._id) } } });
    await settleDown();
    eq((await ShopOrder.findOne({ number: order }).lean()).payment.status, 'paid', 'order');
    await deliver({ event: 'charge.success', data: { id: PS.nextId++, reference: `EBUS-${order}-2`, amount: 400000, currency: 'NGN', channel: 'card', metadata: { orderId: String(o._id) } } });
    await settleDown();
    yes(await PaymentAttempt.findOne({ target: order, 'review.code': 'PAID_ELSEWHERE' }), 'second payment not held');
  });
  await check('an EBUW- top-up whose wallet cannot be found is held, never applied to a booking', async () => {
    await deliver({ event: 'charge.success', data: { id: PS.nextId++, reference: 'EBUW-NOWALLET1', amount: 250000, currency: 'NGN', channel: 'card', metadata: { walletId: String(new mongoose.Types.ObjectId()) } } });
    await settleDown();
    yes(await PaymentAttempt.findOne({ providerReference: 'EBUW-NOWALLET1', 'review.code': 'UNMATCHED' }), 'not held');
  });

  console.log('\nG. A person decides');
  const held = await PaymentAttempt.findOne({ status: 'review_required', purpose: 'wallet', client: owner._id, 'review.code': 'OVERPAID' });
  await check('crediting held money to EBUPAY happens once, with a fixed reference', async () => {
    const before = await balanceOf(owner);
    const outs = await Promise.all([1, 2, 3].map(() => review.creditToWallet(held, { admin: { email: 'admin@ebutech' }, note: 'checked' })));
    eq(outs.filter((o) => o.ok).length, 1, 'successful decisions');
    eq(await balanceOf(owner) - before, held.settlement.heldKobo, 'credited');
    eq(await WalletEntry.countDocuments({ reference: `RVW:${held.reference}` }), 1, 'ledger rows');
    const a = await attempt(held.reference);
    eq(a.status, 'paid', 'state'); eq(a.review.resolution, 'wallet_credit', 'resolution'); eq(a.settlement.heldKobo, 0, 'still held');
  });
  await check('held money for somebody without EBUPAY cannot be credited to a wallet', async () => {
    const a = await PaymentAttempt.create({ reference: 'EBUX-NOEBUPAY2345', client: other._id, purpose: 'wallet', expectedKobo: 1000,
      receivedKobo: 1000, status: 'review_required', settlement: { state: 'held', heldKobo: 1000 }, source: 'card_webhook', channel: 'card' });
    const out = await review.creditToWallet(a, { admin: { email: 'a' }, note: 'x' });
    yes(!out.ok && /does not have EBUPAY/.test(out.error), `answer ${JSON.stringify(out)}`);
  });
  const toRefund = await PaymentAttempt.findOne({ status: 'review_required', 'review.code': 'UNDERPAID', purpose: 'order' });
  await check('a refund is asked of Paystack once, and is "refunded" only when Paystack says processed', async () => {
    const before = PS.calls.refund;
    const outs = await Promise.all([1, 2].map(() => refunds.requestRefund(toRefund, { admin: { email: 'admin@ebutech' }, note: 'customer asked' })));
    eq(outs.filter((o) => o.ok).length, 1, 'requests accepted'); eq(PS.calls.refund - before, 1, 'Paystack refund calls');
    let a = await attempt(toRefund.reference);
    eq(a.status, 'refund_pending', 'state'); eq(viewFor(a).headline, 'Your refund is on its way', 'words');
    await deliver({ event: 'refund.processed', data: { id: Number(a.refund.providerRefundId), transaction_reference: a.reference, amount: a.refund.amountKobo, status: 'processed' } });
    await settleDown();
    a = await attempt(toRefund.reference);
    eq(a.status, 'refunded', 'state'); eq(a.settlement.refundedKobo, toRefund.settlement.heldKobo, 'refunded amount');
  });
  await check('a refund Paystack fails goes back to a person with an alert', async () => {
    const h = await PaymentAttempt.findOne({ status: 'review_required', 'review.code': 'WRONG_CURRENCY' });
    await refunds.requestRefund(h, { admin: { email: 'a' }, note: 'wrong currency' });
    const a = await attempt(h.reference);
    PS.refunds.find((x) => String(x.id) === a.refund.providerRefundId).status = 'failed';
    await deliver({ event: 'refund.failed', data: { id: Number(a.refund.providerRefundId), transaction_reference: a.reference, status: 'failed' } });
    await settleDown();
    eq((await attempt(h.reference)).status, 'review_required', 'state');
  });
  await check('a refund request that timed out is looked up, never sent twice', async () => {
    const h = await PaymentAttempt.findOne({ status: 'review_required', 'review.code': 'WRONG_CURRENCY' });
    PS.refundMode = 'timeout';
    const out = await refunds.requestRefund(h, { admin: { email: 'a' }, note: 'again' });
    PS.refundMode = 'ok';
    yes(out.ok && out.warning, 'no warning');
    const before = PS.calls.refund;
    await PaymentAttempt.collection.updateOne({ _id: h._id }, { $set: { 'refund.requestedAt': new Date(Date.now() - 20 * 60000) } });
    await reconcile.sweep();
    eq(PS.calls.refund, before, 'the refund was sent again');
    eq((await attempt(h.reference)).status, 'review_required', 'an unconfirmed refund was not returned to a person');
  });
  await check('a manual refund needs a reference', async () => {
    const h = await PaymentAttempt.findOne({ status: 'review_required' });
    const no = await refunds.recordManualRefund(h, { externalReference: '', admin: { email: 'a' }, note: 'x' });
    yes(!no.ok, 'accepted without a reference');
    const yesOut = await refunds.recordManualRefund(h, { externalReference: 'GTB-REF-0091', admin: { email: 'a' }, note: 'paid back by bank' });
    yes(yesOut.ok, yesOut.error); eq(yesOut.attempt.status, 'refunded', 'state');
  });

  console.log('\nH. The books');
  await check('every EBUPAY balance equals its ledger', async () => {
    const d = await drift();
    yes(!d, `drift ${d}`);
  });
  await check('no attempt holds a live account key after it closed', async () => {
    eq(await PaymentAttempt.countDocuments({ status: { $nin: S.OPEN }, openKey: { $type: 'string' } }), 0, 'leaked openKey');
  });
  await check('no log line carries a full account number or the secret key', async () => {
    const bad = LOG.find((l) => /0123456789/.test(l) || l.includes(process.env.PAYSTACK_SECRET_KEY));
    yes(!bad, `leaked in: ${bad}`);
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
