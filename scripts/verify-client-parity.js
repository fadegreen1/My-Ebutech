#!/usr/bin/env node
/**
 * verify-client-parity.js — put each failure back, and require
 * check-client-parity.js to see it.
 *
 * Two of the faults below are the ones that actually shipped: the account's
 * booking form as a single `<select>` (so a client could book one service on a
 * laptop and five on their phone), and `var(--card)` against a token nothing
 * defined — which the colour rule passed, because an undefined custom property
 * IS a variable and resolves to nothing without a word.
 *
 * THE RESTORE IS THE DANGEROUS PART. Every fault is written into a real file
 * and undone in a `finally`, so do not kill this script by name: `pkill -f`
 * matches the shell that started it and takes the caller down too, which skips
 * the restore. If it dies mid-run, `git diff public/ views/ scripts/`.
 *
 * Run: node scripts/verify-client-parity.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const abs = (rel) => path.join(ROOT, rel);

const JS = 'public/account-page.js';
const CSS = 'public/portal.css';
const BASKET = 'public/basket.js';
const EJS = 'views/pages/account.ejs';

function passes() {
  try {
    execFileSync(process.execPath, [abs('scripts/check-client-parity.js')],
      { cwd: ROOT, stdio: 'pipe', timeout: 120000 });
    return true;
  } catch {
    return false;
  }
}

const FAULTS = [
  /* ── The four tracker blocks ────────────────────────────────────────────── */
  {
    name: 'the price change the client cannot answer',
    why: 'it BLOCKS the job, so without it the booking sits still and nothing '
      + 'on the screen says why.',
    file: JS,
    from: '    if (!cancelled) h += adjustBlock(code, d);',
    to: '',
  },
  {
    name: 'the mid-job requests left off the booking',
    why: 'a figure with no itemised list is the phone call this flow replaced.',
    file: JS,
    from: '    h += workRequestsBlock(code, d);',
    to: '',
  },
  {
    name: 'report-kinds read as the list instead of the wrapper',
    why: 'the exact fault that made the app\'s version of this form a red '
      + 'screen: `data` is `{ kinds, refundNote }`.',
    file: JS,
    from: 'kinds: Array.isArray(d.kinds) ? d.kinds : [],',
    to: 'kinds: Array.isArray(d) ? d : [],',
  },
  {
    name: 'the report response trusted as a booking',
    why: 'the endpoint answers with the report, so this empties the screen it '
      + 'was sent from.',
    file: JS,
    from: "        return loadDetail(code).catch(function () {});\n      })\n      .then(function () { render(); })\n      .catch(function (err) {\n        state.reportBusy = false;",
    to: "        state.detail[code] = r;\n      })\n      .then(function () { render(); })\n      .catch(function (err) {\n        state.reportBusy = false;",
  },
  {
    name: 'a client decision proved by phone instead of email',
    why: 'the assigned worker can read the client\'s number off their own job '
      + 'screen, so this hands the proof to the party the check keeps out.',
    file: JS,
    from: "    var email = String((state.client && state.client.email) || '').trim();\n    if (!email) {\n      state.adjustError = 'Add your email in your profile to answer this.';",
    to: "    var email = String((state.client && state.client.phone) || '').trim();\n    if (!email) {\n      state.adjustError = 'Add your phone in your profile to answer this.';",
  },
  {
    name: 'a refund reported as sent the moment it is agreed',
    why: 'the one thing on this screen that cannot be walked back.',
    file: JS,
    from: "            (r.outcome === 'refund'\n              ? '<p class=\"rep-refund\">' + (r.refundSent",
    to: "            (r.outcome === 'refund'\n              ? '<p class=\"rep-refund\">' + (true",
  },

  /* ── The two invisible failures ─────────────────────────────────────────── */
  {
    name: 'an icon with nothing in the sprite behind it',
    why: '`<use href="#i-tag">` draws NOTHING — no error, no box, no warning. '
      + 'This is the shape of the "no icons" report.',
    file: EJS,
    from: '<g id="i-tag">',
    to: '<g id="i-tag-unused">',
  },
  {
    name: 'a colour taken from a token nothing defines',
    why: 'the one that shipped: an undefined custom property resolves to '
      + 'nothing, so the basket bar sat transparent over a scrolling list — '
      + 'and the "every colour is a token" rule passed it.',
    file: CSS,
    from: '  background: var(--surface);\n  border-top: 2px solid var(--rule);',
    to: '  background: var(--card);\n  border-top: 2px solid var(--rule);',
  },

  /* ── The booking form ───────────────────────────────────────────────────── */
  {
    name: 'the single-service dropdown put back',
    why: 'the complaint itself: a client who books switches, sockets and a '
      + 'rewire as one job on their phone can book one of them on a laptop.',
    file: JS,
    from: '      servicePicker(b.category, {',
    to: '      \'<select class="field" id="bkService" data-book="service"></select>\' + ((function () { return \'\'; })()) && servicePicker(b.category, {',
  },
  {
    name: 'the account page writing its own cap',
    why: 'the exact way three pickers end up with three different limits: it '
      + 'works the day it is written.',
    file: JS,
    from: '  function basketCap() {\n    var id = state.basket.categoryId || state.book.category;\n    return EBUBasket.cap(categoryById(id));',
    to: '  function basketCap() {\n    var max = 5;\n    return max;',
  },
  {
    name: 'the two forms disagreeing about the default',
    why: 'the same category then permits four services on one page and five on '
      + 'the other.',
    file: BASKET,
    from: '  var DEFAULT_MAX = 5;',
    to: '  var DEFAULT_MAX = 4;',
  },
  {
    name: 'the rule loaded after the page that reads it',
    why: '`EBUBasket` is then undefined when the first screen renders, and the '
      + 'whole account is a blank panel.',
    file: EJS,
    from: '<script src="/basket.js"></script>\n<script src="/account-page.js"></script>',
    to: '<script src="/account-page.js"></script>\n<script src="/basket.js"></script>',
  },
  {
    name: 'the counter shown only once the cap is reached',
    why: '"0 of 5" is what says you may pick more than one. Without it the '
      + 'feature is invisible until somebody has already used it.',
    file: JS,
    from: "        n + ' of ' + max + '</span>' +\n    '</div>';\n\n    /* WHAT WAS ALREADY CHOSEN",
    to: "        (n >= max ? 'Full' : '') + '</span>' +\n    '</div>';\n\n    /* WHAT WAS ALREADY CHOSEN",
  },
  {
    name: 'a refused tap left silent',
    why: 'a row that goes quiet is a row somebody taps three times and then '
      + 'decides the site is broken.',
    file: JS,
    from: "      (state.pickRefused\n        ? '<p class=\"hint\" style=\"color:var(--danger);margin-top:9px\">' +\n          esc(state.pickRefused) + '</p>'\n        : '') +",
    to: '',
  },
  {
    name: 'the cap of one reading as a limit to work around',
    why: 'under Web Development it really is two pieces of work for two '
      + 'people, and the generic sentence invites somebody to try anyway.',
    file: BASKET,
    from: "        ? 'Each of these is its own piece of work and goes to a different '\n          + 'professional. Book them separately.'",
    to: "        ? '1 service is the most one booking can carry.'",
  },
  {
    name: 'five services collected and one booked',
    why: 'the version of this bug nobody would ever see on the screen.',
    file: JS,
    from: '      specificServiceIds: state.basket.services.map(function (s) { return s.id; }),',
    to: '',
  },
  {
    name: 'the basket surviving a category change',
    why: 'every service on the new category is then refused with a sentence '
      + 'about one that is no longer on the screen.',
    file: JS,
    from: "    if (key === 'category') {\n      state.book.service = '';\n      state.basket = EBUBasket.empty();",
    to: "    if (key === 'category') {\n      state.book.service = '';",
  },
];

const originals = new Map();
for (const f of FAULTS) {
  if (!originals.has(f.file)) originals.set(f.file, fs.readFileSync(abs(f.file), 'utf8'));
}

let caught = 0, missed = 0, stale = 0;

try {
  if (!passes()) {
    console.log('verify-client-parity — SETUP');
    console.log('');
    console.log('  check-client-parity already fails on the repo as it stands,');
    console.log('  so breaking it proves nothing. Fix that first.');
    process.exit(1);
  }

  console.log('verify-client-parity — break it on purpose, ' + FAULTS.length + ' ways');
  console.log('');

  for (const f of FAULTS) {
    const src = originals.get(f.file);
    if (!src.includes(f.from)) {
      console.log(`  STALE   ${f.name}`);
      console.log(`          anchor not found in ${f.file} — never injected`);
      stale += 1;
      continue;
    }
    fs.writeFileSync(abs(f.file), src.replace(f.from, f.to));
    const noticed = !passes();
    fs.writeFileSync(abs(f.file), src);
    if (noticed) {
      caught += 1;
      console.log(`  caught  ${f.name}`);
    } else {
      missed += 1;
      console.log(`  MISSED  ${f.name}`);
      console.log(`          ${f.why}`);
    }
  }
} finally {
  /* PUT EVERYTHING BACK, whatever happened. A verifier that leaves the repo
     broken because the check threw is worse than no verifier. */
  for (const [rel, src] of originals) fs.writeFileSync(abs(rel), src);
}

console.log('');
console.log(`${caught} of ${FAULTS.length} faults caught.`);
if (missed || stale) {
  console.log(`${missed} got past the check and ${stale} were never injected.\n`);
  process.exit(1);
}
console.log('check-client-parity.js notices every one of them.\n');
