// The two new surfaces, driven in a real browser.
//
// scripts/check-notifications.js proves the SERVER behaves. This proves the
// screens do — which is a different question, and the one the last few rounds
// kept catching things in: a send button with no icon, a modal using a class
// the stylesheet does not define, a view key that silently replaced another.
//
// Needs the account stub on 4601, the worker stub on 4602 and the admin stub
// on 4603.

const { chromium } = require('playwright-core');

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const DESK = { viewport: { width: 1280, height: 900 } };

const http = require('http');
/** Put the stubs back to a known state, so a re-run measures this build. */
const reset = (port) => new Promise((res) => {
  const req = http.request({ port, path: '/__reset', method: 'POST' }, (r) => {
    r.resume(); r.on('end', res);
  });
  req.on('error', res);
  req.end();
});

/**
 * The bell, wherever it is on this screen.
 *
 * Home is a map now: it hides the top bar and floats its own chrome, so the
 * bell there is #mapBell in a pill rather than #bellBtn in the header. Both
 * open the same feed. A check that only knows one of them fails on a design
 * decision rather than on a bug — which is exactly what happened here, with a
 * 30s timeout on an element that was deliberately not on screen.
 */
async function clickBell(pg) {
  const map = await pg.$('#mapBell');
  if (map && await map.isVisible()) { await map.click(); return; }
  await pg.click('#bellBtn');
}

(async () => {
  await Promise.all([reset(4601), reset(4602)]);
  const errs = [];
  const note = (m) => errs.push(m);
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium',
  });
  const pageErrs = [];
  const watch = (pg, tag) => pg.on('pageerror', (e) => pageErrs.push(tag + ': ' + e.message));

  /* ══ WORKER: the duty toggle ═══════════════════════════════════════════ */
  let ctx = await browser.newContext(PHONE);
  await ctx.addInitScript(() => {
    try { localStorage.setItem('ebutech_worker_token', 'stub-token'); } catch (e) {}
  });
  let pg = await ctx.newPage();
  watch(pg, 'worker');

  await pg.goto('http://localhost:4602/worker/dashboard', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1200);

  const duty = await pg.$('.duty');
  if (!duty) note('no availability toggle on the worker home screen');
  else {
    const before = await pg.evaluate(() => {
      const d = document.querySelector('.duty');
      return {
        on: d.classList.contains('is-on'),
        checked: d.getAttribute('aria-checked'),
        label: d.querySelector('.duty-label').textContent.trim(),
        // The switch must be a real control, not a decorative div.
        knobX: Math.round(d.querySelector('.duty-knob').getBoundingClientRect().left),
        h: Math.round(d.getBoundingClientRect().height),
      };
    });
    if (!before.on) note('a worker with no stored value starts as OFF DUTY — the default must be available');
    if (before.checked !== 'true') note(`aria-checked is "${before.checked}" — a screen reader cannot tell the state`);
    if (before.label !== 'Available for work') note(`the toggle reads "${before.label}"`);
    if (before.h < 40) note(`the toggle is ${before.h}px tall`);

    await pg.click('.duty');
    await pg.waitForTimeout(700);
    const after = await pg.evaluate(() => {
      const d = document.querySelector('.duty');
      return {
        on: d.classList.contains('is-on'),
        checked: d.getAttribute('aria-checked'),
        label: d.querySelector('.duty-label').textContent.trim(),
        hint: d.querySelector('.duty-hint').textContent.trim(),
        knobX: Math.round(d.querySelector('.duty-knob').getBoundingClientRect().left),
      };
    });
    if (after.on) note('going off duty did not change the toggle');
    if (after.checked !== 'false') note('aria-checked did not follow the state');
    if (after.label !== 'Off duty') note(`after switching off it reads "${after.label}"`);
    if (after.knobX >= before.knobX) note('the switch knob did not move — it looks dead');
    // The copy has to say what it actually does: it informs assignment, it
    // does not block it. Promising "you will not be assigned" would be a lie.
    if (!/look elsewhere/i.test(after.hint)) {
      note(`the off-duty copy does not say what it does: "${after.hint}"`);
    }

    // And it survives a reload, which is the whole point of storing it.
    await pg.reload({ waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1200);
    const kept = await pg.$eval('.duty', (d) => d.classList.contains('is-on'));
    if (kept) note('the off-duty state was not remembered across a reload');

    await pg.click('.duty');   // back on, so the stub is left as it was
    await pg.waitForTimeout(600);
  }

  /* ══ WORKER: the notification feed ═════════════════════════════════════ */
  const badge = await pg.$eval('#bellBadge', (e) => (e.hidden ? '' : e.textContent)).catch(() => 'MISSING');
  if (badge !== '1') note(`the bell badge shows "${badge}", expected the 1 unread notification`);

  await clickBell(pg);
  await pg.waitForTimeout(800);

  const feed = await pg.evaluate(() => {
    const rows = [...document.querySelectorAll('.notif')];
    const iconOf = (r) => {
      const svg = r.querySelector('.notif-icon svg');
      return svg ? Math.round(svg.getBoundingClientRect().width) : 0;
    };
    return {
      count: rows.length,
      unreadMarked: rows.filter((r) => r.classList.contains('is-new')).length,
      // The failure mode of inline icons: present in the DOM, zero on screen.
      iconWidths: rows.map(iconOf),
      newLine: (document.querySelector('.hint') || {}).textContent || '',
      lit: (document.querySelector('.tab[aria-selected="true"]') || {}).dataset?.view || null,
    };
  });
  if (feed.count !== 2) note(`the feed rendered ${feed.count} rows, expected 2`);
  if (feed.unreadMarked !== 1) note(`${feed.unreadMarked} rows marked unread, expected 1`);
  if (feed.iconWidths.some((w) => w < 10)) note(`a feed icon renders at ${feed.iconWidths.join('/')}px — invisible`);
  if (!/1 new/.test(feed.newLine)) note(`the feed does not say what was new: "${feed.newLine}"`);
  // The feed is reached from the BELL, so it is inside no tab and lights none.
  // This used to expect 'account' — which was the bug. See check-navigation.js.
  if (feed.lit !== null) note(`the feed lights the "${feed.lit}" tab — it belongs to none`);

  // Reading it clears the badge — the one action that should.
  const afterRead = await pg.$eval('#bellBadge', (e) => (e.hidden ? '' : e.textContent));
  if (afterRead !== '') note(`the badge still shows "${afterRead}" after reading the feed`);

  // Removing a row.
  await pg.click('.notif-x');
  await pg.waitForTimeout(600);
  const left = await pg.$$eval('.notif', (els) => els.length);
  if (left !== 1) note(`removing one left ${left} rows, expected 1`);

  let of = await pg.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  if (of) note('worker feed: HORIZONTAL OVERFLOW at 390px');
  await pg.screenshot({ path: require('os').tmpdir() + '/duty-feed-worker.png', fullPage: true });
  await ctx.close();

  /* ══ CLIENT: the same feed, and the view it must NOT have replaced ══════ */
  ctx = await browser.newContext(PHONE);
  pg = await ctx.newPage();
  watch(pg, 'client');
  await pg.goto('http://localhost:4601/account', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1100);

  const cBadge = await pg.$eval('#bellBadge', (e) => (e.hidden ? '' : e.textContent)).catch(() => 'MISSING');
  if (cBadge !== '1') note(`client bell badge shows "${cBadge}", expected 1`);

  await clickBell(pg);
  await pg.waitForTimeout(800);
  const cRows = await pg.$$eval('.notif', (els) => els.length);
  if (cRows !== 2) note(`the client feed rendered ${cRows} rows, expected 2`);
  const cHash = await pg.evaluate(() => location.hash);
  if (cHash !== '#/alerts') note(`the feed is at "${cHash}" — it must not take the preferences route`);

  // THE COLLISION: the account already had a `notifications` view — the
  // PREFERENCES screen. Two keys of that name in one object literal means the
  // second silently wins, and the settings screen disappears.
  await pg.goto('http://localhost:4601/account#/notifications', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1000);
  const prefs = await pg.evaluate(() => ({
    switches: document.querySelectorAll('input[data-pref]').length,
    heading: (document.querySelector('.sub-title, h1, .screen-title') || {}).textContent || '',
  }));
  if (!prefs.switches) {
    note('the notification PREFERENCES screen is gone — the feed replaced it (' + prefs.heading + ')');
  }

  of = await pg.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  if (of) note('client feed: HORIZONTAL OVERFLOW at 390px');
  await ctx.close();

  /* ══ ADMIN: off duty is visible where assignment happens ═══════════════ */
  ctx = await browser.newContext(DESK);
  await ctx.addInitScript(() => {
    try { localStorage.setItem('ebutech_admin_token', 'stub'); } catch (e) {}
  });
  pg = await ctx.newPage();
  watch(pg, 'admin');
  await pg.goto('http://localhost:4603/admin/dashboard', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1500);
  await pg.click('[data-tab="workers"]');
  await pg.waitForTimeout(900);

  const admin = await pg.evaluate(() => {
    const rows = [...document.querySelectorAll('#tab-workers tbody tr')];
    const text = rows.map((r) => r.textContent.replace(/\s+/g, ' ').trim());
    return {
      offDuty: text.filter((t) => /Off duty/i.test(t)).length,
      available: text.filter((t) => /Available/i.test(t)).length,
      // "Off duty" with no duration is a worker who might have forgotten.
      withSince: text.filter((t) => /Off duty · \d+[mhd]/.test(t)).length,
    };
  });
  if (!admin.offDuty) note('the admin worker table does not show who is off duty');
  if (!admin.available) note('the admin worker table does not show who is available');
  if (!admin.withSince) note('off duty is shown with no duration — a worker who forgot looks the same as one who just left');

  await pg.screenshot({ path: require('os').tmpdir() + '/duty-admin.png' });
  await ctx.close();
  await browser.close();

  if (pageErrs.length) note('page errors: ' + [...new Set(pageErrs)].slice(0, 3).join(' | '));

  console.log(errs.length ? '\nISSUES:\n - ' + errs.join('\n - ') + '\n'
                          : '\nNO ISSUES — availability and the feed work\n');
  process.exit(errs.length ? 1 : 0);
})();
