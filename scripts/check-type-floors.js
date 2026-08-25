// The portal's type scale came down. These are the floors it must never cross.
//
// Written because "make it smaller" has now been asked twice, and the risk on
// the far side of that is real: shrink far enough and you break things that do
// not announce themselves in a screenshot.
//
//   16px on any form input — iOS ZOOMS THE PAGE the instant a smaller one takes
//     focus. The layout lurches sideways mid-typing and the user has to pinch
//     back out. It is invisible on desktop and infuriating on a phone.
//
//   40px on anything you touch — a separate axis from type. Text can shrink;
//     thumbs cannot. Below this, taps start missing, which reads to the user as
//     the site being broken rather than dense.
//
//   9.5px on any text at all — the floor for a cheap Android LCD in Nigerian
//     daylight, which is the actual device this product runs on.
//
// It also reports the scale as measured, so the next person asking "is it
// smaller?" gets numbers instead of an opinion.
//
// Run: node scripts/check-type-floors.js     (needs the stubs on 4601 / 4602)

const { chromium } = require('playwright-core');

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const SMALL = { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true };

const SCREENS = [
  ['account', 'http://localhost:4601/account#/home'],
  ['account', 'http://localhost:4601/account#/bookings'],
  ['account', 'http://localhost:4601/account#/booking/EBU-ROAD01'],
  ['account', 'http://localhost:4601/account#/account'],
  ['account', 'http://localhost:4601/account#/profile'],
  ['account', 'http://localhost:4601/account#/book'],
  ['account', 'http://localhost:4601/account#/chats'],
  ['worker', 'http://localhost:4602/worker/dashboard#/home'],
  ['worker', 'http://localhost:4602/worker/dashboard#/jobs'],
  ['worker', 'http://localhost:4602/worker/dashboard#/earnings'],
  ['worker', 'http://localhost:4602/worker/dashboard#/account'],
  ['worker', 'http://localhost:4602/worker/dashboard#/id'],
  ['worker', 'http://localhost:4602/worker/dashboard#/chats'],
];

const INPUT_MIN = 16;
const TAP_MIN = 40;
const TEXT_MIN = 9.5;

(async () => {
  const errs = [];
  const note = (m) => errs.push(m);

  /* ══ Static: no size may be written outside the stylesheet ═══════════════
   *
   * A `font-size:27px` inside a JS template string is invisible to anything
   * that reads portal.css, so it survives every type-scale pass untouched —
   * which is exactly what happened: the worker's payout figure stayed the
   * largest thing in either portal through a shrink that moved everything
   * else. Sizes belong in the stylesheet, where one token moves the set.
   *
   * Static, not rendered, because the offending line might sit on a branch
   * this run never draws. */
  const fs = require('fs');
  const path = require('path');
  const pub = path.join(__dirname, '..', 'public');
  for (const f of ['account-page.js', 'worker-dashboard.js', 'portal-chrome.js', 'track-page.js']) {
    const p = path.join(pub, f);
    if (!fs.existsSync(p)) continue;
    const src = fs.readFileSync(p, 'utf8');
    src.split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;                 // a comment about one
      const m = line.match(/font-size: *[0-9.]+px/);
      if (m) {
        note(`${f}:${i + 1} writes "${m[0]}" inline. Sizes live in portal.css — `
           + 'an inline one is invisible to the type scale and never shrinks with it.');
      }
    });
  }
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium',
  });

  const seen = new Map();   // "cls" → largest font size seen, for the report
  let checked = 0;

  for (const device of [PHONE, SMALL]) {
    const w = device.viewport.width;
    for (const [portal, url] of SCREENS) {
      const ctx = await browser.newContext(device);
      await ctx.addInitScript(() => {
        try { localStorage.setItem('ebutech_worker_token', 'stub-token'); } catch (e) {}
      });
      const pg = await ctx.newPage();
      await pg.goto(url, { waitUntil: 'domcontentloaded' });
      await pg.waitForTimeout(1200);
      checked += 1;

      const found = await pg.evaluate(({ INPUT_MIN, TAP_MIN, TEXT_MIN }) => {
        const bad = { inputs: [], taps: [], text: [] };
        const scale = {};
        const label = (el) => {
          const c = (el.className && typeof el.className === 'string')
            ? '.' + el.className.trim().split(/\s+/)[0] : '';
          return el.tagName.toLowerCase() + c;
        };
        const visible = (el) => {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return r.width > 0 && r.height > 0
            && cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
        };

        // 1. Form inputs — the iOS zoom rule.
        document.querySelectorAll('input, textarea, select').forEach((el) => {
          if (!visible(el)) return;
          // A checkbox or radio has no text to zoom toward.
          if (['checkbox', 'radio', 'range', 'color'].includes(el.type)) return;
          const size = parseFloat(getComputedStyle(el).fontSize);
          if (size < INPUT_MIN - 0.01) bad.inputs.push(`${label(el)} @ ${size}px`);
        });

        // 2. Tap targets.
        const tappable = 'button, a[href], [role="button"], [role="switch"], [data-action], [data-view], input[type="checkbox"], select';
        document.querySelectorAll(tappable).forEach((el) => {
          if (!visible(el)) return;
          // Something whose parent row is the real target does not need its own
          // height — a chevron inside a 44px row is not a separate button.
          const r = el.getBoundingClientRect();
          if (r.height >= TAP_MIN - 0.5) return;

          // A small control inside a big one is fine — a chevron inside a 44px
          // row is not a separate button.
          const p = el.parentElement;
          const pr = p && p.getBoundingClientRect();
          if (p && pr.height >= TAP_MIN - 0.5 && p.matches(tappable)) return;

          // A checkbox wrapped in a <label> is a genuine exception, not one to
          // wave through: clicking anywhere in the label toggles the box, so
          // the LABEL is the target and the 20px square is just its indicator.
          // Only counts if the label itself clears the floor — a 21px label
          // around an 18px box rescues nothing, which is exactly what the
          // booking form's consent tick used to be.
          const lab = el.closest && el.closest('label');
          if (lab && lab.getBoundingClientRect().height >= TAP_MIN - 0.5) return;

          bad.taps.push(`${label(el)} @ ${Math.round(r.height)}px tall`);
        });

        // 3. Any rendered text at all, and the scale report.
        document.querySelectorAll('*').forEach((el) => {
          if (!visible(el)) return;
          const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
          if (!own) return;
          const size = parseFloat(getComputedStyle(el).fontSize);
          const k = label(el);
          scale[k] = Math.max(scale[k] || 0, size);
          if (size < TEXT_MIN - 0.01) bad.text.push(`${k} @ ${size}px`);
        });

        return { bad, scale, overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth };
      }, { INPUT_MIN, TAP_MIN, TEXT_MIN });

      const where = `${portal} ${url.split('#')[1] || '/'} @${w}px`;
      for (const s of new Set(found.bad.inputs)) {
        note(`${where}: INPUT UNDER ${INPUT_MIN}px — ${s}. iOS will zoom the page on focus.`);
      }
      for (const s of new Set(found.bad.taps)) {
        note(`${where}: TAP TARGET UNDER ${TAP_MIN}px — ${s}`);
      }
      for (const s of new Set(found.bad.text)) {
        note(`${where}: text under the legibility floor — ${s}`);
      }
      if (found.overflow) note(`${where}: HORIZONTAL OVERFLOW`);

      for (const [k, v] of Object.entries(found.scale)) {
        seen.set(k, Math.max(seen.get(k) || 0, v));
      }
      await ctx.close();
    }
  }
  await browser.close();

  // The scale as measured, biggest first. Numbers rather than an opinion.
  const rows = [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14);
  console.log(`\n  Largest text rendering in the portals (${checked} screens measured):`);
  for (const [k, v] of rows) console.log(`    ${String(v + 'px').padEnd(8)} ${k}`);

  console.log(errs.length ? '\nISSUES:\n - ' + errs.join('\n - ') + '\n'
                          : `\nNO ISSUES — input floor ${INPUT_MIN}px, tap floor ${TAP_MIN}px, text floor ${TEXT_MIN}px all hold\n`);
  process.exit(errs.length ? 1 : 0);
})();
