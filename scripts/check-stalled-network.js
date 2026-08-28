// What does the account do when the network stops answering?
//
// THE BUG THIS EXISTS TO KEEP CLOSED. A client reported that tapping a pending
// or a finished booking "just keeps loading". It could not be reproduced on a
// developer's machine, and no check in this directory caught it, for one
// reason: localhost never stalls.
//
// `fetch()` has no timeout of its own. On a connection that goes away
// mid-request — a lift, a train, a phone handing over between masts, which is
// most of a day on Nigerian mobile — the promise NEVER SETTLES. It is not
// rejected and not resolved. So `.then()` never ran, `.catch()` never ran, no
// error was ever stored, and the screen sat on its loading skeleton forever
// with nothing on it to press.
//
// That is a different failure from a request that fails. A failure has an error
// message and a Try again button. This had neither, because as far as the page
// was concerned the request was still in flight — and it always would be.
//
// So: every request has a deadline, and every screen that can load must be able
// to reach a state a person can act on. This drives three connections:
//
//   1. dead    — the request is swallowed and never answered at all
//   2. refused — the request fails immediately
//   3. slow    — the request answers, but only after a delay
//
// Run: node scripts/check-stalled-network.js      (needs the account stub on 4601)

'use strict';

const { chromium } = require('playwright-core');

const BASE = 'http://localhost:4601/account';
const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

// Longer than the page's own 20s deadline, so a screen that never gives up is
// measured as never giving up rather than as "not finished yet".
const WAIT_MS = 26000;

const errs = [];
const note = (m) => errs.push(m);

/** What the view has settled into. */
const STATE = `({
  skeleton: !!document.querySelector('#view .skeleton'),
  error: !!document.querySelector('#view .empty-title'),
  message: (document.querySelector('#view .empty-text') || {}).textContent || '',
  retry: !!document.querySelector('#view [data-retry-detail], #view [data-retry-bookings]'),
  text: (document.querySelector('#view') || document.body).textContent.replace(/\\s+/g, ' ').trim().slice(0, 80),
})`;

async function drive(browser, kind, hash) {
  const ctx = await browser.newContext(PHONE);
  const pg = await ctx.newPage();

  // Let the page boot normally, THEN break the connection — otherwise the
  // account never signs in and we are measuring a different screen.
  await pg.goto(`${BASE}#/bookings`, { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1600);

  await pg.route('**/api/contact/track/**', async (route) => {
    if (kind === 'dead') return;                       // swallow: never answer
    if (kind === 'refused') return route.abort('failed');
    await new Promise((r) => setTimeout(r, 2500));     // slow but alive
    return route.continue();
  });

  await pg.goto(BASE + hash, { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(kind === 'slow' ? 6000 : WAIT_MS);

  const s = await pg.evaluate(STATE);
  await ctx.close();
  return s;
}

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium',
  });

  /* ══ 1. A connection that never answers ═══════════════════════════════════
     The reported bug, exactly. The screen must give up and say so. */
  {
    const s = await drive(browser, 'dead', '#/booking/EBU-PAST01');
    if (s.skeleton) {
      note('A BOOKING WHOSE REQUEST NEVER ANSWERS SITS ON ITS LOADING SKELETON '
         + `FOREVER. fetch() has no timeout, so the promise never settles, no error is `
         + 'ever stored, and there is nothing on screen to press. This is the bug a '
         + `client reported as "it just keeps loading".`);
    }
    if (!s.error) {
      note(`a stalled request left the screen in no readable state: "${s.text}"`);
    }
    if (!s.retry) {
      note('a stalled request offers no way to try again — the only escape is the '
         + 'back button, and the booking is still unreadable when you return');
    }
    if (s.error && !/too long|connection|network/i.test(s.message)) {
      note(`the stall message does not mention the connection: "${s.message.trim()}"`);
    }
  }

  /* ══ 2. A connection that fails outright ══════════════════════════════════
     This path always worked; it is here so that fixing (1) cannot break it. */
  {
    const s = await drive(browser, 'refused', '#/booking/EBU-PAST01');
    if (s.skeleton) note('a REFUSED request leaves the booking loading forever');
    if (!s.error) note('a refused request shows no error');
    if (!s.retry) note('a refused request offers no way to try again');
  }

  /* ══ 3. A slow connection still succeeds ══════════════════════════════════
     The deadline must be generous. A timeout that fires on a merely slow
     connection turns a working product into a broken one on exactly the phones
     this is built for. */
  {
    const s = await drive(browser, 'slow', '#/booking/EBU-PAST01');
    if (s.skeleton) note('a slow-but-alive request never finished loading');
    if (s.error) {
      note(`a request that answered in 2.5s was treated as a failure: "${s.message.trim()}" `
         + '— the deadline is too tight for a phone on mobile data');
    }
    if (!/EBU-PAST01/.test(s.text)) note(`the slow booking did not render: "${s.text}"`);
  }

  await browser.close();

  console.log(errs.length
    ? `\nISSUES:\n - ${errs.join('\n - ')}\n`
    : '\nNO ISSUES — a request that never answers becomes a sentence and a Try again '
      + 'button, a refused one still does, and a slow one still loads\n');
  process.exit(errs.length ? 1 : 0);
})().catch((e) => {
  console.error(`\nISSUES:\n - the check itself threw: ${e && e.stack}\n`);
  process.exit(1);
});
