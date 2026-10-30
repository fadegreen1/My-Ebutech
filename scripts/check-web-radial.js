#!/usr/bin/env node
/**
 * check-web-radial.js — the website's ring does what the app's does.
 *
 * WHY THIS EXISTS
 * ---------------
 * The app's booking screen IS a ring from the moment a booking is made: the
 * search drawn as a beam, the shortlist as two faces you hold and slide into
 * the middle, the job as a journey around the professional's face. The
 * website had none of it. A client on a laptop saw a nine-row ledger, could
 * not choose between the two professionals the matcher found, could not cancel
 * at all, and was never told anybody had been found: the detail refresh
 * skipped `requested`, the one stage somebody sits and watches.
 *
 * This drives the real page in Chromium at phone width against
 * scripts/account-stub.js. Every step is behaviour, not markup: the shortlist
 * has to ARRIVE by itself, the face has to be DRAGGED in, the body sent has to
 * carry the email and not the phone.
 *
 * It also holds the web's numbers to the app's: the ladder of search lines,
 * the geometry, and the rule that `arrived` opens on the arrival code rather
 * than the ring. When the app repo is beside this one those are compared
 * against the app's own source, so the two cannot drift.
 *
 * Run: node scripts/check-web-radial.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const BASE = 'http://localhost:4601';
const EXEC = process.env.CHROMIUM || process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium';
const js = fs.readFileSync(path.join(ROOT, 'public/account-page.js'), 'utf8');

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { failures += 1; console.log(`  FAIL  ${m}`); };
const check = (cond, good, why) => (cond ? ok(good) : bad(why));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('\ncheck-web-radial — the website\'s ring against the app\'s\n');

/* ── 1. The same numbers as the app ──────────────────────────────────────── */
console.log('1. The web draws the app\'s ring, number for number');
{
  const num = (src, name, prefix) => {
    const m = src.match(new RegExp((prefix || 'const ') + name + ' = ([\\d.]+)'));
    return m ? Number(m[1]) : NaN;
  };
  const webLadder = (js.match(/var RD_LADDER = \[([\s\S]*?)\];/) || [, ''])[1];
  const webLines = [...webLadder.matchAll(/at: (\d+), line: '([^']+)'/g)].map((m) => `${m[1]}:${m[2]}`);
  check(webLines.length >= 5, `${webLines.length} search lines, one per pass the matcher makes`,
    'RD_LADDER has fewer than five rows. A wait that stops accounting for itself reads as frozen.');

  const appFile = path.resolve(ROOT, '..', 'ebutech-app', 'src', 'components', 'RadialSearch.tsx');
  if (fs.existsSync(appFile)) {
    const app = fs.readFileSync(appFile, 'utf8');
    const appLadder = (app.match(/const LADDER = \[([\s\S]*?)\] as const;/) || [, ''])[1];
    const appLines = [...appLadder.matchAll(/at: (\d+), line: '([^']+)'/g)].map((m) => `${m[1]}:${m[2]}`);
    check(JSON.stringify(appLines) === JSON.stringify(webLines),
      'and they are the app\'s lines, at the app\'s seconds',
      `the web ladder ${JSON.stringify(webLines)} differs from the app's ${JSON.stringify(appLines)}. `
      + 'A client checking on two devices would be told two different things.');
    const pairs = [['STAGE', 'RD_STAGE'], ['HUB', 'RD_HUB'], ['CAND', 'RD_CAND'], ['SEAT', 'RD_SEAT'],
      ['REACH_MIN', 'RD_REACH_MIN'], ['REACH_MAX', 'RD_REACH_MAX'], ['WIDEN_MAX', 'RD_WIDEN_MAX'],
      ['HOLD_MS', 'RD_HOLD_MS'], ['SWEEP_MS', 'RD_SWEEP_MS']];
    const off = pairs.filter(([a, w]) => num(app, a) !== num(js, w, 'var '))
      .map(([a, w]) => `${a} ${num(app, a)} vs ${w} ${num(js, w, 'var ')}`);
    check(!off.length, `and ${pairs.length} geometry and timing numbers match the app's`,
      `the web ring is drawn to different numbers: ${off.join('; ')}.`);
  } else {
    console.log('  ..    the app repo is not beside this one; the cross-check is skipped');
  }

  const ring = (js.match(/var RD_RING_STAGES = \[([^\]]*)\]/) || [, ''])[1];
  check(ring && !/arrived/.test(ring),
    'and `arrived` opens on the arrival code, not the ring',
    'RD_RING_STAGES includes `arrived`. At the door the code is the only thing that matters; '
    + 'a ring saying "Arrived" sends a client looking for it on a second screen.');
}

let chromium;
try {
  ({ chromium } = require('playwright-core'));
} catch {
  console.log('\n  ..    playwright-core is not installed; the browser half is skipped');
  console.log('        `npm i --no-save playwright-core@1.49.1` and run this again.\n');
  if (failures) process.exit(1);
  process.exit(0);
}

(async () => {
  /* REFUSE A STUB THAT IS ALREADY RUNNING. A crashed earlier run can leave one
     on this port serving OLD code; ours then fails to bind without a word and
     every step below tests the stale copy. That happened, and it was chased as
     a bug in the page for most of an hour. */
  try {
    if ((await fetch(`${BASE}/api/services/tree`)).ok) {
      console.log('✗ something is already serving on 4601, probably a stale stub from an');
      console.log('  earlier run. Stop it by its pid (not pkill -f) and run this again.');
      process.exit(1);
    }
  } catch { /* nothing there, which is what we want */ }

  const stub = spawn(process.execPath, [path.join(ROOT, 'scripts/account-stub.js')],
    { cwd: ROOT, stdio: 'ignore' });
  let browser;
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) {
      try { up = (await fetch(`${BASE}/api/services/tree`)).ok; } catch { /* not yet */ }
      if (!up) await sleep(250);
    }
    if (!up) { console.log('✗ the stub never came up'); process.exit(1); }

    browser = await chromium.launch({ executablePath: EXEC });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await fetch(`${BASE}/__search/reset`);
    await page.goto(`${BASE}/account#/booking/EBU-WAIT01`, { waitUntil: 'domcontentloaded' });

    /* ── 2. Searching ── */
    console.log('\n2. A searching booking opens on the ring');
    await page.waitForSelector('.rd', { timeout: 15000 }).catch(() => {});
    check(await page.locator('.rd .rd-beam').count() === 1, 'the beam is drawn',
      'no .rd-beam: a searching booking does not open on the ring.');
    check(await page.locator('.rd .rd-chip').count() === 3, 'and the services sit on it as chips',
      'the three booked services are not drawn on the ring.');
    const beamDelay = await page.locator('.rd-beam').evaluate((el) => el.style.animationDelay);
    check(/^-\d+ms$/.test(beamDelay),
      'and the beam is started in phase with the wall clock',
      `the beam's animation-delay is "${beamDelay}". Without a clock-derived phase, every `
      + 'refresh restarts it from the top, five times a minute.');

    /* ── 3. The shortlist arrives by itself ── */
    console.log('\n3. The shortlist arrives without a refresh');
    await fetch(`${BASE}/__search/choosing`);
    const t0 = Date.now();
    await page.waitForSelector('.rd-cand', { timeout: 12000 }).catch(() => {});
    const waited = ((Date.now() - t0) / 1000).toFixed(1);
    check(await page.locator('.rd-cand').count() === 2,
      `two faces appeared on their own, after ${waited}s`,
      'the shortlist never appeared. The detail refresh is skipping a searching booking, '
      + 'which is the bug this check exists for.');

    /* ── 4. A tap is told how ── */
    console.log('\n4. A tap is answered with how to choose');
    await page.locator('.rd-cand').first().click();
    await sleep(300);
    const hint = (await page.locator('.rd-hint').textContent().catch(() => '')) || '';
    check(/Hold the face/.test(hint), 'a tap on a face says to hold and slide',
      'a tap on a face did nothing visible. The gesture is unfamiliar; silence reads as broken.');

    /* ── 5. A refusal is shown by name ── */
    console.log('\n5. A professional who has just gone is refused by name');
    await fetch(`${BASE}/__search/gone`);
    await page.waitForFunction(() => {
      const b = document.querySelector('.rd-cand');
      return b && b.getAttribute('data-rd-cand') === 'w-gone';
    }, null, { timeout: 12000 }).catch(() => {});
    const drag = async () => {
      const f = await page.locator('.rd-cand').first().boundingBox();
      const o = await page.locator('.rd-orb').boundingBox();
      await page.mouse.move(f.x + f.width / 2, f.y + f.height / 2);
      await page.mouse.down();
      await sleep(330);
      await page.mouse.move(o.x + o.width / 2, o.y + o.height / 2, { steps: 10 });
      await page.mouse.up();
      await sleep(700);
    };
    await drag();
    const notice = (await page.locator('.rd-notice').textContent().catch(() => '')) || '';
    check(/just taken another job/.test(notice), 'the refusal says they have just taken another job',
      `the refusal read "${notice.trim()}". worker_taken has its own sentence in the app.`);

    /* ── 6. Hold, slide, chosen ── */
    console.log('\n6. Holding a face and sliding it in chooses them');
    await fetch(`${BASE}/__search/choosing`);
    await page.waitForFunction(() => {
      const b = document.querySelector('.rd-cand');
      return b && b.getAttribute('data-rd-cand') === 'w-ada';
    }, null, { timeout: 12000 }).catch(() => {});
    await drag();
    await page.waitForSelector('.rd-orb.is-face', { timeout: 8000 }).catch(() => {});
    check(await page.locator('.rd-orb.is-face').count() === 1, 'the chosen face lands in the orb',
      'after the drop the orb does not hold a face.');
    const sent = await (await fetch(`${BASE}/__last-search`)).json();
    check(sent.choose && sent.choose.workerId === 'w-ada' && sent.choose.email && !sent.choose.phone,
      'and the choice was sent with the account email, never the phone',
      `the choose body was ${JSON.stringify(sent.choose)}. The assigned worker can read the `
      + 'client\'s phone number off their own job screen.');
    const status = (await page.locator('.rd-status').textContent().catch(() => '')) || '';
    check(/On the way/.test(status), 'and the ring becomes the journey: "On the way"',
      `the status read "${status.trim()}" after choosing.`);

    /* ── 7. Through to the details and back ── */
    console.log('\n7. The details are one tap away, and nothing is a trap');
    await page.locator('[data-rd-details]').click();
    await sleep(400);
    check(await page.locator('.rd').count() === 0 && await page.locator('.card').count() > 0,
      '"See what you booked" opens the booking details',
      'the details did not open from the ring.');

    /* ── 8. Cancelling ── */
    console.log('\n8. A booking can be cancelled from the website');
    await fetch(`${BASE}/__search/reset`);
    const p2 = await browser.newPage({ viewport: { width: 390, height: 844 } });
    p2.on('pageerror', (e) => errors.push(e.message));
    await p2.goto(`${BASE}/account#/booking/EBU-WAIT01`, { waitUntil: 'domcontentloaded' });
    await p2.waitForSelector('[data-rd-cancel]', { timeout: 15000 }).catch(() => {});
    await p2.locator('[data-rd-cancel]').click();
    await p2.waitForSelector('.sheet [data-ok]', { timeout: 5000 }).catch(() => {});
    await p2.fill('.sheet [data-in]', 'Booked the wrong address');
    await p2.locator('.sheet [data-ok]').click();
    await sleep(900);
    const sent2 = await (await fetch(`${BASE}/__last-search`)).json();
    check(sent2.cancel && sent2.cancel.email && sent2.cancel.reason === 'Booked the wrong address',
      'cancel sends the account email and the reason given',
      `the cancel body was ${JSON.stringify(sent2.cancel)}. The website could not cancel at all.`);
    await p2.close();

    console.log('\n9. Nothing threw');
    check(errors.length === 0, 'no uncaught error on the page', `the page threw: ${errors.slice(0, 3).join(' | ')}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    stub.kill('SIGTERM');
  }

  if (failures) { console.log(`\n${failures} problem(s).\n`); process.exit(1); }
  console.log('\nPASS: the website searches, shortlists, chooses, journeys and cancels\n'
    + 'the way the app does, and refreshes on its own while it waits.\n');
})().catch((e) => { console.log(`\n✗ check-web-radial crashed: ${e && e.message}\n`); process.exit(1); });
