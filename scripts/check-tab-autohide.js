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

/* A SHORTER PHONE for the behaviour loop, and the reason is worth writing down
   because the alternative looks like a product bug.

   The loop's gesture sequence ends around y=360: park at 200, twitch, then a
   real 160px drag. portal-chrome.js always shows the bar within END_ZONE (8px)
   of the end of the page, correctly — you have run out of page, hiding the
   navigation there is a dead end. So if the test screen scrolls less than
   ~360px, the drag lands in that zone and the bar shows for a reason that has
   nothing to do with the threshold being tested.

   That is exactly what happened when the account was made denser: the settings
   screen dropped to 305px of scroll at 390x700 and three assertions started
   failing at once, none of them describing anything a user would experience.
   A phone with a 590px viewport (a 360-640 Android with the URL bar showing)
   gives the runway back without pretending the page is longer than it is.
   MIN_RUNWAY is the assertion: if the screen ever gets short enough that the
   sequence cannot stay clear of both zones, this says so instead of blaming
   the code. */
const PHONE_SHORT = { viewport: { width: 390, height: 590 }, isMobile: true, hasTouch: true };
const MIN_RUNWAY = 400;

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
    /* 2.2s, not 1.3s. The worker's job screen holds a deliberate one-second
       loader before it paints anything (openJob in worker-dashboard.js), so at
       1.3s these tests were measuring a spinner: nothing to scroll, and the
       runway guard below reported the screen as too short. */
    await pg.waitForTimeout(2200);
    return { ctx, pg };
  };

  /* THE LONG SCREEN HAS TO BE ONE WITH A BAR ON IT, which is a shorter list
     than it used to be.
     `#/care` was the account's, and `#/job/j-billing` the worker's, chosen for
     runway: nineteen FAQ answers and a job in progress are the two longest
     things in the product. Both are `off` now — the shell follows the app's
     navigation, and the app pushes both — so neither has a bar to hide and
     neither can demonstrate this rule.
     The five tab destinations are what is left. MEASURED at 390x590 rather
     than guessed: client home 1164px of runway, account 387, bookings 119,
     ebupay 79, chats 0; worker home 293, earnings 148, jobs 36, chats 0. Home
     wins on both sides and is not close. Run the numbers again before moving
     this. */
  /* THE ACCOUNT ONLY, ON A PHONE, and this is a real gap rather than a
     preference. The threshold rule needs a screen that has a BAR and enough
     runway to travel; the worker's four tabs measure 293, 148, 36 and 0 pixels
     at 390x590, and the check's own guard refuses anything under 400 because
     below that it measures the end-of-page rule instead of the threshold.
     `autoHideTabs` is ONE function serving both portals, so the client's home
     exercises the same code the worker runs — what is not covered is the
     worker-specific half, which is whether the bar is there and slides, and
     check-context-chrome.js asserts that on both portals directly.
     If a worker tab ever grows past 400px of runway, put it back here. */
  for (const [who, url, worker] of [
    ['account', 'http://localhost:4601/account#/home', false],
  ]) {
    const { ctx, pg } = await open(PHONE_SHORT, url, worker);

    const scrollable = await pg.evaluate(() =>
      document.documentElement.scrollHeight - window.innerHeight);
    if (scrollable < MIN_RUNWAY) {
      note(`${who}: the test screen only scrolls ${scrollable}px — the gesture sequence ends `
         + `around y=360 and portal-chrome.js always shows the bar within 8px of the end, so `
         + `below ${MIN_RUNWAY}px this measures the end-of-page rule, not the threshold`);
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
    // PHONE_SHORT, for the same reason the behaviour loop uses it: at 700px
    // tall the settings screen scrolls 305px, and a 300px drag lands inside
    // the always-show end zone, so the setup could never hide the bar.
    const { ctx, pg } = await open(PHONE_SHORT, 'http://localhost:4601/account#/home', false);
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

  /* ══ THE BAR MUST NOT SIT ON THE LAST LINE ══════════════════════════════
     The reserved gap at the foot of the page is a number in CSS
     (--nav-h + N + safe-area) and the bar's real height is whatever the
     design makes it. Those two drift apart silently: the account's bar was
     changed to FLOAT — 12px off the bottom, taller padding, its own radius —
     while the reserved gap still matched the flush 56px bar it replaced, and
     the last line of the safety notice ended 2px above it.

     Nothing was clipped, so no screenshot review would have called it, and
     nothing overlapped, so an overlap assertion would have passed. What is
     wrong is the SPACING, so that is what is measured: scroll to the end of
     each screen and require real air between the last element and the top of
     the bar. 12px is the floor — below that the bar reads as resting on the
     text rather than floating over it. */
  {
    const MIN_CLEARANCE = 12;
    for (const [who, url, worker] of [
      ['account home', 'http://localhost:4601/account#/home', false],
      ['account bookings', 'http://localhost:4601/account#/bookings', false],
      ['account ebupay', 'http://localhost:4601/account#/ebupay', false],
      ['worker home', 'http://localhost:4602/worker/dashboard#/home', true],
    ]) {
      const { ctx, pg } = await open(PHONE, url, worker);
      // To the very bottom: the always-show-at-the-end rule means the bar is
      // guaranteed to be on screen here, which is exactly where the gap has to
      // hold.
      await pg.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await pg.waitForTimeout(450);
      const gap = await pg.evaluate(() => {
        const tabs = document.querySelector('.tabs');
        const wrap = document.querySelector('.wrap');
        if (!tabs || !wrap || !wrap.lastElementChild) return null;
        return Math.round(tabs.getBoundingClientRect().top
          - wrap.lastElementChild.getBoundingClientRect().bottom);
      });
      if (gap === null) {
        note(`${who}: could not measure the gap — no .tabs or no content in .wrap`);
      } else if (gap < MIN_CLEARANCE) {
        note(`${who}: only ${gap}px between the last element and the tab bar `
           + `(want ${MIN_CLEARANCE}+) — the reserved gap no longer matches the bar's height`);
      }
      await ctx.close();
    }
  }

  /* ══ A SHORT SCREEN has nothing to scroll away from ══════════════════════ */
  {
    /* TALL ENOUGH THAT HOME CANNOT SCROLL AT ALL. 1400 was, until Home took
       the app's layout (the live job on its own ground, the others as cards
       with air between them), at which point the "short" page scrolled and
       this tested the wrong rule. The property is unchanged: nothing to
       scroll, nothing hides. */
    const { ctx, pg } = await open(
      { viewport: { width: 390, height: 4200 }, isMobile: true, hasTouch: true },
      'http://localhost:4601/account#/home', false,
    );
    const room = await pg.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    if (room > 0) note(`Home still scrolls ${room}px at a 4200px window; this test needs a taller one`);
    await pg.evaluate(() => window.scrollBy(0, 400));
    await pg.waitForTimeout(400);
    if (await hidden(pg)) {
      note('a screen with nothing to scroll hid its tabs anyway');
    }
    await ctx.close();
  }

  /* ══ DESKTOP: the same element is a rail, and rails do not slide ═════════ */
  /* THE WORKER'S LONG SCREEN IS STILL THE JOB HERE, and that is not an
     oversight. A screen the app pushes sheds both bars ON A PHONE and KEEPS
     the rail on a desktop — nothing is competing for the space there — so a
     job page is both the longest thing the worker portal has and a legitimate
     place to prove a rail does not slide. */
  for (const [who, url, worker] of [
    ['account', 'http://localhost:4601/account#/home', false],
    ['worker', 'http://localhost:4602/worker/dashboard#/job/j-billing', true],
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
    // 590px tall, not 700: see PHONE_SHORT. The setup below has to actually
    // hide the bar before rotation can prove anything about a stranded rail.
    const ctx = await browser.newContext({ viewport: { width: 390, height: 590 }, isMobile: true, hasTouch: true });
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => pageErrs.push(e.message));
    await pg.goto('http://localhost:4601/account#/home', { waitUntil: 'domcontentloaded' });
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
