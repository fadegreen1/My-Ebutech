// Can a worker say something went wrong, and can they bill for it?
//
// THE GAP. A worker could accept, travel, arrive, validate, finish and bill,
// and had nowhere to say the client was out, the address was wrong, the site
// was unsafe, or — the one that costs money — that they did work the booking
// never listed and have already been paid without it. All of that was happening
// on WhatsApp, or not at all.
//
// A worker who fits an extra socket and remembers afterwards had two options:
// absorb it, or ring the client and ask them to transfer. The second is the
// single thing EBUTECH tells every client never to do (rule 3), and it is
// indistinguishable from the payment-diversion fraud the arrival code and the
// conduct flags exist to catch — so somebody doing an honest thing looked
// exactly like somebody doing the dishonest one.
//
// THE RULE THIS FILE EXISTS TO PROTECT:
//
//   a worker RAISES a request · an ADMIN approves it · only then is a client
//   billed, by EBUTECH, for the amount the ADMIN set
//
// A worker who could bill on their own has a mechanism for inventing work after
// the fact, and the client has no way to tell an honest correction from an
// invented one. Every assertion below is downstream of that one sentence.
//
// Plus: an approved charge must never touch the job's own payment, stage or
// RECEIPT NUMBER. That receipt is a settled fact a client may have filed, and
// rewriting it to be larger would make it a lie.
//
// No server, no database.
//
// Run: node scripts/check-job-issues.js

'use strict';

const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const errs = [];
const ok = (cond, m) => { if (!cond) errs.push(m); };

function stub(rel, exports) {
  const file = require.resolve(path.join(ROOT, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports, children: [], paths: [] };
}
function purge(rel) {
  try { delete require.cache[require.resolve(path.join(ROOT, rel))]; } catch (_) { /* not loaded */ }
}
/* THE CONDITIONAL CLAIM, modelled faithfully on the in-memory job: the
   update settleRequest and settleAdditionalCharge make
   (`{ <list>: { $elemMatch: { 'charge.reference', status: { $ne: 'paid' } } } }`
   with positional `$set`s) changes the matching item and reports one
   modification, or matches nothing when it is already paid. A fake that
   always said "modified" would hide a double payment. */
function claimOn(job) {
  return async (filter, update) => {
    const list = ['paymentRequests', 'issues'].find((k) => filter && filter[k] && filter[k].$elemMatch);
    if (!list) return { matchedCount: 0, modifiedCount: 0 };
    const em = filter[list].$elemMatch;
    const item = (job[list] || []).find((x) => x.charge && x.charge.reference === em['charge.reference']
      && (!em.status || !em.status.$ne || x.status !== em.status.$ne));
    if (!item) return { matchedCount: 0, modifiedCount: 0 };
    Object.entries((update && update.$set) || {}).forEach(([k, v]) => {
      const p = k.replace(`${list}.$.`, '').split('.');
      let o = item;
      p.slice(0, -1).forEach((seg) => { o[seg] = o[seg] || {}; o = o[seg]; });
      o[p[p.length - 1]] = v;
    });
    return { matchedCount: 1, modifiedCount: 1 };
  };
}

const query = (v) => {
  const c = { select: () => c, lean: () => c, sort: () => c, then: (r) => r(v), catch: () => c };
  return c;
};

const CAT_ID = '64b7f1000000000000000001';
const BOOKED = '64b7f20000000000000000a1';
const EXTRA = '64b7f20000000000000000a2';
const OTHER_CAT_SVC = '64b7f20000000000000000b9';
const WORKER_ID = '64b7f30000000000000000c1';

function makeJob(over = {}) {
  const job = {
    _id: '64b7f40000000000000000d1',
    trackingCode: 'EBU-K7M2QP',
    stage: 'paid',
    name: 'Ada Okafor',
    email: 'ada@example.com',
    phone: '2348012345678',
    serviceCategory: { id: CAT_ID, name: 'Electrical Services' },
    services: [{ id: BOOKED, name: 'Changing switches' }],
    specificService: { id: BOOKED, name: 'Changing switches' },
    assignedWorker: { id: WORKER_ID, name: 'Musa Bello' },
    stageTimes: { completedAt: new Date() },
    payment: { status: 'paid', amount: 40000, receiptNumber: 'EBR-2608-K7M2QP', reference: 'EBU-K7M2QP-ABC' },
    issues: [],
    async save() { return this; },
    ...over,
  };
  /* A real sub-document array answers .id(); the controller tries that first
     and falls back to a find, so both shapes have to behave. */
  job.issues.id = (wanted) => job.issues.find((i) => String(i._id) === String(wanted));
  return job;
}

function world({ job, paystackOn = true } = {}) {
  ['models/ContactInquiry', 'models/Service', 'utils/logger', 'utils/email', 'utils/push',
    'utils/baseUrl', 'utils/paystack', 'utils/clientNotify', 'utils/platformFee',
    'controllers/jobIssueController'].forEach(purge);

  const sent = [];
  const pushes = [];
  const logs = [];
  let seq = 0;

  stub('models/ContactInquiry', {
    findById: () => query(job),
    findOne: () => query(job),
    updateOne: claimOn(job),
  });
  stub('models/Service', {
    findById: (id) => query(
      String(id) === EXTRA
        ? { _id: EXTRA, name: 'Changing sockets', isActive: true, category: CAT_ID }
        : String(id) === OTHER_CAT_SVC
          ? { _id: OTHER_CAT_SVC, name: 'Inverter installation', isActive: true, category: 'cat-other' }
          : null,
    ),
  });
  stub('utils/logger', {
    info: (m) => logs.push(['info', m]),
    warn: (m) => logs.push(['warn', m]),
    error: (m) => logs.push(['error', m]),
    debug: () => {},
  });
  stub('utils/baseUrl', () => 'https://example.test');
  stub('utils/paystack', {
    paystackEnabled: () => paystackOn,
    initializeTransaction: async (args) => {
      seq += 1;
      return { authorization_url: `https://pay.test/${seq}`, __args: args };
    },
  });
  stub('utils/clientNotify', {
    notifyClientEventInBackground: (event, opts) => { sent.push({ event, ...opts }); },
    notifyClientEvent: async (event, opts) => { sent.push({ event, ...opts }); return {}; },
  });
  stub('utils/push', {
    notifyWorker: async (id, m) => { pushes.push({ to: String(id), ...m }); },
    notifyBooking: async () => {}, notifyClient: async () => {}, isExpoPushToken: () => true,
  });

  /* eslint-disable global-require, import/no-dynamic-require */
  const ctrl = require(path.join(ROOT, 'controllers', 'jobIssueController'));
  /* eslint-enable global-require, import/no-dynamic-require */
  return { ctrl, sent, pushes, logs };
}

const asWorker = (handler, body = {}, jobId = '64b7f40000000000000000d1') => {
  const out = { status: null, body: null, err: null };
  const req = {
    params: { id: jobId },
    body,
    worker: { _id: WORKER_ID, fullName: 'Musa Bello', workerNumber: 'EBW-11112222' },
    headers: {}, get: () => undefined, protocol: 'https', ip: '127.0.0.1',
  };
  const res = {
    status(c) { out.status = c; return res; },
    json(b) { out.body = b; return res; },
  };
  return handler(req, res, (e) => { out.err = e; }).then(() => out);
};

/* The admin's half. Takes the params as an object because the decision route
   is nested — `/inquiries/:id/issues/:issueId/decide` — and a positional
   second argument would make every call site a puzzle. */
const asAdmin = (handler, params = {}, body = {}) => {
  const out = { status: null, body: null, err: null };
  const req = {
    params,
    body,
    admin: { email: 'desk@ebutech.test', role: 'subadmin' },
    headers: {}, get: () => undefined, protocol: 'https',
  };
  const res = {
    status(c) { out.status = c; return res; },
    json(b) { out.body = b; return res; },
  };
  return handler(req, res, (e) => { out.err = e; }).then(() => out);
};

/* ══════════════════════════════════════════════════════════════════════════
   THE RULE: a worker raises, an admin approves, only then is anybody billed.
   ══════════════════════════════════════════════════════════════════════════ */
async function aWorkerCannotBillAnybody() {
  const job = makeJob();
  const { ctrl, sent, pushes } = world({ job });

  const r = await asWorker(ctrl.raiseIssue, {
    kind: 'missed_service', serviceId: EXTRA, amount: 12000, note: 'Fitted an extra socket',
  });
  ok(!r.err, `raising a missed-service request failed: ${r.err && r.err.message}`);
  ok(job.issues.length === 1, 'the request was not recorded on the booking');
  if (!job.issues.length) return;

  const issue = job.issues[0];
  ok(issue.status === 'open',
    `the request went straight to "${issue.status}". A worker raising it IS NOT an approval — `
    + 'that middle step is the whole design.');
  ok(!issue.charge || !issue.charge.reference,
    'RAISING A REQUEST MINTED A PAYMENT REFERENCE. A worker would then be able to bill a client '
    + 'directly, which is a mechanism for inventing work after the fact and is indistinguishable '
    + 'from the payment-diversion fraud the conduct flags exist to catch.');

  ok(sent.length === 0,
    `THE CLIENT WAS TOLD BEFORE EBUTECH AGREED (${JSON.stringify(sent.map((x) => x.event))}). A `
    + "worker's claim is not news until it has been reviewed — telling the client now turns every "
    + 'request into a negotiation between the two of them, which is what the admin step prevents.');
  void pushes;

  ok(r.body && /review|approve/i.test(r.body.message || ''),
    `the worker was not told this needs review: "${r.body && r.body.message}". Somebody who thinks `
    + 'they have just billed a client and then has it refused is a worker who stops using this.');
}

/* ══════════════════════════════════════════════════════════════════════════
   The guards on raising one.
   The guards on raising one.
   ══════════════════════════════════════════════════════════════════════════ */
async function theGuardsOnRaising() {
  /* Not somebody else's job. */
  {
    const job = makeJob({ assignedWorker: { id: 'somebody-else', name: 'X' } });
    const { ctrl } = world({ job });
    const r = await asWorker(ctrl.raiseIssue, { kind: 'unsafe', note: 'x' });
    ok(r.err && r.err.statusCode === 403,
      'a worker reported an issue on a job that is not theirs');
  }

  /* A missed service before the work is finished is not a missed service. */
  {
    const job = makeJob({ stage: 'arrived' });
    const { ctrl } = world({ job });
    const r = await asWorker(ctrl.raiseIssue, { kind: 'missed_service', serviceId: EXTRA, amount: 5000 });
    ok(r.err && r.err.code === 'wrong_stage',
      `a missed service was raised at "arrived" (${r.err && r.err.code}). Before the job is `
      + 'finished, extra work belongs in the amount they type at completion — this route exists '
      + 'for the case where they have already been paid.');
  }

  /* …but "unsafe" is allowed from ANY stage, including after it closed.
     Somebody reporting that they were threatened must never meet a rule about
     when they were allowed to say so. */
  {
    const job = makeJob({ stage: 'arrived' });
    const { ctrl } = world({ job });
    const r = await asWorker(ctrl.raiseIssue, { kind: 'unsafe', note: 'Dog loose in the yard' });
    ok(!r.err, `an UNSAFE report was refused at "arrived": ${r.err && r.err.message}`);
    const closed = makeJob({ stage: 'closed' });
    const w2 = world({ job: closed });
    const r2 = await asWorker(w2.ctrl.raiseIssue, { kind: 'unsafe', note: 'Was threatened' });
    ok(!r2.err,
      `an UNSAFE report was refused on a closed job: ${r2.err && r2.err.message}. A worker saying `
      + 'they were threatened must not be told they are too late.');
  }

  /* A service already ON the booking is the work they were paid for. */
  {
    const job = makeJob();
    const { ctrl } = world({ job });
    const r = await asWorker(ctrl.raiseIssue, { kind: 'missed_service', serviceId: BOOKED, amount: 5000 });
    ok(r.err && r.err.code === 'already_booked',
      `claiming a service that is ON the booking gave "${r.err && r.err.code}" — that is the work `
      + 'they were already paid for');
  }

  /* A service from another category is not something EBUTECH sells here. */
  {
    const job = makeJob();
    const { ctrl } = world({ job });
    const r = await asWorker(ctrl.raiseIssue, { kind: 'missed_service', serviceId: OTHER_CAT_SVC, amount: 5000 });
    ok(r.err && r.err.statusCode === 422,
      'a service from a DIFFERENT category was accepted as missed work on this booking');
  }

  /* Free text is not a service. */
  {
    const job = makeJob();
    const { ctrl } = world({ job });
    const r = await asWorker(ctrl.raiseIssue, { kind: 'missed_service', amount: 5000 });
    ok(r.err && r.err.statusCode === 400,
      'a missed service with NO service named was accepted. A typed description is an argument '
      + 'waiting to happen; a catalogue name is something an admin can price and a client '
      + 'recognises from what they booked.');
  }

  /* An amount has to be an amount. */
  {
    const job = makeJob();
    const { ctrl } = world({ job });
    const zero = await asWorker(ctrl.raiseIssue, { kind: 'missed_service', serviceId: EXTRA, amount: 0 });
    ok(zero.err && zero.err.statusCode === 400, 'amount 0 was accepted');
    const negative = await asWorker(ctrl.raiseIssue, { kind: 'missed_service', serviceId: EXTRA, amount: -12000 });
    ok(negative.err && negative.err.statusCode === 400, 'a NEGATIVE amount was accepted');
    const silly = await asWorker(ctrl.raiseIssue, { kind: 'missed_service', serviceId: EXTRA, amount: 1e12 });
    ok(silly.err && silly.err.statusCode === 400, 'an implausibly large amount was accepted');
  }

  /* THE WINDOW. A client should not be billable indefinitely for a job they
     consider long closed. */
  {
    const old = new Date(Date.now() - 30 * 86400000);
    const job = makeJob({ stageTimes: { completedAt: old } });
    const { ctrl } = world({ job });
    const r = await asWorker(ctrl.raiseIssue, { kind: 'missed_service', serviceId: EXTRA, amount: 12000 });
    ok(r.err && r.err.code === 'window_closed',
      `a job finished 30 days ago still accepted a payment request (${r.err && r.err.code}). `
      + '"I fitted an extra socket" a month later is a support conversation, not a bill.');
  }

  /* ONE MONEY REQUEST AT A TIME. Otherwise a worker can queue charges while
     the first is still being reviewed, and the client meets all of them at
     once. */
  {
    const job = makeJob();
    const { ctrl } = world({ job });
    const first = await asWorker(ctrl.raiseIssue, { kind: 'missed_service', serviceId: EXTRA, amount: 12000 });
    ok(!first.err, `the first money request failed: ${first.err && first.err.message}`);
    const second = await asWorker(ctrl.raiseIssue, { kind: 'missed_service', serviceId: EXTRA, amount: 9000 });
    ok(second.err && second.err.code === 'already_open',
      `a second money request stacked on the first (${second.err && second.err.code}), so a worker `
      + 'could queue charges while the first is still being reviewed');
  }

  /* An OPERATIONAL report is not capped the same way — a bad day on site can
     legitimately produce several, and none of them bills anybody. */
  {
    const job = makeJob({ stage: 'arrived' });
    const { ctrl } = world({ job });
    await asWorker(ctrl.raiseIssue, { kind: 'client_absent', note: 'Nobody in' });
    const second = await asWorker(ctrl.raiseIssue, { kind: 'wrong_address', note: 'Number is wrong' });
    ok(!second.err,
      `a second OPERATIONAL report was refused: ${second.err && second.err.message}. The cap is on `
      + 'money requests, not on a worker telling EBUTECH what is happening.');
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   ONLY AN ADMIN TURNS A REQUEST INTO A CHARGE.
   ══════════════════════════════════════════════════════════════════════════ */
async function onlyAnAdminCanApprove() {
  /* Refused: the worker is told, the client never hears about it. */
  {
    const job = makeJob();
    const { ctrl, sent, pushes } = world({ job });
    await asWorker(ctrl.raiseIssue, { kind: 'missed_service', serviceId: EXTRA, amount: 12000 });
    const id = String(job.issues[0]._id);

    const r = await asAdmin(ctrl.decideIssue,
      { id: String(job._id), issueId: id },
      { approve: false, note: 'Not on this booking' });
    ok(!r.err, `rejecting failed: ${r.err && r.err.message}`);
    ok(job.issues[0].status === 'rejected', `status is "${job.issues[0].status}" after a refusal`);
    ok(sent.length === 0, 'a REJECTED request still emailed the client a charge');
    ok(!job.issues[0].charge || !job.issues[0].charge.reference,
      'a refused request still minted a payment reference, so the client could pay it from a '
      + 'stale screen');
    ok(pushes.some((p) => /review/i.test(p.title || '')),
      'the worker was not told their request was refused. A request that vanishes silently sends '
      + 'somebody back to ringing the client directly, which is what this whole feature replaces.');
    ok(job.issues[0].decided && job.issues[0].decided.by === 'desk@ebutech.test',
      'the decision does not record which admin made it');
  }

  /* Approved: THE ADMIN'S AMOUNT WINS, and only now is the client told. */
  {
    const job = makeJob();
    const { ctrl, sent } = world({ job });
    await asWorker(ctrl.raiseIssue, { kind: 'missed_service', serviceId: EXTRA, amount: 12000 });
    const before = JSON.stringify(job.payment);
    const beforeStage = job.stage;

    const r = await asAdmin(ctrl.decideIssue,
      { id: String(job._id), issueId: String(job.issues[0]._id) },
      { approve: true, amount: 8000, note: 'Agreed at ₦8,000' });
    ok(!r.err, `approving failed: ${r.err && r.err.message}`);
    ok(job.issues[0].amount === 8000,
      `the amount is ₦${job.issues[0].amount}, expected the admin's ₦8,000. The worker knows what `
      + 'they did; EBUTECH knows what it charges for it, and overriding is the norm rather than '
      + 'the exception.');
    ok(job.issues[0].status === 'approved', `status is "${job.issues[0].status}" after approval`);
    ok(job.issues[0].charge && /-X/.test(job.issues[0].charge.reference || ''),
      `approval minted "${job.issues[0].charge && job.issues[0].charge.reference}", which does not `
      + 'carry the -X marker the webhook matches on — so it would fall through to the job and '
      + "re-issue the booking's receipt");
    ok(sent.some((s) => s.event === 'additional_charge'),
      `the client was never told after approval: ${JSON.stringify(sent.map((s) => s.event))}`);
    ok(sent[0].mail && sent[0].mail.amount === 8000,
      `the client was emailed ₦${sent[0].mail && sent[0].mail.amount} rather than the approved ₦8,000`);

    /* THE RECEIPT STAYS TRUE. The whole reason this is a separate payment. */
    ok(JSON.stringify(job.payment) === before,
      "AN APPROVED CHARGE REWROTE THE JOB'S PAYMENT. The original receipt number is a settled "
      + 'fact the client may have filed, and making it bigger would make that receipt a lie.');
    ok(job.stage === beforeStage,
      `the job's stage moved from "${beforeStage}" to "${job.stage}". An extra charge is its own `
      + 'small payment; the job stays paid.');

    const again = await asAdmin(ctrl.decideIssue,
      { id: String(job._id), issueId: String(job.issues[0]._id) },
      { approve: true });
    ok(again.err && again.err.code === 'already_decided',
      `a decided request was decided again (${again.err && again.err.code}), which would mint a `
      + 'second charge for the same extra work');
  }

  /* Paystack down: the human's decision still stands. */
  {
    const job = makeJob();
    const { ctrl } = world({ job, paystackOn: false });
    await asWorker(ctrl.raiseIssue, { kind: 'missed_service', serviceId: EXTRA, amount: 12000 });
    const r = await asAdmin(ctrl.decideIssue,
      { id: String(job._id), issueId: String(job.issues[0]._id) }, { approve: true });
    ok(!r.err && job.issues[0].status === 'approved',
      'the approval failed because the gateway was off. Rule 6 — a decision a human made stands, '
      + 'and the client can be collected from by hand.');
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   And the webhook settles the extra WITHOUT touching the job.
   ══════════════════════════════════════════════════════════════════════════ */
async function theWebhookKnowsTheDifference() {
  const job = makeJob();
  const { ctrl, pushes } = world({ job });
  await asWorker(ctrl.raiseIssue, { kind: 'missed_service', serviceId: EXTRA, amount: 12000 });
  await asAdmin(ctrl.decideIssue,
    { id: String(job._id), issueId: String(job.issues[0]._id) }, { approve: true });

  const ref = job.issues[0].charge.reference;
  const before = JSON.stringify(job.payment);

  const settled = await ctrl.settleAdditionalCharge(ref, { channel: 'card', gatewayReference: 'ps_1' });
  ok(settled, 'the webhook could not find the charge by its reference');
  ok(job.issues[0].status === 'paid', `status is "${job.issues[0].status}" after payment`);
  ok(job.issues[0].charge.paidAt, 'paidAt was not stamped');
  ok(JSON.stringify(job.payment) === before,
    "settling the extra rewrote the JOB's payment — the client would end up with a receipt for "
    + 'the extra socket and none for the job they actually paid for');

  /* Redelivered, because Paystack does that.

     Counting `status === 'paid'` rows is NOT the assertion — the status is
     already 'paid', so it stays 1 whether or not the second delivery is
     guarded, and an earlier version of this check passed with the guard
     deleted. What a second settlement actually does is re-stamp `paidAt` and
     push the worker "Extra work paid" again, so those are what get asserted. */
  const paidAt = String(job.issues[0].charge.paidAt);
  const paidPushes = () => pushes.filter((p) => /paid/i.test(p.title || '')).length;
  const pushesAfterFirst = paidPushes();
  const again = await ctrl.settleAdditionalCharge(ref, { channel: 'card', gatewayReference: 'ps_1' });
  ok(again, 'a redelivery could not find the charge it had already settled');
  ok(job.issues.filter((i) => i.status === 'paid').length === 1,
    'a REDELIVERED webhook created a second paid row');
  ok(String(job.issues[0].charge.paidAt) === paidAt,
    'a REDELIVERED webhook moved `paidAt`. Paystack redelivers; that is documented behaviour, not '
    + 'a hypothetical, and the time the client actually paid is not something a retry may rewrite.');
  ok(paidPushes() === pushesAfterFirst,
    `a REDELIVERED webhook pushed the worker again (${pushesAfterFirst} → ${paidPushes()}). Three `
    + 'deliveries of one transfer would read as three payments.');
}

/* ══════════════════════════════════════════════════════════════════════════
   And the REAL webhook routes an extra charge away from the job's receipt.

   This used to be asserted by comparing two `indexOf` results in the source,
   which a mutation walked straight through: commenting the call out left the
   string — and therefore the ordering — intact while nothing was called. So
   this drives controllers/paymentController.handleWebhook itself.
   ══════════════════════════════════════════════════════════════════════════ */
async function theWebhookRoutesByReference() {
  /* Build an approved charge first, through the real controllers. */
  const job = makeJob();
  const { ctrl } = world({ job });
  await asWorker(ctrl.raiseIssue, { kind: 'missed_service', serviceId: EXTRA, amount: 12000 });
  await asAdmin(ctrl.decideIssue,
    { id: String(job._id), issueId: String(job.issues[0]._id) }, { approve: true });
  const extraRef = job.issues[0].charge.reference;
  const jobPaymentBefore = JSON.stringify(job.payment);

  /* Now the webhook, with the job lookup WATCHED rather than assumed. */
  const lookups = [];
  ['models/Wallet', 'utils/wallet', 'utils/sms', 'controllers/paymentController'].forEach(purge);
  stub('models/ContactInquiry', {
    findById: () => query(job),
    findOne: (q) => { lookups.push(q); return query(null); },
    updateOne: async () => ({ modifiedCount: 1 }),
  });
  stub('models/Wallet', { findById: () => query(null), findOne: () => query(null) });
  stub('utils/wallet', { credit: async () => ({}) });
  stub('utils/sms', { sendSms: async () => {}, smsEnabled: () => false });
  stub('utils/email', { emailEnabled: () => false });
  stub('utils/workerExperience', { countCompletedJob: async () => {} });
  stub('models/Worker', { updateOne: async () => ({ modifiedCount: 1 }), findById: () => query(null) });
  const paystackStub = {
    paystackEnabled: () => true,
    verifySignature: () => true,
    initializeTransaction: async () => ({ authorization_url: 'https://pay.test/x' }),
  };
  stub('utils/paystack', paystackStub);

  /* eslint-disable global-require, import/no-dynamic-require */
  const pay = require(path.join(ROOT, 'controllers', 'paymentController'));
  /* eslint-enable global-require, import/no-dynamic-require */

  const fire = async (reference) => {
    const acks = [];
    const body = Buffer.from(JSON.stringify({
      event: 'charge.success',
      data: { reference, amount: 1200000, channel: 'card', customer: {} },
    }));
    const req = { body, headers: { 'x-paystack-signature': 'ok' }, get: () => undefined, protocol: 'https' };
    const res = { sendStatus: (c) => { acks.push(c); return res; }, status: () => res, json: () => res };
    await pay.handleWebhook(req, res);
    await new Promise((r) => setTimeout(r, 25)); // the handler acks, then works
    return acks;
  };

  const acks = await fire(extraRef);
  ok(job.issues[0].status === 'paid',
    `the real webhook did not settle the extra charge (status "${job.issues[0].status}"). An `
    + 'ordering check on the source passed while the call itself was commented out.');
  ok(!lookups.some((q) => q && q['payment.reference'] === extraRef),
    "AN EXTRA CHARGE'S REFERENCE FELL THROUGH TO THE JOB LOOKUP. settleJobAsPaid would then "
    + "rewrite the job's stage and re-issue its receipt number: the client ends up with a receipt "
    + 'for the extra socket and none for the job they actually paid for.');
  ok(JSON.stringify(job.payment) === jobPaymentBefore,
    "the real webhook rewrote the JOB's payment while settling an extra charge");
  ok(acks.length === 1,
    `the webhook answered Paystack ${acks.length} times. It acknowledges once, up front, and then `
    + 'does the work — answering again throws ERR_HTTP_HEADERS_SENT and logs a failure for a '
    + 'delivery that succeeded.');

  /* And a NORMAL job reference still reaches the job path — the guard above
     must not be a wall. */
  lookups.length = 0;
  await fire('EBU-K7M2QP-ABC');
  ok(lookups.some((q) => q && q['payment.reference'] === 'EBU-K7M2QP-ABC'),
    "a normal job payment no longer reaches the job lookup — the additional-charge branch ate it, "
    + 'so no booking would ever be marked paid again');
}
/* ══════════════════════════════════════════════════════════════════════════
   The worker can see what they reported, and what EBUTECH decided.
   ══════════════════════════════════════════════════════════════════════════ */
function theWorkerSeesTheOutcome() {
  const src = fs.readFileSync(path.join(ROOT, 'controllers', 'workerJobController.js'), 'utf8');
  ok(/issues:\s*\(j\.issues \|\| \[\]\)\.map\(issueView\)/.test(src),
    "the worker's job payload does not carry their reports, so somebody who raised a request and "
    + 'missed the push has no way to find out what happened — and goes back to ringing the client');

  const routes = fs.readFileSync(path.join(ROOT, 'routes', 'workerRoutes.js'), 'utf8');
  ok(/router\.post\('\/jobs\/:id\/issues'/.test(routes), 'there is no route to raise an issue');
  ok(/router\.get\('\/jobs\/:id\/issue-kinds'/.test(routes),
    'nothing tells the app WHICH reports apply at this stage, so it has to hardcode the list and '
    + 'will offer "missed a service" on a job that has not finished');

  const admin = fs.readFileSync(path.join(ROOT, 'routes', 'adminRoutes.js'), 'utf8');
  ok(/issues\/:issueId\/decide/.test(admin), 'there is no admin route to decide a report');
  /* The STATEMENT, not the file. A first pass at this searched the whole file
     for `restrictTo('admin')` near the path and matched the comment ABOVE the
     route explaining why it is not used — the check failed on correct code.
     That is the second time a grep in this suite has read my own prose as the
     thing it was describing, so: isolate the call, then assert. */
  const decideStmt = (() => {
    const i = admin.indexOf("router.post('/inquiries/:id/issues/:issueId/decide'");
    return i === -1 ? '' : admin.slice(i, admin.indexOf(';', i) + 1);
  })();
  ok(decideStmt, 'the decide route is not a single router.post statement this check can read');
  ok(/\bprotect\b/.test(decideStmt),
    'the decide route is not behind `protect` — ANYONE could approve a charge against a client');
  ok(!/restrictTo\(/.test(decideStmt),
    'deciding reports is restricted to a MAIN admin. A sub-admin dispatches jobs all day and is '
    + 'exactly who should answer these; every decision is attributed either way.');

  /* The one sentence that keeps the client's email distinguishable from the
     fraud they are warned about. */
  const email = fs.readFileSync(path.join(ROOT, 'utils', 'email.js'), 'utf8');
  const fn = email.slice(email.indexOf('sendClientAdditionalChargeEmail'));
  /* "professional" is the product's word for a worker on every screen; the
     property is the same: pay EBUTECH, never the person who did the work. */
  /* Said through the shared PAY_ONLY sentence now: the function must use it,
     and the sentence must still say never a professional. */
  ok(/never a (worker|professional)|never pay a (worker|professional)/i.test(fn.slice(0, 6000))
    || (/\bPAY_ONLY(_TEXT)?\b/.test(fn.slice(0, 6000)) && /const PAY_ONLY = '[^']*never a (worker|professional)/i.test(email)),
    "the additional-charge email does not tell the client to pay EBUTECH and never a worker. A "
    + 'bill arriving after a receipt is exactly the shape of the scam they are warned about, and '
    + 'this is the sentence that separates the two.');
  ok(/EBUTECH (has reviewed|approved it)/i.test(fn.slice(0, 6000)),
    'the email does not say EBUTECH approved it, so it reads as the worker demanding more money');
}

/* ══════════════════════════════════════════════════════════════════════════
   Per-category experience: "214 jobs" stops meaning electrical ones.
   ══════════════════════════════════════════════════════════════════════════ */
function experienceIsPerCategory() {
  purge('utils/workerExperience');
  stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
  /* eslint-disable global-require, import/no-dynamic-require */
  const xp = require(path.join(ROOT, 'utils', 'workerExperience'));
  /* eslint-enable global-require, import/no-dynamic-require */

  const worker = {
    jobsCompleted: 214,
    rating: { avg: 4.9, count: 180 },
    byCategory: [{ categoryId: CAT_ID, name: 'Electrical Services', jobsCompleted: 214, rating: { avg: 4.9, count: 180 } }],
  };

  const inElectrical = xp.experienceIn(worker, CAT_ID);
  ok(inElectrical.inCategory.jobsCompleted === 214, 'the category figure was lost');
  const inWeb = xp.experienceIn(worker, '64b7f1000000000000000099');
  ok(inWeb.inCategory.jobsCompleted === 0 && inWeb.inCategory.rating === null,
    'A WORKER WITH 214 ELECTRICAL JOBS READS AS EXPERIENCED AT UI/UX. The number was true and the '
    + `impression was false. Got ${JSON.stringify(inWeb.inCategory)}.`);
  ok(inWeb.overall.jobsCompleted === 214,
    'the overall figure was dropped. "New to this, 200 jobs overall" is a more useful sentence '
    + 'than either half, and it is the one an admin wants before a manual assignment.');

  /* A FILE THAT GREP AND GIT TREAT AS BINARY is a file nobody reviews. The
     worker model picked up raw NUL bytes while this field was being added, and
     a NUL anywhere in it makes `git diff` print "Binary files differ" — so the
     most sensitive model in the product would change without anybody seeing
     the change. */
  const workerModel = fs.readFileSync(path.join(ROOT, 'models', 'Worker.js'), 'utf8');
  ok(!workerModel.includes('\u0000'),
    'models/Worker.js contains a raw NUL byte, which makes git and grep treat it as binary — the '
    + 'most sensitive model in the product would then change without anybody seeing the diff');
  ok(/byCategory:\s*\[/.test(workerModel),
    'Worker has no `byCategory`, so there is nowhere to record what somebody is actually '
    + 'experienced at');

  /* And the matcher has to RANK on it, or the field is decoration. */
  const matcher = fs.readFileSync(path.join(ROOT, 'utils', 'candidateMatcher.js'), 'utf8');
  ok(/function rankByStanding\(workers, categoryId\)/.test(matcher),
    'the ranking ignores the category, so a booking for UI/UX design is still offered whoever has '
    + 'done the most jobs of ANY kind — which on this roster is an electrician');
  ok(/byCategory/.test(matcher),
    "the matcher never selects `byCategory`, so the ranking reads an undefined field and every "
    + 'candidate ties');
}

/* ══════════════════════════════════════════════════════════════════════════
   "I forgot one" — and only while nobody is assigned.
   ══════════════════════════════════════════════════════════════════════════ */
function addingAServiceIsBounded() {
  const src = fs.readFileSync(path.join(ROOT, 'controllers', 'contactController.js'), 'utf8');
  const i = src.indexOf('exports.addService');
  const fn = i === -1 ? '' : src.slice(i, src.indexOf('\nexports.', i + 10));
  ok(fn.length > 100, 'there is no addService endpoint');
  ok(/already_assigned/.test(fn),
    'ADDING A SERVICE IS NOT BLOCKED ONCE A WORKER IS ASSIGNED. The scope they accepted is the '
    + 'scope they accepted; growing it underneath them is how somebody arrives expecting one '
    + 'thing and is asked for another.');
  ok(/not_your_booking/.test(fn),
    "the endpoint does not check the booking's email. The assigned worker holds the tracking "
    + 'code, so a code-only caller could grow the job they are about to be sent to.');
  ok(/resolveSelection/.test(fn),
    'it does not go through resolveSelection, so the category cap, the belongs-to-this-category '
    + 'rule and the no-half-remote rule are a second copy here that will drift');
  ok(/existing\.concat/.test(fn),
    'the cap is not checked against the WHOLE booking, so a client could add past the limit one '
    + 'service at a time');

  const routes = fs.readFileSync(path.join(ROOT, 'routes', 'contactRoutes.js'), 'utf8');
  ok(/track\/:code\/add-service/.test(routes), 'the add-service route is not wired');
}

/* ══ Run ══════════════════════════════════════════════════════════════════ */

async function main() {
  await aWorkerCannotBillAnybody();
  await theGuardsOnRaising();
  await onlyAnAdminCanApprove();
  await theWebhookKnowsTheDifference();
  await theWebhookRoutesByReference();
  theWorkerSeesTheOutcome();
  experienceIsPerCategory();
  addingAServiceIsBounded();

  if (errs.length) {
    console.error(`\nFAIL — ${errs.length} problem${errs.length === 1 ? '' : 's'}:\n`);
    errs.forEach((e, i) => console.error(`  ${i + 1}. ${e}\n`));
    process.exit(1);
  }
  console.log('PASS — a worker can report anything, and can bill nobody without a human agreeing.');
}

main().catch((e) => { console.error(e); process.exit(1); });
