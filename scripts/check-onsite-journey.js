#!/usr/bin/env node
/* check-onsite-journey.js: an on-site job from the worker's yes to the bill,
 * through the real controllers, with the contingencies a real day throws in.
 *
 *   accept                     no code yet on site (the code follows arrival)
 *   the price question         over the cap refused; a fair one blocks the
 *                              trip until the client answers; the answer
 *                              needs the booking's EMAIL (the worker has the
 *                              phone); only one question per job
 *   the trip                   On my way only after the answer
 *   the door                   no code check before arrival; arriving issues
 *                              the code; a wrong code is refused; the right
 *                              one starts the work
 *   money mid-job              a request blocks the bill; cancelling it lets
 *                              the bill through; the bill blocks a new request
 *
 * Its twins: check-remote-journey (an online job), check-payment-requests
 * (every money branch), check-emails (what each step tells people).
 * Runs without a database. Run: node scripts/check-onsite-journey.js
 */
'use strict';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-onsite-journey-secret';
const path = require('path');

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { failures += 1; console.log(`  FAIL  ${m}`); };
const check = (cond, good, why) => (cond ? ok(good) : bad(why));

const stub = (rel, exports) => {
  const p = require.resolve(path.join(__dirname, '..', rel));
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};
stub('utils/paymentMode', {
  paymentMode: async () => ({ mode: 'manual', account: { bankName: 'Fidelity Bank', accountNumber: '5601768330', accountName: 'EBUTECH GLOBAL HUB INNOVATIONS' } }),
  manualView: () => null, cachedMode: () => ({ mode: 'manual' }), publicAccount: () => null, loadSettings: async () => ({}),
});
stub('utils/clientNotify', { notifyClientEventInBackground: () => {}, notifyClientEvent: async () => ({}) });
stub('utils/sms', { sendSms: async () => true });
stub('utils/push', { notifyBooking: async () => {}, notifyWorker: async () => {}, notifyAdmins: async () => {}, notifyClient: async () => {}, sendPush: async () => {} });
const logger = require('../utils/logger');
['info', 'warn', 'debug', 'error', 'http'].forEach((k) => { logger[k] = () => {}; });

const ContactInquiry = require('../models/ContactInquiry');
const PaymentAttempt = require('../models/PaymentAttempt');
const jobs = require('../controllers/workerJobController');
const pr = require('../controllers/paymentRequestController');
const adj = require('../controllers/priceAdjustmentController');
const { hashToken } = require('../utils/workerCredentials');

const WID = '64b000000000000000000001';
const worker = { _id: WID, fullName: 'Chidi Obi', workerNumber: 'EBW-0012', profession: 'Electrician', verificationCode: 'EBW-4471' };
let JOB = new ContactInquiry({
  name: 'Ada Okafor', email: 'ada@example.com', phone: '08012345678', trackingCode: 'EBU-ONS123',
  stage: 'assigned', status: 'assigned', isRemote: false, address: '12 Wetheral Road, Owerri', state: 'Imo',
  assignedWorker: { id: WID, name: 'Chidi Obi' }, estimate: { typical: 25000, min: 18000, max: 35000 },
});
JOB.save = async function save() { return this; };
ContactInquiry.findById = () => { const p = Promise.resolve(JOB); p.select = () => Promise.resolve(JOB); return p; };
ContactInquiry.findOne = () => { const p = Promise.resolve(JOB); p.select = () => Promise.resolve(JOB); p.lean = async () => JOB; return p; };
ContactInquiry.updateOne = async () => ({ modifiedCount: 1 });
PaymentAttempt.findOne = () => ({ sort: async () => null });
PaymentAttempt.create = async (x) => ({ _id: 'a1', ...x });

const run = (fn, req) => new Promise((resolve) => {
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; resolve({ res: this, err: null }); return this; } };
  Promise.resolve(fn(req, res, (err) => resolve({ res, err: err || null }))).catch((e) => resolve({ res, err: e }));
});
const st = (r) => (r.err ? (r.err.statusCode || 500) : r.res.statusCode);
const cd = (r) => (r.err && r.err.code) || null;
const w = (body = {}) => ({ params: { id: 'j1' }, body, worker, headers: {}, protocol: 'https', get: () => 'ebutech.example' });
const client = (body) => ({ params: { code: 'EBU-ONS123' }, body, headers: {}, protocol: 'https', get: () => 'ebutech.example' });

(async () => {
  console.log('\ncheck-onsite-journey: an on-site job, yes to bill\n');

  let r = await run(jobs.accept, w());
  check(st(r) === 200 && !!JOB.stageTimes.acceptedAt && !(JOB.arrival && JOB.arrival.codeHash),
    'accepting records the yes and issues no code yet (on site the code follows arrival)', `got ${st(r)}, code ${JOB.arrival && JOB.arrival.codeHash}`);

  r = await run(adj.propose, w({ amount: 50000, reason: 'Much bigger than it looked' }));
  check(st(r) === 400 && cd(r) === 'over_cap', 'asking for more than the cap is refused', `got ${st(r)} ${cd(r)}`);
  r = await run(adj.propose, w({ amount: 6000, reason: 'The fan needs a new capacitor, not just cleaning' }));
  check(st(r) < 300 && JOB.priceAdjustment && JOB.priceAdjustment.status === 'proposed', 'a fair price question goes to the client', `got ${st(r)} ${cd(r)}`);

  r = await run(jobs.onMyWay, w());
  check(st(r) === 409 && cd(r) === 'adjustment_pending' && JOB.stage === 'assigned', 'nobody sets off while the client has not answered', `got ${st(r)} ${cd(r)}, stage ${JOB.stage}`);

  r = await run(adj.decide, client({ email: '08012345678', accept: true }));
  check(st(r) === 403, 'the answer needs the booking email, not the phone the worker can see', `got ${st(r)} ${cd(r)}`);
  r = await run(adj.decide, client({ email: 'ADA@example.com', accept: true }));
  check(st(r) < 300 && JOB.priceAdjustment.status === 'accepted', 'the client accepts with their email', `got ${st(r)} ${cd(r)}`);
  r = await run(adj.propose, w({ amount: 2000, reason: 'One more thing' }));
  check(st(r) === 409 && cd(r) === 'already_asked', 'a second price question on the same job is refused', `got ${st(r)} ${cd(r)}`);

  r = await run(jobs.validateArrival, w({ code: '123456' }));
  check(st(r) === 409 && JOB.stage === 'assigned', 'no code check before the worker has arrived', `got ${st(r)}, stage ${JOB.stage}`);

  r = await run(jobs.onMyWay, w());
  check(st(r) === 200 && JOB.stage === 'en_route', 'On my way, once the client has answered', `got ${st(r)} ${cd(r)}, stage ${JOB.stage}`);
  r = await run(jobs.arrived, w());
  const code = JOB.arrival && JOB.arrival.code;
  check(st(r) === 200 && JOB.stage === 'arrived' && /^\d{6}$/.test(String(code || '')) && JOB.arrival.codeHash === hashToken(String(code)),
    'arriving issues the client a 6-digit code (hashed on the booking)', `got ${st(r)}, stage ${JOB.stage}, code ${code}`);

  r = await run(jobs.validateArrival, w({ code: code === '111111' ? '222222' : '111111' }));
  check(st(r) === 400 && JOB.stage === 'arrived', 'a wrong code does not start the work', `got ${st(r)}, stage ${JOB.stage}`);
  r = await run(jobs.validateArrival, w({ code }));
  check(st(r) === 200 && JOB.stage === 'in_progress' && !JOB.arrival.code, 'the right code starts the work and the plain code is cleared', `got ${st(r)}, stage ${JOB.stage}`);

  r = await run(pr.raiseRequest, w({ purpose: 'materials', amount: 12000, items: [{ name: 'Capacitor', qty: 1, amount: 4000 }, { name: 'Bearing', qty: 2, amount: 4000 }] }));
  const asked = JOB.paymentRequests && JOB.paymentRequests[0];
  check(st(r) === 201 && asked && asked.status === 'awaiting_payment', 'a materials request goes to the client mid-job', `got ${st(r)} ${cd(r)}`);
  r = await run(jobs.complete, w({ serviceFee: 20000 }));
  check(st(r) === 409 && cd(r) === 'request_open' && JOB.stage === 'in_progress', 'the bill waits while a request is open', `got ${st(r)} ${cd(r)}, stage ${JOB.stage}`);
  r = await run(pr.cancelRequest, { params: { id: 'j1', requestId: String(asked._id) }, worker });
  check(st(r) === 200 && asked.status === 'cancelled', 'the worker can withdraw the request', `got ${st(r)} ${cd(r)}`);
  r = await run(jobs.complete, w({ serviceFee: 20000, materials: 3000, materialItems: ['Capacitor'] }));
  check(st(r) === 200 && ['completed', 'awaiting_payment'].includes(JOB.stage) && JOB.pricing && JOB.pricing.total > 23000,
    'then the bill goes through, with its parts and the platform fee', `got ${st(r)} ${cd(r)}, stage ${JOB.stage}, total ${JOB.pricing && JOB.pricing.total}`);
  /* While the bill is unpaid, no new request, whichever way it is refused:
     at awaiting_payment no purpose is open at all (wrong_stage); at completed,
     before a payment is started, it is the bill itself (bill_open). Both are
     driven, because the second is the one billOpen used to miss. */
  r = await run(pr.raiseRequest, w({ purpose: 'labour', amount: 5000, reason: 'Extra hour' }));
  check(st(r) === 409 && ['bill_open', 'wrong_stage'].includes(cd(r)), `and while the bill is unpaid, no new request (${JOB.stage}: ${cd(r)})`, `got ${st(r)} ${cd(r)} at ${JOB.stage}`);
  JOB.stage = 'completed';
  JOB.payment = { status: 'none', amount: null };
  r = await run(pr.raiseRequest, w({ purpose: 'labour', amount: 5000, reason: 'Extra hour' }));
  check(st(r) === 409 && cd(r) === 'bill_open', 'a bill sent but not yet started still blocks a new request (bill_open)', `got ${st(r)} ${cd(r)}`);

  console.log(failures ? `\n${failures} step(s) of the on-site journey are wrong.` : '\nok    an on-site job runs from yes to the bill, contingencies included.');
  process.exit(failures ? 1 : 0);
})();
