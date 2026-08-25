// The bottom tabs get out of the way while you read — driven by real scrolling.
//
// The X pattern: scroll down and the bar slides away, scroll up and it comes
// straight back. Easy to describe, and every one of its edge cases is a way to
// make the bar feel broken rather than clever. So each rule gets an assertion:
//
//   · down hides, up shows                the whole point
//   · a twitch does nothing               a thumb resting on the glass, or iOS
//                                         momentum wobbling a couple of pixels,
//                                         must not flicker it in and out
//   · the top always shows it             where you arrive and where you decide
//                                         where to go next
//   · the bottom always shows it          you have run out of page; hiding
//                                         navigation there is a dead end
//   · a short page never hides it         nothing to scroll away from
//   · desktop never hides it              past 900px the same element is a
//                                         persistent left rail
//   · it moves by TRANSFORM                 not height, not bottom — anything
//                                         that reflows makes the text you are
//                                         reading jump
//   · the content does not move           the reserved gap stays reserved
//
// Run: node scripts/check-tab-autohide.js     (needs 4601 + 4602)

const { chromium } = require('playwright-core');

const PHONE = { viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true };
const DESK = { viewport: { width: 1280, height: 860 } };

/** Scroll in steps, the way a thumb does — one jump is not a gesture. */
async function drag(pg, totalPx, steps = 8) {
  const step = Math.round(totalPx / steps);
  for (let i = 0; i < steps; i += 1) {
    await pg.evaluate((d) => window.scrollBy(0, d), step);
    await pg.waitForTimeout(40);
  }
  await pg.waitForTimeout(420);   // let the 260ms transition land
}

const hidden = (pg) => pg.evaluate(() => document.body.classList.contains('tabs-hidden'));

/** Where the bar actually is on screen, which is the only thing a user sees. */
const barTop = (pg) => pg.evaluate(() => {
  const t = document.querySelector('.tabs');
  return t ? Math.round(t.getBoundingClientRect().top) : null;
});

(async () => {
  const errs = [];
  const note = (m) => errs.push(m);
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium',
  });
  const pageErrs = [];

  const open = async (ctxOpts, url, worker) => {
    const ctx = await browser.newContext(ctxOpts);
    if (worker) {
      await ctx.addInitScript(() => {
        try { localStorage.setItem('ebutech_worker_token', 'stub-token'); } catch (e) {}
      });
    }
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => pageErrs.push(e.message));
    await pg.goto(url, { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1300);
    return { ctx, pg };
  };

  for (const [who, url, worker] of [
    ['account', 'http://localhost:4601/account#/account', false],
    ['worker', 'http://localhost:4602/worker/dashboard#/jobs', true],
  ]) {
    const { ctx, pg } = await open(PHONE, url, worker);

    const scrollable = await pg.evaluate(() =>
      document.documentElement.scrollHeight - window.innerHeight);
    if (scrollable < 300) {
      note(`${who}: the test screen only scrolls ${scrollable}px — too short to prove anything`);
      await ctx.close();
      continue;
    }

    /* ── It starts visible ── */
    if (await hidden(pg)) note(`${who}: the tabs start hidden before any scrolling`);
    const restingTop = await barTop(pg);

    /* ── A twitch must NOT hide it ──
       AWAY FROM THE TOP, which is the whole point. The first version nudged
       6px from y=0 — inside the always-show top zone, so the bar stayed for a
       reason that had nothing to do with the threshold. It passed with the
       threshold set to zero, which is to say it tested nothing.

       Getting away from the top takes three moves, not one. Jumping straight
       to y=140 is a 140px delta in a single frame, which is a fast flick and
       correctly hides the bar — so: jump down, scroll back up to bring it
       back, settle, and only then twitch. */
    await pg.evaluate(() => window.scrollTo(0, 200));
    await pg.waitForTimeout(400);
    await drag(pg, -40, 4);                      // back up: the bar returns
    await pg.waitForTimeout(300);
    const parked = await pg.evaluate(() => Math.round(window.scrollY));
    if (parked <= 24) note(`${who}: twitch test parked at y=${parked}, still inside the top zone`);
    if (await hidden(pg)) note(`${who}: scrolling back up did not restore the tabs before the twitch test`);

    await drag(pg, 6, 3);
    if (await hidden(pg)) {
      note(`${who}: a 6px nudge hid the tabs — a thumb resting on the glass, or iOS `
         + 'momentum wobbling a couple of pixels, will flicker the bar in and out');
    }

    /* ── A real scroll down hides it ── */
    await drag(pg, 160);
    if (!(await hidden(pg))) note(`${who}: scrolling down did not hide the tabs`);

    // And it moved by transform: off the bottom, not shrunk in place.
    const goneTop = await barTop(pg);
    if (goneTop !== null && restingTop !== null && goneTop <= restingTop + 20) {
      note(`${who}: the bar is marked hidden but is still at y=${goneTop} (resting ${restingTop}) `
         + '— it is not actually moving off screen');
    }
    const how = await pg.evaluate(() => {
      const cs = getComputedStyle(document.querySelector('.tabs'));
      return { transform: cs.transform, transition: cs.transition };
    });
    if (how.transform === 'none') {
      note(`${who}: hidden without a transform — if it hides by height or bottom, `
         + 'the page reflows and the text being read jumps');
    }
    if (!/transform/.test(how.transition)) {
      note(`${who}: no transform transition, so it will snap rather than slide (${how.transition})`);
    }

    /* ── Scrolling up brings it straight back ── */
    await drag(pg, -180, 6);
    if (await hidden(pg)) note(`${who}: scrolling up did not bring the tabs back`);

    /* ── The very top always shows it ── */
    await drag(pg, 400);
    await pg.evaluate(() => window.scrollTo(0, 0));
    await pg.waitForTimeout(450);
    if (await hidden(pg)) note(`${who}: the tabs are hidden at the top of the page`);

    /* ── The very bottom always shows it ── */
    await pg.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await pg.waitForTimeout(500);
    if (await hidden(pg)) {
      note(`${who}: the tabs stay hidden at the BOTTOM of the page — there is nothing `
         + 'further to scroll for, so that leaves someone at a dead end with no navigation');
    }

    /* ── The content underneath must not move ── */
    await pg.evaluate(() => window.scrollTo(0, 0));
    await pg.waitForTimeout(400);
    const before = await pg.evaluate(() => {
      const c = document.querySelector('.wrap .card, .wrap .group, .wrap');
      return c ? Math.round(c.getBoundingClientRect().height) : 0;
    });
    await drag(pg, 260);
    const after = await pg.evaluate(() => {
      const c = document.querySelector('.wrap .card, .wrap .group, .wrap');
      return c ? Math.round(c.getBoundingClientRect().height) : 0;
    });
    if (Math.abs(after - before) > 1) {
      note(`${who}: the content resized when the bar hid (${before} → ${after}px) — `
         + 'the reserved gap must stay reserved or the page jumps');
    }

    await ctx.close();
  }

  /* ══ CHANGING SCREEN puts it back ════════════════════════════════════════
     A PROPERTY test, not a mechanism test, and the distinction matters here.

     Deleting the hashchange reset in portal-chrome.js does not make this fail,
     and that is not a flaw in the assertion — it is the truth about the code.
     Every view change currently re-renders at the top of an unscrollable
     screen, so the top-zone rule and the short-page rule each already
     guarantee it. Three things hold the property up and this checks the
     property, so it keeps holding if any one of them is rewritten.

     What it must NOT do is claim to verify the reset. It does not. */
  {
    const { ctx, pg } = await open(PHONE, 'http://localhost:4601/account#/account', false);
    await drag(pg, 300);
    if (!(await hidden(pg))) note('screen-change setup: could not get the bar hidden first');

    await pg.evaluate(() => { location.hash = '#/bookings'; });
    await pg.waitForTimeout(700);
    if (await hidden(pg)) {
      note('changing screen left the tabs hidden — you arrive somewhere new with the '
         + 'navigation already gone, from a scroll you did on the previous screen');
    }
    await ctx.close();
  }

  /* ══ A SHORT SCREEN has nothing to scroll away from ══════════════════════ */
  {
    const { ctx, pg } = await open(
      { viewport: { width: 390, height: 1400 }, isMobile: true, hasTouch: true },
      'http://localhost:4601/account#/home', false,
    );
    // A tall viewport makes the screen unscrollable; the bar must simply stay.
    await pg.evaluate(() => window.scrollBy(0, 400));
    await pg.waitForTimeout(400);
    if (await hidden(pg)) {
      note('a screen with nothing to scroll hid its tabs anyway');
    }
    await ctx.close();
  }

  /* ══ DESKTOP: the same element is a rail, and rails do not slide ═════════ */
  for (const [who, url, worker] of [
    ['account', 'http://localhost:4601/account#/account', false],
    ['worker', 'http://localhost:4602/worker/dashboard#/jobs', true],
  ]) {
    const { ctx, pg } = await open(DESK, url, worker);

    // TO THE MIDDLE, not the end. A desktop screen only scrolls ~220px, so the
    // first version's 500px drag landed at the bottom — where the
    // always-show-at-the-end rule keeps the bar visible for a reason that has
    // nothing to do with the desktop guard. It passed with the guard deleted.
    const max = await pg.evaluate(() =>
      document.documentElement.scrollHeight - window.innerHeight);
    if (max < 60) {
      note(`${who} desktop: only ${max}px of scroll — not enough to prove the rail stays put`);
    } else {
      await drag(pg, Math.round(max / 2));
      const at = await pg.evaluate(() => Math.round(window.scrollY));
      if (at <= 24 || at >= max - 8) {
        note(`${who} desktop: ended at y=${at} of ${max} — inside a zone that always shows `
           + 'the bar, so this proves nothing about the desktop guard');
      }
      if (await hidden(pg)) {
        note(`${who} desktop: the left rail hid on scroll — it is persistent navigation`);
      }
    }
    const t = await pg.evaluate(() => {
      const el = document.querySelector('.tabs');
      return el ? getComputedStyle(el).transform : 'missing';
    });
    if (t !== 'none' && t !== 'matrix(1, 0, 0, 1, 0, 0)') {
      note(`${who} desktop: the rail carries a transform (${t}) — it should never move`);
    }
    await ctx.close();
  }

  /* ══ A ROTATED TABLET must not strand a translated rail ══════════════════ */
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true });
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => pageErrs.push(e.message));
    await pg.goto('http://localhost:4601/account#/account', { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1300);
    await drag(pg, 300);                       // hide it as a phone
    if (!(await hidden(pg))) note('rotation setup: could not get the bar hidden first');
    await pg.setViewportSize({ width: 1280, height: 860 });   // now it is a rail
    await pg.waitForTimeout(500);
    if (await hidden(pg)) {
      note('rotating a tablet from portrait to landscape left the left rail translated '
         + 'off screen — the bar was hidden when the layout became a rail');
    }
    const railX = await pg.evaluate(() => {
      const el = document.querySelector('.tabs');
      return el ? Math.round(el.getBoundingClientRect().left) : null;
    });
    if (railX !== 0) note(`after rotation the rail sits at x=${railX}, expected 0`);
    await ctx.close();
  }

  await browser.close();
  if (pageErrs.length) note('page errors: ' + [...new Set(pageErrs)].slice(0, 3).join(' | '));

  console.log(errs.length ? '\nISSUES:\n - ' + errs.join('\n - ') + '\n'
                          : '\nNO ISSUES — the tabs get out of the way and come back\n');
  process.exit(errs.length ? 1 : 0);
})();
