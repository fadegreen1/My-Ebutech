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

const SCREENS = [
  ['account', '#/account'],
  ['settings', '#/settings'],
  ['home-settings', '#/home-settings'],
  ['payment-settings', '#/payment-settings'],
  ['legal', '#/legal'],
  ['care', '#/care'],
  ['ebupay', '#/ebupay'],
  // The money path. The one screen a check can prove correct and still have
  // look wrong, and the two before it that lead there.
  ['pay', '#/pay'],
  ['booking-owed', '#/booking/EBU-BILL01'],
  ['payment-pin', '#/payment-pin'],
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const br = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const ctx = await br.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    deviceScaleFactor: 2,
  });
  const pg = await ctx.newPage();

  for (const [name, hash] of SCREENS) {
    await pg.goto(BASE + hash, { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1400);
    const file = path.join(OUT, name + '.png');
    await pg.screenshot({ path: file, fullPage: true });
    console.log('  ' + file);
  }

  await br.close();
})().catch((e) => { console.error(e); process.exit(1); });
