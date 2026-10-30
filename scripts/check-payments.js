// Drives the REAL payment handlers against stubbed models.
//
// This is the one part of the product where being wrong costs actual money, so
// the checks are about the properties that protect it rather than the happy
// path: a forged webhook cannot mark a job paid, a replayed one cannot pay
// twice, a short payment cannot settle a full invoice, and the amount charged
// comes from what the worker agreed rather than from anything a client sends.

process.env.NODE_ENV = 'test';
process.env.PAYSTACK_SECRET_KEY = 'sk_test_check_only';
const assert = require('assert');
const crypto = require('crypto');
const ROOT = require('path').resolve(__dirname, '..') + '/';

const logger = require(ROOT + 'utils/logger');
const logged = [];
['info', 'warn', 'debug'].forEach((k) => { logger[k] = (m) => logged.push(String(m)); });
logger.error = (m) => logged.push('ERROR ' + String(m));

const email = require(ROOT + 'utils/email');
email.emailEnabled = () => false;
const push = require(ROOT + 'utils/push');
push.notifyWorker = async () => ({ sent: 0 });
push.notifyBooking = async () => ({ sent: 0 });

const ContactInquiry = require(ROOT + 'models/ContactInquiry');
const Worker = require(ROOT + 'models/Worker');
Worker.updateOne = () => ({ catch: () => {} });

const paystack = require(ROOT + 'utils/paystack');
const payments = require(ROOT + 'controllers/paymentController');
const jobs = require(ROOT + 'controllers/workerJobController');

/* ── Stubs ─────────────────────────────────────────────────────────────────── */
let JOB = null;
let FOUND_BY = null;
ContactInquiry.findOne = async (q) => { FOUND_BY = q; return JOB; };
/* findById is awaited directly (settleJobAsPaid re-reading a job somebody
   else settled) and with .select() (the worker controller). */
ContactInquiry.findById = () => Object.assign(Promise.resolve(JOB), { select: async () => JOB });
/* THE ATOMIC CLAIM settleJobAsPaid makes: a conditional update that matches
   only while the job is not paid. Modelled faithfully, so a second settlement
   of the same job matches nothing, exactly as MongoDB would answer. */
const setPath = (doc, key, value) => {
  const parts = key.split('.');
  let o = doc;
  for (let i = 0; i < parts.length - 1; i += 1) { o[parts[i]] = o[parts[i]] || {}; o = o[parts[i]]; }
  o[parts[parts.length - 1]] = value;
};
ContactInquiry.updateOne = async (filter, update) => {
  if (!JOB || String(filter._id) !== String(JOB._id)) return { modifiedCount: 0 };
  const st = filter['payment.status'];
  if (st && st.$ne && JOB.payment && JOB.payment.status === st.$ne) return { modifiedCount: 0 };
  Object.entries((update && update.$set) || {}).forEach(([k, v]) => setPath(JOB, k, v));
  return { modifiedCount: 1 };
};

/* MONEY THAT CANNOT BE APPLIED IS HELD (utils/payments/attempts.holdForReview):
   a PaymentAttempt in review_required. No database here, so the model is
   stood in for, and every held payment is kept to assert on. */
const PaymentAttempt = require(ROOT + 'models/PaymentAttempt');
let HELD = [];
PaymentAttempt.findOne = async () => null;
PaymentAttempt.create = async (doc) => { HELD.push(doc); return Object.assign({ _id: 'held' + HELD.length }, doc); };
PaymentAttempt.updateOne = async () => ({});
const heldCodes = () => HELD.map((h) => h.review && h.review.code);

let INIT_CALLS = [];
paystack.paystackEnabled = () => true;
paystack.initializeTransaction = async (args) => {
  INIT_CALLS.push(args);
  return { authorization_url: 'https://checkout.paystack.test/x', reference: args.reference };
};
paystack.createCustomer = async () => ({ customer_code: 'CUS_1' });
paystack.createDedicatedAccount = async () => ({
  account_number: '1234567890', account_name: 'EBUTECH', bank: { name: 'Wema' },
});

const SECRET = process.env.PAYSTACK_SECRET_KEY;
const sign = (body) => crypto.createHmac('sha512', SECRET).update(body).digest('hex');

function makeJob(over) {
  return Object.assign({
    _id: '507f1f77bcf86cd799439011',
    trackingCode: 'EBU-PAY001',
    name: 'Ada', email: 'ada@example.com', phone: '08012345678',
    stage: 'in_progress', status: 'in-progress',
    quotedAmount: 0,
    stageTimes: {},
    assignedWorker: { id: 'w1', name: 'Chidi Obi' },
    payment: { status: 'pending', amount: 50000, reference: 'EBU-PAY001-ABC', provider: 'paystack' },
    save: async function () { return this; },
  }, over);
}

async function webhook(bodyObj, signature) {
  const raw = Buffer.from(JSON.stringify(bodyObj));
  const req = {
    body: raw,
    headers: { 'x-paystack-signature': signature === undefined ? sign(raw) : signature },
    protocol: 'https', get: () => 'ebutechglobal.com',
  };
  let status = null;
  const res = { sendStatus: (c) => { status = c; }, status: () => res, json: () => res };
  await payments.handleWebhook(req, res);
  /* With no database to keep the event in, the handler does the work FIRST
     and acknowledges after (utils/payments/webhooks.js); a short wait covers
     the fire-and-forget notifications. */
  await new Promise((r) => setTimeout(r, 40));
  return status;
}

const chargeSuccess = (amountKobo, reference, customerCode) => ({
  event: 'charge.success',
  data: {
    reference, amount: amountKobo, channel: 'card',
    customer: customerCode ? { customer_code: customerCode } : undefined,
  },
});

async function callWorker(handler, job, body) {
  JOB = job;
  let out = null, err = null;
  const res = { status: () => res, json: (b) => { out = b; return res; } };
  await handler({
    params: { id: '507f1f77bcf86cd799439011' }, body: body || {},
    worker: { _id: 'w1', workerNumber: 'EBW-001', fullName: 'Chidi Obi' },
    protocol: 'https', get: () => 'ebutechglobal.com',
  }, res, (e) => { err = e; });
  return { out, err, job };
}

let pass = 0, fail = 0;
async function ok(name, fn) {
  logged.length = 0;
  try { await fn(); pass++; console.log('  ok    ' + name); }
  catch (e) { fail++; console.log('  FAIL  ' + name + '\n        ' + (e && e.message)); }
}

(async () => {
  console.log('\n1. Only Paystack can mark a job paid');

  await ok('a forged webhook is rejected with 401 and changes nothing', async () => {
    JOB = makeJob();
    const status = await webhook(chargeSuccess(5000000, 'EBU-PAY001-ABC'), 'deadbeef');
    assert.strictEqual(status, 401);
    assert.strictEqual(JOB.payment.status, 'pending', 'a forged event marked the job paid');
    assert.strictEqual(JOB.stage, 'in_progress');
  });

  await ok('a missing signature is rejected', async () => {
    JOB = makeJob();
    const status = await webhook(chargeSuccess(5000000, 'EBU-PAY001-ABC'), '');
    assert.strictEqual(status, 401);
    assert.strictEqual(JOB.payment.status, 'pending');
  });

  await ok('a correctly signed charge.success settles the job', async () => {
    JOB = makeJob();
    const status = await webhook(chargeSuccess(5000000, 'EBU-PAY001-ABC'));
    assert.strictEqual(status, 200);
    assert.strictEqual(JOB.payment.status, 'paid');
    assert.strictEqual(JOB.stage, 'paid');
    assert(JOB.payment.paidAt, 'no paidAt recorded');
    assert(JOB.payment.receiptNumber, 'no receipt number issued');
  });

  console.log('\n2. The amount that arrives must cover the invoice');

  await ok('an UNDERPAYMENT does not settle the job', async () => {
    JOB = makeJob();                        // invoiced ₦50,000
    await webhook(chargeSuccess(1000000, 'EBU-PAY001-ABC'));  // ₦10,000 paid
    assert.strictEqual(JOB.payment.status, 'pending',
      'a short payment settled a full invoice — this is direct revenue loss');
    assert.strictEqual(JOB.stage, 'in_progress');
    assert(logged.some((l) => /UNDERPAYMENT/.test(l)), 'the shortfall was not logged for an admin');
    assert(heldCodes().includes('UNDERPAID'), 'the short payment was not held for review: ' + heldCodes());
  });

  await ok('an exact payment settles it', async () => {
    JOB = makeJob();
    await webhook(chargeSuccess(5000000, 'EBU-PAY001-ABC'));
    assert.strictEqual(JOB.payment.status, 'paid');
  });

  await ok('an OVERPAYMENT still settles it (the client is not left stuck), and the excess is held', async () => {
    JOB = makeJob(); HELD = [];
    await webhook(chargeSuccess(6000000, 'EBU-PAY001-ABC'));
    assert.strictEqual(JOB.payment.status, 'paid');
    const h = HELD.find((x) => x.review && x.review.code === 'OVERPAID');
    assert(h, 'the excess vanished: ' + heldCodes());
    assert.strictEqual(h.settlement.appliedKobo, 5000000, 'applied');
    assert.strictEqual(h.settlement.heldKobo, 1000000, 'held');
  });

  await ok('a SECOND, different payment for a booking already paid is held, not dropped', async () => {
    JOB = makeJob(); HELD = [];
    await webhook(chargeSuccess(5000000, 'EBU-PAY001-ABC'));
    const receipt = JOB.payment.receiptNumber;
    await webhook(chargeSuccess(5000000, 'EBU-PAY001-ABC-2'));
    assert.strictEqual(JOB.payment.receiptNumber, receipt, 'the receipt was reissued');
    assert(heldCodes().includes('PAID_ELSEWHERE'), 'the second payment was swallowed: ' + heldCodes());
  });

  await ok('a payment in another currency does not settle a naira bill', async () => {
    JOB = makeJob(); HELD = [];
    const ev = chargeSuccess(5000000, 'EBU-PAY001-ABC');
    ev.data.currency = 'USD';
    await webhook(ev);
    assert.strictEqual(JOB.payment.status, 'pending', 'dollars settled a naira bill');
    assert(heldCodes().includes('WRONG_CURRENCY'), 'not held: ' + heldCodes());
  });

  console.log('\n3. Replays and irrelevant events');

  await ok('a replayed webhook does not pay twice', async () => {
    JOB = makeJob();
    await webhook(chargeSuccess(5000000, 'EBU-PAY001-ABC'));
    const firstPaidAt = JOB.payment.paidAt;
    const firstReceipt = JOB.payment.receiptNumber;
    await new Promise((r) => setTimeout(r, 5));
    await webhook(chargeSuccess(5000000, 'EBU-PAY001-ABC'));
    assert.strictEqual(JOB.payment.paidAt, firstPaidAt, 'the payment timestamp moved on a replay');
    assert.strictEqual(JOB.payment.receiptNumber, firstReceipt, 'the receipt number was reissued');
  });

  for (const ev of ['charge.failed', 'transfer.success', 'subscription.create']) {
    await ok(`"${ev}" is ignored`, async () => {
      JOB = makeJob();
      const body = chargeSuccess(5000000, 'EBU-PAY001-ABC');
      body.event = ev;
      await webhook(body);
      assert.strictEqual(JOB.payment.status, 'pending', `${ev} marked a job paid`);
    });
  }

  await ok('an unmatched reference logs the amount rather than vanishing', async () => {
    JOB = null;
    await webhook(chargeSuccess(5000000, 'NOT-OURS-123'));
    assert(logged.some((l) => /no matching job/.test(l) && /5000/.test(l)),
      'an unreconcilable payment left no trace of what arrived: ' + logged.join(' | '));
    assert(heldCodes().includes('UNMATCHED'), 'an unmatched payment was not held for review');
  });

  console.log('\n4. The amount is the worker-agreed figure, never client-supplied');

  await ok('completing sets quotedAmount and charges exactly that', async () => {
    INIT_CALLS = [];
    const j = makeJob({ payment: undefined });
    const r = await callWorker(jobs.complete, j, { amount: 47500 });
    assert(!r.err, r.err && r.err.message);
    assert.strictEqual(j.quotedAmount, 47500);
    assert.strictEqual(INIT_CALLS.length, 1, 'no charge was raised');
    assert.strictEqual(INIT_CALLS[0].amountKobo, 4750000, 'the charge did not match the agreed amount');
    assert.strictEqual(j.payment.amount, 47500);
    assert.strictEqual(j.payment.status, 'pending');
  });

  for (const [label, amount] of [
    ['zero', 0], ['negative', -100], ['absent', undefined],
    ['non-numeric', 'free'], ['absurd', 1e12],
  ]) {
    await ok(`a ${label} amount is refused`, async () => {
      INIT_CALLS = [];
      const j = makeJob({ payment: undefined });
      const r = await callWorker(jobs.complete, j, { amount });
      assert(r.err, `${label} was accepted`);
      assert.strictEqual(j.stage, 'in_progress', 'the job completed anyway');
      assert.strictEqual(INIT_CALLS.length, 0, 'a charge was raised for an invalid amount');
    });
  }

  await ok('a job cannot be completed twice', async () => {
    const j = makeJob({ stage: 'completed', payment: undefined });
    const r = await callWorker(jobs.complete, j, { amount: 20000 });
    assert(r.err, 'a completed job was completed again');
    assert.strictEqual(r.err.statusCode || r.err.status, 409);
  });

  await ok('a failed charge does NOT roll back a job that really was done', async () => {
    const boom = paystack.initializeTransaction;
    paystack.initializeTransaction = async () => { throw new Error('paystack down'); };
    const j = makeJob({ payment: undefined });
    const r = await callWorker(jobs.complete, j, { amount: 30000 });
    paystack.initializeTransaction = boom;
    assert(!r.err, 'the worker was blocked from completing because the gateway was down');
    assert.strictEqual(j.stage, 'completed');
    assert(/admin will follow up/i.test(r.out.message), 'the worker was not told what happened');
  });

  console.log('\n5. Money is collected to EBUTECH, never to a worker');

  await ok('nothing in the charge names a worker account', async () => {
    INIT_CALLS = [];
    const j = makeJob({ payment: undefined });
    await callWorker(jobs.complete, j, { amount: 15000 });
    const blob = JSON.stringify(INIT_CALLS[0]);
    assert(!/w1|Chidi/.test(blob),
      'worker identity reached the payment request: ' + blob);
    assert.strictEqual(INIT_CALLS[0].email, 'ada@example.com', 'the charge is raised against the client');
  });

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail ? 1 : 0);
})();
