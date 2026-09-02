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
 *   1. NO CORNER RADIUS. Not on avatars, not on tags, not on buttons, not on
 *      the switch. One exception, the same one the app makes: the client's own
 *      profile photo is a circle, because a face is not a container.
 *   2. NO SHADOWS, NO GRADIENT FILLS. Separation is a hairline, a rule, or
 *      air. One exception: the account masthead's gold wash, which earns its
 *      place by doing what a card would otherwise do — marking the top of the
 *      section without drawing a box around it.
 *
 * A design rule nobody can measure is a preference, and this one has a
 * specific way of rotting. `portal.css` has a shared layer under a Swiss layer
 * scoped to `[data-portal]`; every radius in the shared layer reads a
 * `--radius-*` token and the Swiss scope sets all of them to 0, so a portal
 * squares in one move. The failure mode is a component that HARDCODES
 * `border-radius: 8px` instead of reading a token: it is invisible in review
 * and it is the one rounded thing on the screen.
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
  '#/home', '#/jobs', '#/earnings', '#/account',
  '#/id', '#/chats', '#/chat/job-remote', '#/notifications', '#/payout',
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
const ROUND_OK = [
  // Rule 1's single exception, and the app makes the same one. Everything else
  // here is a CONTAINER — a tag, a tile, a button — which a rectangle
  // describes honestly. A face is not a container, and a square portrait of
  // yourself reads as an ID card rather than as you.
  '.band .avatar-wrap', '.band .avatar', '.band .avatar-edit-badge',
  '.ident .avatar-wrap', '.ident .avatar', '.ident .avatar-edit-badge',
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
const GRADIENT_OK = ['.band', '.ident', '.pro-hero', 'select'];

const problems = [];

(async () => {
  const browser = await chromium.launch({ executablePath: EXEC });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`page error: ${e.message || e}`));

  const audit = async (label, on) => {
    const found = await (on || page).evaluate(({ roundOk, gradOk }) => {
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

        // ── Rule 1 ──
        const radii = [cs.borderTopLeftRadius, cs.borderTopRightRadius,
          cs.borderBottomLeftRadius, cs.borderBottomRightRadius];
        const round = radii.some((r) => r && r !== '0px' && parseFloat(r) > 0);
        if (round && !excused(el, roundOk)) {
          out.push(`ROUND  ${nameOf(el)} — ${radii.join(' ')}`);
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
    }, { roundOk: ROUND_OK, gradOk: GRADIENT_OK });

    found.forEach((f) => problems.push(`${label}  ${f}`));
  };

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
    console.log('\n  RULE 1 (no corner radius) or RULE 2 (no shadows, no gradient');
    console.log('  fills) is broken. Either the element should read a --radius-*');
    console.log('  token instead of hardcoding one, or it is a genuine exception');
    console.log('  and belongs in ROUND_OK / GRADIENT_OK with its reason.\n');
    console.log('   - ' + [...new Set(problems)].join('\n   - ') + '\n');
    process.exit(1);
  }
  console.log('\n  Swiss OK — nothing rounded, shadowed or gradient-filled across');
  console.log(`  ${HASHES.length} account screens, ${PAGES.length} auth pages,`);
  console.log(`  ${WORKER_HASHES.length} worker screens and ${WORKER_PAGES.length} worker sign-in page,`);
  console.log('  bar the documented exceptions.\n');
})();
