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
   the markup it targets. */
const SCREENS = [
  '#/home', '#/bookings', '#/account', '#/book',
  '#/profile', '#/addresses', '#/notifications', '#/security',
  '#/chats', '#/alerts',
  '#/booking/EBU-ROAD01',   // en route: ETA, travel line
  '#/booking/EBU-DOOR01',   // arrived: the arrival code
  '#/booking/EBU-BILL01',   // awaiting payment: transfer + card
  '#/booking/EBU-RATE01',   // completed: the rating form
  '#/booking/EBU-WAIT01',   // requested: no worker assigned
  '#/booking/EBU-PAST01',   // closed
  '#/booking/EBU-WEB001',   // remote, in progress
];

/* Selectors that are allowed to match nothing, each with the state that would
   bring it to life. Anything not on this list and not matched is a finding. */
const EXPECTED_UNMATCHED = new Map([
  ['[data-portal="account"] .btn:hover', 'hover state'],
  ['[data-portal="account"] .qa-btn:hover', 'hover state'],
  ['[data-portal="account"] .bcard-live:hover', 'hover state'],
  ['[data-portal="account"] .tab[aria-selected="true"]', 'set at runtime by render()'],
  ['[data-portal="account"] body.tabs-hidden .tabs', 'only while scrolled down'],
  ['[data-portal="account"] .deck-rail::-webkit-scrollbar', 'pseudo-element'],
  ['[data-portal="account"] .live-inner::before', 'pseudo-element'],
  // querySelector cannot return a pseudo-element, so these can never match
  // however real they are. Both are the ambient washes behind the account.
  ['[data-portal="account"] body::before', 'pseudo-element'],
  ['[data-portal="account"] body::after', 'pseudo-element'],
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

  for (const hash of SCREENS) {
    await page.goto(BASE + hash, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1400);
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
  }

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
