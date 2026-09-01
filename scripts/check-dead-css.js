#!/usr/bin/env node
/**
 * check-dead-css.js — does every rule in the account gloss actually hit anything?
 *
 * WHY THIS EXISTS
 * ---------------
 * A design layer is written against markup you are holding in your head, and
 * the two drift. Two ways it went wrong here, both invisible:
 *
 *   1. A CLASS THAT DOES NOT EXIST. `.screen-sub` was styled for the booking
 *      detail's subtitle; the subtitle has no such class. The rule was valid
 *      CSS, applied to nothing, and the screen just quietly kept the old look.
 *   2. A SELECTOR THAT IS TOO SPECIFIC. `.pill-stage[data-stage]` coloured
 *      every lifecycle stage — except the customer account's stagePill() never
 *      sets data-stage, so the whole lifecycle rendered in one grey. En route,
 *      at your door and paid looked identical, and nothing anywhere failed.
 *
 * Neither shows up in a screenshot review, because what you see is a plausible
 * screen. So: walk every rule scoped to [data-portal="account"], visit every
 * account screen, and report any selector that never matches an element.
 *
 * IT CANNOT BE A HARD FAILURE for every miss. Some rules are legitimately
 * state-dependent — an error card, a disabled control, a stage this fixture
 * does not reach. Those are listed under EXPECTED_UNMATCHED with the reason,
 * so an unexplained miss stands out and an explained one does not rot into
 * noise. Adding a selector to that list is a claim you have to justify.
 *
 * Run: node scripts/check-dead-css.js   (needs the account stub on 4601)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const CSS = path.join(__dirname, '..', 'public', 'portal.css');
const BASE = process.env.ACCOUNT_BASE || 'http://localhost:4601/account';
const EXEC = process.env.CHROMIUM || '/opt/pw-browsers/chromium';

/* Every screen the account can show, including the states the fixture only
   reaches through a code. A rule can only be proven live if something renders
   the markup it targets.

   A ROUTE IS NOT A STATE. Home alone is three different screens depending on
   how many jobs are running — a rail of cards, one job with the ETA as the
   headline, or the idle "what do you need done today?" sheet — and walking the
   route once only ever proves one of them. The first version did exactly that
   and reported the whole idle sheet as dead CSS. `setup` drives the fixture
   into the state the screen needs before it is measured. */
const SCREENS = [
  '#/home', '#/bookings', '#/account', '#/book',
  '#/categories', '#/category/cat-web', '#/search', '#/pro/EBU-WEB001',
  '#/profile', '#/addresses', '#/notifications', '#/security',
  '#/chats',
  // THE OPEN CONVERSATION, not just the inbox. Sweeping only '#/chats' proves
  // the list and nothing else, so every rule for a message bubble, the thread
  // header and the composer came back as dead CSS — twenty-odd findings for a
  // screen the sweep simply never opened.
  '#/chat/EBU-WEB001',
  '#/alerts',
  '#/booking/EBU-ROAD01',   // en route: ETA, travel line
  '#/booking/EBU-DOOR01',   // arrived: the arrival code
  '#/booking/EBU-BILL01',   // awaiting payment: transfer + card
  '#/booking/EBU-RATE01',   // completed: the rating form
  '#/booking/EBU-WAIT01',   // requested: no worker assigned
  '#/booking/EBU-PAST01',   // closed
  '#/booking/EBU-WEB001',   // remote, in progress
];

/* The four client auth pages. Same design, same scope, different shell — see
   views/partials/auth-shell-head.ejs for why they left the marketing one. */
const AUTH_PAGES = ['/login', '/create-account', '/forgot-password', '/verify-email'];

/* [hash, setup] — setup runs against the stub's control endpoints first. */
const STATES = [
  ['#/home', '/__live/3'],   // several jobs: the hero plus live rows
  ['#/home', '/__live/1'],   // one job: the ETA headline, the pro row, the CTA
  ['#/home', '/__live/0'],   // idle: the search, the category tiles, book again
  ['#/bookings', '/__live/0'],  // Past has content when nothing is live
  /* AT THE DOOR. The hero renders differently per stage and only the FIRST
     live booking is ever the hero, so travelling was the only one a sweep
     ever saw. This is the two minutes that matter most to a client — the
     headline and the arrival-code cue — and it read as dead CSS. */
  /* /__live is STICKY, so this needs its own reset first. Without it these
     three ran with the live count still at 0 from the row above, Home had no
     hero to retype, and the arrival cue stayed invisible — a state set two
     lines earlier quietly deciding the answer here. */
  ['#/home', '/__live/all'],
  ['#/home', '/__stage/arrived'],
  ['#/home', '/__stage/reset'],
  /* The verify-email prompt: what every new client sees until they click the
     link in their inbox. The fixture's client is verified, so nothing on any
     swept screen rendered it. */
  ['#/home', '/__unverified/1'],
  ['#/home', '/__unverified/0'],
];

/* Selectors that are allowed to match nothing, each with the state that would
   bring it to life. Anything not on this list and not matched is a finding. */
const EXPECTED_UNMATCHED = new Map([
  ['[data-portal="account"] .btn:hover', 'hover state'],

  ['[data-portal="account"] .tab[aria-selected="true"]', 'set at runtime by render()'],
  ['[data-portal="account"] body.tabs-hidden .tabs', 'only while scrolled down'],
  ['[data-portal="account"] .jc-rail-x::-webkit-scrollbar', 'pseudo-element'],
  // querySelector cannot return a pseudo-element, so these can never match
  // however real they are. Both are the ambient washes behind the account.
  ['[data-portal="account"] body::before', 'pseudo-element'],
  ['[data-portal="account"] body::after', 'pseudo-element'],
  ['[data-portal="account"] .band::after', 'pseudo-element'],
  ['[data-portal="account"] .sheet::before', 'pseudo-element'],
  ['[data-portal="account"] .sheet > *', 'child combinator on a rendered parent'],
  ['[data-portal="account"] .isearch:hover', 'hover state'],
  ['[data-portal="account"] .cat:hover', 'hover state'],
  ['[data-portal="account"] .row-b:hover', 'hover state'],
  ['[data-portal="account"] .jc:hover', 'hover state'],
  // Shown only to a client whose email is not confirmed; the fixture's is.
  ['[data-portal="account"] .vchip-off', 'unverified email only'],

  /* ── Added with the Swiss layer ──────────────────────────────────────────
     Everything below is a state a passive sweep cannot enter, a pseudo-element
     querySelector can never return, or a deliberate guard. Anything NOT here
     and unmatched is still a finding — that is the whole value of the list, so
     each line owes a reason you could argue with. */

  // Pointer and keyboard states. Nothing is hovered, focused or pressed
  // during a sweep, and simulating all three on every control would be a
  // browser-behaviour test, not a dead-CSS one.
  ['[data-portal="account"] :focus-visible', 'keyboard focus only'],
  ['[data-portal="account"] .icon-btn:hover', 'hover state'],
  ['[data-portal="account"] .icon-btn:active', 'active state'],
  ['[data-portal="account"] .btn:active', 'active state'],
  ['[data-portal="account"] .btn-quiet:hover', 'hover state'],
  ['[data-portal="account"] .row:hover', 'hover state'],
  ['[data-portal="account"] .row:active', 'active state'],
  ['[data-portal="account"] .row-b:hover', 'hover state'],
  ['[data-portal="account"] .chat-row:hover', 'hover state'],
  ['[data-portal="account"] .lrow:hover', 'hover state'],
  ['[data-portal="account"] .prompt:hover', 'hover state'],
  ['[data-portal="account"] .chat-input:focus', 'focus state'],
  ['[data-portal="account"] .tab:hover', 'hover state'],
  ['[data-portal="account"] .rail-toggle:hover', 'hover state'],
  ['[data-portal="account"] ::placeholder', 'pseudo-element'],
  ['[data-portal="account"] .dot::after', 'pseudo-element'],
  ['[data-portal="account"] .tab[aria-selected="true"]::before', 'pseudo-element'],
  ['[data-portal="account"] .group-body .row + .row::before', 'pseudo-element'],

  // Transient or failure states the fixture never reaches.
  ['[data-portal="account"] .btn.is-busy', 'only while a request is in flight'],
  ['[data-portal="account"] .btn[disabled]', 'only while a request is in flight'],
  // The duty switch on the booking form starts OFF, and a passive sweep never
  // flips it. `.duty-knob` itself is proven; only the ON state is unreachable.
  ['[data-portal="account"] .duty.is-on .duty-knob', 'the address toggle starts off'],
  ['[data-portal="account"] .skeleton', 'only before the first response lands'],
  ['[data-portal="account"] .skeleton-card', 'only before the first response lands'],
  ['[data-portal="account"] .field-error', 'only after a failed validation'],
  ['[data-portal="account"] .msg-failed', 'only when a send fails'],
  ['[data-portal="account"] .msg-retry', 'only when a send fails'],
  ['[data-portal="account"] .avatar.is-pending', 'only before a worker is assigned'],
  ['[data-portal="account"] .rw-ava.is-pending', 'only before a worker is assigned'],
  ['[data-portal="account"] .chat-row.is-open', 'two-pane desktop only; this sweep is 390px'],
  ['[data-portal="account"] .chat-closed-bar', 'only on a finished job'],

  // Variants no current screen uses, kept because the vocabulary is shared
  // with the app and the next screen to need one should not reinvent it.
  ['[data-portal="account"] .eyebrow.is-sm', 'used by the owed row only, which needs an unpaid job'],
  ['[data-portal="account"] .pill.is-accent', 'alias of .tag.is-accent, which is live'],
  ['[data-portal="account"] .tag.is-outline', 'third tag tone, unused so far'],
  ['[data-portal="account"] .btn-auto', 'set inline on the bookings empty state'],
  ['[data-portal="account"] .card-gold + .card', 'needs two adjacent cards, one gold'],
  ['[data-portal="account"] .tk.now', 'the ticks mark done, not current'],
  ['[data-portal="account"] .more', 'needs more than four live jobs'],
  ['[data-portal="account"] .more svg', 'needs more than four live jobs'],

  /* Guards, not styles. The map, the sheet and the swipe rail are gone from
     the markup; these rules exist so a browser holding a CACHED copy of the
     old account-page.js cannot paint half of the deleted design over the new
     one. A blank screen is recoverable; a hybrid of two design systems is
     not. They are expected to match nothing — that is the point. */
  ['[data-portal="account"] .mapg', 'guard against a cached old script'],
  ['[data-portal="account"] .mapchrome', 'guard against a cached old script'],
  ['[data-portal="account"] .grab', 'guard against a cached old script'],
  ['[data-portal="account"] .deck-dots', 'guard against a cached old script'],
  ['[data-portal="account"] .jc-rail-x', 'guard against a cached old script'],
  ['[data-portal="account"] .sheet', 'guard against a cached old script'],
  ['[data-portal="account"] .tl-dot', 'guard against a cached old script'],
  ['[data-portal="account"] .tl-line', 'guard against a cached old script'],

  // Desktop-only, and this sweep runs at 390px on purpose — mobile matters
  // most, and shots-account-sizes.js is what covers the rail.
  [':root[data-portal="account"][data-rail="mini"] .tab', 'desktop rail, collapsed'],

  // The auth pages: pointer/keyboard states and pseudo-elements, same as
  // above, plus the one card that is only on screen while /auth/me resolves.
  ['[data-portal="account"] .auth-back:hover', 'hover state'],
  ['[data-portal="account"] .auth-label-link:hover', 'hover state'],
  ['[data-portal="account"] .auth-input:focus', 'focus state'],
  ['[data-portal="account"] .auth-input::placeholder', 'pseudo-element'],
  ['[data-portal="account"] .auth-pw-toggle:hover', 'hover state'],
  ['[data-portal="account"] .auth-google:hover', 'hover state'],
  ['[data-portal="account"] .auth-or::before', 'pseudo-element'],
  ['[data-portal="account"] .auth-or::after', 'pseudo-element'],
  ['[data-portal="account"] .auth-submit:disabled', 'only while a request is in flight'],
  ['[data-portal="account"] .auth-loading', 'only while /auth/me is resolving'],
  ['[data-portal="account"] .auth-spinner', 'only while /auth/me is resolving'],
  ['[data-portal="account"] .field:focus', 'focus state'],
  ['[data-portal="account"] select:focus', 'focus state'],
  ['[data-portal="account"] textarea:focus', 'focus state'],
  ['[data-portal="account"] .field::placeholder', 'pseudo-element'],
  ['[data-portal="account"] .srch-in::placeholder', 'pseudo-element'],
  // The value column on a settings row. Deliberately unused today — the
  // counts came off those rows because the stats strip above already gives
  // them — and kept for a row whose figure is NOT already on the screen.
  ['[data-portal="account"] .row-value', 'no settings row carries a value today'],
  ['[data-portal="account"] textarea::placeholder', 'pseudo-element'],
]);

/** Split a rule's selector list and keep only the account-scoped parts. */
function accountSelectors(cssText) {
  const out = new Set();
  // Strip comments first, then walk rule heads. A real parser is overkill for
  // one stylesheet we control, but comments contain braces and selectors.
  const src = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{[^{}]*\}/g;
  let m;
  while ((m = re.exec(src))) {
    const head = m[1].trim();
    if (!head || head.startsWith('@')) continue;
    head.split(',').forEach((sel) => {
      const s = sel.trim().replace(/\s+/g, ' ');
      if (s.includes('[data-portal="account"]')) out.add(s);
    });
  }
  return [...out];
}

(async () => {
  const selectors = accountSelectors(fs.readFileSync(CSS, 'utf8'));
  if (!selectors.length) {
    console.error('check-dead-css: found no account-scoped selectors — is portal.css intact?');
    process.exit(1);
  }

  const browser = await chromium.launch({ executablePath: EXEC });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  });
  const page = await ctx.newPage();
  const pageErrs = [];
  page.on('pageerror', (e) => pageErrs.push(e.message));

  const matched = new Set();
  const invalid = [];

  /** `where` is an account hash (`#/home`) or a whole path (`/login`). */
  const visit = async (where, extra) => {
    const url = where.startsWith('#') ? BASE + where
      : BASE.replace(/\/account$/, '') + where;
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1400);
    if (extra) await extra();
    const hits = await page.evaluate((sels) => {
      const hit = [];
      const bad = [];
      sels.forEach((s) => {
        try {
          if (document.querySelector(s)) hit.push(s);
        } catch (e) {
          bad.push(s + ' — ' + e.message);
        }
      });
      return { hit, bad };
    }, selectors);
    hits.hit.forEach((s) => matched.add(s));
    hits.bad.forEach((s) => { if (!invalid.includes(s)) invalid.push(s); });
  };

  for (const hash of SCREENS) await visit(hash);

  /* THE AUTH PAGES ARE IN THIS SCOPE TOO. /login and its three siblings moved
     off the marketing shell onto the account's, so they carry
     `data-portal="account"` and every `.auth-*` rule is an account rule. A
     sweep that only walks `#/` hashes reports the whole sign-in design as
     dead CSS — forty-six findings for four pages it never opened. */
  for (const page_ of AUTH_PAGES) await visit(page_);

  // The same routes again, in the states the default fixture never reaches.
  for (const [hash, setup] of STATES) {
    await page.goto(BASE.replace(/\/account$/, '') + setup, { waitUntil: 'domcontentloaded' });
    await visit(hash);
  }

  /* ── States behind a TAP, not behind a fixture ──────────────────────────
     Some markup only exists after somebody presses something, and no amount
     of stub state will produce it. `visit` takes an `extra` callback for
     exactly this — press the thing, then measure. */

  // The chat header's "who is this" panel: the professional's rating and how
  // many jobs they have finished. Closed until the header is tapped.
  await visit('#/chat/EBU-WEB001', async () => {
    const btn = await page.$('[data-chat-who]');
    if (btn) { await btn.click(); await page.waitForTimeout(400); }
  });

  // Search with something typed in it. The results are painted in place
  // rather than re-rendered, so they exist only after a real keystroke.
  await visit('#/search', async () => {
    const box = await page.$('#srchQ');
    if (box) { await box.type('clean'); await page.waitForTimeout(400); }
  });

  /* And the Past tab, which is a click rather than a route: it is where the
     date group headers live, and they exist nowhere else. */
  await page.goto(BASE + '#/bookings', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1400);
  await visit('#/bookings', async () => {
    const past = await page.$('[data-seg="past"]');
    if (past) { await past.click(); await page.waitForTimeout(500); }
  });

  /* PUT THE FIXTURE BACK. /__live/n is sticky server-side, so a run that ends
     mid-state leaves the stub lying to every later check and screenshot — the
     bookings list came out empty for a run that had nothing to do with this
     one. Reset before closing, and on the failure path too. */
  try {
    await page.goto(BASE.replace(/\/account$/, '') + '/__live/all',
      { waitUntil: 'domcontentloaded' });
  } catch (e) { /* the stub is already gone; nothing to reset */ }

  await browser.close();

  const dead = selectors.filter((s) => !matched.has(s) && !EXPECTED_UNMATCHED.has(s));
  const explained = selectors.filter((s) => !matched.has(s) && EXPECTED_UNMATCHED.has(s));

  console.log(`\n  ${selectors.length} account-scoped selectors, `
    + `${matched.size} matched, ${explained.length} expected-unmatched\n`);

  if (invalid.length) {
    console.log('  SELECTORS THE BROWSER REJECTED:');
    invalid.forEach((s) => console.log('    ' + s));
    console.log('');
  }
  if (dead.length) {
    console.log('  RULES THAT STYLE NOTHING — the markup they target does not exist,');
    console.log('  or the selector is narrower than the markup:');
    dead.forEach((s) => console.log('    ' + s));
    console.log('');
  }
  if (pageErrs.length) {
    console.log('  PAGE ERRORS while walking the screens:');
    [...new Set(pageErrs)].forEach((e) => console.log('    ' + e.slice(0, 160)));
    console.log('');
  }

  const bad = dead.length + invalid.length + pageErrs.length;
  console.log('  ' + (bad ? `${bad} problem(s)` : 'every account rule styles something real') + '\n');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
