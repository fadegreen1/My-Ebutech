#!/usr/bin/env node
/* check-payment-requests.js: the money journey between a worker and a client,
 * mid-job, every branch the owner named and the ones around them.
 *
 *   one open request at a time, of any kind      (request_open)
 *   no request while the main bill is unpaid      (bill_open)
 *   no bill while a request is open               (complete: request_open)
 *   cancelling the open one unblocks both
 *   the stage gates still hold (materials only from arrival)
 *   a client can start a bank transfer for a request they owe, and only that
 *     (someone else's, a paid one, a cancelled booking, a bad reference)
 *
 * Runs without a database: the models' finders are replaced with in-memory
 * jobs, the way check-worker-security does it.
 */
'use strict';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-payment-requests-secret';
const path = require('path');

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { failures += 1; console.log(`  FAIL  ${m}`); };
const check = (cond, good, why) => (cond ? ok(good) : bad(why));

// Paystack is off for this run: requests are paid to EBUTECH's account.
let MODE = 'manual';
const pmPath = require.resolve(path.join(__dirname, '../utils/paymentMode'));
require.cache[pmPath] = {
  id: pmPath, filename: pmPath, loaded: true,
  exports: {
    paymentMode: async () => ({ mode: MODE, account: { bankName: 'Fidelity Bank', accountNumber: '5601768330', accountName: 'EBUTECH GLOBAL HUB INNOVATIONS' } }),
    manualView: () => null, cachedMode: () => ({ mode: MODE }),
    publicAccount: () => null, loadSettings: async () => ({}),
  },
};
// Nobody is told anything during the check.
const cnPath = require.resolve(path.join(__dirname, '../utils/clientNotify'));
require.cache[cnPath] = { id: cnPath, filename: cnPath, loaded: true, exports: { notifyClientEventInBackground: () => {}, notifyClientEvent: async () => {} } };
const logger = require('../utils/logger');
['info', 'warn', 'debug', 'error', 'http'].forEach((k) => { logger[k] = () => {}; });

const ContactInquiry = require('../models/ContactInquiry');
const PaymentAttempt = require('../models/PaymentAttempt');
const pr = require('../controllers/paymentRequestController');
const jobs = require('../controllers/workerJobController');
const manual = require('../utils/payments/manual');

const WID = '64b000000000000000000001';
const CID = '64c000000000000000000001';
const worker = { _id: WID, fullName: 'Chidi Obi', workerNumber: 'EBW-0012' };

const run = (fn, req) => new Promise((resolve) => {
  const res = {
    statusCode: 200, body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; resolve({ res: this, err: null }); return this; },
  };
  Promise.resolve(fn(req, res, (err) => resolve({ res, err: err || null }))).catch((e) => resolve({ res, err: e }));
});
const statusOf = (r) => (r.err ? (r.err.statusCode || 500) : r.res.statusCode);
const codeOf = (r) => (r.err && r.err.code) || null;

/** A job as Mongoose would hand it back: a document with save(). */
function makeJob(over = {}) {
  const j = new ContactInquiry({
    name: 'Ada Obi', email: 'ada@example.com', phone: '08012345678',
    trackingCode: 'EBU-ABC123', stage: 'arrived', status: 'in-progress',
    assignedWorker: { id: WID, name: 'Chidi Obi' },
    estimate: { typical: 50000, min: 30000, max: 80000 },
    ...over,
  });
  j.save = async function save() { return this; };
  return j;
}

let JOB = null;
ContactInquiry.findById = () => {
  const p = Promise.resolve(JOB);
  p.select = () => Promise.resolve(JOB);
  return p;
};
ContactInquiry.findOne = (q) => {
  const hit = JOB && q && q['paymentRequests.charge.reference']
    && (JOB.paymentRequests || []).some((r) => r.charge && r.charge.reference === q['paymentRequests.charge.reference'])
    && (!q.client || String(q.client) === CID || (q.$or && true));
  const doc = hit ? JOB : null;
  return { lean: async () => (doc ? doc.toObject() : null), then: (f) => Promise.resolve(doc).then(f) };
};
ContactInquiry.updateOne = async () => ({ modifiedCount: 1 });
PaymentAttempt.findOne = () => ({ sort: async () => null });
const CREATED = [];
PaymentAttempt.create = async (x) => { CREATED.push(x); return { _id: 'a1', ...x }; };

const raise = (body) => run(pr.raiseRequest, { params: { id: 'j1' }, body, worker, headers: {}, protocol: 'https', get: () => 'ebutech.example' });
const purposes = () => run(pr.getPurposes, { params: { id: 'j1' }, worker });
const complete = () => run(jobs.complete, { params: { id: 'j1' }, body: { serviceFee: 20000 }, worker });
const cancel = (rid) => run(pr.cancelRequest, { params: { id: 'j1', requestId: rid }, worker });

(async () => {
  console.log('\ncheck-payment-requests: one question about money at a time');

  // ── 1. Before arrival, materials are refused ────────────────────────────
  JOB = makeJob({ stage: 'en_route' });
  let r = await raise({ purpose: 'materials', amount: 40000, items: [{ name: 'Cement', qty: 2 }] });
  check(statusOf(r) === 409 && codeOf(r) === 'wrong_stage', 'materials before arrival is refused', `got ${statusOf(r)} ${codeOf(r)}`);

  // ── 2. On site: the first request goes to the client ───────────────────
  JOB = makeJob({ stage: 'arrived' });
  r = await raise({ purpose: 'materials', amount: 40000, items: [{ name: 'Cement', qty: 2 }] });
  check(statusOf(r) === 201 && JOB.paymentRequests.length === 1 && JOB.paymentRequests[0].status === 'awaiting_payment',
    'the first materials request is sent to the client', `got ${statusOf(r)} ${codeOf(r)}`);
  const first = JOB.paymentRequests[0];
  check(!!(first.charge && /^EBU-ABC123-P/.test(first.charge.reference)), 'it carries its own reference', 'no reference was minted');

  // ── 3. A second request of ANY kind is refused while that one is open ──
  JOB.stage = 'in_progress';
  r = await raise({ purpose: 'labour', amount: 15000, reason: 'Two days of rewiring' });
  check(statusOf(r) === 409 && codeOf(r) === 'request_open', 'a different kind of request is refused while one is open', `got ${statusOf(r)} ${codeOf(r)}`);
  r = await raise({ purpose: 'materials', amount: 5000, items: [{ name: 'Tape' }], reason: 'More tape needed' });
  check(statusOf(r) === 409 && codeOf(r) === 'request_open', 'the same kind is refused too', `got ${statusOf(r)} ${codeOf(r)}`);

  // ── 4. The purposes say so, and every one is blocked ───────────────────
  r = await purposes();
  const pd = r.res.body && r.res.body.data;
  check(!!(pd && pd.openRequest && pd.openRequest.amount === 40000), 'the flow is told which request is waiting', 'openRequest missing from purposes');
  check(!!(pd && pd.purposes.length && pd.purposes.every((x) => x.blocked)), 'every purpose is blocked while it waits', 'a purpose was offered while a request was open');

  // ── 5. The bill is refused while the request is open ───────────────────
  r = await complete();
  check(statusOf(r) === 409 && codeOf(r) === 'request_open', 'the main bill cannot be sent while a request is open', `got ${statusOf(r)} ${codeOf(r)}`);
  check(JOB.stage === 'in_progress', 'and the job did not move', `the job moved to ${JOB.stage}`);

  // ── 6. The worker's job view carries the open request ──────────────────
  const view = jobs.__jobView(JOB);
  check(!!(view.openRequest && view.openRequest.amount === 40000), 'the job screen is told what is waiting', 'openRequest missing from the job view');

  // ── 7. Cancelling it unblocks both ─────────────────────────────────────
  r = await cancel(String(first._id));
  check(statusOf(r) === 200 && first.status === 'cancelled', 'the worker can cancel the open request', `got ${statusOf(r)} ${codeOf(r)} (${first.status})`);
  r = await purposes();
  check(!!(r.res.body && !r.res.body.data.openRequest && r.res.body.data.purposes.some((x) => !x.blocked)), 'and the flow opens again', 'still blocked after cancelling');

  // ── 8. Paid: the next one can go ───────────────────────────────────────
  JOB = makeJob({ stage: 'in_progress' });
  r = await raise({ purpose: 'materials', amount: 40000, items: [{ name: 'Cement' }] });
  JOB.paymentRequests[0].status = 'paid';
  r = await raise({ purpose: 'labour', amount: 15000, reason: 'Two days of rewiring' });
  check(statusOf(r) === 201, 'once the client has paid, the next request goes', `got ${statusOf(r)} ${codeOf(r)}`);
  JOB.paymentRequests[1].status = 'paid';
  r = await complete();
  check(statusOf(r) === 200 && ['completed', 'awaiting_payment'].includes(JOB.stage), 'and the bill can be sent once nothing is open', `got ${statusOf(r)} ${codeOf(r)} ${r.err && r.err.message}`);

  // ── 9. While the bill is unpaid, no request ────────────────────────────
  JOB = makeJob({ stage: 'awaiting_payment', payment: { status: 'pending', amount: 25250 } });
  r = await raise({ purpose: 'shortfall', amount: 5000, reason: 'Balance not collected' });
  check(statusOf(r) === 409 && (codeOf(r) === 'bill_open' || codeOf(r) === 'wrong_stage'), 'no request while the bill is unpaid', `got ${statusOf(r)} ${codeOf(r)}`);
  JOB = makeJob({ stage: 'completed', payment: { status: 'pending', amount: 25250 } });
  r = await raise({ purpose: 'labour', amount: 5000, reason: 'Extra workmanship' });
  check(statusOf(r) === 409 && codeOf(r) === 'bill_open', 'not at completed either', `got ${statusOf(r)} ${codeOf(r)}`);
  r = await purposes();
  check(!!(r.res.body && r.res.body.data.billOpen), 'the flow is told the bill is out', 'billOpen missing');

  // ── 10. A client pays a request by bank transfer ───────────────────────
  JOB = makeJob({ stage: 'in_progress', client: CID });
  await raise({ purpose: 'materials', amount: 40000, items: [{ name: 'Cement' }] });
  const ref = JOB.paymentRequests[0].charge.reference;
  const client = { _id: CID, fullName: 'Ada Obi', email: 'ada@example.com' };
  let out = await manual.start(client, { purpose: 'request', request: ref });
  check(out.http === 201 && CREATED.length === 1 && CREATED[0].purpose === 'request' && CREATED[0].target === ref && CREATED[0].expectedKobo === 4000000,
    'a client can start a bank transfer for the request they owe', `got ${out.http} ${out.error && out.error.message}`);
  check(!!(CREATED[0] && CREATED[0].manual && CREATED[0].manual.narration === ref), 'the description to quote is the request\'s own reference', 'wrong narration');

  out = await manual.start(client, { purpose: 'request', request: 'EBU-ZZZ999-PNOPE' });
  check(out.http === 404, 'a reference that is not theirs answers not found', `got ${out.http}`);
  out = await manual.start(client, { purpose: 'request', request: '../etc' });
  check(out.http === 404, 'a malformed reference answers not found', `got ${out.http}`);

  JOB.paymentRequests[0].status = 'paid';
  out = await manual.start(client, { purpose: 'request', request: ref });
  check(out.http === 409 && out.error.code === 'ALREADY_PAID', 'a paid request cannot be paid again', `got ${out.http} ${out.error && out.error.code}`);

  JOB.paymentRequests[0].status = 'awaiting_payment';
  JOB.stage = 'cancelled';
  out = await manual.start(client, { purpose: 'request', request: ref });
  check(out.http === 409, 'nor one on a cancelled booking', `got ${out.http}`);

  MODE = 'paystack';
  JOB.stage = 'in_progress';
  out = await manual.start(client, { purpose: 'request', request: ref });
  check(out.http === 409 && out.error.code === 'NOT_MANUAL', 'with Paystack on, the transfer to EBUTECH is not offered', `got ${out.http}`);

  console.log(failures ? `\n${failures} problem(s).\n` : '\nEvery money question on a job is asked one at a time.\n');
  process.exit(failures ? 1 : 0);
})();
