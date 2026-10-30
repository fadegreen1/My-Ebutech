#!/usr/bin/env node
/**
 * check-live-refresh.js — a page somebody sits on has to update itself.
 *
 * THE COMPLAINT THIS CLOSES. Both portals refreshed when the tab was left and
 * returned to, and only then. Sitting ON the page changed nothing: a worker
 * waiting for a job watched a screen that could not move, and a client watching
 * their bookings list read "Assigned" while the professional was already at the
 * door. The workaround people found for themselves was to keep reloading, which
 * is the product admitting it does not know.
 *
 * FOUR RULES, and two of them are about not being a data bug.
 *
 *   1. EACH PORTAL HAS A NAMED LIVE POLLER — a start and a stop, not a bare
 *      setInterval buried in a handler that nobody can find to turn off.
 *   2. IT STOPS WHEN THE TAB IS HIDDEN. A background tab's interval is
 *      throttled by the browser and not stopped, and a throttled request is
 *      still a request on a Nigerian mobile plan.
 *   3. RETURNING TO THE TAB FETCHES ONCE AND RESUMES. The moment somebody
 *      looks again is the moment the answer matters most; waiting up to a full
 *      interval for it is what made people reload in the first place.
 *   4. THE CLIENT'S IS GATED ON SOMETHING BEING LIVE AND THE WORKER'S IS NOT.
 *      That is the difference between the two audiences rather than an
 *      oversight: a worker with no jobs is exactly who is waiting for one,
 *      while a client with two years of finished bookings has nothing coming
 *      and must not pay for a request every twenty seconds for ever.
 *
 * Run: node scripts/check-live-refresh.js
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { failures += 1; console.log(`  FAIL  ${m}`); };
const check = (cond, good, why) => (cond ? ok(good) : bad(why));

/** Comments blanked, so a note ABOUT a rule never satisfies the rule. */
function codeOnly(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .map((l) => l.replace(/\/\/.*$/, ''))
    .join('\n');
}

const PORTALS = [
  { rel: 'public/worker-dashboard.js', who: 'the worker portal', gated: false },
  { rel: 'public/account-page.js', who: 'the client account', gated: true },
];

console.log('\ncheck-live-refresh — a page you sit on updates itself\n');

for (const p of PORTALS) {
  console.log(`${p.who} (${p.rel})`);
  const src = codeOnly(p.rel);

  /* ── 1. A named poller ─────────────────────────────────────────────────── */
  check(/function startLivePoll\s*\(\)/.test(src) && /function stopLivePoll\s*\(\)/.test(src),
    'has startLivePoll and stopLivePoll',
    `${p.rel} has no named live poller. A bare setInterval in a handler is one `
    + 'nobody can find to stop, which is how a page goes on polling after the '
    + 'user has signed out.');

  const start = src.match(/function startLivePoll\s*\(\)\s*\{([\s\S]*?)\n  \}/);

  /* ── 2. Hidden means stopped ───────────────────────────────────────────── */
  if (start) {
    const body = start[1];
    check(/document\.visibilityState !== 'visible'/.test(body),
      'and it neither starts nor keeps running on a hidden tab',
      'startLivePoll does not test document.visibilityState. A hidden tab is '
      + 'throttled by the browser, not stopped, so it goes on spending data on '
      + 'a page nobody is looking at.');
    check(/setInterval/.test(body),
      'and it starts a real interval',
      'startLivePoll starts no interval, so it does nothing at all.');
  }

  /* ── 3. Coming back fetches at once ────────────────────────────────────── */
  const vis = src.match(/document\.addEventListener\('visibilitychange', function \(\) \{([\s\S]*?)\n  \}\);/);
  check(!!vis, 'it listens for the tab coming back',
    `${p.rel} has no visibilitychange listener at all.`);
  if (vis) {
    check(/stopLivePoll\(\)/.test(vis[1]),
      'and stops the poller on the way out',
      'the visibilitychange handler never calls stopLivePoll, so hiding the tab '
      + 'leaves the timer running.');
    check(/startLivePoll/.test(vis[1]),
      'and resumes it on the way in',
      'the visibilitychange handler never restarts the poller, so the page is '
      + 'live exactly once per session and then never again.');
  }

  /* ── 4. Gated, or deliberately not ─────────────────────────────────────── */
  if (p.gated) {
    check(/function anythingLive\s*\(\)/.test(src),
      'and the fetch is gated on something being live',
      'the client account polls unconditionally. A client with nothing but '
      + 'finished bookings would pay for a request every twenty seconds for '
      + 'ever, on a screen where nothing can happen.');
    if (start) {
      check(/if \(!anythingLive\(\)\) return;/.test(start[1]),
        'and the gate is on the tick rather than on the timer',
        'the gate stops the TIMER rather than the fetch. A booking made later '
        + 'in the same session would then never start it again, because '
        + 'nothing restarts it except a tab return.');
    }
  } else {
    check(!/anythingLive/.test(src),
      "and the worker's is always on, which is the point",
      'the worker portal gates its poller on having live work. A worker with '
      + 'no jobs is exactly the person waiting for one to arrive, so that gate '
      + 'switches it off for the only audience that needs it.');
  }
  console.log('');
}

if (failures) {
  console.log(`${failures} problem(s).\n`);
  process.exit(1);
}
console.log('Live refresh OK — both portals poll while in front, stop when hidden,\n'
  + "fetch once on the way back, and the client's is gated on something moving.\n");
