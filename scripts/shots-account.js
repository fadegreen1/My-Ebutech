// Every account screen at phone width, one PNG each.
//
// VIEWPORT SHOTS, NOT fullPage. A fullPage capture draws fixed elements at
// their viewport position inside a tall canvas, so the floating tab bar comes
// out sitting on top of content it is nowhere near — which reads as a layout
// bug that is not there. Set FULL=1 if you actually want the whole page.
//
//   sh scripts/stubs.sh
//   node scripts/shots-account.js              # every screen
//   node scripts/shots-account.js '#/book'     # just one
//
// Shots land in $SHOTS (default /tmp/ebutech-shots). Also reports any page
// error and any screen that rendered (almost) nothing, because a blank screen
// and a designed one look the same in a directory listing.
const { chromium } = require('playwright-core');
const fs = require('fs');

const OUT = process.env.SHOTS || '/tmp/ebutech-shots';
const SCREENS = process.argv[2]
  ? [[process.argv[2], 'one']]
  : [
      ['#/home', 'home'],
      ['#/bookings', 'bookings'],
      ['#/account', 'account'],
      ['#/booking/EBU-ROAD01', 'detail-en-route'],
      ['#/booking/EBU-DOOR01', 'detail-arrived'],
      ['#/booking/EBU-BILL01', 'detail-payment'],
      ['#/booking/EBU-WAIT01', 'detail-pending'],
      ['#/booking/EBU-PAST01', 'detail-closed'],
      ['#/booking/EBU-WEB001', 'detail-remote'],
      ['#/book', 'book'],
      ['#/profile', 'profile'],
      ['#/addresses', 'addresses'],
      ['#/notifications', 'notifications'],
      ['#/security', 'security'],
      ['#/chats', 'chats'],
    ];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch({
    executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium',
  });
  const full = process.env.FULL === '1';
  for (const [hash, name] of SCREENS) {
    const ctx = await b.newContext({
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
    });
    const pg = await ctx.newPage();
    const errs = [];
    pg.on('pageerror', (e) => errs.push(e.message));
    await pg.goto('http://localhost:4601/account' + hash, { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(2200);
    await pg.screenshot({ path: `${OUT}/${name}.png`, fullPage: full });
    const empty = await pg.evaluate(() => {
      const w = document.querySelector('.wrap');
      return !w || w.textContent.trim().length < 20;
    });
    if (errs.length) console.log(name, 'ERR:', [...new Set(errs)].join(' | ').slice(0, 200));
    if (empty) console.log(name, 'RENDERED (ALMOST) NOTHING');
    await ctx.close();
  }
  console.log('shots in ' + OUT);
  await b.close();
})();
