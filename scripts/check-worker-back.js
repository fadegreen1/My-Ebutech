#!/usr/bin/env node
/* check-worker-back.js: back in the worker portal goes back, never round.
 *
 * The owner reported the panel "takes me in a loop based on how I reached the
 * page". Back buttons pushed a fixed screen (Settings, Account, Earnings)
 * instead of going back, and screens that point at each other stacked a
 * fresh copy each time. This walks the routes that looped, in a real browser
 * against the worker stub (sh scripts/stubs.sh), and fails if back lands
 * anywhere but where the worker came from. The app's twin is
 * scripts/check-worker-back.js in ebutech-app (openOnce, router.dismissTo).
 */
const { chromium } = require('playwright');
const EXEC = process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium';
const BASE = process.env.WORKER_BASE || 'http://localhost:4602/worker/dashboard';
let failures = 0;
const expect = (got, want, what) => {
  if (got === want) console.log(`  ok    ${what}: ${got}`);
  else { failures++; console.log(`  FAIL  ${what}: landed on ${got}, expected ${want}`); }
};
(async () => {
  const b = await chromium.launch({ executablePath: EXEC });
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => localStorage.setItem('ebutech_worker_token', 'stub-token'));
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  const at = async (ms = 700) => { await p.waitForTimeout(ms); return p.evaluate(() => location.hash); };
  console.log('\ncheck-worker-back: back goes back, never round');
  await p.goto(BASE + '#/home', { waitUntil: 'networkidle' }); await p.waitForTimeout(1200);

  await p.click('[data-go="settings"]'); await at();
  await p.click('.wc-me'); await at();
  await p.click('.wp-top [data-go="settings"]');  // the gear, top right
  expect(await at(), '#/settings', 'Settings, profile, then Settings again returns to the Settings behind');
  await p.click('[data-action="back"]');
  expect(await at(), '#/home', 'and back from it is Home, not the profile');

  await p.click('[data-go="settings"]'); await at();
  await p.click('.wc [data-go="support"]'); await at(2600);
  await p.click('[data-action="back"]');
  expect(await at(), '#/settings', 'back from Support is Settings');
  await p.click('[data-action="back"]');
  expect(await at(), '#/home', 'and back again is Home');

  await p.click('.tab[data-view="earnings"]'); await at();
  await p.click('.we [data-go="payout"]'); await at();
  await p.click('[data-action="back"]');
  expect(await at(), '#/earnings', 'back from the payout account is Earnings');

  await p.goto(BASE + '#/id', { waitUntil: 'networkidle' }); await p.waitForTimeout(900);
  await p.click('[data-action="back"]');
  expect(await at(), '#/home', 'back from an ID opened cold is Home');
  const after = await p.evaluate(() => history.state && history.state.i);
  expect(String(after), '0', 'and Home replaced it, so the browser back does not return to the ID');

  if (errs.length) { failures++; console.log('  FAIL  page errors: ' + errs.join(' | ')); }
  await b.close();
  console.log(failures ? `\n${failures} way(s) back into a loop.` : '\nBack goes back on every route that used to loop.');
  process.exit(failures ? 1 : 0);
})();
