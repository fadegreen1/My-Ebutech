#!/usr/bin/env node
/**
 * check-no-lines.js — no long horizontal lines on the web app either.
 *
 * WHY THIS EXISTS
 * ---------------
 * The owner has asked for this more than once, in those words: long horizontal
 * lines look generic. The app took every one of them out (its
 * scripts/check-lines.js holds that), and the web account has to look and
 * behave like the app, so it goes here too, for both signed-in portals.
 *
 * WHAT A LINE IS, measured rather than grepped, because portal.css has a
 * shared layer under a Swiss layer and only the browser knows which rule won:
 *
 *   EDGE     a painted border-top or border-bottom on an element that is not a
 *            box (a box draws its left and right sides too), at least 40% of
 *            the viewport wide.
 *   STRIPE   anything 3px tall or less with a painted background, at least 40%
 *            of the viewport wide. A line drawn with a div instead of a border.
 *   HR       an <hr> on screen.
 *
 * ::before and ::after are measured too: a rule drawn by a pseudo-element is
 * still a rule, and it is the way a line most easily sneaks back.
 *
 * A SHORT MARK IS NOT A LINE. The selected tab's marker, a tick, an underline
 * under one word: under 40% of the screen, they mark something rather than
 * divide the page. Anything long that must stay goes in ALLOWED with its
 * reason, and the reason is checked by a person, not by this file.
 *
 * Phone width and desktop width both: a rule that only spans the content
 * column on a desktop is still a long line on a desktop.
 *
 * Run: sh scripts/stubs.sh && node scripts/check-no-lines.js
 *      ACCOUNT_BASE / WORKER_BASE point it at a stub on another port.
 */
'use strict';

const path = require('path');
const { chromium } = require('playwright-core');

const BASE = process.env.ACCOUNT_BASE || 'http://localhost:4601/account';
const ORIGIN = BASE.replace(/\/account$/, '');
const WORKER = process.env.WORKER_BASE || 'http://localhost:4602/worker/dashboard';
const WORKER_ORIGIN = WORKER.replace(/\/worker\/dashboard$/, '');
const EXEC = process.env.CHROMIUM || '/opt/pw-browsers/chromium';

const HASHES = [
  '#/home', '#/bookings', '#/account', '#/book', '#/profile', '#/addresses',
  '#/notifications', '#/security', '#/chats', '#/chat/EBU-WEB001', '#/alerts',
  '#/categories', '#/category/cat-web', '#/category/cat-elec', '#/search', '#/pro/EBU-WEB001',
  '#/ebupay', '#/booking/EBU-WAIT01', '#/booking/EBU-ROAD01', '#/booking/EBU-DOOR01',
  '#/booking/EBU-BILL01', '#/booking/EBU-RATE01', '#/booking/EBU-PAST01', '#/booking/EBU-WEB001',
];
const PAGES = ['/login', '/create-account', '/forgot-password', '/verify-email'];
const WORKER_HASHES = [
  '#/home', '#/jobs', '#/earnings', '#/chats', '#/chat/job-remote',
  '#/profile', '#/settings', '#/id', '#/notifications', '#/payout',
];

/* THE EXCEPTIONS, each with why it is not a divider. */
const ALLOWED = [
  /* none yet: add `[selector, reason]` and defend the reason */
];

const WIDTHS = [
  { name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  { name: 'desktop', viewport: { width: 1280, height: 900 } },
].slice(0, process.env.PHONE_ONLY ? 1 : 2);   // PHONE_ONLY: verify-no-lines.js runs it four times

const problems = [];

async function audit(page, label) {
  const found = await page.evaluate((allowed) => {
    const out = [];
    const W = innerWidth;
    const LONG = 0.4 * W;
    const nameOf = (el) => el.tagName.toLowerCase()
      + (el.id ? `#${el.id}` : '')
      + (el.className && typeof el.className === 'string'
        ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : '');
    const excused = (el) => allowed.some(([sel]) => {
      try { return el.matches(sel) || !!el.closest(sel); } catch { return false; }
    });
    const alpha = (c) => {
      if (!c || c === 'transparent') return 0;
      const m = c.match(/rgba?\(([^)]+)\)/);
      if (!m) return 1;
      const p = m[1].split(/[,\s/]+/).filter(Boolean);
      return p.length >= 4 ? parseFloat(p[3]) : 1;
    };
    const painted = (cs, side) => parseFloat(cs[`border${side}Width`]) > 0
      && cs[`border${side}Style`] !== 'none' && cs[`border${side}Style`] !== 'hidden'
      && alpha(cs[`border${side}Color`]) > 0.02;
    const visible = (el) => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
      for (let a = el.parentElement; a; a = a.parentElement) {
        const s = getComputedStyle(a);
        if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) === 0) return false;
      }
      return el.getClientRects().length > 0;
    };

    const judge = (cs, w, h, who) => {
      if (w < LONG) return;
      const top = painted(cs, 'Top');
      const bottom = painted(cs, 'Bottom');
      const sides = painted(cs, 'Left') && painted(cs, 'Right');
      if ((top || bottom) && !sides) {
        out.push(`EDGE    ${who}: border-${top && bottom ? 'top and bottom' : top ? 'top' : 'bottom'}, ${Math.round(w)}px wide`);
      } else if (h > 0 && h <= 3 && alpha(cs.backgroundColor) > 0.02) {
        out.push(`STRIPE  ${who}: ${Math.round(w)}x${h}px filled`);
      }
    };

    document.querySelectorAll('body *').forEach((el) => {
      if (!visible(el) || excused(el)) return;
      const r = el.getBoundingClientRect();
      if (el.tagName === 'HR') { out.push(`HR      ${nameOf(el)}`); return; }
      judge(getComputedStyle(el), r.width, r.height, nameOf(el));
      for (const pseudo of ['::before', '::after']) {
        const ps = getComputedStyle(el, pseudo);
        if (!ps.content || ps.content === 'none' || ps.content === 'normal' || ps.display === 'none') continue;
        let w = parseFloat(ps.width);
        if (!(w > 0)) {
          // An absolutely placed rule with left and right set has no width of
          // its own: it spans its containing block.
          w = ps.position === 'absolute' && ps.left !== 'auto' && ps.right !== 'auto'
            ? r.width - (parseFloat(ps.left) || 0) - (parseFloat(ps.right) || 0) : 0;
        }
        judge(ps, w, parseFloat(ps.height) || 0, nameOf(el) + pseudo);
      }
    });
    return [...new Set(out)];
  }, ALLOWED);
  found.forEach((f) => problems.push(`${label}  ${f}`));
}

/* ── THE STYLESHEET ITSELF, as well as the screens ─────────────────────────
   The browser half measures what the fixtures put on screen, and the fixtures
   do not show everything: an error message after a refused action, a notice,
   a worker's payout review. Every one of those was found still drawing two
   rules once a light theme made them visible. So the design layer of
   portal.css is read as text too: a rule that paints a top or bottom border
   without painting both sides is a line, whether or not a fixture shows it. */
function staticLines() {
  const fs = require('fs');
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/portal.css'), 'utf8');
  const start = src.indexOf(':root[data-portal] {');
  const body = src.slice(start).replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(body))) {
    const sel = m[1].trim().replace(/\s+/g, ' ');
    if (sel.startsWith('@') || /scan-/.test(sel)) continue;
    const decls = m[2];
    const paints = (side) => {
      const r = new RegExp(`border-${side}\\s*:\\s*([^;]+)`, 'g');
      let x; let last = null;
      while ((x = r.exec(decls))) last = x[1].trim();
      return !!last && !/^(0|none|0px)\b/.test(last) && /\d/.test(last);
    };
    const top = paints('top'); const bottom = paints('bottom');
    const full = /(^|[;\s])border\s*:\s*(?!0|none)[^;]*\d/.test(decls);
    if ((top || bottom) && !full && !(paints('left') && paints('right'))) {
      const lead = m[1].length - m[1].trimStart().length;
      const line = src.slice(0, start + m.index + lead).split('\n').length;
      const which = top && bottom ? 'top and bottom' : top ? 'top' : 'bottom';
      out.push(`portal.css:${line}  ${sel.slice(0, 80)}  (border-${which})`);
    }
  }
  return out;
}

(async () => {
  staticLines().forEach((x) => problems.push(`STYLESHEET  ${x}`));
  const browser = await chromium.launch({ executablePath: EXEC });
  for (const size of WIDTHS) {
    const ctx = await browser.newContext(size);
    const page = await ctx.newPage();
    for (const hash of HASHES) {
      await page.goto(BASE + hash, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(800);
      await audit(page, `${size.name} ${hash}`);
    }
    for (const p of PAGES) {
      await page.goto(ORIGIN + p, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(500);
      await audit(page, `${size.name} ${p}`);
    }
    await ctx.close();

    const wctx = await browser.newContext(size);
    await wctx.addInitScript(() => {
      try { localStorage.setItem('ebutech_worker_token', 'stub-token'); } catch (e) { /* private mode */ }
    });
    const wpage = await wctx.newPage();
    for (const hash of WORKER_HASHES) {
      await wpage.goto(WORKER + hash, { waitUntil: 'domcontentloaded' });
      await wpage.waitForTimeout(800);
      const signedIn = await wpage.$$eval('.tabs .tab', (els) => els.length > 0);
      if (!signedIn) problems.push(`${size.name} worker ${hash}  NOT SIGNED IN: nothing below proves anything`);
      await audit(wpage, `${size.name} worker ${hash}`);
    }
    await wpage.goto(WORKER_ORIGIN + '/worker', { waitUntil: 'domcontentloaded' });
    await wpage.waitForTimeout(500);
    await audit(wpage, `${size.name} worker /worker`);
    await wctx.close();
  }
  await browser.close();

  const uniq = [...new Set(problems)];
  if (uniq.length) {
    console.log(`\n  ${uniq.length} long horizontal line(s) on the web app.\n`);
    console.log('   - ' + uniq.join('\n   - ') + '\n');
    console.log('  Separate with space and grouping instead: more padding, a surface level,');
    console.log('  a corner from --radius-*, or the soft gold ground behind the one thing that');
    console.log('  is live. A real exception goes in ALLOWED with its reason.\n');
    process.exit(1);
  }
  console.log(`\n  No long horizontal lines across ${HASHES.length} account screens, ${PAGES.length} auth pages`);
  console.log(`  and ${WORKER_HASHES.length + 1} worker screens, at phone and desktop width.\n`);
})().catch((e) => { console.error('check-no-lines crashed:', e.message); process.exit(1); });
