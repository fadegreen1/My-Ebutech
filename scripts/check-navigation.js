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

  /* Same screen, different door: from Account you must land back on Account.
     The door itself changed — the account hides the top bar entirely now, so
     the feed is reached from its own "Notifications" row rather than from the
     bell. The property under test is the same one and it is the point of this
     check: back means BACK, whichever way you came in. */
  await pg.click('[data-view="account"]');
  await pg.waitForTimeout(600);
  await pg.click('.row[data-go="alerts"]');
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

  /* ── A ROUND TRIP COMES BACK TO THE SAME SCREEN ─────────────────────────
     Browse → a category → a service → the request form → back. The screen you
     come back to has to be the one you left.

     It was not. `readHash()` upper-cased EVERY parameter, from when a booking
     code was the only one this app took. A category is addressed by its Mongo
     ObjectId — LOWERCASE HEX — so pressing back produced an id matching no
     category and the screen said "That category is gone". Going forward always
     worked, because `go()` sets the param directly and never round-trips it
     through the hash; only back and refresh did.

     Written as the journey rather than as a unit test of readHash, because
     that is how it was found and it is what has to keep working. Every
     parameterised view gets the same treatment below. */
  const catUrl = 'http://localhost:4601/account#/categories';
  await pg.goto(catUrl, { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1100);

  const tiles = await pg.$$('.cat[data-category]');
  if (!tiles.length) {
    note('Browse shows no categories at all — the round-trip check cannot run');
  } else {
    await tiles[0].click();
    await pg.waitForTimeout(900);

    /** The category screen, as a person would judge it: services listed, and
     *  not the "that category is gone" empty state. */
    const catState = async () => pg.evaluate(() => ({
      services: document.querySelectorAll('[data-service]').length,
      empty: (document.querySelector('.empty-title') || {}).textContent || '',
      hash: location.hash,
    }));

    const arrived = await catState();
    if (!arrived.services) {
      note(`opening a category from Browse listed no services (empty state: "${arrived.empty}")`);
    }

    // Into the form, which is the screen that made this a round trip.
    const svc = await pg.$('[data-service]');
    if (svc) {
      await svc.click();
      await pg.waitForTimeout(900);
      const onForm = await pg.evaluate(() => location.hash);
      if (onForm !== '#/book') note(`tapping a service went to "${onForm}", expected the form`);

      await pg.goBack();
      await pg.waitForTimeout(1000);
      const back = await catState();
      if (back.hash !== arrived.hash) {
        note(`back from the form landed on "${back.hash}", expected "${arrived.hash}"`);
      }
      if (!back.services) {
        note('going back from the form lost the category — it listed '
          + `${back.services} services and said "${back.empty}". `
          + 'A parameter that survives going forward but not coming back is a hash-parsing bug');
      }
    }

    // And a refresh on that URL, which takes the same parsing path as back.
    await pg.goto('http://localhost:4601/account' + arrived.hash, { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1100);
    const reloaded = await catState();
    if (!reloaded.services) {
      note(`refreshing on a category showed no services ("${reloaded.empty}") — `
         + 'the same parsing path as pressing back');
    }

    /* A BOOKING CODE, THE OTHER WAY. Codes are case-insensitive on purpose —
       somebody typing one into the address bar should land on their booking —
       so the fix must not have made every parameter literal. */
    await pg.goto('http://localhost:4601/account#/booking/ebu-web001', { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1100);
    const lowered = await pg.evaluate(() => ({
      hash: location.hash,
      // The booking opened: its detail, or its ring (which owns in_progress).
      titled: !!document.querySelector('.job-service, [data-rd]'),
    }));
    if (!lowered.titled) {
      note(`a lower-case booking code in the URL (${lowered.hash}) did not open the booking — `
         + 'codes are meant to be case-insensitive');
    }
  }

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

  /* EBUCHAT IS A TAB NOW and lights itself. It used to be a screen pushed out
     of Jobs, so Jobs was the tab that stayed lit; when Account left the bar,
     EBUCHAT took the slot. */
  await pg.click('[data-view="chats"]');
  await pg.waitForTimeout(800);
  const chatsLit = await litTab(pg);
  if (chatsLit !== 'chats') note(`worker EBUCHAT lights "${chatsLit}", expected chats`);

  // And a conversation opened from it stays inside EBUCHAT.
  const firstRow = await pg.$('.chat-row[data-chat]');
  if (firstRow) {
    await firstRow.click();
    await pg.waitForTimeout(800);
    const threadLit = await litTab(pg);
    if (threadLit !== 'chats') {
      note(`a worker conversation lights "${threadLit}", expected chats — a detail `
        + 'view keeps its parent tab lit');
    }
  }

  await ctx.close();
  await browser.close();

  if (pageErrs.length) note('page errors: ' + [...new Set(pageErrs)].slice(0, 3).join(' | '));

  console.log(errs.length ? '\nISSUES:\n - ' + errs.join('\n - ') + '\n'
                          : '\nNO ISSUES — navigation behaves\n');
  process.exit(errs.length ? 1 : 0);
})();
