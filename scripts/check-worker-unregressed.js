#!/usr/bin/env node
/**
 * check-worker-unregressed.js — the account's design must not reach the worker.
 *
 * WHY THIS EXISTS
 * ---------------
 * The worker portal and the customer account share ONE stylesheet. The account
 * is now a heavily designed dark-only surface whose rules live in the "account
 * gloss" layer, scoped to `[data-portal="account"]`. That scoping is the only
 * thing keeping a redesign of one signed-in area out of the other, and it is
 * one typo wide: a rule written without the scope lands on a worker standing
 * in someone's compound at night.
 *
 * The reverse matters too. Fixes made in the SHARED layer are supposed to
 * reach the worker — `.duty-knob` was `--bg-elevated`, which is #151517 in
 * dark, so the availability switch had a near-black knob on a near-black track
 * and no visible off state at all. That is asserted here rather than assumed.
 *
 * A SEEDED TOKEN IS NOT OPTIONAL. Without one every screen is the same
 * "Cannot GET /worker" error page, and a run that compares two identical error
 * pages will happily report that nothing changed.
 *
 * Run: node scripts/check-worker-unregressed.js   (needs the worker stub on 4602)
 */
const { chromium } = require('playwright-core');

const BASE = process.env.WORKER_BASE || 'http://localhost:4602/worker/dashboard';
const EXEC = process.env.CHROMIUM || '/opt/pw-browsers/chromium';
const SCREENS = ['#/home', '#/jobs', '#/earnings', '#/account'];

(async () => {
  const errs = [];
  const note = (m) => errs.push(m);
  const browser = await chromium.launch({ executablePath: EXEC });

  for (const theme of ['dark', 'light']) {
    for (const hash of SCREENS) {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
      });
      await ctx.addInitScript((t) => {
        try {
          localStorage.setItem('ebutech_worker_token', 'stub-token');
          localStorage.setItem('ebutech_worker_theme', t);
        } catch (e) { /* private mode */ }
      }, theme);
      const pg = await ctx.newPage();
      const pageErrs = [];
      pg.on('pageerror', (e) => pageErrs.push(e.message));
      // eslint-disable-next-line no-await-in-loop
      await pg.goto(BASE + hash, { waitUntil: 'domcontentloaded' });
      // eslint-disable-next-line no-await-in-loop
      await pg.waitForTimeout(1800);

      // eslint-disable-next-line no-await-in-loop
      const s = await pg.evaluate(() => {
        const root = document.documentElement;
        const wrap = document.querySelector('.wrap') || document.body;
        const knob = document.querySelector('.duty-knob');
        const lum = (c) => {
          const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c || '');
          return m ? (+m[1] * 0.299 + +m[2] * 0.587 + +m[3] * 0.114) : null;
        };
        return {
          theme: root.getAttribute('data-theme'),
          portal: root.getAttribute('data-portal'),
          chars: wrap.textContent.trim().length,
          /* A SENTINEL, NOT A WORD SEARCH. The first version looked for
             "sign in" / "worker number" in the copy, and the worker's own
             Account screen has a "Sign-in and security" row and shows their
             Worker Number — so it reported the signed-in page as signed out.
             The portal chrome is the real tell: the tab bar is only rendered
             once a session exists, and the sign-in page has none. */
          signedOut: document.querySelectorAll('.tabs .tab').length === 0,
          knobLum: knob ? lum(getComputedStyle(knob).backgroundColor) : null,
        };
      });

      const where = `worker ${hash} (${theme})`;
      if (s.signedOut || s.chars < 80) {
        note(`${where}: rendered ${s.chars} chars and looks signed out — the seeded token `
           + 'did not take, so nothing below this line proves anything');
      }
      if (s.portal === 'account') {
        note(`${where}: data-portal is "account" — the entire account gloss layer is `
           + 'applying to the worker portal');
      }
      if (s.theme !== theme) {
        note(`${where}: data-theme is "${s.theme}" — the worker's theme choice was not `
           + 'honoured, which is what happens if the account\'s forced dark leaks out');
      }
      // The switch has to have a visible off state on a dark ground.
      if (s.knobLum !== null && s.knobLum < 120) {
        note(`${where}: the duty switch knob has luminance ${Math.round(s.knobLum)} — too `
           + 'dark to see against the track, so the switch has no readable off state');
      }
      if (pageErrs.length) {
        note(`${where}: ${[...new Set(pageErrs)].join(' | ').slice(0, 160)}`);
      }
      // eslint-disable-next-line no-await-in-loop
      await ctx.close();
    }
  }

  await browser.close();
  if (errs.length) {
    console.log('\nISSUES:');
    errs.forEach((e) => console.log(' - ' + e));
    console.log('');
    process.exit(1);
  }
  console.log('\nNO ISSUES — the worker portal keeps both themes, its own design, '
    + 'and a switch you can see\n');
})().catch((e) => { console.error(e); process.exit(1); });
