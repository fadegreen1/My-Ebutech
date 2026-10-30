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
 *   THE PORTAL HAS THE APP'S TWO THEMES, AND ONLY THOSE. It said "dark, full
 *   stop" while the design existed in one palette and a light ground broke
 *   half of it. The design has a light palette now (portal.css, measured by
 *   check-web-theme.js) and the worker APP has Light, Dark and Match my
 *   phone, so the worker portal follows the same three-way choice under the
 *   same key (`ebutech_theme_v1`). What this still guards is the old toggle:
 *   a stale build that wrote `ebutech_worker_theme` must not be able to put
 *   anybody anywhere. A phone set to dark gets the dark portal whatever that
 *   old key says; a phone set to light gets the light one; a choice made in
 *   Settings beats the phone.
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
      /* A PHONE SET TO DARK. "Match my phone" is the default, so the dark
         design is what this phone must get, and the stale key in the second
         pass must not be able to change that. */
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
        colorScheme: 'dark',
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
      if (s.theme === 'light') {
        note(`${where}: data-theme is "light" on a phone set to dark with no choice made — `
           + 'something other than ebutech_theme_v1 decided the theme');
      }
      // Near-black. A light ground would be well over 128.
      if (s.bg && lumOf(s.bg) > 60) {
        note(`${where}: body background is ${s.bg} on a phone set to dark — Match my phone `
           + 'is the default and it did not match');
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

  /* ── The other two answers ───────────────────────────────────────────
     A phone set to LIGHT with no choice made gets the light portal (that is
     what Match my phone means), and a worker who chose Dark in Settings keeps
     it on that same light phone. Both read the one key the app uses. */
  for (const [label, choice, wantDark] of [
    ['a phone set to light, no choice made', null, false],
    ['a phone set to light, Dark chosen in Settings', 'dark', true],
  ]) {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
      colorScheme: 'light',
    });
    // eslint-disable-next-line no-loop-func
    await ctx.addInitScript((t) => {
      try {
        localStorage.setItem('ebutech_worker_token', 'stub-token');
        if (t) localStorage.setItem('ebutech_theme_v1', t);
      } catch (e) { /* private mode */ }
    }, choice);
    const pg = await ctx.newPage();
    await pg.goto(BASE + '#/home', { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1500);
    const bg = await pg.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const isDark = lumOf(bg) <= 60;
    if (isDark !== wantDark) {
      note(`worker #/home, ${label}: the ground is ${bg}, expected ${wantDark ? 'dark' : 'light'}`);
    }
    await ctx.close();
  }

  /* ── The sign-in page's three modes ─────────────────────────────────────
     One visible form at a time, before and after switching. */
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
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
      portal: document.documentElement.getAttribute('data-portal'),
      bg: getComputedStyle(document.body).backgroundColor,
    }));
    if (!dark.portal || lumOf(dark.bg) > 60) {
      note(`worker /worker: portal "${dark.portal}", ground ${dark.bg} on a phone set to dark — the sign-in `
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
  console.log('\nNO ISSUES — the worker portal is on the Swiss layer, follows the phone '
    + 'and\nthe one theme key the app uses (never the old toggle\'s), has a switch you '
    + 'can\nread, and its sign-in page shows one form at a time.\n');
})().catch((e) => { console.error(e); process.exit(1); });

/** Perceived brightness of an rgb()/rgba() string, or 0 if unparseable. */
function lumOf(c) {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c || '');
  return m ? (+m[1] * 0.299 + +m[2] * 0.587 + +m[3] * 0.114) : 0;
}
