// shot-account.js — photograph the account section at phone size.
//
// A check can prove a row exists; it cannot tell you the screen looks
// scattered. This takes one PNG per screen so the layout can be judged by
// looking at it, which is how every complaint about this section has actually
// arrived.
//
// Run: node scripts/shot-account.js [outdir]      (needs the stub on 4601)

const { chromium } = require('playwright-core');
const path = require('path');
const fs = require('fs');

const BASE = 'http://localhost:4601/account';
const OUT = process.argv[2] || '/tmp/ebutech-shots';

/* [name, hash, click?] — `click` is a selector pressed after the screen
   settles, for the states that only exist AFTER an interaction. The Add money
   sheet is the reason this exists: it was fully transparent, drawn straight
   over the balance, and no assertion anywhere caught it because the markup was
   perfect. Only a photograph showed it. */
const SCREENS = [
  ['account', '#/account'],
  ['settings', '#/settings'],
  ['home-settings', '#/home-settings'],
  ['payment-settings', '#/payment-settings'],
  ['legal', '#/legal'],
  ['care', '#/care'],
  ['ebupay', '#/ebupay'],
  ['ebupay-add-money', '#/ebupay', '[data-fund]'],
  // The money path. The one screen a check can prove correct and still have
  // look wrong, and the two before it that lead there.
  ['pay', '#/pay'],
  ['booking-owed', '#/booking/EBU-BILL01'],
  ['payment-pin', '#/payment-pin'],
  // Home, and Home with the Status ledger open on a booking.
  ['home', '#/home'],
  ['booking-status', '#/booking/EBU-BILL01', '[data-status]'],
  // The emailed reset link, opened cold — no pin state, straight to the pad.
  ['payment-pin-reset', '#/payment-pin/STUBTOKEN'],
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const br = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const ctx = await br.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    deviceScaleFactor: 2,
  });
  const pg = await ctx.newPage();

  for (const [name, hash, click] of SCREENS) {
    /* A HASH-ONLY CHANGE DOES NOT RELOAD. Same page, same module state, so a
       screen photographed after another one inherits whatever that one left
       behind — including a sheet still open. Reload every time. */
    await pg.goto(BASE + hash, { waitUntil: 'domcontentloaded' });
    await pg.reload({ waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1400);
    if (click) {
      await pg.click(click);
      /* PAST THE SETTLE. Status shows a loader for 1.5s while it refetches, so
         a 500ms wait photographed the spinner rather than the thing it is in
         front of. */
      await pg.waitForTimeout(2200);
    }
    const file = path.join(OUT, name + '.png');
    await pg.screenshot({ path: file, fullPage: true });
    console.log('  ' + file);
  }

  await br.close();
})().catch((e) => { console.error(e); process.exit(1); });
