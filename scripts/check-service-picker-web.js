/**
 * check-service-picker-web.js — choosing services on the website is the
 * app's screen, and nothing overlaps.
 *
 * THE COMPLAINT. The owner's screenshot of #/category on a phone: square
 * boxes with ticks, a "4 of 5" counter, and a see-through bar at the foot
 * whose "4 OF 5 CHOSEN" and list of names printed over the rows scrolling
 * under it. The app (app/(client)/category/[id].tsx, components/Choose.tsx)
 * has round gold marks, no counter, one grouped card, a glass bar with Clear
 * and a Continue carrying the count, and a notice when the cap is reached.
 *
 * WHAT THIS PROVES, in a real browser against the account stub, at 390 and
 * 320 wide and on a laptop:
 *   1. Every row carries the round mark, none the old box, and no counter.
 *   2. Picking five: five marks filled, Continue's badge says 5, the notice
 *      says "Maximum of 5 services", the rows left step back.
 *   3. A sixth tap is refused: still five, and the refused row shakes.
 *   4. Nothing overlaps: scrolled to the end, the last row sits above the
 *      bar, and the bar and the notice are opaque enough to read on.
 *   5. Clear empties it and the bar goes. Under a cap of one, a second tap
 *      swaps the choice rather than refusing it.
 *
 * Needs the stubs: sh scripts/stubs.sh
 * Run: node scripts/check-service-picker-web.js
 */
const { chromium } = require('playwright-core');
const http = require('http');

const EXEC = process.env.CHROMIUM || '/opt/pw-browsers/chromium';
const ORIGIN = process.env.ACCOUNT_BASE || 'http://localhost:4601';
let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };
const knob = (path) => new Promise((res) => {
  const u = new URL(ORIGIN + path);
  const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST' }, (x) => { x.resume(); x.on('end', res); });
  r.on('error', res); r.end();
});
// The alpha of a computed background colour, 1 when it is opaque.
const alphaOf = (c) => { const m = String(c).match(/rgba?\(([^)]+)\)/); if (!m) return 1; const p = m[1].split(/[ ,/]+/).filter(Boolean); return p.length > 3 ? Number(p[3]) : 1; };

(async () => {
  await knob('/__catalog/full');
  const browser = await chromium.launch({ executablePath: EXEC });
  try {
    for (const w of [390, 320, 1280]) {
      console.log(`\n── ${w}px ──`);
      const page = await (await browser.newContext({ viewport: { width: w, height: 760 }, isMobile: w < 900, hasTouch: w < 900 })).newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`${ORIGIN}/account#/category/cat-elec`);
      await page.waitForTimeout(1400);

      const shape = await page.evaluate(() => ({
        rows: document.querySelectorAll('.svc-card [data-pick]').length,
        marks: document.querySelectorAll('.svc-card [data-pick] .smark').length,
        boxes: document.querySelectorAll('.pick-box').length,
        counter: /\b\d of \d\b/.test((document.getElementById('view') || {}).innerText || ''),
      }));
      if (shape.rows >= 6 && shape.marks === shape.rows && !shape.boxes && !shape.counter) ok(`${shape.rows} rows in one card, each with the round mark, no box and no counter`);
      else bad(`rows ${shape.rows}, marks ${shape.marks}, boxes ${shape.boxes}, counter shown: ${shape.counter}`);

      const rows = page.locator('.svc-card [data-pick]');
      for (let i = 0; i < 5; i += 1) { await rows.nth(i).click(); await page.waitForTimeout(120); }
      const five = await page.evaluate(() => ({
        on: document.querySelectorAll('.svc-card [aria-checked="true"] .smark.is-on').length,
        badge: (document.querySelector('.bsk-badge') || {}).textContent,
        notice: (document.querySelector('.bsk-notice.is-show') || {}).textContent || '',
        dim: document.querySelectorAll('.svc-row.is-dim').length,
      }));
      if (five.on === 5 && five.badge === '5') ok('five chosen, and Continue carries the 5');
      else bad(`chosen ${five.on}, badge "${five.badge}"`);
      if (/Maximum of 5 services/.test(five.notice)) ok('reaching the cap says "Maximum of 5 services"');
      else bad(`no notice at the cap (saw "${five.notice}")`);
      if (five.dim === shape.rows - 5) ok(`the ${five.dim} rows left step back`);
      else bad(`${five.dim} rows dimmed, expected ${shape.rows - 5}`);

      await rows.nth(5).click();
      await page.waitForTimeout(80);
      const sixth = await page.evaluate(() => ({
        on: document.querySelectorAll('.svc-card [aria-checked="true"]').length,
        shake: !!document.querySelector('.svc-row.is-shake'),
      }));
      if (sixth.on === 5 && sixth.shake) ok('a sixth is refused, and the row shakes');
      else bad(`after a sixth tap: ${sixth.on} chosen, shake ${sixth.shake}`);

      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(300);
      const fit = await page.evaluate(() => {
        const all = document.querySelectorAll('.svc-card [data-pick]');
        const last = all[all.length - 1].getBoundingClientRect();
        const bar = document.querySelector('.bsk-row').getBoundingClientRect();
        const band = getComputedStyle(document.querySelector('.bsk')).backgroundColor;
        const note = document.querySelector('.bsk-notice');
        return { gap: Math.round(bar.top - last.bottom), band, note: note ? getComputedStyle(note).backgroundColor : null };
      });
      if (fit.gap >= 12) ok(`scrolled to the end, the last row ends ${fit.gap}px above the bar`);
      else bad(`the last row runs ${-fit.gap}px under the bar`);
      if (alphaOf(fit.band) >= 0.85 && (!fit.note || alphaOf(fit.note) >= 0.85)) ok('the bar and the notice are solid enough to read on');
      else bad(`see-through: bar ${fit.band}, notice ${fit.note}`);

      await page.click('[data-basket-clear]');
      await page.waitForTimeout(300);
      const cleared = await page.evaluate(() => ({ on: document.querySelectorAll('[aria-checked="true"]').length, bar: !!document.querySelector('.bsk-row') }));
      if (!cleared.on && !cleared.bar) ok('Clear empties it, and the bar goes');
      else bad(`after Clear: ${cleared.on} chosen, bar ${cleared.bar}`);

      await page.goto(`${ORIGIN}/account#/category/cat-web`);
      await page.waitForTimeout(1000);
      const web = page.locator('.svc-card [data-pick]');
      await web.nth(0).click(); await page.waitForTimeout(100);
      await web.nth(1).click(); await page.waitForTimeout(100);
      const swap = await page.evaluate(() => [...document.querySelectorAll('[data-pick][aria-checked="true"]')].map((e) => e.dataset.pickName));
      const second = await web.nth(1).getAttribute('data-pick-name');
      if (swap.length === 1 && swap[0] === second) ok('under a cap of one, a second tap swaps the choice');
      else bad(`under a cap of one: ${JSON.stringify(swap)}`);

      if (errors.length) bad(`page errors: ${errors.join(' | ')}`);
    }
  } finally {
    await browser.close();
    await knob('/__catalog/short');
  }
  console.log(problems ? `\n${problems} problem(s).` : '\nAll good.');
  process.exit(problems ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
