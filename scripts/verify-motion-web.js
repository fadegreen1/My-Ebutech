#!/usr/bin/env node
/**
 * verify-motion-web.js — break the website's motion scale and button sequence
 * on purpose, one at a time, and require check-motion-web.js to notice.
 *
 * Every fault is a plausible edit: nudge a duration because a transition felt
 * slow, let the scale drift from the app's by a few milliseconds, disable a
 * failed button because a disabled control "looks finished", wire the client
 * side and leave the worker portal for later. That last one is how the two
 * halves of this product have drifted apart every previous time.
 *
 * Nothing is left behind: the tree is restored in a finally, and the check is
 * re-run afterwards to prove it came back clean.
 *
 * Run: node scripts/verify-motion-web.js
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const p = (rel) => path.join(ROOT, rel);

function checkPasses() {
  try {
    execFileSync(process.execPath, [p('scripts/check-motion-web.js')], {
      cwd: ROOT, stdio: 'ignore', timeout: 60000,
    });
    return true;
  } catch (e) {
    return false;
  }
}

const FAULTS = [
  {
    what: 'a transition nudged back to a hand-written duration',
    rel: 'public/portal.css',
    from: '  transition: color var(--motion-control) ease;',
    to: '  transition: color .14s ease;',
  },
  /* THE DRIFT. Three milliseconds is invisible in review and is exactly how a
     shared scale stops being shared. */
  {
    what: 'the scale drifting a few milliseconds from the app\'s',
    rel: 'public/portal.css',
    from: '  --motion-surface: 260ms;',
    to: '  --motion-surface: 240ms;',
  },
  {
    what: 'the button sequence unplugged',
    rel: 'public/portal-chrome.js',
    from: '    btnState: btnState,',
    to: '',
  },
  /* A DISABLED FAILURE, which looks tidy and is a dead end. */
  {
    what: 'a failed button disabled, so trying again is impossible',
    rel: 'public/portal-chrome.js',
    from: "    btn.disabled = phase === 'working';",
    to: "    btn.disabled = phase !== 'idle';",
  },
  {
    what: 'a refusal that keeps the label that was just refused',
    rel: 'public/portal-chrome.js',
    from: "      : (opts.failed || 'Try again');",
    to: '      : (opts.failed || base);',
  },
  {
    what: 'the three states with nowhere to show themselves',
    rel: 'public/portal.css',
    from: '[data-portal] .btn.is-done {',
    to: '[data-portal] .btn.is-done-x {',
  },
  /* THE HALF-PORT: the client side done, the worker portal left for later. */
  {
    what: 'the worker portal left on the old behaviour',
    rel: 'public/worker-dashboard.js',
    from: "    P.btnState(btn, 'working', { working: labels.working || 'Working' });",
    to: '    btn.disabled = true;',
    also: [
      { from: "      P.btnState(btn, 'done', { done: labels.done || 'Done' });", to: '' },
      { from: "      P.btnState(btn, 'failed');", to: '      btn.disabled = false;' },
    ],
  },
  {
    what: 'the client account left on the old behaviour',
    rel: 'public/account-page.js',
    /* Both client call sites say "Saving", so the anchor takes the line
       around it. An anchor that is not unique is a fault never injected. */
    from: `    P.btnState(btn, 'working', { working: 'Saving' });
    api('PATCH', CLIENT + '/me',`,
    to: `    btn.disabled = true;
    api('PATCH', CLIENT + '/me',`,
    also: [
      { from: "        P.btnState(btn, 'done', { done: 'Saved' });", to: '' },
      { from: "        P.btnState(btn, 'failed');", to: '        btn.disabled = false;' },
      { from: "      P.btnState(btn, 'done', { done: 'Saved' });", to: '' },
      { from: "      P.btnState(btn, 'failed');", to: '      btn.disabled = false;' },
    ],
  },
];

console.log('\nverify-motion-web — the check has to see each of these\n');

if (!checkPasses()) {
  console.log('  check-motion-web.js FAILS on the clean tree. Fix that first.\n');
  process.exit(1);
}
console.log('  baseline: check-motion-web.js passes on the clean tree\n');

const originals = new Map();
let missed = 0;

try {
  for (const f of FAULTS) {
    const file = p(f.rel);
    if (!originals.has(file)) originals.set(file, fs.readFileSync(file, 'utf8'));
    const src = originals.get(file);

    const at = src.indexOf(f.from);
    if (at === -1 || src.indexOf(f.from, at + 1) !== -1) {
      missed += 1;
      console.log(`  SETUP  ${f.what}\n         anchor is ${at === -1 ? 'missing' : 'not unique'} `
        + `in ${f.rel}. The fault was never injected, so a pass below means nothing.`);
      continue;
    }

    let next = src.slice(0, at) + f.to + src.slice(at + f.from.length);
    for (const more of f.also || []) next = next.split(more.from).join(more.to);

    fs.writeFileSync(file, next);
    const caught = !checkPasses();
    fs.writeFileSync(file, src);
    console.log(`  ${caught ? 'caught ' : 'MISSED '} ${f.what}`);
    if (!caught) missed += 1;
  }
} finally {
  for (const [file, src] of originals) fs.writeFileSync(file, src);
}

if (!checkPasses()) {
  console.log('\n  The tree did not come back clean. Run `git diff` on the files above.\n');
  process.exit(1);
}

if (missed) {
  console.log(`\n${missed} of ${FAULTS.length} faults went unnoticed. Each one is the `
    + 'website quietly behaving differently from the app.\n');
  process.exit(1);
}

console.log(`\nAll ${FAULTS.length} faults caught, and the tree restored.\n`);
