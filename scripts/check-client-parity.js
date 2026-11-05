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
  /* The payment-request card is `rq-*` now: its old `pr-*` names collided
     with the parts popup's `.pr-item` (opacity 0 until opened), which hid
     every item on a request. `pr-top`/`pr-item` remain the parts row's. */
  'est-text', 'pr-top', 'pr-item', 'rq-block', 'rq-head', 'rq-big', 'rq-label', 'rq-list',
  'rq-item', 'rq-item-amt', 'rq-reason', 'rq-note', 'rep-open', 'rep-row', 'rep-row-b', 'rep-row-l',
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
/* UP TO THE LIGHT PALETTE, not to the end of the file. That block is where
   the tokens are DEFINED for the light theme, value for value with the app's
   src/tokens.ts, so it is made of raw colours by design, exactly like the
   :root block at the top; scanning it as if it were a component was the
   check failing on the one place colours are supposed to be written. */
const startAt = css.indexOf('THE CLIENT\'S BOOKING, CAUGHT UP WITH THE APP');
const lightAt = css.indexOf('THE LIGHT THEME, the app\'s own', startAt);
const added = css.slice(startAt, lightAt > startAt ? lightAt : undefined);
const rawRadius = [...added.matchAll(/border-radius:\s*([^;]+);/g)]
  .map((m) => m[1].trim())
  .filter((v) => !/^var\(--radius-|^0$|^50%$|^999px$/.test(v));
if (rawRadius.length) {
  fail('every curve is a token', `hand-written radius: ${rawRadius.join(', ')}`);
} else {
  ok('every curve in the new block comes off the six-step scale');
}
const rawColour = [...added.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g)]
  .map((m) => m[0])
  .filter((v) => !/^rgba?\(0, 0, 0, 0\)$/.test(v));
if (rawColour.length) {
  fail('every colour is a token', `raw colour: ${[...new Set(rawColour)].join(', ')}`);
} else {
  ok('every colour in the new block comes from a variable');
}

/* A VARIABLE THAT DOES NOT EXIST IS NOT A TOKEN, and the rule above cannot
   tell the difference: `var(--card)` passed it while nothing defined `--card`,
   so the basket bar had no background and sat transparent over a scrolling
   list. An undefined custom property resolves to nothing and the browser says
   nothing about it. */
const used = [...new Set([...added.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]))];
const defined = new Set([...css.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gm)].map((m) => m[1]));
/* Set by the page itself: inline in a style string it builds, or by
   setProperty during a drag. Those are defined where they are used. */
for (const m of js.matchAll(/(--[a-z0-9-]+):'/g)) defined.add(m[1]);
for (const m of js.matchAll(/(--[a-z0-9-]+):\s*'?\s*\+/g)) defined.add(m[1]);
for (const m of js.matchAll(/setProperty\('(--[a-z0-9-]+)'/g)) defined.add(m[1]);
const undef = used.filter((v) => !defined.has(v));
if (undef.length) {
  fail('every token it reaches for is defined',
    `${undef.join(', ')} — an undefined custom property resolves to nothing, silently`);
} else {
  ok(`${used.length} tokens used, every one defined in portal.css`);
}

/* ── 10. The account's booking form takes more than one service ──────────── */
/* THE COMPLAINT THIS SECTION EXISTS FOR. A booking carries up to five pieces
   of work for one professional, and has since the server started keeping them.
   The account's form was still a single `<select>`, so a client who booked
   switches, sockets and a rewire as one job on their phone could book exactly
   one of them on a laptop. */
const basket = fs.existsSync(path.join(ROOT, 'public/basket.js'))
  ? read('public/basket.js') : null;
const pub = read('public/script.js');

if (!basket) {
  fail('the service rule is one file', 'public/basket.js is gone');
} else if (!/<script src="\/basket\.js">/.test(sprite)
  || sprite.indexOf('/basket.js') > sprite.indexOf('/account-page.js')) {
  fail('the rule loads before the page that reads it',
    'account.ejs does not load /basket.js ahead of /account-page.js, so '
    + '`EBUBasket` is undefined when the first screen renders');
} else {
  ok('the service rule is one file, loaded before the page that reads it');
}

/* NO SECOND COPY OF THE NUMBER. Three pickers each carrying their own `3`
   while the server had moved to five is how the app's form came to allow what
   its next screen refused. */
const ownCap = /maxServicesPerBooking\s*\)\s*;?\s*\n?\s*return[\s\S]{0,40}:\s*\d/.test(js)
  || /\b(?:cap|max)\w*\s*=\s*\d+\s*;/.test(js);
check: {
  if (ownCap) {
    fail('the account page keeps no copy of the cap',
      'account-page.js writes its own fallback number. It must read '
      + '`EBUBasket.cap(category)` and nothing else.');
    break check;
  }
  if (!/EBUBasket\.cap\(/.test(js)) {
    fail('the account page keeps no copy of the cap',
      'account-page.js never calls `EBUBasket.cap`, so it is deciding the '
      + 'limit some other way');
    break check;
  }
  ok('the account page takes the cap from that file and never writes one');
}

/* THE PUBLIC FORM IS A SECOND READER and still has its own `categoryCap()`.
   Not worth rewriting that form to find out, but the two fallbacks must agree:
   different defaults mean the same category allows four services on one page
   and five on the other. */
if (basket) {
  const a = (basket.match(/var DEFAULT_MAX = (\d+)/) || [])[1];
  const b = (pub.match(/maxServicesPerBooking\);?\s*\n\s*return n > 0 \? n : (\d+)/) || [])[1];
  if (!a || !b) {
    note.push(`default cap: basket.js=${a || '?'} script.js=${b || '?'} (could not read both)`);
  } else if (a !== b) {
    fail('the two forms agree on the default cap',
      `basket.js allows ${a} and public/script.js allows ${b} when the `
      + 'catalogue has not said. The same category then permits a different '
      + 'number on each page.');
  } else {
    ok(`both forms default to ${a} when the catalogue has not said`);
  }
}

/* A LIST WITH CHECKS, NOT A DROPDOWN. A `<select>` is right for one choice out
   of forty and wrong for a handful you are choosing between — and it cannot
   express more than one at all. */
if (/id="bkService"/.test(js) || /data-book="service"/.test(js)) {
  fail('the service is chosen from a list of checkboxes',
    'the form still has the single-service `<select>` (`bkService`). That '
    + 'element is the bug: it can only ever carry one.');
} else if (!/data-pick="/.test(fnBody(js, 'viewCategory')) || /data-pick="/.test(fnBody(js, 'viewBook'))) {
  /* WHERE THE CHOOSING HAPPENS (NEW-59): on the category screen and in
     search, as the app does; the booking form has no service list of its
     own, only the chosen services as chips with Change back to the list. */
  fail('the service is chosen from a list of checkboxes',
    'viewCategory() renders no `data-pick` rows, or the booking form has grown '
    + 'its own service list again (the owner asked for that step to go)');
} else {
  ok('the service is chosen from a list of checkboxes on the category screen, not on the form');
}

/* THE LIMIT, WHEN IT BITES. The "Choose up to 5" line above the list went
   at the owner's request (NEW-60): the cap is said by the notice that slides
   in when it is reached, and a tap past it is refused with a sentence, not
   silence. */
check2: {
  const cat = fnBody(js, 'viewCategory');
  if (/'Choose up to ' \+ max/.test(cat) || /svc-lede/.test(cat)) {
    fail('the list sits straight under the header',
      'the category screen draws the "Choose up to N" line again; the owner asked for it to go');
    break check2;
  }
  const pick = fnBody(js, 'pickService');
  if (!/r\.refused/.test(pick) || !/sayPick\(/.test(pick)) {
    fail('and a refused tap says why',
      'pickService() does not say why a tap was refused. A row that goes quiet is a '
      + 'row somebody taps three times and then decides the site is broken.');
    break check2;
  }
  ok('no line above the list, and a refused tap says why');
}

/* ONE IS A DIFFERENT SENTENCE. Under Web Development it really is two pieces
   of work for two people, so the honest line says so rather than reading as a
   limit to work around. */
if (basket && !/own piece of work and goes to a different/.test(basket)) {
  fail('a cap of one explains itself',
    'basket.js has no separate sentence for a category that allows one '
    + 'service. The generic "N services is the most" line reads as a limit to '
    + 'work around, and under Web Development it is not one.');
} else if (basket) {
  ok('a cap of one explains itself instead of reading as a limit');
}

/* AND EVERY SERVICE REACHES THE SERVER. The form could collect five and still
   post one, which is the version of this bug nobody would see on the screen. */
const send = fnBody(js, 'sendBooking');
if (!/specificServiceIds:\s*state\.basket\.services\.map/.test(send)) {
  fail('every service picked is sent',
    'sendBooking() does not send `specificServiceIds` from the basket. The '
    + 'form would collect five and book one.');
} else if (!/specificServiceId:/.test(send)) {
  fail('and the first one goes as `specificServiceId` too',
    'older readers on the server still reach for the single field; dropping '
    + 'it is a quiet regression for anything that does.');
} else {
  ok('every service picked is sent, with the first one in the old field too');
}

/* CHANGING THE CATEGORY EMPTIES THE BASKET. Everything in it belongs to the
   category it was picked under, and one booking goes to one professional. */
if (!/key === 'category'[\s\S]{0,260}state\.basket = EBUBasket\.empty\(\)/.test(js)) {
  fail('changing the category empties the basket',
    'the basket survives a category change, so every service on the new '
    + 'category gets refused with a sentence about one that is no longer on '
    + 'the screen.');
} else {
  ok('changing the category empties the basket');
}

console.log('');
if (bad) {
  console.log(`${bad} problem(s). The website's booking is not the app's booking.`);
  process.exit(1);
}
console.log('PASS — one booking, two clients: the same four blocks on both, and a\n'
  + 'form that takes every service the category allows.');
