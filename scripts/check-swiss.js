#!/usr/bin/env node
/**
 * check-swiss.js — are the first two design rules actually true?
 *
 * WHY THIS EXISTS
 * ---------------
 * BOTH SIGNED-IN PORTALS — the customer account and the worker portal — run
 * the same Swiss system as the mobile app, and two of its four rules are
 * absolute enough to be machine-checkable:
 *
 *   1. EVERY CORNER COMES FROM THE SCALE, and only where there is a corner.
 *      `--radius-*` in the `[data-portal]` block hold the only six curves the
 *      portals use, and they are the same six numbers as `radius` in the app's
 *      src/theme.ts. A painted radius that is not one of them is a hardcoded
 *      one. And a FULL-BLEED band — an element as wide as the viewport —
 *      stays square: it has no corner of its own, so a curve there lands
 *      inside the device's edge and reads as a notch cut out of it.
 *
 *      One exception, the same one the app makes: the client's own profile
 *      photo is a circle, because a face is not a container.
 *   2. NO SHADOWS, NO GRADIENT FILLS. Separation is a hairline, a rule, or
 *      air. One exception: the account masthead's gold wash, which earns its
 *      place by doing what a card would otherwise do — marking the top of the
 *      section without drawing a box around it.
 *
 * A design rule nobody can measure is a preference, and this one has a
 * specific way of rotting. `portal.css` has a shared layer under a Swiss layer
 * scoped to `[data-portal]`; every radius in the shared layer reads a
 * `--radius-*` token and the Swiss scope defines them, so the whole portal
 * moves in one edit. The failure mode is a component that HARDCODES
 * `border-radius: 8px` instead of reading a token: it sits at its own value
 * while everything around it follows the tokens, it is invisible in review,
 * and it is the one wrong-shaped thing on the screen.
 *
 * THIS CHECK USED TO REFUSE EVERY RADIUS, because rule 1 used to be "no corner
 * radius, anywhere" and the tokens were all `0`. The rule is a scale now and
 * the check is pointed at the new values rather than deleted, because the
 * thing worth guarding never changed: every corner in the portal comes from
 * one small agreed set, and that set is shared with the app.
 *
 * BOTH PORTALS, because the worker's came across second and the whole reason
 * for widening the scope rather than copying the layer was that one design
 * cannot drift from itself. Checking only the account would let the worker
 * portal rot silently, which is the exact situation this replaced.
 *
 * COMPUTED STYLES, NOT CSS TEXT. Reading portal.css for `border-radius` would
 * miss exactly the case that matters — a rule in the shared layer above,
 * inherited into the account scope, which no amount of grepping the account
 * layer can see. So this walks every rendered element on every account screen
 * and asks the browser what it actually painted.
 *
 * Run: sh scripts/stubs.sh && node scripts/check-swiss.js
 */
const path = require('path');
const { chromium } = require('playwright-core');

const BASE = process.env.ACCOUNT_BASE || 'http://localhost:4601/account';
const ORIGIN = BASE.replace(/\/account$/, '');
const WORKER = process.env.WORKER_BASE || 'http://localhost:4602/worker/dashboard';
const WORKER_ORIGIN = WORKER.replace(/\/worker\/dashboard$/, '');
const EXEC = process.env.CHROMIUM || '/opt/pw-browsers/chromium';

/** Every worker screen, plus its sign-in page. A SEEDED TOKEN IS NOT
 *  OPTIONAL: without one every screen is the same sign-in page, and a run
 *  that audits six copies of one page will happily report all six as clean. */
const WORKER_HASHES = [
  '#/home', '#/jobs', '#/earnings', '#/chats', '#/chat/job-remote',
  /* Reached from the drawer behind the worker's portrait rather than from the
     bar. `#/account` is kept alongside `#/profile` because links to the old
     path are loose in the world and a renamed path must never dead-end. */
  '#/profile', '#/account', '#/settings',
  '#/id', '#/notifications', '#/payout',
];
const WORKER_PAGES = ['/worker'];

/** Every account screen, plus the four auth pages, which are the same design. */
const HASHES = [
  '#/home', '#/bookings', '#/account', '#/book', '#/profile', '#/addresses',
  '#/notifications', '#/security', '#/chats', '#/chat/EBU-WEB001', '#/alerts',
  // Browse, one category, and search — the three screens that used to be
  // one shortcut straight to the booking form.
  '#/categories', '#/category/cat-web', '#/search',
  // The professional's screen, reached from a chat header.
  '#/pro/EBU-WEB001',
  '#/booking/EBU-ROAD01', '#/booking/EBU-DOOR01', '#/booking/EBU-BILL01',
  '#/booking/EBU-RATE01', '#/booking/EBU-PAST01', '#/booking/EBU-WEB001',
];
const PAGES = ['/login', '/create-account', '/forgot-password', '/verify-email'];

/* THE EXCEPTIONS, each with the reason it is one. Anything round or shadowed
   that is not on this list is a finding. Adding to it is a claim you have to
   justify — that is the whole value of the list. */
/* THE SIX NUMBERS, ascending. Duplicated from portal.css on purpose: a check
   that reads its expectation out of the file it is checking asserts only that
   the file agrees with itself. The portal is cross-checked against these at
   runtime below, and the APP's scripts/check-swiss.js asserts the same six
   against both src/theme.ts and this stylesheet — so a number can only move
   if all three are changed together, which is the point. */
const SCALE = [4, 10, 14, 20, 24, 999];

const ROUND_OK = [
  // Rule 1's single exception, and the app makes the same one. Everything else
  // here is a CONTAINER — a tag, a tile, a button — which a rectangle
  // describes honestly. A face is not a container, and a square portrait of
  // yourself reads as an ID card rather than as you.
  // One profile face for both portals (EbuPortal.profileFace): the ring, the
  // photo or initials in it, the camera badge, the ring that fills on upload.
  '.ph-face', '.ph-face img', '.ph-face .ph-initials', '.ph-cam > span', '.ph-ring',
  // The pulse that marks a live job, and the unread dot on a conversation.
  // A 6px dot is a dot; squaring it makes it a speck of dust.
  '.dot', '.chat-dot',
  // A loading spinner is a circle because it rotates. There is no square
  // spinner that reads as one.
  '.auth-spinner',
  // Google's mark is theirs, their brand guidelines fix it, and the <svg>
  // paths inside it are not ours to reshape.
  '.auth-google svg', '.auth-google svg *',
];

/* THE IDENTITY WASH — one construction, on the screens that are about a
   person. A gold gradient falling out of the top of the block, earning its
   place by doing what a card would otherwise do: marking the top of the
   section without drawing a box around it.

   It is on the account masthead (you) and the professional's screen (them),
   and it is the same recipe both times rather than two separate exceptions.
   If a third screen wants it, that is a sign the construction is now part of
   the system and this comment should say so — not a reason to keep extending
   a list of one-offs.

   Plus the <select> arrow, which is a background-image because a wrapper
   element would be one more node to keep aligned with a control the browser
   owns, and which is a data: URI rather than a gradient in spirit. */
const GRADIENT_OK = ['.ph-cover', '.ident', '.pro-hero', 'select'];

const problems = [];

(async () => {
  const browser = await chromium.launch({ executablePath: EXEC });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`page error: ${e.message || e}`));

  const audit = async (label, on) => {
    const found = await (on || page).evaluate(({ roundOk, gradOk, scale }) => {
      const out = [];
      const nameOf = (el) => el.tagName.toLowerCase()
        + (el.id ? `#${el.id}` : '')
        + (el.className && typeof el.className === 'string'
          ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : '');

      const excused = (el, list) => list.some((sel) => {
        try { return el.matches(sel) || !!el.closest(sel); } catch { return false; }
      });

      document.querySelectorAll('*').forEach((el) => {
        // Only what is actually painted. A hidden element cannot break a
        // design, and auditing them would flag every alternate state at once.
        if (!el.offsetParent && el !== document.body) return;
        const cs = getComputedStyle(el);

        // ── Rule 1a: the value is on the scale ──
        const radii = [cs.borderTopLeftRadius, cs.borderTopRightRadius,
          cs.borderBottomLeftRadius, cs.borderBottomRightRadius];
        /* A pill is authored as 999px and the browser paints it clamped to
           half the box, so the COMPUTED value is whatever fits — never 999.
           `overflow: hidden` and percentages do the same. So a radius counts
           as on-scale when it matches a token OR is at least the largest one:
           anything that big is a pill by construction and cannot be a stray
           `8px`, which is the failure this rule exists to catch. */
        const onScale = (r) => {
          if (!r) return true;
          const v = parseFloat(r);
          if (!(v > 0)) return true;
          if (/%/.test(r)) return true;           // a circle; roundOk gates those
          return scale.includes(v) || v >= scale[scale.length - 1];
        };
        const offScale = radii.filter((r) => !onScale(r));
        if (offScale.length && !excused(el, roundOk)) {
          out.push(`OFF-SCALE  ${nameOf(el)} — ${radii.join(' ')} `
            + `(the scale is ${scale.join(', ')})`);
        }

        /* ── Rule 1b: a full-bleed band has no corner to curve ──
           An element painted as wide as the viewport touches both edges of the
           screen, so a curve on it lands a few pixels inside the device's own
           edge: it does not soften the block, it cuts a notch out of the
           screen. This is measured rather than listed, which is the version
           the app cannot have — there is no viewport to measure against in a
           source scan, so the app keeps a registry instead. */
        const round = radii.some((r) => r && parseFloat(r) > 0);
        if (round && !excused(el, roundOk)) {
          const w = el.getBoundingClientRect().width;
          /* Within a pixel of the viewport, and actually a block rather than a
             wrapper with nothing painted on it — a transparent full-width
             container inherits nothing visible from its radius. */
          const paints = cs.backgroundColor !== 'rgba(0, 0, 0, 0)'
            || parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderBottomWidth) > 0;
          if (paints && w >= innerWidth - 1) {
            out.push(`FULL-BLEED ROUND  ${nameOf(el)} — ${Math.round(w)}px wide `
              + `on a ${innerWidth}px viewport, radius ${radii[0]}`);
          }
        }

        // ── Rule 2 ──
        if (cs.boxShadow && cs.boxShadow !== 'none') {
          out.push(`SHADOW ${nameOf(el)} — ${cs.boxShadow}`);
        }
        if (/gradient/.test(cs.backgroundImage) && !excused(el, gradOk)) {
          out.push(`FILL   ${nameOf(el)} — ${cs.backgroundImage.slice(0, 70)}`);
        }
      });
      // One line per distinct finding: twelve identical rows of a list is one
      // bug, and printing it twelve times buries the other eleven.
      return [...new Set(out)];
    }, { roundOk: ROUND_OK, gradOk: GRADIENT_OK, scale: SCALE });

    found.forEach((f) => problems.push(`${label}  ${f}`));
  };

  /* THE TOKENS THE PORTAL ACTUALLY DEFINES, read off the live page. If these
     have drifted from SCALE, every "on-scale" verdict below is measured
     against the wrong ruler and the audit is worthless — so it is checked once,
     first, rather than trusted. */
  await page.goto(BASE + HASHES[0], { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(700);
  {
    const tokens = await page.evaluate(() => {
      const el = document.querySelector('[data-portal]') || document.documentElement;
      const cs = getComputedStyle(el);
      return ['xs', 'sm', 'md', 'lg', 'xl', 'pill']
        .map((k) => parseFloat(cs.getPropertyValue(`--radius-${k}`)));
    });
    const same = tokens.length === SCALE.length
      && tokens.every((v, i) => v === SCALE[i]);
    if (!same) {
      problems.push(`the portal defines --radius-* as ${tokens.join(', ')} but this `
        + `check expects ${SCALE.join(', ')}. Move both, and src/theme.ts in the `
        + 'app, or the two surfaces show a client different amounts of curve.');
    }
  }

  for (const hash of HASHES) {
    await page.goto(BASE + hash, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(700);
    await audit(hash);
  }
  for (const p of PAGES) {
    await page.goto(ORIGIN + p, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);
    await audit(p);
  }
  await ctx.close();

  // ── The worker portal, in its own context so the token is seeded ──
  const wctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  });
  await wctx.addInitScript(() => {
    try { localStorage.setItem('ebutech_worker_token', 'stub-token'); } catch (e) { /* private mode */ }
  });
  const wpage = await wctx.newPage();
  wpage.on('pageerror', (e) => problems.push(`page error: ${e.message || e}`));

  for (const hash of WORKER_HASHES) {
    await wpage.goto(WORKER + hash, { waitUntil: 'domcontentloaded' });
    await wpage.waitForTimeout(700);
    /* The seeded token has to have taken, or the audit is auditing a sign-in
       page. The tab bar is the tell: it is only rendered once a session
       exists, and the sign-in page has none. */
    const signedIn = await wpage.$$eval('.tabs .tab', (els) => els.length > 0);
    if (!signedIn) {
      problems.push(`worker ${hash}  NOT SIGNED IN — nothing below this proves anything`);
    }
    await audit(`worker ${hash}`, wpage);
  }
  for (const p of WORKER_PAGES) {
    await wpage.goto(WORKER_ORIGIN + p, { waitUntil: 'domcontentloaded' });
    await wpage.waitForTimeout(500);
    await audit(`worker ${p}`, wpage);
  }

  await browser.close();

  if (problems.length) {
    console.log('\n  RULE 1 (the radius scale, and no curve on a full-bleed band)');
    console.log('  or RULE 2 (no shadows, no gradient fills) is broken. Either the');
    console.log('  element should read a --radius-* token instead of hardcoding one,');
    console.log('  or it spans the screen and should carry no radius at all, or it');
    console.log('  is a genuine exception and belongs in ROUND_OK / GRADIENT_OK with');
    console.log('  its reason.\n');
    console.log('   - ' + [...new Set(problems)].join('\n   - ') + '\n');
    process.exit(1);
  }
  console.log('\n  Swiss OK — every corner on the scale, no curve on a full-bleed');
  console.log('  band, nothing shadowed or gradient-filled across');
  console.log(`  ${HASHES.length} account screens, ${PAGES.length} auth pages,`);
  console.log(`  ${WORKER_HASHES.length} worker screens and ${WORKER_PAGES.length} worker sign-in page,`);
  console.log('  bar the documented exceptions.\n');
})();
