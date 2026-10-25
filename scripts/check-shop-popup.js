/**
 * check-shop-popup.js — the main site's store card shows only complete
 * products, and holds its shape at every width.
 *
 * THE COMPLAINT. The owner's phone screenshot: "EBUTECH X1 PRO SMART
 * (600Wh)" one word per line beside an empty space. That product had no
 * photo; the card hid the picture, and the phone grid kept its 108px picture
 * column, so the words were squeezed into it. The app and the account only
 * show a product with a photo, a name, a price and stock (the 70% rule,
 * utils/shopShowcase.js); this card did not.
 *
 * WHAT THIS PROVES, in a real browser, with the card on a test page and the
 * catalogue answered by the test (so the cases are fixed):
 *   1. Only complete products are offered: not one without a photo, not one
 *      the server marks not ready, not one sold out.
 *   2. At 320, 390 and 1280 wide the card fits the screen, is a strip (no
 *      taller than 160px), its photo is beside the words, the name takes two
 *      lines at most, and the button reads on one line.
 *   3. The button opens the product at its own address, /store/<slug>.
 *
 * Needs the account stub (it serves public/): sh scripts/stubs.sh
 * Run: node scripts/check-shop-popup.js
 */
const { chromium } = require('playwright-core');

const ORIGIN = process.env.ACCOUNT_BASE || 'http://localhost:4601';
let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };
const PRODUCTS = [
  { slug: 'x1-pro', name: 'EBUTECH X1 PRO SMART (600Wh)', priceNaira: 250000, compareAtNaira: 280000, images: [], availability: { state: 'in_stock' } },
  { slug: 'not-ready', name: 'Not ready', priceNaira: 1000, images: [{ url: '/images/og-cover.jpg' }], availability: { state: 'in_stock' }, showcase: { ready: false } },
  { slug: 'gone', name: 'Sold out', priceNaira: 5000, images: [{ url: '/images/og-cover.jpg' }], availability: { state: 'out_of_stock' } },
  { slug: 'solar-tank-1000', name: 'EBUTECH Solar Water Tank 1000 Litres, Heavy Duty Triple Layer With Extra Words', priceNaira: 185000, compareAtNaira: 210000, images: [{ url: '/images/og-store.jpg' }], availability: { state: 'in_stock' }, showcase: { ready: true } },
  { slug: 'panel', name: 'EBUTECH Solar Panel', priceNaira: 95000, images: [{ url: '/images/og-cover.jpg' }], availability: { state: 'in_stock' } },
];

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium' });
  for (const w of [320, 390, 1280]) {
    console.log(`\n── ${w}px ──`);
    const page = await (await browser.newContext({ viewport: { width: w, height: 800 } })).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/api/shop/products', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ status: 'success', checkoutOpen: true, data: PRODUCTS }) }));
    await page.route('**/shop-popup-test', (r) => r.fulfill({ contentType: 'text/html', body:
      '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head>' +
      '<body style="height:3000px"><script src="/shop-popup.js" data-shop="/store"></script></body></html>' }));
    await page.goto(ORIGIN + '/shop-popup-test');
    await page.waitForTimeout(400);
    await page.evaluate(() => window.scrollTo(0, 1200));
    await page.waitForSelector('.shop-pop.is-up', { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(600);
    const seen = new Set();
    const n = await page.$$eval('.shop-pop-dot', (d) => d.length);
    for (let k = 0; k < Math.max(n, 1); k += 1) {
      if (n) await page.locator('.shop-pop-dot').nth(k).click();
      await page.waitForTimeout(450);
      const m = await page.evaluate(() => {
        const c = document.querySelector('.shop-pop');
        if (!c) return null;
        const r = c.getBoundingClientRect();
        const media = document.querySelector('.shop-pop-media').getBoundingClientRect();
        const body = document.querySelector('.shop-pop-body').getBoundingClientRect();
        const name = document.querySelector('.shop-pop-name');
        const lh = parseFloat(getComputedStyle(name).lineHeight);
        const go = document.querySelector('.shop-pop-go');
        return {
          name: name.textContent, slug: (go.getAttribute('href') || ''),
          left: r.left, right: r.right, h: r.height, vw: innerWidth,
          beside: media.width > 40 && body.left >= media.right - 1 && body.width > 120,
          lines: Math.round(name.getBoundingClientRect().height / lh),
          // Lines the label really wraps to (its text's own boxes, not the pill's height).
          goLines: (() => { const rg = document.createRange(); rg.selectNodeContents(go); return new Set([...rg.getClientRects()].map((x) => Math.round(x.top))).size; })(),
        };
      });
      if (!m) { bad('no card appeared'); break; }
      seen.add(m.slug);
      const fits = m.left >= 0 && m.right <= m.vw && m.h <= 160;
      if (fits && m.beside && m.lines <= 2 && m.goLines <= 1) ok(`"${m.name.slice(0, 28)}…" ${Math.round(m.h)}px tall, photo beside the words, name in ${m.lines} line(s)`);
      else bad(`"${m.name}": fits ${fits} (h ${Math.round(m.h)}), beside ${m.beside}, name lines ${m.lines}, button lines ${m.goLines}`);
    }
    const offered = [...seen].map((s) => s.replace('/store/', ''));
    if (offered.length === 2 && offered.every((s) => ['solar-tank-1000', 'panel'].includes(s))) ok('only the two complete products are offered, each at /store/<slug>');
    else bad(`offered: ${offered.join(', ')}`);
    if (errors.length) bad(`page errors: ${errors.join(' | ')}`);
  }
  await browser.close();
  console.log(problems ? `\n${problems} problem(s).` : '\nAll good.');
  process.exit(problems ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
