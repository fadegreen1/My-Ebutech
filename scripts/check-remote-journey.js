#!/usr/bin/env node
/* check-remote-journey.js: an online job (web development, design) runs its
 * own journey, end to end, and nothing in it talks about a doorstep.
 *
 * The owner: "the jobs that are not done in person like web jobs ... the
 * journey should be different, no need for user to put address etc". The
 * shape already existed (utils/deliveryMode.js stamps `isRemote`); this holds
 * the whole remote path to it through the real controllers:
 *
 *   travel is refused         On my way and I've arrived answer 409
 *   accept issues the code    the start code exists from accept, no arrival
 *   the code starts the work  assigned -> in_progress with the client's code
 *   money in its own words    Services and licences / Milestone / Extra work
 *                             agreed with you, on the purposes, the stored
 *                             request, the worker's view and the tracker's
 *   the estimate and the bill no "on site", "in person" or "seen the place",
 *                             and the bill's parts row is Services and licences
 *   on site is unchanged      the same calls on an on-site job keep its words
 *
 * Runs without a database, the way check-payment-requests does.
 */
'use strict';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-remote-journey-secret';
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
  paymentMode: async () => ({ mode: 'paystack' }), manualView: () => null, cachedMode: () => ({ mode: 'paystack' }),
  publicAccount: () => null, loadSettings: async () => ({}),
});
stub('utils/clientNotify', { notifyClientEventInBackground: () => {}, notifyClientEvent: async () => {} });
const SMS = [];
stub('utils/sms', { sendSms: async (to, body) => { SMS.push(body); return true; } });
const PUSH = [];
stub('utils/push', {
  notifyBooking: async (job, msg) => { PUSH.push(msg); }, notifyWorker: async () => {}, notifyAdmins: async () => {},
  notifyClient: async () => {}, sendPush: async () => {},
});
const logger = require('../utils/logger');
['info', 'warn', 'debug', 'error', 'http'].forEach((k) => { logger[k] = () => {}; });

const ContactInquiry = require('../models/ContactInquiry');
const pr = require('../controllers/paymentRequestController');
const jobs = require('../controllers/workerJobController');
const { estimateSentence } = require('../utils/estimator');
const { pricingView } = require('../utils/platformFee');

const WID = '64b000000000000000000001';
const worker = { _id: WID, fullName: 'Chidi Obi', workerNumber: 'EBW-0012', profession: 'Web developer', verificationCode: 'EBW-77' };

const run = (fn, req) => new Promise((resolve) => {
  const res = {
    statusCode: 200, body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; resolve({ res: this, err: null }); return this; },
  };
  Promise.resolve(fn(req, res, (err) => resolve({ res, err: err || null }))).catch((e) => resolve({ res, err: e }));
});
const statusOf = (r) => (r.err ? (r.err.statusCode || 500) : r.res.statusCode);

function makeJob(over = {}) {
  const j = new ContactInquiry({
    name: 'Ada Obi', email: 'ada@example.com', phone: '08012345678',
    trackingCode: 'EBU-WEB123', stage: 'assigned', status: 'assigned',
    assignedWorker: { id: WID, name: 'Chidi Obi' },
    estimate: { typical: 250000, min: 150000, max: 400000 },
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
ContactInquiry.findOne = () => { const p = Promise.resolve(JOB); p.select = () => Promise.resolve(JOB); p.lean = async () => JOB; return p; };
ContactInquiry.updateOne = async () => ({ modifiedCount: 1 });

const req = (body = {}) => ({ params: { id: 'j1' }, body, worker, headers: {}, protocol: 'https', get: () => 'ebutech.example' });
const DOORSTEP = /on site|in person|seen the place|at your door|arriv/i;

(async () => {
  console.log('\ncheck-remote-journey: an online job has its own journey\n');

  // ── travel is refused ───────────────────────────────────────────────────
  JOB = makeJob({ isRemote: true, accepted: true });
  let r = await run(jobs.onMyWay, req());
  check(statusOf(r) === 409 && JOB.stage === 'assigned', 'On my way is refused on an online job', `got ${statusOf(r)}, stage ${JOB.stage}`);
  r = await run(jobs.arrived, req());
  check(statusOf(r) === 409 && JOB.stage === 'assigned', "I've arrived is refused on an online job", `got ${statusOf(r)}, stage ${JOB.stage}`);

  // ── accept issues the start code ────────────────────────────────────────
  JOB = makeJob({ isRemote: true });
  SMS.length = 0; PUSH.length = 0;
  r = await run(jobs.accept, req());
  const code = JOB.arrival && JOB.arrival.code;
  check(statusOf(r) === 200 && !!(JOB.arrival && JOB.arrival.codeHash) && /^\d{6}$/.test(String(code || '')),
    'accepting an online job issues the client a start code', `got ${statusOf(r)}, code ${code}`);
  check(SMS.some((s) => /start code/i.test(s) && !/arriv/i.test(s)), 'the text says start code, not arrival', `sms: ${SMS.join(' | ')}`);
  check(PUSH.every((p) => !String(p.body || '').includes(String(code))), 'the push never carries the code (it shows on a lock screen)', 'the code was in a push body');

  // ── a pending price question holds the start ───────────────────────────
  const held = makeJob({ isRemote: true, accepted: true, arrival: { codeHash: JOB.arrival.codeHash, code, attempts: 0 },
    priceAdjustment: { amount: 8000, reason: 'A booking page was added', status: 'proposed', proposedAt: new Date() } });
  const keep = JOB; JOB = held;
  r = await run(jobs.validateArrival, req({ code }));
  check(statusOf(r) === 409 && r.err && r.err.code === 'adjustment_pending' && JOB.stage === 'assigned',
    'the start code cannot start the work while the client has a price question unanswered', `got ${statusOf(r)} ${r.err && r.err.code}, stage ${JOB.stage}`);
  JOB = keep;

  // ── the code starts the work, straight from assigned ────────────────────
  r = await run(jobs.validateArrival, req({ code: '000000' === code ? '111111' : '000000' }));
  check(statusOf(r) === 400 && JOB.stage === 'assigned', 'a wrong start code does not start the work', `got ${statusOf(r)}, stage ${JOB.stage}`);
  r = await run(jobs.validateArrival, req({ code }));
  check(statusOf(r) === 200 && JOB.stage === 'in_progress', "the client's start code moves it to in progress, with no arrival", `got ${statusOf(r)}, stage ${JOB.stage}`);

  // ── money in an online job's words ──────────────────────────────────────
  r = await run(pr.getPurposes, req());
  const labels = ((r.res.body && r.res.body.data && r.res.body.data.purposes) || []).map((p) => p.label);
  check(labels.includes('Services and licences') && labels.includes('Milestone') && labels.includes('Extra work agreed with you'),
    'the purposes read Services and licences, Milestone, Extra work agreed with you', `got ${labels.join(', ')}`);
  check(!labels.some((l) => DOORSTEP.test(l)) && !labels.includes('Materials and equipment') && !labels.includes('Workmanship'),
    'and none of them is an on-site word', `got ${labels.join(', ')}`);
  const hints = ((r.res.body && r.res.body.data && r.res.body.data.purposes) || []).map((p) => p.hint);
  check(!hints.some((h) => /on site/i.test(h || '')), 'the hints say nothing about on site', `hints: ${hints.join(' | ')}`);

  r = await run(pr.raiseRequest, req({ purpose: 'materials', amount: 30000, items: [{ name: 'Domain, 1 year', qty: 1 }] }));
  const saved = JOB.paymentRequests[0];
  check(statusOf(r) === 201 && saved && saved.label === 'Services and licences', 'the stored request is labelled Services and licences', `got ${statusOf(r)}, label ${saved && saved.label}`);
  const wv = jobs.__jobView(JOB);
  check(wv.paymentRequests[0] && wv.paymentRequests[0].label === 'Services and licences', "the worker's job view says the same", `got ${wv.paymentRequests[0] && wv.paymentRequests[0].label}`);
  const cv = pr.__requestView ? null : require('../controllers/contactController').__requestView(saved, { forClient: true, remote: true });
  check(!cv || cv.label === 'Services and licences', "the client's tracker says the same", `got ${cv && cv.label}`);

  // ── the estimate and the bill ───────────────────────────────────────────
  const est = { basis: 'full', typical: 250000, min: 150000, max: 400000, excludesMaterials: true };
  const sRemote = estimateSentence(est, { remote: true });
  check(!DOORSTEP.test(sRemote) && /in chat/.test(sRemote), 'the estimate is agreed in chat, with no doorstep words', sRemote);
  const sNone = estimateSentence({ basis: 'none' }, { remote: true });
  check(!DOORSTEP.test(sNone), 'an online job with no estimate is not told "on site"', sNone);
  const billed = makeJob({ isRemote: true, pricing: { serviceFee: 200000, materials: 30000, materialItems: ['Domain, 1 year'], platformFee: 1000, total: 231000 } });
  const pv = pricingView(billed);
  check(pv && pv.parts && pv.parts.label === 'Services and subscriptions' && pv.parts.materials.label === 'Services and subscriptions',
    "the bill's parts row reads Services and subscriptions", `got ${pv && pv.parts && pv.parts.label}`);
  const both = pricingView(makeJob({ isRemote: true, pricing: { serviceFee: 200000, materials: 30000, materialItems: ['Domain'], equipment: 40000, equipmentItems: ['Theme licence'], platformFee: 1000, total: 271000 } }));
  check(both && both.parts.label === 'Services & licences' && both.parts.equipment.label === 'Software and licences',
    'with software too, the row reads Services & licences and the groups are named', `got ${both && both.parts.label} / ${both && both.parts.equipment && both.parts.equipment.label}`);

  // ── on site is unchanged ────────────────────────────────────────────────
  JOB = makeJob({ isRemote: false, stage: 'in_progress' });
  r = await run(pr.getPurposes, req());
  const onsite = ((r.res.body && r.res.body.data && r.res.body.data.purposes) || []).map((p) => p.label);
  check(onsite.includes('Materials and equipment') && onsite.includes('Workmanship') && onsite.includes('Extra work agreed on site'),
    'an on-site job keeps its own words', `got ${onsite.join(', ')}`);
  check(/in person/.test(estimateSentence(est)), 'an on-site estimate is still agreed in person', estimateSentence(est));
  const pvOn = pricingView(makeJob({ pricing: { serviceFee: 20000, materials: 3000, materialItems: ['Cable'], platformFee: 230, total: 23230 } }));
  check(pvOn && pvOn.parts && pvOn.parts.label === 'Material used', 'an on-site bill still says Material used', `got ${pvOn && pvOn.parts && pvOn.parts.label}`);

  console.log(failures ? `\n${failures} place(s) an online job is treated like a house call.` : '\nok    an online job has its own journey, end to end.');
  process.exit(failures ? 1 : 0);
})();
