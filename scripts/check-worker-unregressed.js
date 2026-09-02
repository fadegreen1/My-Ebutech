#!/usr/bin/env node
/**
 * check-worker-unregressed.js — the worker portal is on the design, and works.
 *
 * WHY THIS EXISTS, AND WHY IT NOW SAYS THE OPPOSITE OF WHAT IT USED TO
 * --------------------------------------------------------------------
 * It was written to keep the account's design OUT of the worker portal. The
 * account had been redesigned onto the Swiss system, scoped to
 * `[data-portal="account"]`, and that scoping was the only thing stopping a
 * redesign of one signed-in area landing on the other — one typo wide.
 *
 * That separation is gone on purpose. The worker portal is on the same design
 * now: `[data-portal]` is an opt-in rather than a name, both portals set it,
 * and widening the scope rather than copying the layer is what stops the two
 * drifting apart again. So the assertions invert. What used to be a failure —
 * "the account layer is applying to the worker" — is now the requirement.
 *
 * What stays, because it was never about which design was applied:
 *
 *   A SEEDED TOKEN IS NOT OPTIONAL. Without one every screen is the same
 *   sign-in page, and a run that compares six identical sign-in pages will
 *   happily report that nothing is wrong.
 *
 *   THE DUTY SWITCH MUST HAVE A VISIBLE OFF STATE. The knob was
 *   `--bg-elevated`, near-black on a near-black track, so the switch had no
 *   readable off position at all. That is asserted rather than assumed.
 *
 * And what is new, because the redesign introduced the risk:
 *
 *   THE PORTAL IS DARK, FULL STOP. The theme toggle is gone. A stale build
 *   that still writes `ebutech_worker_theme` must not be able to put a worker
 *   back on a light ground where half this design does not survive.
 *
 *   ONE FORM AT A TIME ON THE SIGN-IN PAGE. It has three modes and switches
 *   between them with the `hidden` attribute — which loses to any class rule
 *   that sets `display`, and did: `.auth-form { display: flex }` painted sign
 *   in, request-a-link and set-a-PIN down one page at once.
 *
 * Run: sh scripts/stubs.sh && node scripts/check-worker-unregressed.js
 */
const { chromium } = require('playwright-core');

const BASE = process.env.WORKER_BASE || 'http://localhost:4602/worker/dashboard';
const ORIGIN = BASE.replace(/\/worker\/dashboard$/, '');
const EXEC = process.env.CHROMIUM || '/opt/pw-browsers/chromium';
const SCREENS = ['#/home', '#/jobs', '#/earnings', '#/account', '#/id'];

(async () => {
  const errs = [];
  const note = (m) => errs.push(m);
  const browser = await chromium.launch({ executablePath: EXEC });

  /* Two passes. The second seeds a stale `ebutech_worker_theme` — the key the
     deleted toggle used to write — because the realistic way a worker ends up
     on a light ground is a value left in their browser from a build ago. */
  for (const stale of [null, 'light']) {
    for (const hash of SCREENS) {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
      });
      // eslint-disable-next-line no-loop-func
      await ctx.addInitScript((t) => {
        try {
          localStorage.setItem('ebutech_worker_token', 'stub-token');
          if (t) localStorage.setItem('ebutech_worker_theme', t);
        } catch (e) { /* private mode */ }
      }, stale);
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
        const track = document.querySelector('.duty-switch');
        const lum = (c) => {
          const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c || '');
          return m ? (+m[1] * 0.299 + +m[2] * 0.587 + +m[3] * 0.114) : null;
        };
        return {
          theme: root.getAttribute('data-theme'),
          portal: root.getAttribute('data-portal'),
          bg: getComputedStyle(document.body).backgroundColor,
          chars: wrap.textContent.trim().length,
          /* A SENTINEL, NOT A WORD SEARCH. Looking for "sign in" in the copy
             reported the signed-in Account screen as signed out, because it
             has a "Sign out" row. The tab bar is the real tell: it is only
             rendered once a session exists. */
          signedOut: document.querySelectorAll('.tabs .tab').length === 0,
          knobLum: knob ? lum(getComputedStyle(knob).backgroundColor) : null,
          trackLum: track ? lum(getComputedStyle(track).backgroundColor) : null,
          themeBtn: !!document.getElementById('themeBtn'),
        };
      });

      const where = `worker ${hash}${stale ? ' (stale light preference)' : ''}`;
      if (s.signedOut || s.chars < 80) {
        note(`${where}: rendered ${s.chars} chars and looks signed out — the seeded token `
           + 'did not take, so nothing below this line proves anything');
      }
      if (!s.portal) {
        note(`${where}: data-portal is not set — the portal is NOT on the Swiss layer, `
           + 'which is the whole design');
      }
      if (s.theme !== 'dark') {
        note(`${where}: data-theme is "${s.theme}" — the portal is dark, full stop`);
      }
      // Near-black. A light ground would be well over 128.
      if (s.bg && lumOf(s.bg) > 60) {
        note(`${where}: body background is ${s.bg} — that is a light ground, and half `
           + 'this design does not survive one');
      }
      if (s.themeBtn) {
        note(`${where}: a #themeBtn is in the DOM — the theme toggle was removed`);
      }
      // The switch needs a readable off state against its own track.
      if (s.knobLum !== null && s.trackLum !== null && Math.abs(s.knobLum - s.trackLum) < 25) {
        note(`${where}: the duty knob (luminance ${Math.round(s.knobLum)}) and its track `
           + `(${Math.round(s.trackLum)}) are the same shade — the switch has no readable state`);
      }
      if (pageErrs.length) {
        note(`${where}: ${[...new Set(pageErrs)].join(' | ').slice(0, 160)}`);
      }
      // eslint-disable-next-line no-await-in-loop
      await ctx.close();
    }
  }

  /* ── The sign-in page's three modes ─────────────────────────────────────
     One visible form at a time, before and after switching. */
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const pg = await ctx.newPage();
    const pageErrs = [];
    pg.on('pageerror', (e) => pageErrs.push(e.message));
    await pg.goto(`${ORIGIN}/worker`, { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(400);

    const visible = () => pg.evaluate(() =>
      ['loginForm', 'requestForm', 'setupForm']
        .filter((id) => {
          const el = document.getElementById(id);
          return el && el.offsetParent !== null;
        }));

    const first = await visible();
    if (first.length !== 1 || first[0] !== 'loginForm') {
      note(`worker /worker: ${first.length} forms visible on load (${first.join(', ') || 'none'}) `
         + '— it should be loginForm and nothing else');
    }

    await pg.click('#needPinLink');
    await pg.waitForTimeout(200);
    const second = await visible();
    if (second.length !== 1 || second[0] !== 'requestForm') {
      note(`worker /worker: after "forgot your PIN", ${second.length} forms visible `
         + `(${second.join(', ') || 'none'}) — it should be requestForm and nothing else`);
    }

    await pg.click('#backToLogin');
    await pg.waitForTimeout(200);
    const third = await visible();
    if (third.length !== 1 || third[0] !== 'loginForm') {
      note(`worker /worker: after "back to sign in", ${third.length} forms visible `
         + `(${third.join(', ') || 'none'}) — it should be loginForm and nothing else`);
    }

    const dark = await pg.evaluate(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      portal: document.documentElement.getAttribute('data-portal'),
    }));
    if (dark.theme !== 'dark' || !dark.portal) {
      note(`worker /worker: theme "${dark.theme}", portal "${dark.portal}" — the sign-in `
         + 'page is the same design as everything behind it');
    }
    if (pageErrs.length) note(`worker /worker: ${[...new Set(pageErrs)].join(' | ').slice(0, 160)}`);
    await ctx.close();
  }

  await browser.close();
  if (errs.length) {
    console.log('\nISSUES:');
    errs.forEach((e) => console.log(' - ' + e));
    console.log('');
    process.exit(1);
  }
  console.log('\nNO ISSUES — the worker portal is on the Swiss layer, dark whatever is '
    + 'left\nin storage, has no theme toggle, has a switch you can read, and its '
    + 'sign-in\npage shows one form at a time.\n');
})().catch((e) => { console.error(e); process.exit(1); });

/** Perceived brightness of an rgb()/rgba() string, or 0 if unparseable. */
function lumOf(c) {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c || '');
  return m ? (+m[1] * 0.299 + +m[2] * 0.587 + +m[3] * 0.114) : 0;
}
