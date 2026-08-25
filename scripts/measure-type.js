// What size is the portal ACTUALLY rendering at?
//
// Written because "make it smaller" had already been asked for once and the
// answer was a guess. A guess is how you end up shipping a second nudge and
// being asked a third time. This walks the real screens, groups every visible
// element by role, and prints the font size and box height of each — so the
// next change is made against measurements instead of a feeling.
//
// Run: node scripts/measure-type.js [account|worker]   (needs 4601 / 4602)

const { chromium } = require('playwright-core');

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

const SCREENS = [
  ['account', 'http://localhost:4601/account#/home'],
  ['account', 'http://localhost:4601/account#/bookings'],
  ['account', 'http://localhost:4601/account#/booking/EBU-ROAD01'],
  ['account', 'http://localhost:4601/account#/account'],
  ['account', 'http://localhost:4601/account#/book'],
  ['worker', 'http://localhost:4602/worker/dashboard#/home'],
  ['worker', 'http://localhost:4602/worker/dashboard#/jobs'],
  ['worker', 'http://localhost:4602/worker/dashboard#/earnings'],
  ['worker', 'http://localhost:4602/worker/dashboard#/account'],
];

const only = process.argv[2];

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium',
  });

  // class → { sizes:Set, heights:Set, count }
  const byClass = new Map();

  for (const [portal, url] of SCREENS) {
    if (only && portal !== only) continue;
    const ctx = await browser.newContext(PHONE);
    await ctx.addInitScript(() => {
      try { localStorage.setItem('ebutech_worker_token', 'stub-token'); } catch (e) {}
    });
    const pg = await ctx.newPage();
    await pg.goto(url, { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1300);

    const rows = await pg.evaluate(() => {
      const out = [];
      document.querySelectorAll('*').forEach((el) => {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) return;               // not rendered
        const cls = (el.className && typeof el.className === 'string')
          ? el.className.trim().split(/\s+/)[0] : '';
        if (!cls) return;
        const cs = getComputedStyle(el);
        // Only elements that actually own text, or that are boxes worth sizing.
        const ownText = [...el.childNodes]
          .filter((n) => n.nodeType === 3 && n.textContent.trim()).length > 0;
        out.push({
          cls,
          size: ownText ? Math.round(parseFloat(cs.fontSize) * 10) / 10 : null,
          h: Math.round(r.height),
          padY: Math.round(parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)),
          tag: el.tagName.toLowerCase(),
        });
      });
      return out;
    });

    for (const r of rows) {
      const key = `${portal}|${r.cls}`;
      if (!byClass.has(key)) byClass.set(key, { sizes: new Set(), heights: new Set(), pads: new Set(), n: 0, tag: r.tag });
      const e = byClass.get(key);
      e.n += 1;
      if (r.size !== null) e.sizes.add(r.size);
      e.heights.add(r.h);
      e.pads.add(r.padY);
    }
    await ctx.close();
  }
  await browser.close();

  const list = (s) => [...s].sort((a, b) => a - b).join('/');
  const rows = [...byClass.entries()]
    .filter(([, v]) => v.sizes.size)                    // text-bearing only
    .sort((a, b) => {
      const ma = Math.max(...a[1].sizes), mb = Math.max(...b[1].sizes);
      return mb - ma || a[0].localeCompare(b[0]);
    });

  console.log('\n  size   height   pad   n   class');
  console.log('  ' + '─'.repeat(58));
  for (const [key, v] of rows) {
    const [portal, cls] = key.split('|');
    console.log(
      '  ' + String(list(v.sizes)).padEnd(6)
      + ' ' + String(list(v.heights)).padEnd(8)
      + ' ' + String(list(v.pads)).padEnd(5)
      + ' ' + String(v.n).padEnd(3)
      + ' ' + portal + ' .' + cls,
    );
  }
  console.log('');
})();
