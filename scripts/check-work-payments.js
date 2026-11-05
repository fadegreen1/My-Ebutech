// Can a worker ask a client for money mid-job without it becoming a shakedown?
//
// THE GAP. A worker who arrives at a solar job and finds no inverter on the
// wall needs ₦180,000 of hardware before anything can start. They cannot buy a
// client's battery out of their own pocket, and the only route open to them was
// to telephone the client and ask for a transfer — which is the single act every
// client is warned never to perform (rule 3), and is indistinguishable from the
// fraud the arrival code exists to catch. So an honest worker doing the only
// thing available to them looked exactly like a thief.
//
// THE DESIGN, AND WHAT HOLDS IT UP. The client pays EBUTECH directly, with no
// admin on every request, because the figure was agreed between the two of them
// in person on arrival. What makes that safe is NOT trust:
//
//   1. the client sees exactly WHAT and WHY — itemised, for materials. "Pay
//      ₦180,000" is a demand; "1 × 200Ah battery, 1 × 1.5kVA inverter" is
//      something a client can check against a shop price and recognise on a
//      receipt. It is also what makes an invented request hard to write.
//   2. THE CLIENT PAYS IT THEMSELVES. Nothing is ever taken automatically.
//   3. every request is a permanent record both the client and an admin read.
//   4. the amount is measured against EBUTECH's own published band, across the
//      WHOLE job — and beyond it, a human looks first.
//   5. a job already paid and closed has no live negotiation, so it always
//      reaches a desk however small the figure.
//
// Plus two rules that are not about fraud at all but about not lying to people:
//   · a materials payment is NOT the job being paid for. It must never touch
//     `payment`, `stage` or the receipt number.
//   · nobody travels on a price the client has not agreed to.
//
// And the client's half: reporting a problem opens a CASE. REFUNDS ARE MANUAL.
// There is no automatic refund rail anywhere in this product, deliberately —
// a one-click refund is how a wrong one gets issued at speed, and a refund
// wrongly issued cannot be taken back.
//
// No server, no database.
//
// Run: node scripts/check-work-payments.js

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

const WORKER_ID = '64b7f30000000000000000c1';
const OTHER_WORKER = '64b7f30000000000000000c9';
const JOB_ID = '64b7f40000000000000000d1';

function makeJob(over = {}) {
  const job = {
    _id: JOB_ID,
    trackingCode: 'EBU-K7M2QP',
    stage: 'arrived',
    name: 'Ada Okafor',
    email: 'ada@example.com',
    phone: '2348012345678',
    propertyType: 'Home / House',
    serviceCategory: { id: '64b7f1000000000000000001', name: 'Solar Services' },
    services: [{ id: '64b7f20000000000000000a1', name: 'Inverter installation' }],
    assignedWorker: { id: WORKER_ID, name: 'Musa Bello', phone: '2348098765432' },
    /* EBUTECH said this job was ₦60,000–₦120,000. Every ceiling below is
       measured off that, which is the point: it is the one figure on the job
       nobody standing in the building has an interest in. */
    estimate: { basis: 'banded', min: 60000, max: 120000, typical: 90000 },
    payment: { status: 'none' },
    paymentRequests: [],
    clientReports: [],
    stageTimes: {},
    async save() { this.__saves = (this.__saves || 0) + 1; return this; },
    ...over,
  };
  job.paymentRequests.id = (w) => job.paymentRequests.find((r) => String(r._id) === String(w));
  job.clientReports.id = (w) => job.clientReports.find((r) => String(r._id) === String(w));
  return job;
}

function world({ job, paystackOn = true } = {}) {
  ['models/ContactInquiry', 'utils/logger', 'utils/email', 'utils/push', 'utils/baseUrl',
    'utils/paystack', 'utils/clientNotify', 'utils/platformFee', 'utils/estimator',
    'controllers/paymentRequestController', 'controllers/clientReportController',
    'controllers/priceAdjustmentController'].forEach(purge);

  const sent = [];
  const pushes = [];
  const logs = [];
  let minted = 0;

  stub('models/ContactInquiry', {
    findById: () => query(job),
    findOne: () => query(job),
    updateOne: claimOn(job),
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
    /* The real webhook verifies this before doing anything, and a stub without
       it answers Paystack zero times and silently does nothing — which reads
       in the output as the feature being broken rather than the harness. */
    verifySignature: () => true,
    initializeTransaction: async (args) => {
      minted += 1;
      return { authorization_url: `https://pay.test/${minted}`, __args: args };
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
  const pay = require(path.join(ROOT, 'controllers', 'paymentRequestController'));
  const reports = require(path.join(ROOT, 'controllers', 'clientReportController'));
  const adjust = require(path.join(ROOT, 'controllers', 'priceAdjustmentController'));
  /* eslint-enable global-require, import/no-dynamic-require */
  return { pay, reports, adjust, sent, pushes, logs, mintedCount: () => minted };
}

const asWorker = (handler, body = {}, params = {}, who = WORKER_ID) => {
  const out = { status: null, body: null, err: null };
  const req = {
    params: { id: JOB_ID, ...params },
    body,
    worker: { _id: who, fullName: who === WORKER_ID ? 'Musa Bello' : 'Someone Else', workerNumber: 'EBW-11112222' },
    headers: {}, get: () => undefined, protocol: 'https', ip: '127.0.0.1',
  };
  const res = {
    status(c) { out.status = c; return res; },
    json(b) { out.body = b; return res; },
  };
  return handler(req, res, (e) => { out.err = e; }).then(() => out);
};

const asClient = (handler, body = {}, params = {}) => {
  const out = { status: null, body: null, err: null };
  const req = { params: { code: 'EBU-K7M2QP', id: JOB_ID, ...params }, body, headers: {}, get: () => undefined, protocol: 'https' };
  const res = { status(c) { out.status = c; return res; }, json(b) { out.body = b; return res; } };
  return handler(req, res, (e) => { out.err = e; }).then(() => out);
};

const asAdmin = (handler, body = {}, params = {}) => {
  const out = { status: null, body: null, err: null };
  const req = { params: { id: JOB_ID, ...params }, body, admin: { email: 'desk@ebutech.test', role: 'subadmin' }, headers: {}, get: () => undefined, protocol: 'https' };
  const res = { status(c) { out.status = c; return res; }, json(b) { out.body = b; return res; } };
  return handler(req, res, (e) => { out.err = e; }).then(() => out);
};

/* ══════════════════════════════════════════════════════════════════════════
   THE SOLAR CASE: the worker arrives, finds no inverter, and can act.
   ══════════════════════════════════════════════════════════════════════════ */
async function theWholePointOfThisFeature() {
  const job = makeJob();
  const { pay, sent, pushes } = world({ job });

  const r = await asWorker(pay.raiseRequest, {
    purpose: 'materials',
    amount: 95000,
    items: [
      { name: '200Ah battery', qty: 1, amount: 60000 },
      { name: '1.5kVA inverter', qty: 1, amount: 30000 },
      { name: 'Mounting rails', qty: 4 },
    ],
  });

  ok(!r.err, `a materials request on arrival failed: ${r.err && r.err.message}`);
  ok(job.paymentRequests.length === 1, 'the request was not recorded on the booking');
  if (!job.paymentRequests.length) return;
  const req0 = job.paymentRequests[0];

  /* STRAIGHT TO THE CLIENT. This is the whole decision the design turns on:
     making a worker standing in somebody's compound wait for a desk is a
     client's day gone and — the thing this exists to prevent — a phone call
     asking for a transfer. */
  ok(req0.status === 'awaiting_payment',
    `an in-band materials request went to "${req0.status}" instead of straight to the client. `
    + 'Making a worker in a compound wait for a desk is how this feature stops being used and the '
    + 'phone call comes back.');
  ok(req0.charge && req0.charge.reference,
    'no payment reference was minted, so the client has nothing to pay');
  ok(/-P/.test(req0.charge.reference),
    `the reference "${req0.charge.reference}" does not carry the -P marker the webhook matches on, `
    + "so a materials payment would fall through and settle the whole job for the price of a battery");
  ok(req0.charge.checkoutUrl, 'no checkout link, so the client cannot actually pay it');

  /* THE ITEMISED LIST SURVIVED, and reached the client. It is the single most
     important field here. */
  ok(req0.items && req0.items.length === 3,
    `the itemised list was lost (${req0.items && req0.items.length} items). "Pay ₦95,000" is a `
    + 'demand; the list is what a client can check against a shop price.');
  ok(req0.items[2].qty === 4, 'a quantity was dropped');

  const mail = sent.find((s) => s.event === 'work_payment_request');
  ok(mail, `the client was not told: ${JSON.stringify(sent.map((s) => s.event))}`);
  ok(mail && mail.mail && mail.mail.items && mail.mail.items.length === 3,
    'the EMAIL does not carry the itemised list, so the client is asked for a figure with no '
    + 'explanation — which is exactly the shape of the fraud they are warned about');
  ok(mail && mail.mail && mail.mail.blocksWork === true,
    'the email does not say work is waiting on this, so a client has no idea it is urgent');

  /* RULE 5: nothing on a lock screen. */
  const body = (mail && mail.push && mail.push.body) || '';
  ok(!/95|₦|battery|inverter|Musa/i.test(body),
    `the push body leaks detail onto a lock screen: "${body}"`);

  /* RULE 3, on the worker's own screen: do not collect this yourself. */
  ok(/never collect|never a worker|pay EBUTECH/i.test((r.body && r.body.message) || ''),
    `the worker is not told the money comes to EBUTECH: "${r.body && r.body.message}". That `
    + 'sentence is the one that stops an honest worker taking a transfer.');

  /* And the worker's own view withholds the checkout link. */
  const view = r.body && r.body.data;
  ok(view && view.checkoutUrl === undefined,
    'THE WORKER WAS GIVEN THE CHECKOUT LINK. They can see that EBUTECH asked, which is what stops '
    + 'them chasing; a link is a way to chase. Rule 3 — the money is not theirs to collect.');
  void pushes;
}

/* ══════════════════════════════════════════════════════════════════════════
   The guards. Each one is a way this would otherwise become a shakedown.
   ══════════════════════════════════════════════════════════════════════════ */
async function theGuards() {
  /* Not somebody else's job. */
  {
    const job = makeJob();
    const { pay } = world({ job });
    const r = await asWorker(pay.raiseRequest, { purpose: 'labour', amount: 5000, reason: 'work done' }, {}, OTHER_WORKER);
    ok(r.err && r.err.statusCode === 403, 'a worker billed a job that is not theirs');
  }

  /* Materials BEFORE arriving is a guess, and the grid already guesses better. */
  {
    const job = makeJob({ stage: 'assigned' });
    const { pay } = world({ job });
    const r = await asWorker(pay.raiseRequest, { purpose: 'materials', amount: 5000, items: [{ name: 'x' }] });
    ok(r.err && r.err.code === 'wrong_stage',
      `materials were requested at "assigned" (${r.err && r.err.code}). The whole point of asking `
      + 'then rather than beforehand is that somebody has SEEN the place.');
  }

  /* No itemised list, no materials request. */
  {
    const job = makeJob();
    const { pay } = world({ job });
    const r = await asWorker(pay.raiseRequest, { purpose: 'materials', amount: 95000 });
    ok(r.err && r.err.code === 'items_required',
      `a materials request with no list was accepted (${r.err && r.err.code}). "Pay ₦95,000" is a `
      + 'demand a client has no way to evaluate.');
  }

  /* Anything that is not a first materials request needs a written reason. */
  {
    const job = makeJob({ stage: 'in_progress' });
    const { pay } = world({ job });
    const r = await asWorker(pay.raiseRequest, { purpose: 'labour', amount: 5000 });
    ok(r.err && r.err.code === 'reason_required',
      `a workmanship request with no reason was accepted (${r.err && r.err.code}). The client sees `
      + 'this, and nothing else explains it.');
  }

  /* A SECOND materials request is allowed — walls come down — but only with a
     reason, because somebody has to say why the first was not enough. */
  {
    const job = makeJob({ stage: 'in_progress' });
    const { pay } = world({ job });
    await asWorker(pay.raiseRequest, { purpose: 'materials', amount: 40000, items: [{ name: 'battery' }] });
    job.paymentRequests[0].status = 'paid';

    const noReason = await asWorker(pay.raiseRequest, {
      purpose: 'materials', amount: 20000, items: [{ name: 'more cable' }],
    });
    ok(noReason.err && noReason.err.code === 'reason_required',
      `a SECOND materials request went through with no reason (${noReason.err && noReason.err.code}). `
      + 'Materials is meant to happen once — somebody has to say why the first was not enough, and '
      + 'that sentence is the record the client and the admin read.');

    const withReason = await asWorker(pay.raiseRequest, {
      purpose: 'materials',
      amount: 20000,
      items: [{ name: 'more cable' }],
      reason: 'Took the wall down and the old wiring behind it is perished',
    });
    ok(!withReason.err,
      `a second materials request WITH a reason was refused: ${withReason.err && withReason.err.message}. `
      + 'Sometimes a wall comes down and there is more behind it.');
  }

  /* One LIVE request per purpose: two at once is a client asked twice. */
  {
    const job = makeJob();
    const { pay } = world({ job });
    await asWorker(pay.raiseRequest, { purpose: 'materials', amount: 20000, items: [{ name: 'battery' }] });
    const second = await asWorker(pay.raiseRequest, {
      purpose: 'materials', amount: 20000, items: [{ name: 'battery' }], reason: 'another one',
    });
    /* `request_open` since the owner's rule widened it: ONE open request of
       any kind, not one per purpose (check-payment-requests holds the rest). */
    ok(second.err && second.err.code === 'request_open',
      `two LIVE requests for the same thing were allowed (${second.err && second.err.code}), which `
      + 'is how an honest worker ends up looking like they are double-billing');
  }

  /* Amounts. */
  {
    const job = makeJob({ stage: 'in_progress' });
    const { pay } = world({ job });
    const zero = await asWorker(pay.raiseRequest, { purpose: 'labour', amount: 0, reason: 'work done today' });
    ok(zero.err, 'a request for ₦0 was accepted');
    const negative = await asWorker(pay.raiseRequest, { purpose: 'labour', amount: -5000, reason: 'work done today' });
    ok(negative.err, 'a NEGATIVE amount was accepted');
    const silly = await asWorker(pay.raiseRequest, { purpose: 'labour', amount: 1e12, reason: 'work done today' });
    ok(silly.err, 'an implausibly large amount was accepted');
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   THE BAND IS THE CEILING. Beyond it, a human looks first.
   ══════════════════════════════════════════════════════════════════════════ */
async function theBandDecidesWhoLooks() {
  /* Inside: straight to the client. Checked above, so here: OUTSIDE. */
  {
    const job = makeJob({ stage: 'in_progress' });
    const { pay, sent } = world({ job });
    /* The band tops out at ₦120,000, so the ceiling is ₦180,000. */
    const r = await asWorker(pay.raiseRequest, {
      purpose: 'extra_work', amount: 400000, reason: 'the whole building needed rewiring',
    });
    ok(!r.err, `an over-band request was refused outright: ${r.err && r.err.message}. It should `
      + 'reach a desk, not be blocked — the worker may well be right.');
    ok(job.paymentRequests[0] && job.paymentRequests[0].status === 'pending_admin',
      `a request more than three times EBUTECH's own band went straight to the client `
      + `("${job.paymentRequests[0] && job.paymentRequests[0].status}"). At that distance "the `
      + 'building was bigger than it looked" and an invented figure cannot be told apart.');
    ok(sent.length === 0,
      `THE CLIENT WAS ASKED FOR AN OVER-BAND AMOUNT BEFORE ANYBODY CHECKED: ${JSON.stringify(sent.map((s) => s.event))}`);
    ok(!job.paymentRequests[0].charge || !job.paymentRequests[0].charge.reference,
      'a reference was minted for a request nobody has approved, so the client could pay it from '
      + 'a stale screen');
    ok(/EBUTECH/i.test((r.body && r.body.message) || '') && /review|check/i.test((r.body && r.body.message) || ''),
      `the worker was not told it is being checked: "${r.body && r.body.message}"`);
    ok(job.paymentRequests[0].review && job.paymentRequests[0].review.becauseOver,
      'nothing records WHY this landed on a desk, so the admin opening it has to work it out');
  }

  /* THE STACK. Three plausible requests that are not plausible together. */
  {
    const job = makeJob({ stage: 'in_progress' });
    const { pay } = world({ job });
    const r1 = await asWorker(pay.raiseRequest, { purpose: 'materials', amount: 90000, items: [{ name: 'battery' }] });
    ok(!r1.err, `stack setup: first request failed: ${r1.err && r1.err.message}`);
    job.paymentRequests[0].status = 'paid';
    const r2 = await asWorker(pay.raiseRequest, { purpose: 'labour', amount: 80000, reason: 'two days of work' });
    ok(!r2.err, `stack setup: second request failed: ${r2.err && r2.err.message}`);
    job.paymentRequests[1].status = 'paid';

    /* ₦170,000 already. One more ₦80,000 breaks the ₦180,000 ceiling. */
    const r3 = await asWorker(pay.raiseRequest, { purpose: 'extra_work', amount: 80000, reason: 'extra sockets fitted' });
    ok(!r3.err, `stack setup: third request failed: ${r3.err && r3.err.message}`);
    const third = job.paymentRequests[2];
    ok(third && third.status === 'pending_admin',
      `THE CEILING IS CHECKED PER REQUEST, NOT PER JOB (third went to "${third && third.status}"). `
      + 'Three plausible requests on a ₦120,000 job add up to something nobody agreed to, and '
      + 'checking them one at a time never catches it.');
  }

  /* A JOB ALREADY PAID AND CLOSED always reaches a desk, however small. */
  {
    const job = makeJob({ stage: 'paid', payment: { status: 'paid', amount: 90000, receiptNumber: 'EBR-1' } });
    const { pay, sent } = world({ job });
    const r = await asWorker(pay.raiseRequest, { purpose: 'labour', amount: 3000, reason: 'bit extra on the day' });
    ok(!r.err && job.paymentRequests[0].status === 'pending_admin',
      `a small request on an ALREADY-PAID job went straight to the client `
      + `("${job.paymentRequests[0] && job.paymentRequests[0].status}"). The client has filed a `
      + 'receipt and there is no conversation left to protect them — that is the one case where an '
      + 'admin is the control.');
    ok(sent.length === 0, 'the client was billed on a settled job with nobody checking');
    ok(job.paymentRequests[0].review && job.paymentRequests[0].review.becauseSettled,
      'nothing records that this reached a desk because the job was settled');
  }

  /* AN UNPRICED JOB still has a ceiling. */
  {
    const job = makeJob({ stage: 'in_progress', estimate: { basis: 'none', min: null, max: null, typical: null } });
    const { pay } = world({ job });
    await asWorker(pay.raiseRequest, { purpose: 'labour', amount: 300000, reason: 'a lot of work' });
    ok(job.paymentRequests[0].status === 'pending_admin',
      'AN UNPRICED JOB HAS NO CEILING. That is the one case where a figure has nothing to '
      + 'contradict it, so it is the last place to leave unbounded.');
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   The job's own payment, stage and RECEIPT are never touched.
   ══════════════════════════════════════════════════════════════════════════ */
async function theJobsReceiptStaysTrue() {
  const job = makeJob({
    stage: 'in_progress',
    payment: { status: 'paid', amount: 90000, receiptNumber: 'EBR-2608-K7M2QP', reference: 'EBU-K7M2QP-ABC' },
  });
  const { pay, pushes } = world({ job });

  const beforePayment = JSON.stringify(job.payment);
  const beforeStage = job.stage;

  await asWorker(pay.raiseRequest, { purpose: 'materials', amount: 50000, items: [{ name: 'cable' }] });
  const ref = job.paymentRequests[0].charge.reference;

  ok(JSON.stringify(job.payment) === beforePayment,
    "RAISING A REQUEST REWROTE THE JOB'S PAYMENT");

  const settled = await pay.settleRequest(ref, { channel: 'card', gatewayReference: 'ps_9' });
  ok(settled, 'the webhook could not find the request by its reference');
  ok(job.paymentRequests[0].status === 'paid',
    `status is "${job.paymentRequests[0].status}" after payment`);
  ok(JSON.stringify(job.payment) === beforePayment,
    "PAYING FOR MATERIALS REWROTE THE JOB'S PAYMENT. A materials payment is not the job being "
    + "paid for — folding it in makes the client's receipt say something untrue.");
  ok(job.stage === beforeStage,
    `paying for materials moved the job from "${beforeStage}" to "${job.stage}"`);

  /* The worker needs this push: they are standing in a building unable to
     start until the money lands. */
  const told = pushes.filter((p) => /paid|start/i.test(p.title || ''));
  ok(told.length === 1,
    `the worker was pushed ${told.length} times when materials were paid, expected 1. On a `
    + 'materials request this push is the difference between waiting and working.');
  ok(/start/i.test(told[0] && told[0].title),
    `the materials-paid push does not say they can start: "${told[0] && told[0].title}"`);

  /* Redelivered, because Paystack does that. */
  const paidAt = String(job.paymentRequests[0].charge.paidAt);
  const again = await pay.settleRequest(ref, { channel: 'card', gatewayReference: 'ps_9' });
  ok(again, 'a redelivery could not find the request it had already settled');
  ok(String(job.paymentRequests[0].charge.paidAt) === paidAt,
    'a REDELIVERED webhook moved `paidAt`. Paystack redelivers; that is documented behaviour.');
  ok(pushes.filter((p) => /paid|start/i.test(p.title || '')).length === 1,
    'a REDELIVERED webhook pushed the worker a second time — three deliveries of one transfer '
    + 'would read as three payments');

  /* And the webhook has to consult this BEFORE matching the job. */
  const src = fs.readFileSync(path.join(ROOT, 'controllers', 'paymentController.js'), 'utf8');
  const hook = src.indexOf('paymentRequestController.settleRequest');
  const jobLookup = src.indexOf("'payment.reference': reference");
  ok(hook > -1 && hook < jobLookup,
    "the webhook does not check for a work payment BEFORE matching the job, so a materials "
    + "reference falls through to settleJobAsPaid and marks the whole booking paid for the price "
    + 'of a battery');
}

/* ══════════════════════════════════════════════════════════════════════════
   And the REAL webhook routes a materials payment away from the job.

   Checking the ordering by comparing two `indexOf` results is not enough, and
   a mutation proved it: commenting the call out leaves the string — and so the
   ordering — intact while nothing is actually called. So this drives
   controllers/paymentController.handleWebhook itself.
   ══════════════════════════════════════════════════════════════════════════ */
async function theRealWebhookRoutesIt() {
  const job = makeJob({
    stage: 'in_progress',
    payment: { status: 'paid', amount: 90000, receiptNumber: 'EBR-2608-K7M2QP', reference: 'EBU-K7M2QP-ABC' },
  });
  const { pay } = world({ job });
  await asWorker(pay.raiseRequest, { purpose: 'materials', amount: 50000, items: [{ name: 'cable' }] });
  const ref = job.paymentRequests[0].charge.reference;
  const paymentBefore = JSON.stringify(job.payment);
  const stageBefore = job.stage;

  const lookups = [];
  ['models/Wallet', 'utils/wallet', 'utils/sms', 'models/Worker', 'utils/workerExperience',
    'controllers/paymentController'].forEach(purge);
  stub('models/ContactInquiry', {
    findById: () => query(job),
    findOne: (q) => {
      lookups.push(q);
      /* The work-payment lookup must FIND the job; the job lookup must not be
         reached at all. Answering the first and recording both is what makes
         the difference visible. */
      if (q && q['paymentRequests.charge.reference']) return query(job);
      return query(null);
    },
    updateOne: async () => ({ modifiedCount: 1 }),
  });
  stub('models/Wallet', { findById: () => query(null), findOne: () => query(null) });
  stub('utils/wallet', { credit: async () => ({}) });
  stub('utils/sms', { sendSms: async () => {}, smsEnabled: () => false });
  stub('utils/email', { emailEnabled: () => false });
  stub('utils/workerExperience', { countCompletedJob: async () => {} });
  stub('models/Worker', { updateOne: async () => ({ modifiedCount: 1 }), findById: () => query(null) });

  /* eslint-disable global-require, import/no-dynamic-require */
  const paymentCtrl = require(path.join(ROOT, 'controllers', 'paymentController'));
  /* eslint-enable global-require, import/no-dynamic-require */

  const acks = [];
  const body = Buffer.from(JSON.stringify({
    event: 'charge.success',
    data: { reference: ref, amount: 5000000, channel: 'card', customer: {} },
  }));
  const req = { body, headers: { 'x-paystack-signature': 'ok' }, get: () => undefined, protocol: 'https' };
  const res = { sendStatus: (c) => { acks.push(c); return res; }, status: () => res, json: () => res };
  await paymentCtrl.handleWebhook(req, res);
  await new Promise((r) => setTimeout(r, 30));

  ok(job.paymentRequests[0].status === 'paid',
    `the real webhook did not settle the materials payment (status "${job.paymentRequests[0].status}"). `
    + 'An ordering check on the source passed while the call itself was commented out.');
  ok(!lookups.some((q) => q && q['payment.reference'] === ref),
    "A MATERIALS REFERENCE REACHED THE JOB LOOKUP. settleJobAsPaid would mark the whole booking "
    + "paid and issue its receipt for the price of a battery.");
  ok(JSON.stringify(job.payment) === paymentBefore && job.stage === stageBefore,
    "the real webhook rewrote the job's payment or stage while settling a materials payment");
  ok(acks.length === 1,
    `the webhook answered Paystack ${acks.length} times — it acknowledges once, up front`);
}

/* ══════════════════════════════════════════════════════════════════════════
   The admin's half, for the ones that reached a desk.
   ══════════════════════════════════════════════════════════════════════════ */
async function theDeskDecides() {
  /* Rejected: the worker is told, the client never hears about it. */
  {
    const job = makeJob({ stage: 'in_progress' });
    const { pay, sent, pushes } = world({ job });
    await asWorker(pay.raiseRequest, { purpose: 'extra_work', amount: 400000, reason: 'whole building' });
    const id = String(job.paymentRequests[0]._id);

    const r = await asAdmin(pay.decideRequest, { approve: false, note: 'Reprice this as a new booking' }, { requestId: id });
    ok(!r.err, `rejecting failed: ${r.err && r.err.message}`);
    ok(job.paymentRequests[0].status === 'rejected', `status is "${job.paymentRequests[0].status}"`);
    ok(sent.length === 0, 'a REJECTED request still asked the client for money');
    ok(pushes.some((p) => /review/i.test(p.title || '')),
      'the worker was not told their request was refused. A request that vanishes silently sends '
      + 'somebody back to ringing the client directly, which is what this replaces.');
    ok(job.paymentRequests[0].review.by === 'desk@ebutech.test',
      'the decision does not record who made it');

    const again = await asAdmin(pay.decideRequest, { approve: true, note: 'changed my mind' }, { requestId: id });
    ok(again.err && again.err.code === 'already_decided',
      `a decided request was decided again (${again.err && again.err.code}), which would mint a `
      + 'second charge for the same work');
  }

  /* Approved: the ADMIN's figure wins, and only now is the client asked. */
  {
    const job = makeJob({ stage: 'in_progress' });
    const { pay, sent } = world({ job });
    await asWorker(pay.raiseRequest, { purpose: 'extra_work', amount: 400000, reason: 'whole building' });
    const id = String(job.paymentRequests[0]._id);

    const r = await asAdmin(pay.decideRequest, { approve: true, amount: 250000, note: 'Agreed at ₦250,000' }, { requestId: id });
    ok(!r.err, `approving failed: ${r.err && r.err.message}`);
    ok(job.paymentRequests[0].amount === 250000,
      `the amount is ₦${job.paymentRequests[0].amount}, expected the admin's ₦250,000. They are `
      + 'the ones who know what EBUTECH charges, and that is the entire reason it reached them.');
    ok(job.paymentRequests[0].status === 'awaiting_payment',
      `status after approval is "${job.paymentRequests[0].status}"`);
    ok(job.paymentRequests[0].charge && job.paymentRequests[0].charge.reference,
      'approval did not mint a reference, so the client has nothing to pay');
    ok(sent.some((s) => s.event === 'work_payment_request'),
      'the client was never asked after approval');
    ok(sent[0].mail.amount === 250000,
      `the client was emailed ₦${sent[0].mail.amount} rather than the approved ₦250,000`);
  }

  /* Paystack off: the human's decision still stands (rule 6). */
  {
    const job = makeJob({ stage: 'in_progress' });
    const { pay } = world({ job, paystackOn: false });
    await asWorker(pay.raiseRequest, { purpose: 'extra_work', amount: 400000, reason: 'whole building' });
    const r = await asAdmin(pay.decideRequest, { approve: true, note: 'fine' },
      { requestId: String(job.paymentRequests[0]._id) });
    ok(!r.err && job.paymentRequests[0].status === 'awaiting_payment',
      'the approval failed because the gateway was off. Rule 6 — a decision a human made stands, '
      + 'and the client can be collected from by hand.');
  }

  /* A worker can withdraw their own mistake, but not after it is paid. */
  {
    const job = makeJob();
    const { pay } = world({ job });
    await asWorker(pay.raiseRequest, { purpose: 'materials', amount: 20000, items: [{ name: 'battery' }] });
    const id = String(job.paymentRequests[0]._id);

    const notMine = await asWorker(pay.cancelRequest, {}, { requestId: id }, OTHER_WORKER);
    ok(notMine.err, "another worker cancelled somebody else's request");

    const mine = await asWorker(pay.cancelRequest, {}, { requestId: id });
    ok(!mine.err && job.paymentRequests[0].status === 'cancelled',
      `cancelling own request failed: ${mine.err && mine.err.message}. The alternative is a `
      + "worker whose mistake is permanent on the client's screen and whose only fix is a phone "
      + 'call — the exact conversation this replaces.');

    job.paymentRequests[0].status = 'paid';
    const tooLate = await asWorker(pay.cancelRequest, {}, { requestId: id });
    ok(tooLate.err && tooLate.err.code === 'not_open',
      'a PAID request was cancelled, which would hide money the client actually sent');
  }

  /* ── REASSIGNMENT: the job is now somebody else's, the request is not ───
     The job-level "is this yours" check passes for the NEW worker, so only the
     request-level owner check stands between them and withdrawing a request
     the previous worker raised. An admin reassigning a job is ordinary, and
     the first worker may be owed for materials they already bought. */
  {
    const job = makeJob({ assignedWorker: { id: OTHER_WORKER, name: 'Someone Else' } });
    const { pay } = world({ job });
    job.paymentRequests.push({
      _id: 'req-from-previous-worker',
      purpose: 'materials',
      amount: 40000,
      status: 'awaiting_payment',
      items: [{ name: 'battery', qty: 1 }],
      raisedBy: { id: WORKER_ID, name: 'Musa Bello' },
      charge: { reference: 'EBU-K7M2QP-PXYZ' },
    });
    const r = await asWorker(pay.cancelRequest, {}, { requestId: 'req-from-previous-worker' }, OTHER_WORKER);
    ok(r.err && r.err.statusCode === 403,
      'A REASSIGNED WORKER CANCELLED THE PREVIOUS WORKER\'S REQUEST. The job-level check passes '
      + 'for them — only the per-request owner check stands here, and the first worker may '
      + `already have bought the materials. Got ${r.err ? r.err.statusCode : 'success'}.`);
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   NOBODY TRAVELS ON A PRICE THE CLIENT HAS NOT AGREED TO.
   ══════════════════════════════════════════════════════════════════════════ */
async function theCappedAdjustment() {
  const job = makeJob({ stage: 'assigned' });
  const { adjust, sent, pushes } = world({ job });

  ok(adjust.ADJUSTMENT_CAP_NGN === 10000,
    `the cap is ₦${adjust.ADJUSTMENT_CAP_NGN}, expected ₦10,000. This number is load-bearing: it `
    + 'is what makes a worker-set figure acceptable without a human checking each one.');

  /* Over the cap. */
  const over = await asWorker(adjust.propose, { amount: 25000, reason: 'this is a long way out' });
  ok(over.err && over.err.code === 'over_cap',
    `₦25,000 was accepted over a ₦10,000 cap (${over.err && over.err.code})`);

  /* No reason. */
  const bare = await asWorker(adjust.propose, { amount: 3000 });
  ok(bare.err && bare.err.code === 'reason_required',
    `an adjustment with no reason was accepted (${bare.err && bare.err.code}). "₦3,000 more" is a `
    + 'demand; the reason is the only thing the client has to decide on.');

  /* Proper one. */
  const r = await asWorker(adjust.propose, {
    amount: 3000, reason: 'This is 40 minutes out and the job is one socket',
  });
  ok(!r.err, `a valid adjustment failed: ${r.err && r.err.message}`);
  ok(job.priceAdjustment && job.priceAdjustment.status === 'proposed',
    `status is "${job.priceAdjustment && job.priceAdjustment.status}"`);

  const mail = sent.find((s) => s.event === 'price_adjustment');
  ok(mail, `the client was not told: ${JSON.stringify(sent.map((s) => s.event))}`);
  ok(mail && mail.mail && /40 minutes/.test(mail.mail.reason || ''),
    "the email does not carry the worker's reason, which is the whole of what is being decided on");
  ok(mail && mail.mail && mail.mail.cap === 10000,
    'the email does not say what the cap is. A ceiling a client can read in advance is a '
    + 'different proposition from an open box.');
  ok(!/3,000|₦|socket/i.test((mail && mail.push && mail.push.body) || ''),
    `the push leaks the figure or the reason onto a lock screen: "${mail && mail.push && mail.push.body}"`);

  /* ── THE GATE. This is the rule, and a hidden button is not it. ───────── */
  const blocked = adjust.blockedFromTravelling(job);
  ok(blocked && blocked.code === 'adjustment_pending',
    'A WORKER CAN SET OFF WHILE THE CLIENT HAS NOT ANSWERED. "The client accepts, and then the '
    + 'worker travels" is only true if something refuses the second without the first.');

  /* One per job, whatever the outcome — "ask, get refused, ask for less" is
     haggling over a booking. */
  const twice = await asWorker(adjust.propose, { amount: 1000, reason: 'how about this instead' });
  ok(twice.err && twice.err.code === 'already_asked',
    `a second adjustment was allowed (${twice.err && twice.err.code})`);

  /* The client's answer needs the booking's EMAIL. */
  const noProof = await asClient(adjust.decide, { accept: true });
  ok(noProof.err && noProof.err.code === 'not_your_booking',
    `an adjustment was accepted with no proof of the booking (${noProof.err && noProof.err.code}). `
    + 'The assigned worker holds the tracking code, so a code-only caller here is a worker '
    + 'accepting their own price rise.');
  const wrongProof = await asClient(adjust.decide, { accept: true, email: 'someone@else.test' });
  ok(wrongProof.err && wrongProof.err.code === 'not_your_booking',
    "a stranger's email accepted the adjustment");

  /* Accepted → the gate opens. */
  const yes = await asClient(adjust.decide, { accept: true, email: 'ada@example.com' });
  ok(!yes.err, `the client could not accept: ${yes.err && yes.err.message}`);
  ok(job.priceAdjustment.status === 'accepted', `status is "${job.priceAdjustment.status}"`);
  ok(adjust.blockedFromTravelling(job) === null,
    'THE GATE STAYED SHUT AFTER THE CLIENT AGREED, so the worker still cannot set off');
  ok(pushes.some((p) => /agreed|price/i.test(p.title || '')),
    'the worker was not told the client agreed, so they are sitting waiting for a push that '
    + 'never comes');

  /* Declined → the gate also opens, and nothing is owed. A decline must not
     strand the job. */
  {
    const job2 = makeJob({ stage: 'assigned' });
    const w2 = world({ job: job2 });
    await asWorker(w2.adjust.propose, { amount: 3000, reason: 'long way out for a small job' });
    const no = await asClient(w2.adjust.decide, { accept: false, email: 'ada@example.com' });
    ok(!no.err && job2.priceAdjustment.status === 'declined',
      `declining failed: ${no.err && no.err.message}`);
    ok(w2.adjust.blockedFromTravelling(job2) === null,
      'A DECLINED ADJUSTMENT STRANDED THE JOB — the worker can now never travel. Nobody is '
      + 'forced: not the client into paying more, and not the worker into a job that does not pay '
      + 'for itself, but a decline must leave the original booking workable.');
    ok(/original price/i.test((no.body && no.body.message) || ''),
      `the client is not told the original price stands: "${no.body && no.body.message}"`);
  }

  /* Too late: already travelling. */
  {
    const job3 = makeJob({ stage: 'en_route' });
    const w3 = world({ job: job3 });
    const late = await asWorker(w3.adjust.propose, { amount: 3000, reason: 'actually this is far' });
    ok(late.err && late.err.code === 'wrong_stage',
      `an adjustment was proposed after setting off (${late.err && late.err.code}). The client has `
      + 'already agreed to travel on a figure; changing it then is the doorstep conversation again.');
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   THE CLIENT'S HALF — and refunds stay manual.
   ══════════════════════════════════════════════════════════════════════════ */
async function theClientCanReportSomething() {
  /* A money complaint needs something to have been paid. */
  {
    const job = makeJob({ stage: 'in_progress' });
    const { reports } = world({ job });
    const r = await asClient(reports.raiseReport, {
      kind: 'overpaid', email: 'ada@example.com', note: 'I was asked for more than we agreed',
    });
    ok(r.err && r.err.code === 'nothing_paid',
      `"overpaid" was accepted before anything was paid (${r.err && r.err.code}). That is not a `
      + 'complaint, it is a disagreement about a request — and the answer is to not pay it.');
  }

  /* "Someone asked me to pay them directly" is reportable at ANY stage and
     never gated on payment. It is the most serious thing here. */
  {
    const job = makeJob({ stage: 'assigned' });
    const { reports, logs } = world({ job });
    const r = await asClient(reports.raiseReport, {
      kind: 'asked_for_cash', email: 'ada@example.com',
      note: 'He asked me to transfer the money to his own account',
    });
    ok(!r.err, `an asked-for-cash report was refused: ${r.err && r.err.message}. That is the exact `
      + 'behaviour rule 3 and this whole flow exist to remove — it must never be gated.');
    ok(logs.some(([lvl, m]) => lvl === 'warn' && /asked_for_cash/.test(m)),
      'an asked-for-cash report is logged at info, so nobody scanning logs stops at it');
  }

  /* Proof of the booking, by email. */
  {
    const job = makeJob({ stage: 'paid', payment: { status: 'paid', amount: 90000 } });
    const { reports } = world({ job });
    const noProof = await asClient(reports.raiseReport, {
      kind: 'overpaid', note: 'charged too much here', amount: 20000,
    });
    ok(noProof.err && noProof.err.code === 'not_your_booking',
      'a report was opened with no proof of the booking. The assigned worker holds the tracking '
      + 'code, and a worker who could open a dispute in the client\'s name could bury a real '
      + 'complaint by pre-empting it with a frivolous one.');

    const short = await asClient(reports.raiseReport, {
      kind: 'overpaid', email: 'ada@example.com', note: 'bad', amount: 20000,
    });
    ok(short.err && short.err.code === 'note_required',
      'a report with no explanation was accepted. The whole advantage over the phone line is that '
      + "the complaint ends up ON the booking in the client's own words.");

    const r = await asClient(reports.raiseReport, {
      kind: 'overpaid', email: 'ada@example.com', amount: 20000,
      note: 'We agreed ₦90,000 and I was asked for ₦110,000',
    });
    ok(!r.err, `a valid report failed: ${r.err && r.err.message}`);
    ok(job.clientReports.length === 1 && job.clientReports[0].status === 'open',
      'the report was not recorded as open on the booking');
    ok(/person|review|look/i.test((r.body && r.body.message) || ''),
      `the client is not told a person will look at it: "${r.body && r.body.message}"`);

    const twice = await asClient(reports.raiseReport, {
      kind: 'overpaid', email: 'ada@example.com', note: 'saying it again here', amount: 20000,
    });
    ok(twice.err && twice.err.code === 'already_open',
      'the same complaint was opened twice on one booking');
  }

  /* ── THE DECISION, AND THE REFUND, ARE TWO SEPARATE ACTS ─────────────── */
  {
    const job = makeJob({ stage: 'paid', payment: { status: 'paid', amount: 90000 } });
    const { reports, sent } = world({ job });
    await asClient(reports.raiseReport, {
      kind: 'overpaid', email: 'ada@example.com', amount: 20000,
      note: 'We agreed ₦90,000 and I was asked for ₦110,000',
    });
    const id = String(job.clientReports[0]._id);

    const noNote = await asAdmin(reports.decideReport, { outcome: 'declined' }, { reportId: id });
    ok(noNote.err && noNote.err.code === 'note_required',
      'a report was declined with no explanation. The client reads this — a decision with no '
      + 'explanation is worse than no answer, and it is how you lose a customer who was right.');

    const r = await asAdmin(reports.decideReport, {
      outcome: 'refund', refundAmount: 20000, note: 'You are right — the extra was not agreed.',
    }, { reportId: id });
    ok(!r.err, `deciding failed: ${r.err && r.err.message}`);
    ok(job.clientReports[0].decision.outcome === 'refund',
      `outcome is "${job.clientReports[0].decision.outcome}"`);
    ok(job.clientReports[0].decision.refundSent === false,
      'DECIDING A REFUND MARKED IT AS SENT. Those are two different facts, and conflating them is '
      + 'how a client is told they have been refunded when nobody has transferred anything.');
    ok(/by hand|Paystack/i.test((r.body && r.body.message) || ''),
      `the admin is not told the transfer is still theirs to make: "${r.body && r.body.message}"`);

    const mail = sent.find((s) => s.event === 'refund_decision');
    ok(mail, `the client was not told the outcome: ${JSON.stringify(sent.map((s) => s.event))}`);
    ok(mail && mail.mail && mail.mail.outcome === 'refund' && mail.mail.amount === 20000,
      `the email does not carry the decision: ${JSON.stringify(mail && mail.mail)}`);
    ok(!/20,000|refund/i.test((mail && mail.push && mail.push.body) || ''),
      `the push leaks the outcome onto a lock screen: "${mail && mail.push && mail.push.body}"`);

    /* And THEN somebody says the money has gone. */
    const sentNow = await asAdmin(reports.markRefundSent, { reference: 'PS-REFUND-1' }, { reportId: id });
    ok(!sentNow.err, `marking the refund sent failed: ${sentNow.err && sentNow.err.message}`);
    ok(job.clientReports[0].decision.refundSent === true
       && job.clientReports[0].decision.refundSentBy === 'desk@ebutech.test',
      'marking it sent did not record who did it or when');

    const twice = await asAdmin(reports.markRefundSent, {}, { reportId: id });
    ok(twice.err && twice.err.code === 'already_sent', 'a refund was marked sent twice');
  }

  /* NO AUTOMATIC REFUND RAIL ANYWHERE. */
  {
    const src = fs.readFileSync(path.join(ROOT, 'controllers', 'clientReportController.js'), 'utf8');
    ok(!/paystack\.refund|createRefund|\/refund['"]/i.test(src),
      'THIS FILE CALLS A REFUND API. Refunds are manual on purpose: a one-click refund is how a '
      + 'wrong one gets issued at speed, and a refund wrongly issued cannot be taken back from a '
      + 'client.');
    ok(/refundSent: false/.test(src),
      'the decision does not explicitly record that nothing has been sent yet');
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   What the two screens show, and the routes behind them.
   ══════════════════════════════════════════════════════════════════════════ */
function bothSidesCanSeeIt() {
  const worker = fs.readFileSync(path.join(ROOT, 'controllers', 'workerJobController.js'), 'utf8');
  ok(/paymentRequests:\s*\(j\.paymentRequests \|\| \[\]\)/.test(worker),
    "the worker's job payload does not carry their own requests, so somebody who sent one and "
    + 'missed the push has no way to know what happened — and telephones the client');
  ok(/awaitingMaterials:\s*blockedOnMaterials\(j\)/.test(worker),
    'the worker\'s job does not say it is waiting on materials, which is the most common reason '
    + 'somebody is standing in a compound doing nothing');
  ok(/priceAdjustment:\s*adjustmentView\(j\.priceAdjustment\)/.test(worker),
    'the worker cannot see whether the client answered about the price, so they cannot tell why '
    + 'they are unable to travel');

  /* THE WORKER MUST NOT SEE THE CLIENT'S COMPLAINT VERBATIM. */
  const reportBlock = worker.slice(worker.indexOf('clientReports: (j.clientReports'), worker.indexOf('clientReports: (j.clientReports') + 400);
  ok(reportBlock && !/\bnote\b/.test(reportBlock) && !/\bamount\b/.test(reportBlock),
    "THE WORKER'S PAYLOAD CARRIES THE CLIENT'S COMPLAINT TEXT OR THE AMOUNT. A worker reading a "
    + 'complaint about themselves verbatim, with a figure attached, is a conversation on a '
    + "doorstep rather than one at EBUTECH. They see that something was raised; the detail is the "
    + "admin's.");

  const contact = fs.readFileSync(path.join(ROOT, 'controllers', 'contactController.js'), 'utf8');
  ok(/paymentRequestView\(r, \{ forClient: true\b/.test(contact),
    "the client's tracker does not render payment requests with the client view, so they get no "
    + 'checkout link and cannot pay');
  ok(/estimate: inquiry\.estimate && inquiry\.estimate\.typical/.test(contact),
    "the tracker does not carry the estimate, so a client cannot see what EBUTECH said the job "
    + 'would cost while a worker is being chosen or is on the way');

  const routes = fs.readFileSync(path.join(ROOT, 'routes', 'workerRoutes.js'), 'utf8');
  ['payment-purposes', 'payment-requests', 'adjustment'].forEach((r) => {
    ok(routes.includes(r), `the worker route for ${r} is not wired`);
  });
  const contactRoutes = fs.readFileSync(path.join(ROOT, 'routes', 'contactRoutes.js'), 'utf8');
  ['report-kinds', '/track/:code/reports', '/track/:code/adjustment'].forEach((r) => {
    ok(contactRoutes.includes(r), `the client route for ${r} is not wired`);
  });

  /* The decisions sit behind `protect`, and NOT behind restrictTo — a
     sub-admin dispatching jobs is exactly who answers these. */
  const admin = fs.readFileSync(path.join(ROOT, 'routes', 'adminRoutes.js'), 'utf8');
  const stmt = (needle) => {
    const i = admin.indexOf(needle);
    return i === -1 ? '' : admin.slice(i, admin.indexOf(';', i) + 1);
  };
  [
    "router.post('/inquiries/:id/payment-requests/:requestId/decide'",
    "router.post('/inquiries/:id/reports/:reportId/decide'",
    "router.post('/inquiries/:id/reports/:reportId/refund-sent'",
  ].forEach((needle) => {
    const s = stmt(needle);
    ok(s, `${needle} is not a single statement this check can read`);
    ok(/\bprotect\b/.test(s), `${needle} is not behind protect — anyone could decide it`);
    ok(!/restrictTo\(/.test(s),
      `${needle} is main-admin only. A sub-admin dispatches jobs all day and is exactly who `
      + 'should answer these; every decision is attributed either way.');
  });

  /* Worker-typed text reaches a client's inbox as HTML. */
  const email = fs.readFileSync(path.join(ROOT, 'utils', 'email.js'), 'utf8');
  ok(/const esc = /.test(email),
    'there is no HTML escape helper, and the itemised materials list plus the worker\'s reason '
    + "are free text a worker typed on their phone going into a client's inbox");

  /* ONE FUNCTION AT A TIME, bounded at the next declaration.
     A first pass sliced a fixed 9,000 characters from each function's start,
     which runs off the end into the NEXT email — and four mutations survived
     because a sentence deleted from this email was still present in the one
     below it. A slice that reads somebody else's text is not a check. */
  const emailBody = (name) => {
    const start = email.indexOf(`const ${name} = `);
    if (start === -1) return '';
    const after = email.indexOf('\nconst ', start + 10);
    return email.slice(start, after === -1 ? undefined : after);
  };

  /* ── READ AS THE CLIENT READS IT ────────────────────────────────────
     These used to match the template SOURCE (`esc(i.name)`, a sentence
     present twice). The emails are now rendered from the real templates
     with hostile input (scripts/render-emails.js; nothing is sent), and
     every sentence must be in BOTH copies a mail client may show: the HTML
     a reader sees and the plain-text part. Deleting either copy still fails,
     and so does a template that escapes nothing, which a name match could
     never prove. */
  return (async () => {
    const { CASES, visibleText } = require('./render-emails');
    const mail = require('../utils/email');
    const send = async (fn, file, over) => {
      const SENT = [];
      const real = global.fetch;
      global.fetch = async (u, o) => { SENT.push(JSON.parse(o.body)); return { ok: true, json: async () => ({}) }; };
      await mail[fn]({ ...CASES.find((c) => c[0] === file)[2], ...over });
      global.fetch = real;
      return { html: SENT[0].htmlContent, seen: visibleText(SENT[0].htmlContent), text: SENT[0].textContent };
    };
    const inBoth = (m, re) => re.test(m.seen) && re.test(m.text);

    const req = await send('sendClientWorkPaymentRequestEmail', 'c10-request-paystack', {
      items: [{ name: 'screws & rawl <plugs>', qty: 2, amount: 500 }], reason: 'Bigger <b>bracket</b> & bolts',
    });
    ok(req.seen.includes('screws & rawl <plugs>') && !/rawl <plugs>/.test(req.html),
      'the itemised list is interpolated into HTML WITHOUT escaping. An ampersand in "screws & '
      + 'rawl plugs" renders as mojibake; an angle bracket ends a tag.');
    ok(req.seen.includes('Bigger <b>bracket</b> & bolts') && !/<b>bracket/.test(req.html),
      "the worker's reason is interpolated into HTML without escaping");
    ok(inBoth(req, /never a (worker|professional)|never collect/i),
      'the request email does not tell the client to pay EBUTECH and never a worker IN BOTH the '
      + 'HTML and the plain-text copy. A request for money arriving mid-job is exactly the shape of '
      + 'the scam they are warned about, and that sentence is what separates the two, in whichever '
      + 'copy their mail client renders.');
    ok(inBoth(req, /Do not pay it/i),
      'the email does not tell the client they can refuse, in both copies. A bill they feel obliged '
      + 'to pay is not a bill they agreed to.');

    const adj = await send('sendClientPriceAdjustmentEmail', 'c13-price-adjustment', { reason: 'A <i>new</i> capacitor & fan' });
    ok(inBoth(adj, /will not set off until you answer/i),
      'the adjustment email does not say nobody is travelling until they answer IN BOTH copies. It '
      + 'is the one fact that makes this urgent and the one that makes it fair.');
    ok(adj.seen.includes('A <i>new</i> capacitor & fan') && !/A <i>new/.test(adj.html),
      "the adjustment email interpolates the worker's reason into HTML without escaping");
    ok(inBoth(adj, /is the most a professional can add/i),
      'the adjustment email does not state the cap. A ceiling a client can read in advance is a '
      + 'different proposition from an open box, and it is most of what makes this acceptable.');

    const refund = await send('sendClientRefundDecisionEmail', 'c16-refund-refund', {});
    ok(inBoth(refund, /never ask for your bank details/i),
      'the refund email does not warn that EBUTECH will never ask for bank details: a refund '
      + 'message is the perfect cover for exactly that call');
  })();
}

/* ══ Run ══════════════════════════════════════════════════════════════════ */

async function main() {
  await theWholePointOfThisFeature();
  await theGuards();
  await theBandDecidesWhoLooks();
  await theJobsReceiptStaysTrue();
  await theRealWebhookRoutesIt();
  await theDeskDecides();
  await theCappedAdjustment();
  await theClientCanReportSomething();
  await bothSidesCanSeeIt();

  if (errs.length) {
    console.error(`\nFAIL — ${errs.length} problem${errs.length === 1 ? '' : 's'}:\n`);
    errs.forEach((e, i) => console.error(`  ${i + 1}. ${e}\n`));
    process.exit(1);
  }
  console.log('PASS — a worker can ask, the client decides, and nothing is ever taken automatically.');
}

main().catch((e) => { console.error(e); process.exit(1); });
