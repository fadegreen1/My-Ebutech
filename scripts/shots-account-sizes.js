// The same account screen at every size we claim to support, side by side.
//
// WHY A SEPARATE SCRIPT. shots-account.js takes one screen at phone width,
// which is the right default — mobile matters most here. But "it works on
// desktop, phone and tablet" is a claim about three DIFFERENT LAYOUTS, not
// three widths of one: below 900px the navigation is a bar across the bottom,
// above it the same element is a rail down the left, and the two are easy to
// break independently. A phone-only screenshot pass cannot see that.
//
// The sizes are real devices rather than round numbers, because the bugs are
// at the edges: 360 is the narrowest Android still in wide use in Nigeria,
// 390 is the iPhone that most people hold, 834 is an iPad in portrait (which
// must still get the bottom bar — a rail down the left of something held in
// two hands is a waste of the hand holding it), 1024 is an iPad in landscape
// and the first size that gets the rail, and 1440 is a laptop.
//
//   sh scripts/stubs.sh
//   node scripts/shots-account-sizes.js            # every size, a few screens
//   node scripts/shots-account-sizes.js '#/home'   # one screen, every size
//
// Shots land in $SHOTS (default /tmp/ebutech-sizes), named screen@width.png.
const { chromium } = require('playwright-core');
const fs = require('fs');

const OUT = process.env.SHOTS || '/tmp/ebutech-sizes';

const SIZES = [
  { w: 360, h: 780, name: 'android' },
  { w: 390, h: 844, name: 'iphone' },
  { w: 834, h: 1112, name: 'ipad-portrait' },
  { w: 1024, h: 768, name: 'ipad-landscape' },
  { w: 1440, h: 900, name: 'laptop' },
];

/* WHICH PORTAL. Both signed-in areas are on the same design now, and both
   have the same two layouts to break independently, so the pass takes either:

     node scripts/shots-account-sizes.js                 account, its screens
     node scripts/shots-account-sizes.js worker          worker, its screens
     node scripts/shots-account-sizes.js '#/home'        one account screen
     node scripts/shots-account-sizes.js worker '#/jobs' one worker screen  */
const PORTALS = {
  account: {
    url: 'http://localhost:4601/account',
    screens: [
      ['#/home', 'home'],
      ['#/bookings', 'bookings'],
      ['#/account', 'account'],
      ['#/booking/EBU-ROAD01', 'detail'],
      ['#/chats', 'chats'],
      ['#/book', 'book'],
    ],
  },
  worker: {
    url: 'http://localhost:4602/worker/dashboard',
    screens: [
      ['#/home', 'home'],
      ['#/jobs', 'jobs'],
      ['#/earnings', 'earnings'],
      ['#/account', 'account'],
      ['#/id', 'idcard'],
      ['#/chats', 'chats'],
    ],
  },
};

const argv = process.argv.slice(2);
const which = PORTALS[argv[0]] ? argv.shift() : 'account';
const PORTAL = PORTALS[which];
const SCREENS = argv[0] ? [[argv[0], 'one']] : PORTAL.screens;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch({
    executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium',
  });
  const problems = [];

  for (const size of SIZES) {
    const ctx = await b.newContext({
      viewport: { width: size.w, height: size.h },
      deviceScaleFactor: 2,
      // A tablet and a phone are touch devices; a laptop is not, and the
      // hover rules only apply to one of them.
      hasTouch: size.w < 1024,
      isMobile: size.w < 1024,
    });
    /* The worker portal renders nothing without a session: no token, no tab
       bar, and every screen is the same sign-in page — a pass that compared
       six identical sign-in pages would happily report all six as fine. */
    if (which === 'worker') {
      await ctx.addInitScript(() => {
        try { localStorage.setItem('ebutech_worker_token', 'stub-token'); } catch (e) { /* private mode */ }
      });
    }
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e)));

    for (const [hash, name] of SCREENS) {
      await page.goto(PORTAL.url + hash, { waitUntil: 'networkidle' });
      await page.waitForTimeout(500);

      /* A page that scrolls SIDEWAYS is the failure this pass exists to
         catch, and it is invisible in a screenshot: the overflowing element
         is off the right edge of the very image you are looking at. */
      const overflow = await page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (overflow > 1) {
        problems.push(`${name} @${size.w}: page scrolls sideways by ${overflow}px`);
      }

      /* Anything TYPED INTO must be at least 16px or iOS zooms the whole page
         on focus — and a zoomed page on a form is the difference between
         filling it in and giving up.
         TYPED INTO is the whole rule. iOS zooms to make a text caret legible,
         so a control with no caret is exempt: a checkbox, a radio, a button,
         a colour or range slider. The first cut of this check failed on the
         booking form's consent CHECKBOX at 13px, which is the label's size
         and is correct — a 16px checkbox would be a large empty square next
         to normal text. The check was wrong, not the form. */
      const NO_CARET = ['hidden', 'file', 'checkbox', 'radio', 'button',
        'submit', 'reset', 'image', 'range', 'color'];
      const small = await page.evaluate((skip) => {
        const out = [];
        document.querySelectorAll('input, select, textarea').forEach((el) => {
          if (skip.indexOf(el.type) !== -1 || !el.offsetParent) return;
          const px = parseFloat(getComputedStyle(el).fontSize);
          if (px < 16) out.push(`${el.tagName.toLowerCase()}#${el.id || '?'} ${px}px`);
        });
        return out;
      }, NO_CARET);
      small.forEach((s) => problems.push(`${name} @${size.w}: input below the 16px floor — ${s}`));

      await page.screenshot({ path: `${OUT}/${which}-${name}@${size.w}.png` });
    }
    errors.forEach((e) => problems.push(`@${size.w}: page error — ${e}`));
    await ctx.close();
  }

  await b.close();

  if (problems.length) {
    console.log('\nISSUES:\n - ' + problems.join('\n - ') + '\n');
    process.exit(1);
  }
  console.log(`\nOK: ${which} — ${SCREENS.length} screens × ${SIZES.length} sizes, no sideways scroll,`);
  console.log(`    no input under 16px, no page errors. Shots in ${OUT}\n`);
})();
