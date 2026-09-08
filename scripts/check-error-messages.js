#!/usr/bin/env node
/**
 * check-error-messages.js — nobody is ever shown a status code.
 *
 * WHY THIS EXISTS
 * ---------------
 * A worker mistyped a client's arrival code and was told "error 403".
 *
 * The server had written the right sentence — "That code does not match.
 * Please check with the client and try again." — and it never arrived. In
 * production the error handler did this:
 *
 *     let error = Object.assign(Object.create(Object.getPrototypeOf(err)), err);
 *
 * `Object.assign` copies OWN ENUMERABLE properties, and `Error.message` is an
 * own property that is NOT enumerable: `super(message)` defines it that way,
 * and every AppError goes through `super(message)`. So `statusCode`, `status`
 * and `isOperational` all copied perfectly and `message` came out as the empty
 * string. The response was well-formed, correctly numbered, and silent.
 *
 * Both clients then fell through the empty string to their own placeholder,
 * and the placeholders had the number in them. Every carefully written
 * sentence in this codebase was being thrown away between the controller and
 * the person reading the screen, on EVERY error, for as long as that line
 * existed — and only in production, because sendErrorDev sends the original.
 *
 * That is three separate failures that each look fine on their own, which is
 * why this asserts the whole chain rather than any one link:
 *
 *   1. THE HANDLER KEEPS THE MESSAGE. Run the real thing, in production mode,
 *      and read what comes out.
 *   2. IT NEVER SENDS A BLANK ONE. An empty message is falsy, so it lands in
 *      exactly the same place a missing one does.
 *   3. NO CLIENT RENDERS A STATUS CODE. Neither portal, nor the app.
 *   4. BOTH SURFACES SAY THE SAME THING for the same status. Somebody who
 *      hits a failure on their phone and then on a laptop must not be told two
 *      different things about it.
 *   5. A JAVASCRIPT FAULT IS NOT SHOWN TO A USER. "undefined is not an object"
 *      is not an error message.
 *   6. EVERY SCREEN GOES THROUGH THE HUMANISER, so a future one cannot quietly
 *      print whatever it was handed.
 *
 * Run: node scripts/check-error-messages.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, '..', 'ebutech-app');

const problems = [];
const bad = (m) => problems.push(m);

/* sucrase is a dependency of the APP, not of this repo — this is the only
   thing here that needs to run TypeScript, and adding a build tool to a server
   for one check would be the wrong trade. Resolved from the app's modules when
   the app is beside us, which is the condition every cross-repo section here
   already carries. */
function sucrasePath() {
  return require.resolve('sucrase', { paths: [APP, ROOT] });
}
const ok = (m) => console.log(`  ok    ${m}`);
const read = (p) => fs.readFileSync(p, 'utf8');

/* ── 1. The handler keeps the message ──────────────────────────────────── */
console.log('\n1. The server keeps its own words, in production');

process.env.NODE_ENV = 'production';
const handler = require('../middleware/errorHandler');
const AppError = require('../utils/AppError');

function run(err) {
  const res = {
    code: 0,
    body: null,
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
  };
  handler(err, { originalUrl: '/api/test', method: 'POST', ip: '127.0.0.1' }, res, () => {});
  return res;
}

/* The real sentences, off the real controllers. If one of these is reworded
   the check fails and you update it here — which is the point: this list is a
   record of what a user is actually told. */
const SENTENCES = [
  ['That code does not match. Please check with the client and try again.', 400,
    'a wrong arrival code — the one that started this'],
  ['Enter the 6-digit code the client received.', 400, 'a code of the wrong length'],
  ['This job is not assigned to you.', 403, 'somebody else’s job'],
  ['That PIN is not correct.', 403, 'a wrong payout PIN'],
  ['This job is closed, so the thread is read-only now.', 409, 'a shut conversation'],
];

for (const [message, status, why] of SENTENCES) {
  const res = run(new AppError(message, status));
  if (res.code !== status) {
    bad(`${why}: answered ${res.code}, expected ${status}`);
    continue;
  }
  if (!res.body || res.body.message !== message) {
    bad(`${why}: the message was lost between the controller and the response.\n`
      + `     sent    ${JSON.stringify(message)}\n`
      + `     arrived ${JSON.stringify(res.body && res.body.message)}\n`
      + '     This is the Object.assign bug. See the header of this file.');
  }
}
if (!problems.length) ok(`${SENTENCES.length} real messages, every one intact`);

/* And the handler must not be cloning the error at all. Asserted against the
   source as well as the behaviour, because a clone that happens to work today
   is a clone that stops working the moment somebody adds a field. */
/* COMMENTS STRIPPED FIRST. The handler's own comment QUOTES the line it warns
   about, which is how the reason survives — and the first version of this check
   read the raw file and flagged that warning as the bug. A rule that fires on
   the documentation of itself is a rule nobody keeps. */
const handlerSrc = read(path.join(ROOT, 'middleware/errorHandler.js'))
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/^\s*\/\/.*$/gm, ' ');
if (/Object\.assign\(\s*Object\.create/.test(handlerSrc)) {
  bad('middleware/errorHandler.js is cloning the error with Object.assign again. '
    + 'That does not copy `message` — see the header of this file.');
} else {
  ok('and the handler does not clone the error');
}

/* ── 2. Never a blank message ──────────────────────────────────────────── */
console.log('\n2. And never an empty one');
{
  const blank = new AppError('', 400);
  const res = run(blank);
  const msg = res.body && res.body.message;
  if (!msg || !String(msg).trim()) {
    bad('an operational error with no message answered with an empty one. '
      + 'Empty is falsy, so both clients fall through it to a placeholder and '
      + 'the user is shown a status code.');
  } else {
    ok(`a message-less error still says something: ${JSON.stringify(msg)}`);
  }

  // A programming fault must still be generic, and must NOT leak its own text.
  const boom = new TypeError("Cannot read properties of undefined (reading 'name')");
  const res2 = run(boom);
  if (res2.code !== 500) bad(`an unexpected error answered ${res2.code}, expected 500`);
  if (res2.body && /Cannot read properties/.test(String(res2.body.message))) {
    bad('an unexpected error leaked its JavaScript text to the client');
  } else {
    ok('and a programming fault stays generic');
  }
}

/* ── 3. No client renders a status code ────────────────────────────────── */
console.log('\n3. No status code reaches a screen');

/** A string literal that puts a status number in front of a person. */
const LEAKS = [
  [/\(error '\s*\+\s*\w*\.?status/, 'a status interpolated into a sentence'],
  [/Request failed \(\$\{[^}]*status[^}]*\}\)/, 'the "Request failed (N)" placeholder'],
  [/'Request failed \('\s*\+/, 'the "Request failed (N)" placeholder'],
];

const SURFACES = [
  [path.join(ROOT, 'public/worker-dashboard.js'), 'the worker portal'],
  [path.join(ROOT, 'public/account-page.js'), 'the customer account'],
  [path.join(ROOT, 'public/portal-chrome.js'), 'the shared portal layer'],
  [path.join(APP, 'src/api.ts'), "the app's API client"],
  [path.join(APP, 'src/errors.ts'), "the app's error humaniser"],
];

let scanned = 0;
for (const [file, label] of SURFACES) {
  if (!fs.existsSync(file)) {
    console.log(`  skip  ${label} is not beside this repo`);
    continue;
  }
  scanned += 1;
  // Comments are allowed to NAME the placeholder; they are how the reason this
  // rule exists is written down. Only code counts.
  const src = read(file)
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/^\s*\/\/.*$/gm, ' ')
    .replace(/^\s*\*.*$/gm, ' ');
  for (const [re, why] of LEAKS) {
    if (re.test(src)) bad(`${label} still builds a message containing ${why}`);
  }
}
if (scanned) ok(`${scanned} surfaces, none of them showing a number`);

/* ── 4. Both surfaces say the same thing ───────────────────────────────── */
console.log('\n4. The app and the website agree, word for word');

let messageForStatus = null;
try {
  const { transform } = require(sucrasePath());
  const js = transform(read(path.join(APP, 'src/errors.ts')), {
    transforms: ['typescript', 'imports'],
  }).code;
  const mod = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'require', js)(mod, mod.exports, require);
  messageForStatus = mod.exports.messageForStatus;
} catch (e) {
  console.log(`  skip  could not load the app's errors.ts (${e.message})`);
}

/** The portal's copy, pulled out of portal-chrome.js and run. */
function portalStatusMessage() {
  const src = read(path.join(ROOT, 'public/portal-chrome.js'));
  const at = src.indexOf('function statusMessage(');
  if (at === -1) return null;
  // To the closing brace of the function, which is the first line that is
  // exactly two spaces and a brace.
  const end = src.indexOf('\n  }', at);
  if (end === -1) return null;
  const body = src.slice(at, end + 4);
  // eslint-disable-next-line no-new-func
  return new Function(`${body}; return statusMessage;`)();
}

const portalFn = portalStatusMessage();
if (!portalFn) {
  bad('could not find statusMessage() in public/portal-chrome.js — either it is '
    + 'gone or it has been reshaped, and this section is now blind');
} else if (messageForStatus) {
  const STATUSES = [400, 401, 403, 404, 409, 413, 422, 429, 500, 502, 503, 504, 418];
  let same = 0;
  for (const s of STATUSES) {
    const a = String(messageForStatus(s)).replace(/\s+/g, ' ').trim();
    // The app writes "You don't have access to that." with a typographic
    // apostrophe in one place and the portal with a plain one; compare on the
    // words, not on the punctuation glyph.
    const b = String(portalFn(s)).replace(/\s+/g, ' ').trim();
    const norm = (t) => t.replace(/[’']/g, "'");
    if (norm(a) !== norm(b)) {
      bad(`status ${s} reads differently on the two surfaces:\n`
        + `     app     ${JSON.stringify(a)}\n`
        + `     website ${JSON.stringify(b)}`);
    } else {
      same += 1;
      if (/\b\d{3}\b/.test(a)) bad(`status ${s}: the sentence contains the number itself`);
    }
  }
  if (same === STATUSES.length) ok(`${same} statuses, identical on both surfaces`);
}

/* ── 5. A JavaScript fault is not shown ────────────────────────────────── */
console.log('\n5. A JavaScript fault is not an error message');

let friendlyError = null;
try {
  const { transform } = require(sucrasePath());
  const js = transform(read(path.join(APP, 'src/errors.ts')), {
    transforms: ['typescript', 'imports'],
  }).code;
  const mod = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'require', js)(mod, mod.exports, require);
  friendlyError = mod.exports.friendlyError;
} catch { /* reported above */ }

if (friendlyError) {
  const jsFault = new TypeError("undefined is not an object (evaluating 'j.service.name')");
  const shown = friendlyError(jsFault, 'Could not load this job.');
  if (/undefined is not an object/.test(shown)) {
    bad('a JavaScript TypeError is rendered to the user verbatim. An error with '
      + 'no `status` did not come from the API and its text is not for reading.');
  } else {
    ok(`a TypeError shows the screen's own words: ${JSON.stringify(shown)}`);
  }

  // An API error keeps the server's sentence.
  const apiErr = Object.assign(new Error('That code does not match.'), { status: 400 });
  if (friendlyError(apiErr, 'fallback') !== 'That code does not match.') {
    bad("friendlyError dropped the server's own sentence, which is the most "
      + 'specific thing available and must always win');
  } else {
    ok("and an API error keeps the server's own sentence");
  }

  // A network failure carries status 0 and real words of its own.
  const net = Object.assign(new Error('Network error. Check your connection and try again.'),
    { status: 0 });
  if (!/connection/i.test(friendlyError(net, 'fallback'))) {
    bad('a network failure lost its message. It is tagged status 0 precisely so '
      + 'it can be told apart from a JavaScript fault.');
  } else {
    ok('and a network failure keeps its own');
  }
}

/* ── 6. Every screen goes through the humaniser ─────────────────────────── */
console.log('\n6. No screen prints what it was handed');

if (fs.existsSync(path.join(APP, 'app'))) {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.tsx?$/.test(entry.name)) files.push(full);
    }
  };
  walk(path.join(APP, 'app'));
  walk(path.join(APP, 'src'));

  /* `setError(e.message || '…')` and friends. The `|| '…'` is what makes it a
     USER-FACING render rather than a log line, which is why the pattern looks
     for it rather than for `.message` on its own. */
  const raw = /\b(?:e|err|error)\.message\s*\|\|\s*'/;
  const offenders = [];
  for (const f of files) {
    const src = read(f)
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/^\s*\/\/.*$/gm, ' ');
    if (raw.test(src)) offenders.push(path.relative(APP, f));
  }
  if (offenders.length) {
    bad(`${offenders.length} screen(s) render an error's raw text instead of `
      + `calling friendlyError:\n     ${offenders.join('\n     ')}`);
  } else {
    ok(`${files.length} app files, none of them rendering a raw message`);
  }
} else {
  console.log('  skip  the app repo is not beside this one');
}

/* ── Verdict ───────────────────────────────────────────────────────────── */
console.log(`\n${'─'.repeat(72)}`);
if (problems.length) {
  console.log(`✗ ${problems.length} problem${problems.length === 1 ? '' : 's'}\n`);
  problems.forEach((p, i) => console.log(`  ${i + 1}. ${p}\n`));
  process.exit(1);
}
console.log('✓ the server keeps its words, both clients keep theirs, and nobody');
console.log('  is shown a number.\n');
