#!/usr/bin/env node
/**
 * check-worker-panel.js — the worker portal's own rules, measured in a browser.
 *
 * The app has a check of this name that reads its source. This one RENDERS,
 * because the two rules that matter here are only true or false once a browser
 * has resolved them:
 *
 *   1. THE ACCENT IS INK, NOT FURNITURE. Gold is type, a dot, or the fill
 *      behind a tag; it is never a 2px rule bracketing a block. That
 *      construction had spread to six places in this portal — the earnings
 *      hero, the ID card, the job message, the payout confirmation, the
 *      focused card and the live cue — which is what killed it: an accent
 *      used everywhere marks nothing, and a gold bar across a dark screen is
 *      the most generic move a dark UI can make.
 *
 *      GREPPING THE STYLESHEET CANNOT ANSWER THIS. The rule that puts the bar
 *      there lives in the SHARED layer, above the worker scope, and is
 *      inherited in; the override that removes it is 2000 lines further down.
 *      Only the computed style knows which won.
 *
 *   2. THE DRAWER COVERS THE NAVIGATION. Account is not a tab any more, so it
 *      opens behind the worker's portrait — and a panel that leaves the tab
 *      bar or the desktop rail showing reads as one that failed to open.
 *      Whether it does is a hit test, not a class name.
 *
 * Run: sh scripts/stubs.sh && node scripts/check-worker-panel.js
 */

'use strict';

const path = require('path');
const { chromium } = require('playwright-core');

const EXEC = process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium';
const BASE = process.env.WORKER_BASE || 'http://localhost:4602/worker/dashboard';

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { failures += 1; console.log(`  FAIL  ${m}`); };
const check = (cond, good, why) => (cond ? ok(good) : bad(why));

/* Every screen the portal can be on. The two that are reached from the drawer
   rather than the bar are in here too: they are the ones most likely to be
   forgotten when a rule changes, because nothing in the navigation points at
   them any more. */
/* `#/job/j-billing` IS THE ONE THAT WAS MISSING, and it mattered: the job
   screen is the newest in the panel and the only one carrying the status
   ledger, so the gold bracket the rebuild took off five screens was sitting
   there un-looked-at from the day the screen was born. A rule enforced
   everywhere except where nobody thought to look is worse than no rule. */
const HASHES = [
  '#/home', '#/jobs', '#/earnings', '#/chats', '#/chat/job-remote',
  '#/job/j-billing', '#/job/j-remote',
  '#/profile', '#/account', '#/settings', '#/id', '#/payout', '#/notifications',
];

/* The job screen holds a deliberate one-second loader (JOB_LOAD_FLOOR_MS), so
   550ms measures the spinner and not the screen — which would have let the
   bracket through a second time, on a technicality. */
const settle = (hash) => (hash.indexOf('#/job/') === 0 ? 1750 : 550);

(async () => {
  const browser = await chromium.launch({ executablePath: EXEC });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  });
  await ctx.addInitScript(() => {
    try { localStorage.setItem('ebutech_worker_token', 'stub-token'); } catch (e) { /* private mode */ }
  });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e.message || e)));

  /* ── 1. The bar ─────────────────────────────────────────────────────── */
  console.log('\n1. Four places a worker works');
  await page.goto(BASE + '#/home', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(700);
  {
    const tabs = await page.$$eval('.tabs .tab', (els) => els.map((e) => e.dataset.view));
    const want = ['home', 'jobs', 'earnings', 'chats'];
    check(tabs.join(',') === want.join(','),
      `the bar is ${tabs.join(' · ')}`,
      `the bar is ${tabs.join(' · ') || 'empty'}, expected ${want.join(' · ')}`);
    check(!tabs.includes('account') && !tabs.includes('profile'),
      'Account is not a tab',
      'Account is back in the bar. It lives behind the portrait so EBUCHAT can '
      + 'have the slot.');

    /* THE BADGE MOVED WITH IT. Unread used to light Jobs, which announced
       somebody waiting on a reply by pointing at a different destination to
       the one that answers them. */
    const badgeOn = await page.$eval('.tabs', (nav) => {
      const b = nav.querySelector('.tab-badge');
      return b ? b.closest('.tab').dataset.view : null;
    });
    check(badgeOn === 'chats',
      'the unread badge is on EBUCHAT',
      `the unread badge is on "${badgeOn}". It belongs on the tab that answers `
      + 'the message.');
  }

  /* ── 2. No gold bracket, measured ───────────────────────────────────── */
  console.log('\n2. The accent is ink, not furniture');
  {
    const offenders = [];
    for (const hash of HASHES) {
      await page.goto(BASE + hash, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(settle(hash));
      const found = await page.evaluate(() => {
        /* The gold, as the browser paints it. Read off the token rather than
           hardcoded, so moving the palette does not silently disable this. */
        const gold = getComputedStyle(document.documentElement)
          .getPropertyValue('--gold').trim();
        const norm = (c) => c.replace(/\s+/g, '');
        // The token is a hex; computed borders come back as rgb(). Resolve it
        // through a throwaway element rather than converting by hand.
        const probe = document.createElement('span');
        probe.style.color = gold;
        document.body.appendChild(probe);
        const goldRgb = norm(getComputedStyle(probe).color);
        probe.remove();

        const out = [];
        document.querySelectorAll('*').forEach((el) => {
          if (!el.offsetParent && el !== document.body) return;
          const cs = getComputedStyle(el);
          const top = parseFloat(cs.borderTopWidth) || 0;
          const bottom = parseFloat(cs.borderBottomWidth) || 0;
          if (top < 2 || bottom < 2) return;
          if (norm(cs.borderTopColor) !== goldRgb) return;
          if (norm(cs.borderBottomColor) !== goldRgb) return;
          /* A BRACKET IS TOP AND BOTTOM ONLY. A gold border on all four sides
             is a RING, which is a different thing and a legitimate one: it is
             what makes the 32px portrait read as a control rather than as an
             image that happens to be there. The first version of this rule
             asked only about top and bottom, so it flagged the portrait on
             every screen. What the worker panel refuses is a rule ABOVE and
             BELOW a block with open sides, because that is the construction
             that had spread to six places and stopped meaning anything. */
          const left = parseFloat(cs.borderLeftWidth) || 0;
          const right = parseFloat(cs.borderRightWidth) || 0;
          if (left >= 2 && right >= 2
              && norm(cs.borderLeftColor) === goldRgb
              && norm(cs.borderRightColor) === goldRgb) return;
          const name = el.tagName.toLowerCase()
            + (el.id ? `#${el.id}` : '')
            + (el.className && typeof el.className === 'string'
              ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : '');
          out.push(`${name} — ${cs.borderTopWidth} ${cs.borderTopColor}`);
        });
        return [...new Set(out)];
      });
      found.forEach((f) => offenders.push(`${hash}  ${f}`));
    }
    if (offenders.length) {
      bad(`${offenders.length} block(s) still bracketed in gold`);
      offenders.forEach((o) => console.log(`        ${o}`));
    } else {
      ok(`no gold bracket across ${HASHES.length} worker screens`);
    }
  }

  /* ── 3. The drawer ──────────────────────────────────────────────────── */
  console.log('\n3. The account opens from the portrait, over the bar');
  await page.goto(BASE + '#/home', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(700);
  {
    const btn = await page.$('#drawerBtn');
    check(!!btn, 'the portrait is in the top bar',
      'there is no #drawerBtn. The portrait is the only way into the account '
      + 'now that Account is not a tab.');

    if (btn) {
      await btn.click();
      await page.waitForTimeout(420);

      const state = await page.evaluate(() => {
        const host = document.getElementById('wdrawer');
        const panel = document.getElementById('wdrawerPanel');
        const r = panel && panel.getBoundingClientRect();
        return {
          open: !!host && !host.hidden && host.classList.contains('is-open'),
          x: r ? Math.round(r.x) : null,
          w: r ? Math.round(r.width) : null,
          rows: panel ? panel.querySelectorAll('.wc-row, .wd-idbtn').length : 0,
        };
      });
      check(state.open, 'it opens', 'clicking the portrait did not open the drawer');
      check(state.x === 0, 'anchored to the left edge',
        `the panel starts at x=${state.x}, not 0`);
      /* EXACTLY THREE: the profile button, My EBUTECH ID, and Settings.
         This asked for five or more, back when the panel was the whole account
         menu. It is now deliberately two rows plus the portrait — payout,
         notifications, EBUCHAT, support, the agreement and sign out all live
         somewhere else, and repeating them here was a second place to keep the
         same answers up to date.
         An exact count rather than a floor, because the failure this guards
         against has flipped: it used to be "the render died and produced
         nothing", and it is now "somebody added a duplicate back". Both show
         up here. */
      check(state.rows === 3,
        `and carries exactly ${state.rows}: the portrait, the ID and Settings`,
        `the panel has ${state.rows} rows, expected 3. Either the render failed, `
        + 'or something that already exists in the bar or in Settings has been '
        + 'added back to the drawer.');

      /* THE HIT TEST. Whether it covers the bar is not a class name: ask the
         document what is actually painted over the middle of the tab bar. */
      const over = await page.evaluate(() => {
        const tabs = document.querySelector('.tabs');
        if (!tabs) return 'no tab bar';
        const r = tabs.getBoundingClientRect();
        const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        if (!el) return 'nothing';
        return el.closest('#wdrawer') ? 'drawer' : (el.className || el.tagName);
      });
      check(over === 'drawer',
        'and covers the tab bar',
        `the tab bar is not covered: "${over}" is painted over it. A drawer that `
        + 'leaves the navigation showing reads as one that failed to open.');

      /* A PANEL YOU CAN ONLY CLOSE ONE WAY IS A TRAP. Escape, and the sliver
         of dimmed app beside it. */
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
      const closedByEsc = await page.evaluate(
        () => document.getElementById('wdrawer').hidden,
      );
      check(closedByEsc, 'Escape closes it', 'Escape did not close the drawer');

      await page.click('#drawerBtn');
      await page.waitForTimeout(420);
      // The scrim's centre is UNDER the panel on a phone, so click where a
      // thumb would: the strip of dimmed app to its right.
      const w = await page.evaluate(() => window.innerWidth);
      await page.mouse.click(w - 12, 400);
      await page.waitForTimeout(400);
      const closedByScrim = await page.evaluate(
        () => document.getElementById('wdrawer').hidden,
      );
      check(closedByScrim, 'and so does tapping the app behind it',
        'tapping outside the drawer did not close it');
    }
  }

  /* ── 4. Nothing the drawer points at is a dead end ──────────────────── */
  console.log('\n4. Every screen still renders, and none of them is Home');
  {
    /* LENGTH ALONE IS NOT ENOUGH, and that is not a hypothetical: the router
       resolves an unknown view as `VIEWS[state.view] || viewHome`, so a screen
       that loses its entry in the map does not go blank, it silently renders
       HOME. Unrouting Settings was injected as a fault and this check passed,
       because Home is a perfectly substantial screen.

       So Home's own text is taken once and every other screen is required to
       differ from it. A screen that fell through is then caught by the thing
       that is actually wrong with it: it is showing the wrong screen. */
    const textOf = async (hash) => {
      await page.goto(BASE + hash, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(settle(hash));
      return page.evaluate(() => {
        const v = document.querySelector('#view');
        return ((v && v.innerText) || '').replace(/\s+/g, ' ').trim();
      });
    };

    const homeText = await textOf('#/home');
    const thin = [];
    const fellThrough = [];
    for (const hash of HASHES) {
      if (hash === '#/home') continue;
      const text = await textOf(hash);
      if (text.length < 60) { thin.push(`${hash} rendered ${text.length} characters`); continue; }
      if (text === homeText) fellThrough.push(hash);
    }
    if (thin.length) {
      bad(`${thin.length} screen(s) rendered almost nothing`);
      thin.forEach((t) => console.log(`        ${t}`));
    } else {
      ok(`${HASHES.length} screens, all of them with content`);
    }
    if (fellThrough.length) {
      bad(`${fellThrough.length} screen(s) fell through to Home: ${fellThrough.join(', ')}. `
        + 'An unrouted view is not blank, it is Home, which is why a length check '
        + 'does not see it.');
    } else {
      ok('and none of them is Home wearing another name');
    }

    /* THE OLD PATH STILL RESOLVES. `#/account` was renamed to `#/profile`, and
       the URL rule says a renamed path must never dead-end. */
    await page.goto(BASE + '#/account', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(550);
    const acct = await page.evaluate(() => {
      const v = document.querySelector('#view');
      return ((v && v.innerText) || '').trim().slice(0, 60);
    });
    await page.goto(BASE + '#/profile', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(550);
    const prof = await page.evaluate(() => {
      const v = document.querySelector('#view');
      return ((v && v.innerText) || '').trim().slice(0, 60);
    });
    check(acct === prof && acct.length > 0,
      '#/account still resolves, to the same screen as #/profile',
      'the old #/account path no longer shows the profile. Links to it are loose '
      + 'in the world and a renamed path must never dead-end.');
  }

  /* ── 5. A notification lands on the thing it is about ────────────────────
   *
   * CLICKED, not read out of a table. The table was right in one sense before
   * this and the portal still sent everything to the job list, because
   * `openNotification` was two branches with one destination:
   *
   *     if (jobId && jobs.some(…)) { go('jobs'); return; }
   *     go('jobs');
   *
   * Nothing about that throws, and the comment above it said it landed where
   * the push would have. The only way to know is to press the row and read the
   * URL. Fixtures: scripts/worker-stub.js NOTIFS. */
  console.log('\n5. A notification lands on the thing it is about');
  {
    const JOB_ID = 'a1b2c3d4e5f60718293a4b5c';
    const WANT = [
      // type,          where it must land,          why
      ['job_message', `#/chat/${JOB_ID}`,
        'a client wrote: the CONVERSATION, not the job and not the job list'],
      /* THE JOB ID TRAVELS WITH IT. The portal has no job-detail route — a job
         is a card on the jobs screen — so "that job" means the jobs screen
         scrolled to that card, and the id in the path is what does the
         scrolling (enterView → focusJobCard). Landing on the list and leaving
         somebody to find the card is the complaint this whole section answers. */
      ['job_assigned', `#/jobs/${JOB_ID}`,
        'a job was assigned: the jobs screen, scrolled to that job'],
      ['payout_paid', '#/earnings',
        'money reached the worker: earnings, where the payout history is. It '
        + 'carries a payoutId and no job, so this used to land on the job list'],
      /* A ROW CARRYING A MALFORMED ID. The fixture's is "../../settings". A job
         id becomes navigation here, so it is validated as a real ObjectId
         first; failing that, the row falls back to the plain jobs screen
         rather than putting whatever arrived into the URL. */
      ['job_cancelled', '#/jobs',
        'the job id on this row is not one, so it must fall back rather than '
        + 'become part of the path'],
    ];

    for (const [type, want, why] of WANT) {
      await page.goto(`${BASE}#/notifications`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(700);
      const clicked = await page.evaluate((t) => {
        const btn = document.querySelector(`[data-notif-open][data-notif-type="${t}"]`);
        if (!btn) return false;
        btn.click();
        return true;
      }, type);
      if (!clicked) {
        check(false, '', `no notification row of type "${type}" on screen — either the `
          + 'fixture changed or the row stopped carrying its type, and without the '
          + 'type the table cannot route it');
        continue;
      }
      await page.waitForTimeout(700);
      const got = await page.evaluate(() => location.hash);
      check(got === want, `${type} → ${want}`,
        `${type} landed on "${got}", expected "${want}". ${why}.`);
    }
  }

  console.log('\n6. Nothing threw');
  check(pageErrors.length === 0, 'no page errors',
    `page errors: ${[...new Set(pageErrors)].join(' | ')}`);

  await browser.close();

  if (failures) {
    console.log(`\n${failures} problem(s).\n`);
    process.exit(1);
  }
  console.log('\nWorker portal OK — four tabs with EBUCHAT in them, the account '
    + 'behind\nthe portrait and over the bar, no gold bracket, and no dead paths.\n');
})();
