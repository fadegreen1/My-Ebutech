// A full sweep of the customer account: click everything, and see what breaks.
//
// The targeted checks in this directory each hold ONE property they were
// written for. This does the opposite: it walks every screen, presses every
// control it can find, and reports anything that looks wrong. It is how you
// find the bug nobody thought to write a check for — the "Book a service"
// button in the empty past-bookings state that was a hard link to the public
// marketing page and threw you out of your account.
//
// WHAT IT LOOKS FOR
//
//   · Anything that LEAVES /account. The account is a single-page app behind a
//     sign-in; a control inside it that navigates to the public website loses
//     the SPA, the session context and the back stack. Some destinations are
//     legitimately outside — they have to be named here, so adding one is a
//     decision somebody makes on purpose.
//   · Dead controls: a button that does nothing at all when pressed.
//   · JS errors and failed requests on any screen.
//   · Screens that render nothing, or render an error.
//   · The tab bar lighting the wrong tab, or nothing, on a screen inside one.
//   · Horizontal overflow at 360px.
//   · Controls under the 40px tap floor, inputs under the 16px zoom floor.
//   · Text that overflows its box, or is clipped.
//
// Run: node scripts/sweep-account.js       (needs the account stub on 4601)

const { chromium } = require('playwright-core');

const BASE = 'http://localhost:4601/account';
const PHONE = { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true };
const NARROW = { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true };

/* Every screen the account can be on, and which tab should light for it. */
/* Every pressable thing on the page, chrome included. ONE constant, because
   the enumeration pass and the click pass have to agree exactly — see the
   note on filtering below for what happens when they do not. The tab bar's
   own buttons are excluded: pressing "Bookings" navigates, which is correct
   and would be reported on every screen as a change nobody asked for. */
const SELECTOR = [
  '#view button', '#view a[href]', '#view [role="button"]',
  '.topbar button', '.topbar a[href]',
].join(', ');

const SCREENS = [
  ['#/home', 'home'],
  // The browse flow: what Home's tiles and search field open now, instead
  // of all three going straight to the booking form.
  // All three light HOME, because that is where they are reached from —
  // "categories" and "search" are not tabs. Same rule as #/book below.
  ['#/categories', 'home'],
  ['#/category/cat-web', 'home'],
  ['#/search', 'home'],
  // Opened from a conversation, so it is inside EBUCHAT's stack.
  ['#/pro/EBU-WEB001', 'chats'],
  ['#/bookings', 'bookings'],
  ['#/booking/EBU-ROAD01', 'bookings'],   // on the way — the ETA line
  ['#/booking/EBU-DOOR01', 'bookings'],   // arrived — the arrival code
  ['#/booking/EBU-BILL01', 'bookings'],   // awaiting payment — pay here
  ['#/booking/EBU-RATE01', 'bookings'],   // completed — the rating form
  ['#/booking/EBU-PAST01', 'bookings'],
  ['#/book', 'home'],
  ['#/chats', 'chats'],
  ['#/account', 'account'],
  ['#/profile', 'account'],
  ['#/addresses', 'account'],
  ['#/notifications', 'account'],
  ['#/security', 'account'],
  ['#/alerts', null],          // reached from the bell: belongs to no tab
  ['#/settings', 'account'],
  ['#/care', 'account'],
  ['#/home-settings', 'account'],
  ['#/payment-settings', 'account'],
  ['#/legal', 'account'],
  ['#/ebupay', 'ebupay'],
  ['#/pay', 'ebupay'],         // "Pay a job" — inside EBUPAY's stack
  /* The keypad lights NOTHING, and that is the point: it is a full-screen task
     with one way out and one way on, and a lit tab under it invites a tap that
     abandons a half-entered secret. */
  ['#/payment-pin', null],
];

/**
 * Destinations outside the account that are allowed, each with the reason.
 * Anything not on this list that leaves /account is reported. The list is
 * deliberately short and explicit — "it already did that" is not a reason.
 */
const ALLOWED_EXITS = {
  '/forgot-password': 'resetting a password is a signed-out flow by nature',
  /* THE WORDMARK IN THE TOP BAR. This entry used to say it was for the "Back
     to the website" ROW, and when that row was removed the allowance went with
     it — which turned every screen carrying the top bar into a reported exit,
     because the EBUTECH wordmark is a link to /home and always was. A logo
     that goes home is the one exit nobody needs explaining. */
  '/home': 'the EBUTECH wordmark in the top bar — a logo goes home',
};

/**
 * What "did anything happen?" is measured on, before and after a press.
 *
 * A SOURCE STRING rather than a function, for two reasons learned the hard way:
 *
 *  · It was written out twice — once for `before`, once for `after` — and the
 *    two copies drifted. One compared the markup, the other compared the
 *    markup's LENGTH, so every comparison was a string against a number and
 *    every control looked like it had acted.
 *  · Injecting it onto `window` instead fails the moment a press navigates the
 *    page, which is exactly when a snapshot matters most.
 *
 * It watches more than the first version did. That version looked only at the
 * URL, 200 characters of #view text, and open dialogs — so it called 22 working
 * controls dead: links that open a new tab, `tel:` handoffs, the avatar's file
 * picker, the theme toggle writing `data-theme` on <html>, a segment chip
 * changing which services are listed, and "Show my code" rendering the code
 * 300 characters below the truncation point. A list that is mostly false is a
 * list nobody reads to the end.
 */
const SNAPSHOT = `({
  url: location.pathname + location.hash,
  text: (document.querySelector('#view') || document.body).textContent.replace(/\\s+/g, ' ').trim(),
  html: (document.querySelector('#view') || document.body).innerHTML,
  root: [].slice.call(document.documentElement.attributes).map(function (a) {
    return a.name + '=' + a.value;
  }).join(' '),
  states: [].slice.call(document.querySelectorAll('[aria-pressed],[aria-checked],[aria-selected]'))
    .map(function (e) {
      return e.getAttribute('aria-pressed') || e.getAttribute('aria-checked')
        || e.getAttribute('aria-selected');
    }).join(','),
  dialogs: document.querySelectorAll('.modal-overlay, .sheet, dialog[open]').length,
})`;

(async () => {
  const findings = [];
  const add = (screen, what, detail) => findings.push({ screen, what, detail });

  /* ══ STATIC: every icon('name') has a drawing behind it ══════════════════
   *
   * `icon()` emits <use href="#name">. A name with no matching <g id="name">
   * in the sprite renders as NOTHING — no error, no console warning, no
   * placeholder. Just a button with empty space where its meaning was.
   *
   * This has now bitten three times: a delete button in the admin panel, a
   * send button in the chat, and a copy button on the payment card. It is not
   * a thing anyone catches by looking, because you only notice an icon that is
   * missing if you already knew it should be there. */
  {
    const fs = require('fs');
    const path = require('path');
    const root = path.join(__dirname, '..');
    const sprite = fs.readFileSync(path.join(root, 'views', 'pages', 'account.ejs'), 'utf8');
    const have = new Set([...sprite.matchAll(/id="(i-[a-z0-9-]+)"/g)].map((m) => m[1]));
    const src = fs.readFileSync(path.join(root, 'public', 'account-page.js'), 'utf8');
    const used = new Set([...src.matchAll(/icon\('(i-[a-z0-9-]+)'/g)].map((m) => m[1]));
    for (const name of used) {
      if (!have.has(name)) {
        add('(static)', 'ICON WITH NO DRAWING',
          `icon('${name}') has no <g id="${name}"> in views/pages/account.ejs — it renders as blank space`);
      }
    }
  }

  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium',
  });

  /* ══ PASS 1: every screen renders, behaves, and fits ═════════════════════ */
  for (const [hash, expectTab] of SCREENS) {
    const ctx = await browser.newContext(PHONE);
    const pg = await ctx.newPage();
    const jsErrors = [];
    const netFails = [];
    pg.on('pageerror', (e) => jsErrors.push(e.message));
    pg.on('requestfailed', (r) => {
      const u = r.url();
      if (u.startsWith('data:')) return;
      netFails.push(`${u.replace(/^https?:\/\/[^/]+/, '')} (${r.failure()?.errorText})`);
    });
    pg.on('response', (r) => {
      if (r.status() >= 400 && r.url().indexOf('__') === -1 && !/no-such-photo/.test(r.url())) {
        netFails.push(`${r.url().replace(/^https?:\/\/[^/]+/, '')} → ${r.status()}`);
      }
    });

    await pg.goto(BASE + hash, { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1500);

    const state = await pg.evaluate(() => {
      const view = document.querySelector('#view') || document.body;
      const lit = document.querySelector('.tab[aria-selected="true"]');
      const txt = (view.textContent || '').replace(/\s+/g, ' ').trim();
      return {
        empty: txt.length < 20,
        text: txt.slice(0, 90),
        lit: lit ? lit.dataset.view : null,
        skeleton: !!view.querySelector('.skeleton'),
        errorBlock: !!view.querySelector('[data-retry-detail], [data-retry-chats], .inline-alert.error'),
        // Something visibly broken: an element wider than the screen.
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    });

    if (state.empty) add(hash, 'RENDERS NOTHING', `view text: "${state.text}"`);
    if (state.skeleton) add(hash, 'STUCK ON A SKELETON', 'still showing the loading placeholder after 1.5s');
    if (state.errorBlock) add(hash, 'RENDERS AN ERROR', state.text);
    if (state.overflow) add(hash, 'HORIZONTAL OVERFLOW', 'at 390px');
    if (state.lit !== expectTab) {
      add(hash, 'WRONG TAB LIT', `lit "${state.lit}", expected ${expectTab === null ? 'none' : `"${expectTab}"`}`);
    }
    if (jsErrors.length) add(hash, 'JS ERROR', [...new Set(jsErrors)].join(' | '));
    if (netFails.length) add(hash, 'FAILED REQUEST', [...new Set(netFails)].slice(0, 3).join(' | '));

    /* Tap targets and input sizes on this screen. */
    const sizes = await pg.evaluate(() => {
      const bad = { taps: [], inputs: [], clipped: [] };
      const vis = (el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
      };
      const name = (el) => el.tagName.toLowerCase()
        + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/)[0] : '');

      const sel = 'button, a[href], [role="button"], [role="switch"], [data-go], [data-view], select';
      document.querySelectorAll(sel).forEach((el) => {
        if (!vis(el)) return;
        const r = el.getBoundingClientRect();
        if (r.height >= 39.5) return;
        const p = el.parentElement;
        if (p && p.getBoundingClientRect().height >= 39.5 && p.matches(sel)) return;
        const lab = el.closest('label');
        if (lab && lab.getBoundingClientRect().height >= 39.5) return;
        bad.taps.push(`${name(el)} ${Math.round(r.height)}px`);
      });

      document.querySelectorAll('input, textarea, select').forEach((el) => {
        if (!vis(el) || ['checkbox', 'radio'].includes(el.type)) return;
        const s = parseFloat(getComputedStyle(el).fontSize);
        if (s < 15.99) bad.inputs.push(`${name(el)} ${s}px`);
      });

      // Text wider than its own box, which is how a long name or a Nigerian
      // address turns into a line running off the card.
      document.querySelectorAll('.row-label, .row-hint, .job-service, .empty-title, .h1, .display, .screen-title')
        .forEach((el) => {
          if (!vis(el)) return;
          const cs = getComputedStyle(el);
          if (cs.overflow !== 'visible' || cs.textOverflow === 'ellipsis') return;
          if (el.scrollWidth > el.clientWidth + 2) {
            bad.clipped.push(`${name(el)} "${el.textContent.trim().slice(0, 30)}"`);
          }
        });
      return bad;
    });
    for (const t of new Set(sizes.taps)) add(hash, 'TAP TARGET UNDER 40px', t);
    for (const i of new Set(sizes.inputs)) add(hash, 'INPUT UNDER 16px (iOS zooms)', i);
    for (const c of new Set(sizes.clipped)) add(hash, 'TEXT OVERFLOWS ITS BOX', c);

    await ctx.close();
  }

  /* ══ PASS 2: press everything, and see where it takes you ════════════════ */
  for (const [hash] of SCREENS) {
    // How many pressable things are on this screen?
    const ctx0 = await browser.newContext(PHONE);
    const pg0 = await ctx0.newPage();
    await pg0.goto(BASE + hash, { waitUntil: 'domcontentloaded' });
    await pg0.waitForTimeout(1400);
    /* CHROME COUNTS. This used to enumerate `#view` only, so the top bar and
       the tab bar were never pressed by any sweep — and that is exactly where
       the bug hid: "Book a service" was turned from a hard link into a
       data-go button, and nothing was listening, because every other data-go
       on the page is delegated on #view and the top bar is not inside it. A
       control sweep that skips the chrome is a control sweep with a hole in
       the one place a page has controls that are never re-rendered. */
    const controls = await pg0.$$eval(
      SELECTOR,
      (els) => els
        .filter((e) => {
          const r = e.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && !e.disabled;
        })
        .map((e, i) => ({
          i,
          label: (e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 34) || e.getAttribute('aria-label') || '(no label)',
          href: e.getAttribute('href') || null,
          target: e.getAttribute('target') || null,
          tag: e.tagName.toLowerCase(),
        })),
    );
    await ctx0.close();

    for (const c of controls) {
      // A fresh page per press: one click must not be judged by what the last
      // one left behind.
      const ctx = await browser.newContext(PHONE);
      const pg = await ctx.newPage();
      const errs = [];
      let filePicker = false;
      pg.on('pageerror', (e) => errs.push(e.message));
      // The avatar opens a native FILE PICKER and nothing on the page moves.
      // Playwright resolves this synchronously with the click, unlike a new
      // tab appearing, so it is safe to wait on.
      pg.on('filechooser', () => { filePicker = true; });
      await pg.goto(BASE + hash, { waitUntil: 'domcontentloaded' });
      await pg.waitForTimeout(1400);

      const before = await pg.evaluate(SNAPSHOT);

      /* THE SAME FILTER, or the index means nothing.
       *
       * The enumeration above drops zero-size and disabled controls and THEN
       * numbers what is left, so `c.i` indexes the FILTERED list. Re-finding
       * with a bare $$ gives the UNFILTERED one, and a single hidden control
       * anywhere on the screen shifts every index after it — so the sweep
       * clicks one control and reports the finding under another's name.
       *
       * That is not hypothetical: the account's Home briefly rendered a
       * hidden notification bell inside #view, and every press on that screen
       * was attributed one control early. The symptom was a "DEAD CONTROL"
       * report for a button that worked perfectly when pressed by hand —
       * because what actually got clicked was the `tel:` link beside it. */
      const live = [];
      for (const cand of await pg.$$(SELECTOR)) {
        const usable = await cand.evaluate((e) => {
          const r = e.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && !e.disabled;
        });
        if (usable) live.push(cand);
      }
      const el = live[c.i];
      if (!el) { await ctx.close(); continue; }

      // Never actually sign out or delete an account mid-sweep.
      if (/sign out|log out|delete|remove/i.test(c.label)) { await ctx.close(); continue; }

      /* ── Controls that by construction cannot change THIS page ─────────────
       *
       * A tel:/mailto:/sms: link hands off to the operating system; a link with
       * target="_blank" opens somewhere else entirely. Neither can move, redraw
       * or navigate the page it was pressed on, so "did anything happen here?"
       * is the wrong question — the right one is whether the destination is
       * real. "Call Chidi" with an empty tel: is the failure that matters.
       *
       * These are settled from the MARKUP rather than by clicking and watching
       * for a new tab. The event-based version passed and failed on alternate
       * runs of the same unchanged code, because a tab opening is a race
       * against a fixed wait. A flaky check is worse than a missing one: it
       * teaches everybody to re-run until it goes green. */
      if (c.href && /^(tel|mailto|sms):/i.test(c.href)) {
        const target = c.href.replace(/^[a-z]+:/i, '').replace(/[^\d+@.a-zA-Z]/g, '');
        if (target.length < 6) {
          add(hash, 'HANDOFF LINK GOES NOWHERE',
            `"${c.label}" is ${c.href} — pressing it opens the dialler with nothing in it`);
        }
        await ctx.close();
        continue;
      }
      if (c.target === '_blank') {
        if (!c.href || c.href === '#' || !/^(https?:)?\/\/|^\//.test(c.href)) {
          add(hash, 'OPENS NOTHING',
            `"${c.label}" opens a new tab to ${JSON.stringify(c.href)} — a blank tab`);
        }
        await ctx.close();
        continue;
      }

      /* A control that is ALREADY in the state it selects is meant to be a
       * no-op: pressing "Active" while the Active filter is showing should do
       * nothing. Calling that a dead control is how a sweep loses its
       * credibility. */
      const alreadyOn = await el.evaluate((n) => n.getAttribute('aria-selected') === 'true'
        || n.getAttribute('aria-pressed') === 'true'
        || n.getAttribute('aria-current') !== null
        || /\b(is-on|is-active|active|selected|on)\b/.test(n.className || ''));

      await el.click({ timeout: 3000 }).catch(() => {});
      await pg.waitForTimeout(900);

      // ONE snapshot function for both sides. It used to be written out twice,
      // and the two copies drifted — `after` still measured innerHTML.length
      // while `before` had moved to the markup itself, so every comparison was
      // a string against a number and every control looked like it had acted.
      const after = await pg.evaluate(`Object.assign(${SNAPSHOT}, {
        toast: (document.querySelector('.toast') || {}).textContent || '',
        blocked: [...document.querySelectorAll('#view input[required], #view textarea[required]')]
          .some(function (f) { return !f.checkValidity(); }),
      })`);

      // THE ONE THE USER HIT: it left the account entirely.
      if (!after.url.startsWith('/account')) {
        const path = after.url.split('#')[0];
        if (!(path in ALLOWED_EXITS)) {
          add(hash, 'LEAVES THE ACCOUNT', `"${c.label}" → ${after.url} — the SPA, the `
            + 'signed-in context and the back stack all go with it');
        }
      }

      // Did anything at all happen — anywhere?
      const acted = before.url !== after.url
        || before.text !== after.text
        || before.html !== after.html
        || before.root !== after.root
        || before.states !== after.states
        || after.dialogs > before.dialogs
        || after.toast
        || filePicker
        || after.blocked;
      if (!acted && !alreadyOn) {
        add(hash, 'DEAD CONTROL', `"${c.label}" (${c.tag}) does nothing when pressed`);
      }

      if (errs.length) add(hash, 'JS ERROR ON PRESS', `"${c.label}": ${[...new Set(errs)].join(' | ')}`);
      await ctx.close();
    }
  }

  /* ══ PASS 3: the narrow phone, where things break first ══════════════════ */
  for (const [hash] of SCREENS) {
    const ctx = await browser.newContext(NARROW);
    const pg = await ctx.newPage();
    await pg.goto(BASE + hash, { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1300);
    const bad = await pg.evaluate(() => {
      const out = [];
      if (document.documentElement.scrollWidth > document.documentElement.clientWidth) {
        out.push('page scrolls sideways');
      }
      /* A card in a CAROUSEL is not an escape. Home's live deck is a snap
         rail: with three jobs running, cards two and three sit off to the
         right on purpose and you swipe to them. The complaint this pass exists
         for is content you cannot reach — and the page-level check above
         ("page scrolls sideways") still catches that. So skip anything inside
         a container that genuinely scrolls sideways, and keep reporting
         everything that overflows with nowhere to scroll to. */
      /* An element inside an <svg> is not a layout box. Its bounding rect is
         its geometry in user units mapped to the page, and the SVG viewport
         clips it — so a `preserveAspectRatio="slice"` background, which
         overflows ON PURPOSE to cover the screen, reports every road and block
         as "running off the right edge". Nothing is cut off that a person
         could otherwise have reached; the cover is the point. */
      const inSvg = (el) => !!(el.ownerSVGElement || el.closest('svg'));

      const inScroller = (el) => {
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
          const ps = getComputedStyle(p);
          if ((ps.overflowX === 'auto' || ps.overflowX === 'scroll')
              && p.scrollWidth > p.clientWidth + 1) return true;
        }
        return false;
      };
      document.querySelectorAll('#view *').forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width && r.right > window.innerWidth + 1 && !inScroller(el) && !inSvg(el)) {
          const n = el.tagName.toLowerCase()
            + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/)[0] : '');
          out.push(`${n} runs ${Math.round(r.right - window.innerWidth)}px off the right edge`);
        }
      });
      return [...new Set(out)].slice(0, 4);
    });
    for (const b of bad) add(hash, 'BREAKS AT 360px', b);
    await ctx.close();
  }

  await browser.close();

  /* ── Report ── */
  if (!findings.length) {
    console.log('\nNO ISSUES — every account screen renders, every control does something, '
      + 'and nothing leaves the account\n');
    process.exit(0);
  }
  const byKind = {};
  for (const f of findings) (byKind[f.what] = byKind[f.what] || []).push(f);
  console.log(`\n${findings.length} FINDINGS across ${Object.keys(byKind).length} kinds:\n`);
  for (const kind of Object.keys(byKind)) {
    console.log(`── ${kind} (${byKind[kind].length})`);
    for (const f of byKind[kind]) console.log(`   ${f.screen.padEnd(24)} ${f.detail}`);
    console.log('');
  }
  process.exit(1);
})();
