/**
 * check-admin-tabs.js — every admin tab opens, and every admin action button
 * reaches the server.
 *
 * THE BUG. admin-dashboard.js is one IIFE, and api(), toast(), esc() and
 * icon() live inside it. The IIFE closed at boot(), and the price grid, the
 * worker payment-request desk, the client-report desk and the refund desk
 * had been written AFTER that, at global scope. So the Prices tab threw
 * "toast is not defined" (api() had failed first) and the grid never
 * loaded, and Approve, Refuse, Answer and Mark refund sent each threw
 * before a request left the page. Nothing booted wrong, so the boot check
 * passed; only opening the tab or pressing the button showed it.
 *
 * WHAT THIS PROVES, in a real browser against the admin stub, at desktop
 * and phone widths:
 *   1. Every tab in the sidebar opens with no page error.
 *   2. The Prices tab asks the server for its grid, coverage and building
 *      types (api() is reachable from it).
 *   3. Approve, Refuse, Answer and Mark refund sent each send their POST.
 *   4. Nothing of the dashboard leaks to global scope except the handlers
 *      it hands to inline onclick (which is the shape that keeps 1 to 3 true).
 *
 * Needs the stubs: sh scripts/stubs.sh
 * Run: node scripts/check-admin-tabs.js
 */
const { chromium } = require('playwright-core');

const EXEC = process.env.CHROMIUM || '/opt/pw-browsers/chromium';
const ORIGIN = process.env.ADMIN_BASE || 'http://localhost:4603';
let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };

(async () => {
  const browser = await chromium.launch({ executablePath: EXEC });
  for (const vp of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    console.log(`\n── ${vp.width}px ──`);
    const page = await (await browser.newContext({ viewport: vp })).newPage();
    const errors = [];
    const posts = [];
    const gets = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('dialog', (d) => d.accept('REF-123').catch(() => {}));
    page.on('request', (r) => {
      const p = new URL(r.url()).pathname;
      if (r.method() === 'POST') posts.push(p);
      if (r.method() === 'GET') gets.push(p);
    });
    // The desks' POSTs answer success here; what is measured is that they leave.
    await page.route(/\/api\/admin\/inquiries\/[^/]+\/(payment-requests|reports)\/[^/]+\/(decide|refund-sent)$/,
      (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"success","data":{}}' }));
    await page.goto(`${ORIGIN}/admin/dashboard`);
    await page.waitForTimeout(1800);

    console.log('1. Every tab opens');
    const tabs = await page.$$eval('[data-tab]', (els) => [...new Set(els.map((e) => e.getAttribute('data-tab')))]);
    const broken = [];
    for (const t of tabs) {
      const before = errors.length;
      await page.evaluate((t) => { const el = document.querySelector(`[data-tab="${t}"]`); if (el) el.click(); }, t);
      await page.waitForTimeout(700);
      if (errors.length > before) broken.push(`${t}: ${errors.slice(before).join(' | ')}`);
    }
    if (tabs.length >= 10 && !broken.length) ok(`${tabs.length} tabs, none throws`);
    else bad(tabs.length < 10 ? `only ${tabs.length} tabs found` : broken.join('\n        '));

    console.log('2. The price grid asks for its data');
    const asked = ['/api/admin/price-grid', '/api/admin/price-grid/coverage', '/api/admin/property-types']
      .filter((p) => gets.includes(p));
    if (asked.length === 3) ok('grid, coverage and building types were each requested');
    else bad(`the Prices tab requested only ${asked.join(', ') || 'nothing'}`);

    console.log('3. The desks\' buttons send their request');
    const before = errors.length;
    posts.length = 0;
    await page.evaluate(() => {
      const note = document.createElement('input');
      note.id = 'repNote-rp1'; note.value = 'Checked the work, it was done right.';
      document.body.appendChild(note);
      window.decideRequest('i1', 'q1', true);
      window.decideRequest('i1', 'q2', false);
      window.decideReport('i1', 'rp1');
      window.markRefundSent('i1', 'rp1');
    });
    await page.waitForTimeout(1200);
    const want = [
      '/api/admin/inquiries/i1/payment-requests/q1/decide',
      '/api/admin/inquiries/i1/payment-requests/q2/decide',
      '/api/admin/inquiries/i1/reports/rp1/decide',
      '/api/admin/inquiries/i1/reports/rp1/refund-sent',
    ];
    const missing = want.filter((p) => !posts.includes(p));
    if (!missing.length && errors.length === before) ok('Approve, Refuse, Answer and Mark refund sent each reach the server');
    else bad(`missing ${missing.join(', ') || 'none'}; errors: ${errors.slice(before).join(' | ') || 'none'}`);

    console.log('4. One scope');
    const leaks = await page.evaluate(() => ['api', 'toast', 'esc', 'icon', 'initPrices', 'pgState', 'boot']
      .filter((n) => typeof window[n] !== 'undefined'));
    if (!leaks.length) ok('the helpers and the price grid share the dashboard\'s scope');
    else bad(`at global scope: ${leaks.join(', ')}`);
  }
  await browser.close();
  console.log(problems ? `\n${problems} problem(s).` : '\nAll good.');
  process.exit(problems ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
