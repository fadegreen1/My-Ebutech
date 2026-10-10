#!/usr/bin/env node
/**
 * check-client-parity.js — the website's booking shows what the app's does.
 *
 * WHY THIS EXISTS
 * ---------------
 * One product, two clients. Somebody books on their phone and checks on a
 * laptop, and for a while those were different bookings: the app had the
 * estimate, the mid-job payment requests, the capped price change and
 * "something went wrong with this job", and ebutechglobal.com/account had none
 * of them. The tracker payload carried all four the whole time — the website
 * simply never read them.
 *
 * That is the failure this guards, and it is a silent one: a field nobody
 * renders looks exactly like a field the server does not send.
 *
 * It also guards the INVISIBLE ICON. `icon('i-tag')` emits
 * `<use href="#i-tag">`, and a sprite with no `i-tag` in it draws nothing at
 * all — no error, no box, no warning. A client reported "no icons" on three
 * screens once, and this is the shape of it.
 *
 * Run: node scripts/check-client-parity.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const js = read('public/account-page.js');
const css = read('public/portal.css');
const sprite = read('views/pages/account.ejs');
const tracker = read('controllers/contactController.js');

let bad = 0;
const fail = (what, why) => { bad++; console.log(`  FAIL  ${what}\n        ${why}`); };
const ok = (what) => console.log(`  ok    ${what}`);

/**
 * One function's source, and ONLY that function's.
 *
 * Written first as `slice(at, at + 2200)`, which is how this check reported
 * that `sendReport()` mentioned the client's phone number: it does not, and
 * `fetchArrivalCode()` eighteen lines below it does. A window that runs past
 * its subject is a check that reads somebody else's code and blames yours.
 */
function fnBody(src, name) {
  const at = src.indexOf(`function ${name}(`);
  if (at < 0) return '';
  const next = src.slice(at + 1).search(/^  (?:function|\/\*\*) /m);
  return src.slice(at, next < 0 ? src.length : at + 1 + next);
}

console.log('check-client-parity — the website\'s booking against the app\'s');
console.log('');

/* ── 1. the four blocks exist and are wired into the booking view ────────── */
const BLOCKS = [
  ['adjustBlock', 'the capped price change that blocks the job'],
  ['estimateBlock', 'what EBUTECH expected the job to cost'],
  ['workRequestsBlock', 'what the professional asked for mid-job'],
  ['reportBlock', 'something went wrong with this job'],
];
for (const [fn, what] of BLOCKS) {
  if (!new RegExp(`function ${fn}\\s*\\(`).test(js)) {
    fail(what, `public/account-page.js has no ${fn}()`);
  } else if (!new RegExp(`h \\+= ${fn}\\(|h \\+= ${fn} \\(|\\) h \\+= ${fn}\\(`).test(js)) {
    fail(what, `${fn}() exists but viewBooking() never calls it`);
  } else {
    ok(what);
  }
}

/* ── 2. each block reads the field the tracker actually sends ───────────── */
const FIELDS = [
  ['priceAdjustment', 'adjustBlock'],
  ['estimate', 'estimateBlock'],
  ['paymentRequests', 'workRequestsBlock'],
  ['reports', 'reportBlock'],
];
for (const [field, fn] of FIELDS) {
  if (!new RegExp(`${field}:`).test(tracker)) {
    fail(`${field} on the tracker`, `contactController no longer sends it — ${fn}() will draw nothing`);
    continue;
  }
  const body = fnBody(js, fn);
  if (!body.includes(field)) fail(`${fn}() reads d.${field}`, `it does not mention ${field}`);
  else ok(`${fn}() reads d.${field}`);
}

/* ── 3. the wrapper, not the list ────────────────────────────────────────── */
/* The app typed report-kinds as a bare array and crashed on `.map`. The
   website reads the same endpoint, so it gets the same trap. */
if (!/Array\.isArray\(d\.kinds\)/.test(js)) {
  fail('report-kinds read as a wrapper',
    'openReport() must read `data.kinds`, not treat `data` as the list');
} else {
  ok('report-kinds read as a wrapper, not as the list');
}

/* ── 4. the POST answers with the thing, not the booking ─────────────────── */
/* Both endpoints return the report / the adjustment. Putting either straight
   into state.detail leaves the screen holding an object with no stage. */
for (const fn of ['decideAdjust', 'sendReport']) {
  const body = fnBody(js, fn);
  if (/state\.detail\[[^\]]*\]\s*=\s*r/.test(body)) {
    fail(`${fn}() reloads the booking`,
      'it puts the response into state.detail — that response is not a booking');
  } else if (!body.includes('loadDetail(')) {
    fail(`${fn}() reloads the booking`, 'it never calls loadDetail()');
  } else {
    ok(`${fn}() reloads the booking rather than trusting the response`);
  }
}

/* ── 5. EMAIL, never phone, on both client decisions ─────────────────────── */
/* The assigned worker holds the tracking code AND is shown the client's phone
   number, so a phone fallback hands the proof to the party the check keeps
   out. Same rule as `choose` and `add-service`. */
for (const fn of ['decideAdjust', 'sendReport']) {
  const body = fnBody(js, fn);
  if (/\bc?\.?phone\b/.test(body)) {
    fail(`${fn}() proves the booking by email`,
      'it mentions the phone — the worker can read the client\'s number off their own screen');
  } else if (!/client\s*&&\s*state\.client\.email|client\.email/.test(body)) {
    fail(`${fn}() proves the booking by email`, 'it does not send the account email');
  } else {
    ok(`${fn}() proves the booking by email, never the phone`);
  }
}

/* ── 6. never say a refund has been sent before it has ───────────────────── */
const repBody = fnBody(js, 'reportBlock');
if (!/refundSent/.test(repBody)) {
  fail('the refund wording turns on refundSent',
    'reportBlock() does not read refundSent, so it cannot tell agreed from sent');
} else if (!/has been agreed/.test(repBody)) {
  fail('the refund wording turns on refundSent',
    'there is no "agreed" branch — a decision is not a transfer');
} else {
  ok('a refund reads as agreed until refundSent says it left Paystack');
}

/* ── 7. every icon the page asks for exists in the sprite ────────────────── */
const wanted = [...new Set([...js.matchAll(/icon\(\s*'(i-[a-z-]+)'/g)].map((m) => m[1]))];
const have = new Set([...sprite.matchAll(/id="(i-[a-z-]+)"/g)].map((m) => m[1]));
const missing = wanted.filter((i) => !have.has(i));
if (missing.length) {
  fail(`${wanted.length} icons, all in the sprite`,
    `${missing.join(', ')} — \`<use href="#${missing[0]}">\` draws nothing at all`);
} else {
  ok(`${wanted.length} icons asked for, every one in the sprite`);
}

/* ── 8. every class the new blocks use is styled ──────────────────────────── */
const NEW = ['decide-reason', 'decide-amount', 'decide-row', 'est-card', 'est-ic',
  'est-text', 'pr-block', 'pr-top', 'pr-label', 'pr-amount', 'pr-items', 'pr-item',
  'pr-reason', 'pr-status', 'rep-open', 'rep-row', 'rep-row-b', 'rep-row-l',
  'rep-row-h', 'rep-row-ic', 'rep-block', 'rep-kind', 'rep-status', 'rep-answer',
  'rep-refund', 'btn-danger'];
const unstyled = NEW.filter((c) => !new RegExp(`\\.${c}[\\s,:{]`).test(css));
if (unstyled.length) {
  fail('every new class is styled', `no rule for: ${unstyled.join(', ')}`);
} else {
  ok(`${NEW.length} new classes, every one styled in portal.css`);
}

/* ── 9. the curve comes off the scale, and the colours off tokens ─────────── */
/* Same two rules the app's check-swiss.js enforces, pointed at the block this
   commit added rather than at the whole stylesheet. */
const added = css.slice(css.indexOf('THE CLIENT\'S BOOKING, CAUGHT UP WITH THE APP'));
const rawRadius = [...added.matchAll(/border-radius:\s*([^;]+);/g)]
  .map((m) => m[1].trim())
  .filter((v) => !/^var\(--radius-|^0$|^50%$|^999px$/.test(v));
if (rawRadius.length) {
  fail('every curve is a token', `hand-written radius: ${rawRadius.join(', ')}`);
} else {
  ok('every curve in the new block comes off the six-step scale');
}
const rawColour = [...added.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g)].map((m) => m[0]);
if (rawColour.length) {
  fail('every colour is a token', `raw colour: ${[...new Set(rawColour)].join(', ')}`);
} else {
  ok('every colour in the new block comes from a variable');
}

console.log('');
if (bad) {
  console.log(`${bad} problem(s). The website's booking is not the app's booking.`);
  process.exit(1);
}
console.log('PASS — one booking, two clients, the same four blocks on both.');
