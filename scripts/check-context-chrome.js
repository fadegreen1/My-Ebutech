// check-context-chrome.js — does the shell adapt to what somebody is doing?
//
// The interface should change with the task rather than keeping every control
// on screen at all times. Before EbuPortal.chrome() there was no system for
// that, just three one-off answers that disagreed with each other: the
// account's top bar was stripped by `body[data-view="…"]` rules in the
// stylesheet, the worker's settings by `classList.toggle('bare')`, and a
// conversation by `body.chat-open` — and only the last of the three got the
// breakpoint right.
//
// WHAT MAKES THIS WORTH A CHECK rather than a code review. Every failure here
// is silent and none of them looks like a bug in a screenshot:
//
//   · A SCREEN WITH NO BAR AND NO BACK CONTROL is a trap. You cannot see that
//     from the screen that has one.
//   · A BACK CONTROL UNDER THE NOTCH. The top bar was carrying the safe-area
//     inset; a screen that sheds it and does not pick the inset up puts its
//     own exit under the camera on an iPhone — and never on a desktop, a
//     simulator without a notch, or any screenshot taken on either.
//   · CONTROLS ALIVE UNDER A FULL-SCREEN OVERLAY. The PIN keypad is `fixed`
//     and covers the viewport, so the tab bar underneath it was invisible and
//     still focusable: five links a keyboard user could reach, and appear to
//     do nothing, while typing a PIN.
//   · A BAR THAT NEVER COMES BACK. The scroll auto-hide writes `tabs-hidden`
//     on the body; a screen with no bar to hide never clears it, so the NEXT
//     screen arrives with its navigation already gone.
//   · A RAIL TAKEN AWAY ON A DESKTOP, where nothing was competing for the
//     space and the rail is the navigation.
//
// Needs the stubs (sh scripts/stubs.sh).
//
// Run: node scripts/check-context-chrome.js

'use strict';

const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const EXEC = process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium';
const PHONE = { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true };
const DESK = { viewport: { width: 1280, height: 860 } };

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { failures += 1; console.log(`  FAIL  ${m}`); };
const check = (cond, good, why) => (cond ? ok(good) : bad(why));

/* The two portals, and every screen worth walking on each. `mode` is what the
   table in portal-chrome.js should produce; the point of restating it here is
   that a check reading its expectations out of the code it checks proves
   nothing. */
const PORTALS = [
  {
    name: 'client account',
    base: 'http://localhost:4601/account',
    token: 'ebutech_client_token',
    screens: [
      /* THE FIVE TAB DESTINATIONS, and everything else. This list used to have
         eleven screens in the `full` column on an argument about places and
         tasks; the app pushes every one of them, so the browser was wrapping a
         list somebody had gone there to read in a wordmark, a CTA, a bell and
         five tabs. `check-app-parity.js` derives the answer from the app's
         route folders now — this table is the second opinion that catches a
         screen whose SHELL disagrees with what it was told to show. */
      ['home', 'full'], ['bookings', 'full'], ['chats', 'full'],
      ['ebupay', 'min'], ['account', 'min'],

      ['booking/EBU-BILL01', 'off'], ['pro/EBU-WEB001', 'off'],
      ['categories', 'off'], ['category/cat-web', 'off'], ['search', 'off'],
      ['alerts', 'off'], ['notifications', 'off'], ['pay', 'off'],
      ['wallet-history', 'off'], ['wallet-receipt/w1', 'off'],
      ['legal', 'off'], ['care', 'off'],
      ['chat/EBU-WEB001', 'off'], ['payment-pin', 'off'], ['book', 'off'],
      ['settings', 'off'], ['home-settings', 'off'], ['payment-settings', 'off'],
      ['profile', 'off'], ['addresses', 'off'], ['security', 'off'],
    ],
  },
  {
    name: 'worker portal',
    base: 'http://localhost:4602/worker/dashboard',
    token: 'ebutech_worker_token',
    screens: [
      ['home', 'full'], ['jobs', 'full'], ['earnings', 'full'], ['chats', 'full'],
      ['job/j-billing', 'off'], ['notifications', 'off'], ['profile', 'off'],
      ['settings', 'off'], ['payout', 'off'], ['id', 'off'],
      /* A CONVERSATION IS REACHED BY CLICKING, not by URL. The worker's router
         only accepts a 24-hex ObjectId as a chat param and the stub's
         conversation ids are `j-remote`, so `#/chat/j-remote` lands on the
         inbox. Clicking a row is what a worker does anyway. */
      ['chats|open', 'off'],
    ],
  },
];

/** Read the shell's state, and everything that decides whether it is safe. */
function readShell() {
  const el = (s) => document.querySelector(s);
  const shown = (s) => {
    const e = el(s);
    if (!e) return false;
    const cs = getComputedStyle(e);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    return e.getBoundingClientRect().height > 4;
  };

  /* FOCUSABLE, which is the question that matters — not "can I see it". An
     element hidden with opacity alone is still in the tab order, and a `fixed`
     overlay hides a bar visually while leaving every control on it live. */
  const reachable = [];
  document.querySelectorAll('.tabs button, .tabs a, .topbar button, .topbar a')
    .forEach((c) => {
      c.focus();
      if (document.activeElement === c) reachable.push(c.className || c.tagName);
    });
  document.activeElement.blur();

  /* Anything that navigates backwards out of this screen. Deliberately broad:
     the portals spell it several ways, and the property under test is "is
     there a way out", not "is it spelled the way I expected". */
  const back = document.querySelector(
    '#view [data-back], #view [data-back-chat], #view [data-action="back"],'
    + ' #view [data-action="chats"], #view [data-pin-cancel], #view [data-go],'
    + ' #view .icon-btn',
  );

  return {
    topbar: shown('.topbar'),
    tabs: shown('.tabs'),
    reachable: [...new Set(reachable)],
    back: !!back,
    body: document.body.className,
    tabsTransition: (() => {
      const t = el('.tabs');
      return t ? getComputedStyle(t).transitionProperty : '';
    })(),
  };
}

async function visit(page, base, screen) {
  const [hash, action] = screen.split('|');
  await page.goto(`${base}#/${hash}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(hash.startsWith('job/') ? 1800 : 750);
  if (action === 'open') {
    // A CONVERSATION row: the list now opens with filter chips and the pinned
    // Assistant, so "the first button in the list" is a chip.
    const row = await page.$('.chat-list [data-chat], .chat-item, [data-open-chat]');
    if (row) { await row.click(); await page.waitForTimeout(700); }
  }
  return page.evaluate(readShell);
}

(async () => {
  const browser = await chromium.launch({ executablePath: EXEC, args: ['--no-sandbox'] });
  console.log('\ncheck-context-chrome — the shell follows the task\n');

  for (const portal of PORTALS) {
    const ctx = await browser.newContext(PHONE);
    await ctx.addInitScript(`try { localStorage.setItem(${JSON.stringify(portal.token)}, 'stub-token'); } catch (e) {}`);
    const page = await ctx.newPage();
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    console.log(`\n── ${portal.name} ──`);

    /* ══ 1. Every screen is in the state it should be ══════════════════════ */
    const wrong = [];
    const trapped = [];
    const live = [];
    for (const [screen, want] of portal.screens) {
      const s = await visit(page, portal.base, screen);
      const got = !s.tabs ? 'off' : (s.topbar ? 'full' : 'min');
      if (got !== want) wrong.push(`${screen}: is "${got}", should be "${want}"`);

      if (want === 'off') {
        // A SCREEN WITH NO SHELL MUST CARRY ITS OWN WAY OUT.
        if (!s.back) trapped.push(screen);
        // AND NOTHING IT HID MAY STILL BE REACHABLE.
        if (s.reachable.length) live.push(`${screen} (${s.reachable.join(', ')})`);
      }
    }
    check(!wrong.length,
      `${portal.screens.length} screens, each showing the shell its task asks for`,
      `${wrong.length} in the wrong state:\n        ${wrong.join('\n        ')}`);
    check(!trapped.length,
      'every focused screen carries its own way back',
      `no way out of: ${trapped.join(', ')}. A screen with no bar and no back `
      + 'control is a trap, and it looks fine in a screenshot.');
    check(!live.length,
      'and nothing it hid is still reachable by keyboard',
      `still focusable on ${live.join('; ')}. A control somebody can tab to and `
      + 'cannot see is a control that appears broken.');

    /* ══ 2. The bar leaves, it does not blink out ══════════════════════════ */
    const t = await visit(page, portal.base, portal.screens.find((s) => s[1] === 'full')[0]);
    check(/transform/.test(t.tabsTransition),
      'the tab bar has a transition on transform, so it slides rather than vanishing',
      `.tabs transitions "${t.tabsTransition}" — a bar that disappears between `
      + 'two frames reads as a glitch rather than as getting out of the way');

    /* ══ 3. Coming back restores it ════════════════════════════════════════
     * The scroll auto-hide leaves `tabs-hidden` on the BODY, which outlives
     * the screen that set it. Scroll down on a root screen, step into a
     * focused one, come back, and the navigation used to be missing on
     * arrival with nothing able to bring it back until you scrolled again.
     *
     * NAVIGATION HERE IS BY HASH, not by `visit`. `visit` calls `page.goto`,
     * which reloads the document and throws every body class away with it —
     * so the whole scenario this section exists for could never happen and
     * the section passed no matter what was deleted. Real navigation on both
     * portals is a hash change on one long-lived document, and that is the
     * only way the stale class can survive from one screen to the next. */
    const focused = portal.screens.find((s) => s[1] === 'off' && !s[0].includes('|'));
    await visit(page, portal.base, 'home');

    /* Somewhere in the MIDDLE of the page: the top zone and the end zone both
       show the bar on purpose, so either end proves nothing. */
    const hid = await page.evaluate(async () => {
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      if (max < 220) return { max, body: document.body.className };
      window.scrollTo(0, Math.round(max * 0.25));
      await new Promise((r) => setTimeout(r, 260));
      window.scrollTo(0, Math.round(max * 0.55));
      await new Promise((r) => setTimeout(r, 320));
      return { max, body: document.body.className };
    });
    check(hid.max < 220 || /tabs-hidden/.test(hid.body),
      'scrolling down a root screen gets the bar out of the way',
      `home scrolled ${hid.max}px and the body is "${hid.body}". Without this the `
      + 'section below cannot tell a bar that comes back from one that was never hidden.');

    const afterBack = await page.evaluate(async (hash) => {
      location.hash = `#/${hash}`;
      await new Promise((r) => setTimeout(r, 700));
      location.hash = '#/home';
      await new Promise((r) => setTimeout(r, 700));
      const tabs = document.querySelector('.tabs');
      return {
        body: document.body.className,
        tabs: !!tabs && getComputedStyle(tabs).visibility !== 'hidden',
      };
    }, focused[0]);
    check(afterBack.tabs && !/tabs-hidden/.test(afterBack.body),
      'coming back from a focused screen brings the navigation with it',
      `after home → ${focused[0]} → home the body is "${afterBack.body}" and the tabs are `
      + `${afterBack.tabs ? 'shown' : 'MISSING'}. A stale tabs-hidden is a bar that `
      + 'never comes back.');

    check(!pageErrors.length, 'nothing threw', `page threw: ${pageErrors.join(' | ')}`);
    await ctx.close();

    /* ══ 4. A desktop keeps its rail ═══════════════════════════════════════ */
    const dctx = await browser.newContext(DESK);
    await dctx.addInitScript(`try { localStorage.setItem(${JSON.stringify(portal.token)}, 'stub-token'); } catch (e) {}`);
    const dpage = await dctx.newPage();
    const d = await visit(dpage, portal.base, focused[0]);
    check(d.tabs,
      `and on a desktop ${focused[0]} keeps the rail`,
      `the rail is gone on ${focused[0]} at 1280px. Nothing is competing for the `
      + 'space there, so taking the navigation away is a loss with no gain — and '
      + 'it is the rule the conversation already followed.');
    await dctx.close();
  }

  await browser.close();

  /* ══ 5. The rules are written where they can be seen ═════════════════════ */
  console.log('\n── the rules themselves ──');
  const css = fs.readFileSync(path.join(ROOT, 'public/portal.css'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'public/portal-chrome.js'), 'utf8');

  /* A HEADLESS BROWSER HAS NO NOTCH, so `calc(18px + env(safe-area-inset-top))`
     computes to 18px and section 1 cannot tell a screen that picked the inset
     up from one that did not. The rule is asserted in the stylesheet instead —
     the one property here that a rendered page cannot answer. */
  check(/body\.chrome-off\s+\.detail-head\s*\{[^}]*env\(safe-area-inset-top\)/.test(css),
    'a focused screen pads its own header by the safe-area inset',
    'body.chrome-off .detail-head does not add env(safe-area-inset-top). The top '
    + 'bar was carrying that; without it the back control sits under the camera '
    + 'on an iPhone, and on nothing else — so no screenshot will ever show it.');

  check(!/body\.bare/.test(css),
    'the old one-off `bare` class is gone',
    '`body.bare` is still in portal.css. Two mechanisms for one idea is how the '
    + 'three that existed before came to disagree.');

  /* THE BAR AS A WHOLE, not every control on it. `.topbar-brand` is hidden by
     view name on EBUCHAT and that is a CONTENT decision — the screen names
     itself, so the wordmark above it is a second answer to the same question —
     rather than a shell state. check-account-split asserts it deliberately.
     What must not come back is a screen deciding whether the BAR exists from a
     selector, because that is the thing three mechanisms used to disagree
     about and nothing could check. */
  check(!/body\[data-view="[^"]*"\]\s*\.topbar\s*[,{]/.test(css),
    'and no screen decides whether the bar exists from a selector in the stylesheet',
    'portal.css still hides the whole .topbar by view name. Which shell a screen '
    + 'gets belongs in one table that can be read and checked, not spread across '
    + 'rules one screen at a time.');

  check(/chrome-off/.test(js) && /CHROME\s*=/.test(js),
    'one table in portal-chrome.js decides it for both portals',
    'EbuPortal.CHROME is missing — the table is what makes this checkable at all');

  if (failures) {
    console.log(`\n${failures} problem(s).\n`);
    process.exit(1);
  }
  console.log('\nContext chrome OK — every screen shows the shell its task asks\n'
    + 'for, nothing focused is a trap, nothing hidden is still reachable, the\n'
    + 'bar slides rather than blinking, and a desktop keeps its rail.\n');
})().catch((e) => { console.error(e); process.exit(1); });
