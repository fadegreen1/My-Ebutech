#!/usr/bin/env node
/**
 * check-conversation-view.js — the `conversations` view, without a database.
 *
 * WHY THIS EXISTS
 * ---------------
 * `scripts/create-conversation-view.js` verifies itself against a real Mongo:
 * it reads the view back, asserts the ordering and proves writes are refused.
 * That is the right check and it is the one that runs on Render.
 *
 * It cannot run HERE. There is no Mongo in this environment and the proxy
 * blocks the mongod download that `mongodb-memory-server` needs, so the
 * pipeline would otherwise be shipped never having been looked at by anything
 * but a person reading it — and a `$project` that names a field which does not
 * exist does not fail. It returns null, for every document, silently, and the
 * view looks like it works.
 *
 * So this checks the pipeline as a DOCUMENT, against the schemas and against
 * the running product:
 *
 *   1. THE COLLECTION NAMES ARE THE ONES MONGOOSE USES. `viewOn` and both
 *      `$lookup.from` values, read off the models rather than typed out.
 *   2. EVERY FIELD PATH EXISTS. Each `'$path'` in the pipeline is resolved
 *      against the schema of whichever collection that stage is reading.
 *   3. THE VIEW'S FOUR-HOUR RULE AGREES WITH THE PRODUCT'S. The pipeline
 *      expresses `threadOpen` in aggregation operators and the API expresses
 *      it in JavaScript. Two implementations of one rule, evaluated here over
 *      the same states, because a database view that quietly disagrees about
 *      which threads are open is worse than no view at all.
 *   4. NOTHING CONFIDENTIAL IS PROJECTED. No payout internals (rule 3), no
 *      arrival-code hash (rule 4), no PIN or token.
 *   5. IT ONLY READS. No `$out`, no `$merge` — the read-only promise is the
 *      whole reason this is a view.
 *   6. IT IS ARRANGED. Sorted by last activity, newest first, as the last
 *      stage.
 *
 * Run: node scripts/check-conversation-view.js
 */
'use strict';

const path = require('path');

// The models register themselves on the shared mongoose instance; no connection
// is opened, and none is needed to read a schema.
const mongoose = require('mongoose');
require('../models/ContactInquiry');
require('../models/JobMessage');
require('../models/Worker');

const view = require('./create-conversation-view');
const { threadOpen, OPEN_AFTER_COMPLETION_MS } = require('../controllers/jobMessageController');

const problems = [];
const bad = (m) => problems.push(m);

const PIPE = view.pipeline();
const HOUR = 3600000;

/* ── 1. The collection names ────────────────────────────────────────────── */
console.log('\n1. Collection names, read off the models');

const nameOf = (model) => mongoose.model(model).collection.name;
const meta = view.META;

[
  ['viewOn', meta.BOOKINGS, 'ContactInquiry'],
  ['$lookup messages', meta.MESSAGES, 'JobMessage'],
  ['$lookup workers', meta.WORKERS, 'Worker'],
].forEach(([where, used, model]) => {
  const real = nameOf(model);
  if (used !== real) {
    bad(`${where} reads "${used}" but Mongoose calls the ${model} collection "${real}" — the view would be empty`);
  }
});
console.log(`   ${meta.BOOKINGS} · ${meta.MESSAGES} · ${meta.WORKERS}`);

/* ── 2. Every field path exists ─────────────────────────────────────────── */
console.log('\n2. Every field path resolves against a schema');

/** All dotted paths a schema can answer to, including nested subdocuments. */
function pathsOf(model) {
  const s = mongoose.model(model).schema;
  const out = new Set(Object.keys(s.paths));
  // A nested path like `assignedWorker.id` is registered whole; the parent
  // `assignedWorker` is legitimately referable too.
  Object.keys(s.paths).forEach((p) => {
    const bits = p.split('.');
    for (let i = 1; i < bits.length; i += 1) out.add(bits.slice(0, i).join('.'));
  });
  out.add('_id');
  out.add('createdAt');
  out.add('updatedAt');
  return out;
}

/* Operators whose operands are NAMED, not field paths. `{ $filter: { input,
   cond } }` has two keys that look exactly like field references and are not;
   without this the check reports "input is not a field on ContactInquiry",
   which is true and useless. An operator not listed here has its operand names
   reported as missing fields — a false positive, but a loud one, which is the
   right way round for a list that has to be kept up to date. */
const OPERAND_KEYS = new Set(['$filter', '$map', '$reduce', '$lookup', '$let', '$switch', '$sortArray', '$zip']);

/** Every `'$field'` reference inside an arbitrary pipeline fragment. */
function refs(node, found = [], parent = null) {
  if (typeof node === 'string') {
    if (node.startsWith('$') && !node.startsWith('$$')) found.push(node.slice(1));
    return found;
  }
  if (Array.isArray(node)) { node.forEach((n) => refs(n, found, parent)); return found; }
  if (node && typeof node === 'object') {
    const named = OPERAND_KEYS.has(parent);
    Object.entries(node).forEach(([k, v]) => {
      // A key that is not an operator is a field path in a $match or $project
      // ("stage", "messages.0", "assignedWorker.id") — unless we are inside an
      // operator's operand object, where the keys are the operator's own.
      if (!named && !k.startsWith('$')) {
        const base = k.split('.').filter((seg) => !/^\d+$/.test(seg)).join('.');
        if (base) found.push(base);
      }
      refs(v, found, k);
    });
    return found;
  }
  return found;
}

/* The names the pipeline creates for itself. Checked as an explicit list
   rather than "anything with an underscore", so a typo in a computed name is
   still caught — `$_lastt.at` would otherwise pass as intentional. */
const COMPUTED = new Set([
  '_last', '_first', '_w', '_completedAt',
  'messages', 'code', 'service', 'category', 'client', 'worker',
  'messageCount', 'fromClient', 'fromWorker', 'unread',
  'startedAt', 'lastMessageAt', 'lastMessageFrom', 'lastActivityAt',
  'completedAt', 'closesAt', 'threadOpen', 'isRemote', 'stage',
  // Inside the message sub-pipeline's own $project.
  'at', 'from', 'author', 'body', 'readByOtherSide',
  'id', 'number', 'name', 'profession', 'phone', 'email',
]);

/** Check one fragment's references against one model's schema. */
function checkScope(label, fragment, model) {
  const known = pathsOf(model);
  const seen = new Set();
  refs(fragment).forEach((r) => {
    const p = r.split('.').filter((seg) => !/^\d+$/.test(seg)).join('.');
    if (!p || seen.has(p)) return;
    seen.add(p);
    if (COMPUTED.has(p) || COMPUTED.has(p.split('.')[0])) return;
    if (known.has(p)) return;
    // A leading segment that is a real path covers `stageTimes.completedAt`
    // where only `stageTimes` happens to be registered.
    if (known.has(p.split('.')[0])) return;
    bad(`${label}: "${p}" is not a field on ${model} — it would silently read null on every document`);
  });
  return seen.size;
}

const msgLookup = PIPE.find((s) => s.$lookup && s.$lookup.from === meta.MESSAGES);
const wrkLookup = PIPE.find((s) => s.$lookup && s.$lookup.from === meta.WORKERS);
if (!msgLookup) bad('the pipeline no longer looks up messages');
if (!wrkLookup) bad('the pipeline no longer looks up workers');

const outer = PIPE.filter((s) => !s.$lookup);
const n1 = checkScope('booking stages', outer, 'ContactInquiry');
const n2 = msgLookup ? checkScope('message $lookup', msgLookup.$lookup.pipeline, 'JobMessage') : 0;
const n3 = wrkLookup ? checkScope('worker $lookup', wrkLookup.$lookup.pipeline, 'Worker') : 0;
console.log(`   ${n1} booking paths · ${n2} message paths · ${n3} worker paths`);

/* ── 3. The view's four-hour rule agrees with the product's ─────────────── */
console.log('\n3. The view and the API agree on which threads are open');

/**
 * Just enough of the aggregation expression language to evaluate the two
 * expressions this pipeline actually uses.
 *
 * A REAL EVALUATOR, not a regex over the source. The point is to run the
 * pipeline's own expression — the object that will be sent to Mongo — over the
 * same states `threadOpen()` is run over, and compare the answers. Anything it
 * meets that it does not implement throws, so an expression that grows a new
 * operator fails loudly here rather than being half-checked.
 */
function evaluate(expr, doc, now) {
  if (expr === null || typeof expr === 'number' || typeof expr === 'boolean') return expr;
  if (typeof expr === 'string') {
    if (expr === '$$NOW') return now;
    if (expr.startsWith('$$')) throw new Error(`unsupported variable ${expr}`);
    if (expr.startsWith('$')) {
      return expr.slice(1).split('.').reduce(
        (o, k) => (o == null ? undefined : o[k]), doc,
      );
    }
    return expr;
  }
  if (Array.isArray(expr)) return expr.map((e) => evaluate(e, doc, now));
  const [op, arg] = Object.entries(expr)[0];
  const a = () => evaluate(arg, doc, now);
  switch (op) {
    case '$cond': {
      const [c, t, f] = a();
      // Mongo's truthiness: null, undefined, false and 0 are false.
      return c === null || c === undefined || c === false || c === 0 ? f : t;
    }
    case '$ifNull': {
      const vs = a();
      const v = vs[0];
      return v === null || v === undefined ? vs[1] : v;
    }
    case '$in': { const [v, arr] = a(); return arr.indexOf(v) !== -1; }
    case '$lt': { const [x, y] = a(); return x < y; }
    case '$add': return a().reduce((x, y) => Number(x) + Number(y), 0);
    case '$subtract': { const [x, y] = a(); return Number(x) - Number(y); }
    case '$eq': { const [x, y] = a(); return x === y; }
    case '$ne': { const [x, y] = a(); return x !== y; }
    default:
      throw new Error(`the pipeline uses ${op}, which this check cannot evaluate — extend it`);
  }
}

const project = PIPE.find((s) => s.$project);
if (!project) bad('the pipeline has no $project — the view would return raw bookings');

const OPEN_EXPR = project && project.$project.threadOpen;
const CLOSES_EXPR = project && project.$project.closesAt;
if (!OPEN_EXPR) bad('the view no longer computes threadOpen');
if (!CLOSES_EXPR) bad('the view no longer computes closesAt');

/* The same states check-chat-window.js runs `threadOpen()` over. Two rules in
   two languages that must give the same answer, on every one of them. */
const STATES = [
  ['assigned', null],
  ['in_progress', null],
  ['completed', 1],
  ['completed', 239],
  ['completed', 241],
  ['awaiting_payment', 300],
  ['completed', 60 * 24 * 30],
  ['closed', null],
  ['closed', 1],
  ['cancelled', null],
  ['cancelled', 1],
  ['paid', 10],
  ['paid', 500],
];

if (OPEN_EXPR && CLOSES_EXPR) {
  const now = new Date();
  STATES.forEach(([stage, minsAgo]) => {
    const completedAt = minsAgo == null ? null : new Date(now.getTime() - minsAgo * 60000);
    // The view reads a document as it comes off the $addFields stage.
    const doc = { stage, _completedAt: completedAt };
    const api = threadOpen({ stage, stageTimes: completedAt ? { completedAt } : {} });
    let db;
    try { db = evaluate(OPEN_EXPR, doc, now); } catch (err) { bad(`threadOpen expression: ${err.message}`); return; }
    if (db !== api) {
      bad(`stage=${stage}, completed ${minsAgo == null ? 'never' : `${minsAgo}m ago`}: `
        + `the API says ${api ? 'open' : 'closed'} and the view says ${db ? 'open' : 'closed'}`);
    }

    let closes;
    try { closes = evaluate(CLOSES_EXPR, doc, now); } catch (err) { bad(`closesAt expression: ${err.message}`); return; }
    const want = completedAt ? completedAt.getTime() + OPEN_AFTER_COMPLETION_MS : null;
    const got = closes == null ? null : Number(closes);
    if (got !== want) bad(`stage=${stage}: closesAt is ${got}, expected ${want}`);
  });
  console.log(`   ${STATES.length} states, identical answers, window = ${OPEN_AFTER_COMPLETION_MS / HOUR}h`);
}

/* ── 4. Nothing confidential is projected ───────────────────────────────── */
console.log('\n4. Nothing confidential leaves the schemas');

/* Rule 3: the payout engine's weights, signals and NGN internals.
   Rule 4: the arrival code, which is what stops a worker validating their own
   arrival. Plus the obvious secrets. A conversation view has no business
   carrying any of them, and a `$project: { booking: 1 }` that swept a whole
   subdocument in would. */
const FORBIDDEN = [
  'payout', 'payoutAmount', 'payoutUsd', 'earnings', 'signals', 'weights',
  'arrival', 'codeHash', 'arrivalCode', 'pin', 'pinHash', 'password',
  'token', 'resetToken', 'otp', 'secret', 'bankAccount', 'accountNumber',
];
const asText = JSON.stringify(PIPE).toLowerCase();
FORBIDDEN.forEach((f) => {
  if (asText.includes(f.toLowerCase())) {
    bad(`the pipeline mentions "${f}" — a conversation view must not carry it`);
  }
});
console.log(`   ${FORBIDDEN.length} forbidden fields, none present`);

/* ── 5. It only reads ───────────────────────────────────────────────────── */
console.log('\n5. The pipeline only reads');
['$out', '$merge'].forEach((stage) => {
  if (PIPE.some((s) => Object.prototype.hasOwnProperty.call(s, stage))) {
    bad(`the pipeline contains ${stage} — that writes, and a view must not`);
  }
});

/* ── 6. It is arranged ──────────────────────────────────────────────────── */
console.log('\n6. Arranged: newest activity first');
const last = PIPE[PIPE.length - 1];
if (!last || !last.$sort) {
  bad('the last stage is not a $sort — the view would come back in whatever order Mongo found it');
} else if (last.$sort.lastActivityAt !== -1) {
  bad(`the view sorts by ${JSON.stringify(last.$sort)}, expected { lastActivityAt: -1 }`);
}

/* ── Verdict ────────────────────────────────────────────────────────────── */
console.log('\n' + '─'.repeat(72));
if (problems.length) {
  console.log(`✗ ${problems.length} problem${problems.length === 1 ? '' : 's'}\n`);
  problems.forEach((p, i) => console.log(`  ${i + 1}. ${p}`));
  console.log('');
  process.exit(1);
}
console.log('✓ the conversations view is sound: real fields, the same four-hour rule, '
  + 'nothing confidential, read-only, ordered\n');
