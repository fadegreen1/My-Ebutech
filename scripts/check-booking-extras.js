// Does the booking form let somebody book the whole job?
//
// A COMPANION to check-multi-service.js, which proves the server takes several
// services. This proves the FORM can express them — and the two halves failing
// separately is the shape of the original bug: the app could express three and
// the server kept one.
//
// Driven in a real browser, because the cap behaviour is interaction rather
// than markup: ticking past the ceiling has to disable the rest instead of
// accepting a tick that gets thrown away, and switching to Web Development has
// to make the whole block disappear rather than offer something that will be
// refused on submit.
//
// Run: sh scripts/stubs.sh is NOT needed — this boots app.js itself.
//      node scripts/check-booking-extras.js

'use strict';
const path = require('path'); const http = require('http');
const { chromium } = require('playwright-core');
const root = path.join(__dirname, '..');
process.env.NODE_ENV = 'development';

const CAT = [{
  _id: '64b7f1000000000000000001', name: 'Electrical Services', slug: 'electrical-services',
  icon: '⚡', isActive: true, displayOrder: 0, segments: [], deliveryMode: 'onsite',
  isRemote: false, maxServicesPerBooking: 5, allowsMultipleProfessions: false,
  services: [1,2,3,4,5,6,7].map(n => ({ _id: '6400000000000000000000' + (10+n), name: 'Job ' + n, isActive: true, isRemote: false })),
}, {
  _id: '64b7f1000000000000000002', name: 'Web Development', slug: 'web-development',
  icon: '💻', isActive: true, displayOrder: 1, segments: [], deliveryMode: 'remote',
  isRemote: true, maxServicesPerBooking: 1, allowsMultipleProfessions: true,
  services: [{ _id: '640000000000000000000099', name: 'Backend', isActive: true, isRemote: true }],
}];

(async () => {
  const app = require(path.join(root, 'app.js'));
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.route('**/api/services/tree**', r => r.fulfill({ status: 200, contentType: 'application/json',
    body: JSON.stringify({ status: 'success', data: CAT }) }));
  const fails = [];
  const ok = (c, m) => { console.log((c ? '  ok    ' : '  FAIL  ') + m); if (!c) fails.push(m); };
  try {
    await page.goto(base + '/book-a-service', { waitUntil: 'networkidle' });
    await page.waitForTimeout(500);

    // Hidden until a category is chosen.
    ok(await page.locator('#reqExtrasWrap').isHidden(), 'extras hidden before a category is chosen');

    await page.selectOption('#reqCategory', '64b7f1000000000000000001');
    await page.waitForTimeout(300);
    await page.selectOption('#reqService', '640000000000000000000011');
    await page.waitForTimeout(300);
    ok(await page.locator('#reqExtrasWrap').isVisible(), 'extras shown for a 5-service category');

    const boxes = await page.locator('#reqExtras input[type=checkbox]').count();
    ok(boxes === 6, boxes + ' extras offered (7 services minus the chosen main) — expected 6');

    const hasMain = await page.evaluate(() => [...document.querySelectorAll('#reqExtras input')]
      .some(b => b.value === '640000000000000000000011'));
    ok(!hasMain, 'the chosen main service is not offered again as an extra');

    // Tick to the ceiling: cap 5 means 4 extras.
    await page.evaluate(() => {
      [...document.querySelectorAll('#reqExtras input')].slice(0, 5)
        .forEach(b => { b.checked = true; b.dispatchEvent(new Event('change', { bubbles: true })); });
    });
    await page.waitForTimeout(200);
    const picked = (await page.inputValue('#reqExtrasValue')).split(',').filter(Boolean);
    ok(picked.length === 4, picked.length + ' extras kept after ticking 5 against a cap of 5 — expected 4 (the main counts)');
    const disabled = await page.locator('#reqExtras input:disabled').count();
    ok(disabled === 2, disabled + ' remaining boxes disabled at the ceiling — expected 2');
    const hint = await page.locator('#reqExtrasHint').textContent();
    ok(/most for this category/.test(hint), 'the hint says the ceiling was reached: "' + hint.trim() + '"');

    // Web Development: one service, so the whole block goes away.
    await page.selectOption('#reqCategory', '64b7f1000000000000000002');
    await page.waitForTimeout(350);
    ok(await page.locator('#reqExtrasWrap').isHidden(),
      'extras HIDDEN for Web Development — one service per booking, so offering extras and then '
      + 'refusing the submission would be the worst of the three options');
    ok((await page.inputValue('#reqExtrasValue')) === '', 'the hidden field was cleared on the switch');

    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.waitForTimeout(200);
    ok(errors.length === 0, 'no page errors: ' + errors.join('; '));
  } finally {
    await browser.close(); server.close();
  }
  if (fails.length) { console.log('\n' + fails.length + ' problem(s)'); process.exit(1); }
  console.log('\nbooking-form extras OK');
})().catch(e => { console.error(e); process.exit(1); });
