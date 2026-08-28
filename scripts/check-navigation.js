// Does navigation behave the way an app is supposed to?
//
// THE RULE, which is what every app with a tab bar does and what this was
// failing: a tab lights only when the screen is INSIDE that tab's stack. A
// screen reached from the top bar belongs to no tab and lights none — and
// because nothing lights, it must carry its own way out.
//
// The notification feed broke both halves at once. It was reached from the bell
// but claimed the Account tab, and its back button went to Account no matter
// where you had come from. Someone opening it from Bookings was told they were
// in Account and then put there.
//
// The other half of "how real apps work" is the hardware back button. On
// Android, back inside an app goes UP A SCREEN. The worker portal had no
// history at all, so back left the site — from the middle of a job.
//
// Needs the account stub on 4601 and the worker stub on 4602.

const { chromium } = require('playwright-core');
const http = require('http');

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

const reset = (port) => new Promise((res) => {
  const req = http.request({ port, path: '/__reset', method: 'POST' }, (r) => {
    r.resume(); r.on('end', res);
  });
  req.on('error', res);
  req.end();
});

const litTab = (pg) => pg.evaluate(() => {
  const t = document.querySelector('.tab[aria-selected="true"]');
  return t ? t.dataset.view : null;
});

(async () => {
  await Promise.all([reset(4601), reset(4602)]);
  const errs = [];
  const note = (m) => errs.push(m);
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium',
  });
  const pageErrs = [];

  /* ══ THE CUSTOMER ACCOUNT ══════════════════════════════════════════════ */
  let ctx = await browser.newContext(PHONE);
  let pg = await ctx.newPage();
  pg.on('pageerror', (e) => pageErrs.push('client: ' + e.message));
  await pg.goto('http://localhost:4601/account', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1100);

  // Every screen that lives inside a tab must light that tab.
  const OWNED = [
    ['#/home', 'home'], ['#/bookings', 'bookings'], ['#/account', 'account'],
    ['#/profile', 'account'], ['#/addresses', 'account'],
    ['#/notifications', 'account'], ['#/security', 'account'],
    // EBUCHAT owns a tab now, so it lights itself rather than borrowing
    // Bookings. The rule is the same one every other line here asserts: a
    // screen lights the tab whose stack it is inside.
    ['#/chats', 'chats'], ['#/book', 'home'],
  ];
  for (const [hash, expected] of OWNED) {
    await pg.goto('http://localhost:4601/account' + hash, { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(700);
    const lit = await litTab(pg);
    if (lit !== expected) note(`client ${hash} lights "${lit}", expected "${expected}"`);
  }

  // THE ONE THAT WAS WRONG: reached from the bell, so it belongs to no tab.
  await pg.goto('http://localhost:4601/account#/alerts', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(800);
  const alertsLit = await litTab(pg);
  if (alertsLit !== null) {
    note(`the notification feed lights the "${alertsLit}" tab — it is reached from the `
       + 'top bar and belongs to no tab, so it must light none');
  }

  // And because nothing lights, it must carry its own way out.
  const hasBack = await pg.$$eval('[data-back]', (els) => els.length);
  if (!hasBack) note('the feed has no back button, and no lit tab to leave by either');

  /* ── Back means back, not "go to Account" ── */
  // Open the feed from Bookings, then leave it. You must land back on Bookings.
  await pg.goto('http://localhost:4601/account#/bookings', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(800);
  await pg.click('#bellBtn');
  await pg.waitForTimeout(700);
  await pg.click('[data-back]');
  await pg.waitForTimeout(700);
  let where = await pg.evaluate(() => location.hash);
  if (where !== '#/bookings') {
    note(`leaving the feed from Bookings landed on "${where}" — back must go BACK, `
       + 'not to a fixed destination');
  }

  // Same screen, different door: from Account you must land back on Account.
  await pg.click('[data-view="account"]');
  await pg.waitForTimeout(600);
  await pg.click('#bellBtn');
  await pg.waitForTimeout(700);
  await pg.click('[data-back]');
  await pg.waitForTimeout(700);
  where = await pg.evaluate(() => location.hash);
  if (where !== '#/account') note(`leaving the feed from Account landed on "${where}"`);

  /* ── A cold open has nowhere back to go, and must not leave the site ── */
  const fresh = await browser.newContext(PHONE);
  const cold = await fresh.newPage();
  await cold.goto('http://localhost:4601/account#/alerts', { waitUntil: 'domcontentloaded' });
  await cold.waitForTimeout(900);
  await cold.click('[data-back]');
  await cold.waitForTimeout(700);
  const coldUrl = await cold.evaluate(() => location.pathname + location.hash);
  if (!coldUrl.startsWith('/account')) {
    note(`back on a cold-opened feed left the site entirely (${coldUrl})`);
  }
  await fresh.close();
  await ctx.close();

  /* ══ THE WORKER PORTAL ═════════════════════════════════════════════════ */
  ctx = await browser.newContext(PHONE);
  await ctx.addInitScript(() => {
    try { localStorage.setItem('ebutech_worker_token', 'stub-token'); } catch (e) {}
  });
  pg = await ctx.newPage();
  pg.on('pageerror', (e) => pageErrs.push('worker: ' + e.message));
  await pg.goto('http://localhost:4602/worker/dashboard', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1200);

  // The portal had NO history: every view was in memory. Moving between tabs
  // must now leave a trail, or Android's back button exits the site.
  await pg.click('[data-view="jobs"]');
  await pg.waitForTimeout(600);
  await pg.click('[data-view="earnings"]');
  await pg.waitForTimeout(600);
  const trail = await pg.evaluate(() => location.hash);
  if (trail !== '#/earnings') note(`the worker portal does not put its view in the URL (got "${trail}")`);

  await pg.goBack();
  await pg.waitForTimeout(700);
  const back1 = await litTab(pg);
  if (back1 !== 'jobs') {
    note(`browser back in the worker portal landed on "${back1}", expected jobs — `
       + 'on Android this is the hardware back button, and it used to leave the site');
  }

  // A refresh must keep you where you were, not dump you on Home mid-job.
  await pg.goto('http://localhost:4602/worker/dashboard#/earnings', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1200);
  const afterReload = await litTab(pg);
  if (afterReload !== 'earnings') {
    note(`a refresh on Earnings landed on "${afterReload}" — a worker refreshing mid-job `
       + 'should not be sent back to Home');
  }

  // The feed: no tab, and its own way out.
  await pg.click('#bellBtn');
  await pg.waitForTimeout(800);
  const wLit = await litTab(pg);
  if (wLit !== null) note(`the worker feed lights the "${wLit}" tab — it belongs to none`);
  const wBack = await pg.$$eval('[data-action="back"]', (els) => els.length);
  if (!wBack) note('the worker feed has no back button, and no lit tab to leave by');

  await pg.click('[data-action="back"]');
  await pg.waitForTimeout(700);
  const wAfter = await litTab(pg);
  if (!wAfter) note('leaving the worker feed left no tab lit — it should return to a real screen');

  // A conversation is inside Jobs and must say so.
  await pg.click('[data-view="jobs"]');
  await pg.waitForTimeout(600);
  await pg.click('[data-action="chats"]');
  await pg.waitForTimeout(800);
  const chatsLit = await litTab(pg);
  if (chatsLit !== 'jobs') note(`worker EBUCHAT lights "${chatsLit}", expected jobs`);

  await ctx.close();
  await browser.close();

  if (pageErrs.length) note('page errors: ' + [...new Set(pageErrs)].slice(0, 3).join(' | '));

  console.log(errs.length ? '\nISSUES:\n - ' + errs.join('\n - ') + '\n'
                          : '\nNO ISSUES — navigation behaves\n');
  process.exit(errs.length ? 1 : 0);
})();
