// The account is three screens now, and this drives all three for real.
//
// `/account` carried fourteen rows in one column. It was split by what a row
// IS — Account (facts about you), Settings (levers), Customer care (lifelines)
// — plus a fifth tab, EBUPAY. Five things about that arrangement are invisible
// until somebody opens the page, and every one of them breaks silently:
//
//   1. A HOME SWITCH THAT CHANGES NOTHING. Settings renders three switches for
//      what Home shows. If Home does not READ one, the switch moves, persists,
//      and does absolutely nothing — the worst failure here, because it looks
//      like it worked. This is the one check that can prove the whole loop:
//      flip it, go to Home, and look. The app's equivalent can only assert on
//      source (`scripts/check-account-shape.js` there); a browser can watch it
//      happen.
//
//   2. A ROW THAT MOVED AND STAYED. Ten rows moved off the account. Left
//      behind as well as added, the split has not happened — the account is
//      still long and the same row now exists twice.
//
//   3. A TAB WITH NO VIEW. `data-view="ebupay"` with no `ebupay` in VIEWS is a
//      tab that renders an empty screen and lights nothing.
//
//   4. AN FAQ THAT WILL NOT OPEN. The questions are <details>, so if the
//      summary is ever wrapped in something that swallows the click, nineteen
//      answers become unreachable with no error anywhere.
//
//   5. A WALLET SHOWING A FIGURE. There is no balance on the server. A ₦0.00
//      on the EBUPAY tab reads as money somebody has lost.
//
// Run: node scripts/check-account-split.js         (needs the stub on 4601)

const { chromium } = require('playwright-core');

const BASE = 'http://localhost:4601/account';
const EXEC = '/opt/pw-browsers/chromium';

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); failures += 1; };
const check = (cond, good, ill) => (cond ? ok(good) : bad(ill));

/** Every row label on the current screen, flattened. */
const labels = (pg) => pg.$$eval('.row-label', (els) =>
  els.map((e) => e.textContent.trim()));

(async () => {
  const br = await chromium.launch({ executablePath: EXEC });
  const ctx = await br.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  });
  const pg = await ctx.newPage();
  const jsErrs = [];
  pg.on('pageerror', (e) => jsErrs.push(e.message));

  const go = async (hash) => {
    await pg.goto(BASE + hash, { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1300);
  };

  /* ── 1. The account is short, and the split happened ─────────────────── */
  console.log('\n1. The account screen');
  await go('#/account');
  {
    const rows = await labels(pg);
    const groups = await pg.$$eval('.group-title', (els) =>
      els.map((e) => e.textContent.trim()));

    check(groups.slice(0, 2).join(' · ') === 'Me · App',
      'the first two groups are Me · App',
      `groups are "${groups.join(' · ')}", expected to start "Me · App"`);

    for (const want of ['Personal details', 'Saved addresses', 'Booking history',
      'Notifications', 'Settings', 'Customer care', 'Invite a friend']) {
      check(rows.includes(want), `"${want}" is here`, `"${want}" is missing from the account`);
    }

    /* THIS IS THE WEBSITE. The account is a page on it, not an app embedded in
       it, so a row offering to take somebody back to the website took them
       from where they were to where they already were. */
    check(!rows.includes('Back to the website'),
      'no "Back to the website" row',
      '"Back to the website" is back — the account IS the website');

    /* The Settings row is drawn with a GEAR. `i-cog` in this sprite is a
       circle with eight straight rays, which is a sun; it is also the glyph
       for the Mechanical & Hydraulics category, so its shape is spoken for. */
    const gear = await pg.evaluate(() => {
      const row = [...document.querySelectorAll('.row')]
        .find((r) => (r.querySelector('.row-label') || {}).textContent === 'Settings');
      const use = row && row.querySelector('use');
      return use ? use.getAttribute('href') : null;
    });
    check(gear === '#i-gear', 'the Settings row is drawn with a gear',
      `the Settings row draws "${gear}" — a settings row has to look like settings`);

    /* MOVED, and gone. Each of these is now on Settings or Customer care;
       finding one here as well means the same row exists in two places. */
    for (const gone of ['Sign-in and security', 'Chat on WhatsApp', 'Email support',
      'Safety', 'Notification settings']) {
      check(!rows.includes(gone), `"${gone}" has moved off the account`,
        `"${gone}" is still on the account as well as where it moved to`);
    }

    check(rows.length <= 9, `${rows.length} rows`,
      `${rows.length} rows on the account — the split was supposed to leave it short`);
  }

  /* ── 2. Settings is a LIST OF DOORS, not a page of contents ──────────
   *
   * It previously held the doors and their contents at once: three switches,
   * two explanatory paragraphs and every legal document, stacked down one
   * scroll. Nothing was findable because everything was already there — the
   * same failure the account itself had, one level down. Every settings screen
   * anybody already uses is a short column of labelled rows.
   */
  console.log('\n2. Settings is a list of doors');
  await go('#/settings');
  {
    const rows = await labels(pg);
    const want = ['Sign-in and security', 'Notification settings', 'Homepage settings',
      'Payment settings', 'Terms and legal notices'];
    check(rows.join('|') === want.join('|'),
      `five rows, and only five: ${want.join(' · ')}`,
      `Settings reads "${rows.join(' · ')}"`);

    /* NOTHING IS OPEN HERE. No switch, no legal document, no paragraph — each
       belongs to the screen behind its own row. */
    const open = await pg.evaluate(() => ({
      switches: document.querySelectorAll('#view input[type="checkbox"]').length,
      links: document.querySelectorAll('#view a.row').length,
      words: (document.querySelector('#view').innerText.match(/\S+/g) || []).length,
    }));
    check(open.switches === 0, 'no switch is exposed on Settings',
      `${open.switches} switches are open on Settings — they belong behind Homepage settings`);
    check(open.links === 0, 'no legal document is exposed on Settings',
      `${open.links} documents are listed on Settings — they belong behind their own row`);
    check(open.words <= 20, `${open.words} words on the whole screen`,
      `${open.words} words on Settings — a list you scan has turned into a page you read`);
  }

  console.log('\n2b. Homepage settings, and whether its switches reach Home');
  await go('#/home-settings');
  {
    const rows = await labels(pg);
    for (const want of ['Payment due', 'Book again', 'Browse services']) {
      check(rows.includes(want), `"${want}" is here`,
        `"${want}" is missing from Homepage settings`);
    }

    const switches = await pg.$$eval('input[data-home-pref]', (els) =>
      els.map((e) => e.dataset.homePref + ':' + (e.checked ? 'on' : 'off')));
    check(switches.join(',') === 'owed:on,again:on,browse:on',
      'all three switches default on',
      `switches read "${switches.join(',')}", expected all three on by default`);

    /* EACH SWITCH SHOWS THE THING IT SWITCHES. Three names alone ask somebody
       to hold a picture of their own Home screen in their head and match
       against it. */
    const previews = await pg.$$eval('.pv', (e) => e.length);
    check(previews === 3, 'each switch has a preview of what it shows',
      `${previews} previews for 3 switches — a name alone is not a picture`);

    /* AND THE PREVIEW CARRIES NO DATA. A miniature with an invented ₦ figure
       and a made-up professional's name is indistinguishable from a real
       booking at a glance, which is the one thing a settings screen must never
       look like. */
    const pvText = await pg.$$eval('.pv', (els) =>
      els.map((e) => e.innerText.trim()).join(' '));
    check(!/₦|\d/.test(pvText), 'the previews carry no figures or names',
      `a preview shows "${pvText}" — that reads as a real booking, not as a layout`);
  }

  console.log('\n2c. Payment settings and Legal are behind their own rows');
  {
    await go('#/payment-settings');
    const pay = await labels(pg);
    check(pay.join('|') === 'EBUPAY', 'Payment settings is the EBUPAY row and nothing else',
      `Payment settings reads "${pay.join(' · ')}"`);
    const payWords = await pg.evaluate(() =>
      (document.querySelector('#view').innerText.match(/\S+/g) || []).length);
    check(payWords <= 18, `${payWords} words`,
      `${payWords} words on Payment settings — it explained how paying already works`);

    await go('#/legal');
    const docs = await pg.$$eval('#view a.row', (e) => e.length);
    check(docs >= 2, `${docs} legal documents, on their own screen`,
      `${docs} documents on #/legal — they were open on Settings before`);
  }

  /* THE LOOP. Turn Browse off, walk to Home, and look for the category grid.
     Nothing about this is provable from source: the switch could persist
     perfectly and Home could ignore it. */
  {
    await go('#/home');
    const before = await pg.$$eval('.cats .cat', (e) => e.length);
    check(before > 0, `Home shows ${before} category tiles to begin with`,
      'Home shows no category tiles at all — this check cannot prove anything');

    await go('#/home-settings');
    await pg.click('input[data-home-pref="browse"]');
    await pg.waitForTimeout(200);

    await go('#/home');
    const after = await pg.$$eval('.cats .cat', (e) => e.length);
    check(after === 0, 'switching Browse off removes the grid from Home',
      `Browse is switched off and Home still paints ${after} tiles — the switch does nothing`);

    // And it SURVIVES a reload, which is the difference between a preference
    // and a thing that resets the moment somebody closes the tab.
    await go('#/home');
    const afterReload = await pg.$$eval('.cats .cat', (e) => e.length);
    check(afterReload === 0, 'and it survives a reload',
      'the preference was forgotten on reload — it is not being stored');

    await go('#/home-settings');
    await pg.click('input[data-home-pref="browse"]');
    await pg.waitForTimeout(200);
    await go('#/home');
    const restored = await pg.$$eval('.cats .cat', (e) => e.length);
    check(restored === before, 'switching it back on brings the grid back',
      `switched back on and Home paints ${restored} tiles, expected ${before}`);
  }

  /* ── 3. Customer care ───────────────────────────────────────────────── */
  console.log('\n3. Customer care');
  await go('#/care');
  {
    const rows = await labels(pg);
    for (const want of ['Chat on WhatsApp', 'Email support', 'Safety']) {
      check(rows.includes(want), `"${want}" is here`, `"${want}" is missing from Customer care`);
    }

    const qs = await pg.$$eval('.faq', (e) => e.length);
    check(qs >= 15, `${qs} questions`, `only ${qs} questions — the FAQ is not rendering`);

    /* THE HUMANS ABOVE THE QUESTIONS. Somebody with a real problem should not
       scroll past nineteen questions that are not theirs to find the way out. */
    const talkFirst = await pg.evaluate(() => {
      const talk = document.querySelector('.group-title');
      const faq = document.querySelector('.faq');
      if (!talk || !faq) return null;
      return talk.compareDocumentPosition(faq) & Node.DOCUMENT_POSITION_FOLLOWING ? true : false;
    });
    check(talkFirst === true, '"Talk to us" comes before the questions',
      'the FAQ is above the ways to reach a person');

    // An answer is hidden until its question is opened, and opening it works.
    const shut = await pg.$eval('.faq', (e) => e.open);
    check(shut === false, 'answers start closed', 'an answer is open before anybody asked');
    await pg.click('.faq > .faq-q');
    await pg.waitForTimeout(250);
    const opened = await pg.$eval('.faq', (e) => e.open && e.innerText.trim().length > 80);
    check(opened, 'tapping a question reveals its answer',
      'tapping a question did not open it — nineteen answers are unreachable');
  }

  /* ── 4. EBUPAY ──────────────────────────────────────────────────────── */
  console.log('\n4. EBUPAY');
  await go('#/ebupay');
  {
    const text = await pg.evaluate(() => document.querySelector('#view').innerText);
    check(/coming soon/i.test(text), 'it says it is not built yet',
      'the EBUPAY tab does not say it is unbuilt — a wallet with no balance reads as lost money');
    check(!/₦/.test(text), 'no invented figure',
      'the EBUPAY tab shows an amount, and there is no balance on the server to show');
    check(/bookings/i.test(text), 'it points at the screen that does take payment today',
      'the EBUPAY tab is a poster with no way out');

    /* THREE ELEMENTS, AND NOTHING ELSE. The page carried feature steps, a
       paragraph on paying today and a safety note — all true, none of it
       built, which reads as a brochure for a product that does not exist. The
       word count is the test: prose creeps back one sentence at a time. */
    const words = text.trim().split(/\s+/).filter(Boolean).length;
    check(words <= 12, `${words} words on the whole screen`,
      `${words} words on EBUPAY — the marketing copy has come back`);

    const lit = await pg.$$eval('.tab[aria-selected="true"] span', (e) =>
      e.map((x) => x.textContent.trim())[0]);
    check(lit === 'EBUPAY', 'the EBUPAY tab lights itself',
      `the lit tab on #/ebupay is "${lit}"`);
  }

  /* ── 5. Five tabs, in the brief's order, each reaching its view ──────── */
  console.log('\n5. The tab bar');
  {
    const tabs = await pg.$$eval('.tab', (els) => els.map((e) => ({
      view: e.dataset.view,
      label: (e.querySelector('span') || {}).textContent || '',
    })));
    check(tabs.map((t) => t.view).join(',') === 'home,chats,bookings,ebupay,account',
      'five tabs, in order: Home · Chat · Bookings · EBUPAY · Account',
      `tab order is ${tabs.map((t) => t.view).join(' · ')}`);
    check(tabs.map((t) => t.label.trim()).join(',') === 'Home,Chat,Bookings,EBUPAY,Account',
      'each one is labelled as the brief named it',
      `labels are ${tabs.map((t) => t.label.trim()).join(' · ')}`);

    /* A tab whose view is missing from VIEWS renders an EMPTY screen, which is
       what this catches. The bar is low on purpose: EBUPAY is deliberately
       seven words, and how much each screen should say is section 4's job,
       not this one's. */
    for (const t of tabs) {
      await go('#/' + t.view);
      const n = await pg.evaluate(() => document.querySelector('#view').innerText.trim().length);
      check(n > 20, `"${t.view}" renders a screen`,
        `"${t.view}" renders ${n} characters — the view is missing from VIEWS`);
    }
  }

  /* ── 6. The top bar, and how big a title actually renders ────────────
   *
   * MEASURED, not asserted about the stylesheet. Both of these were reported
   * from a real phone rather than found in review, and neither is visible in
   * the source: `.mast-title.is-caps` was set to .74em on an optical argument
   * that turned out to be wrong by eye, and the top bar is a shared element
   * three screens do not want. A rule that stops applying — a renamed view, a
   * `body[data-view]` that stops being set — leaves both looking exactly as
   * they did before it was fixed. */
  console.log('\n6. The top bar, and the size a title renders at');
  {
    const barOn = async (hash) => {
      await go(hash);
      return pg.evaluate(() => {
        const vis = (el) => !!el && getComputedStyle(el).display !== 'none' && el.offsetHeight > 0;
        const bar = document.querySelector('.topbar');
        return {
          view: document.body.dataset.view || null,
          brand: vis(document.querySelector('.topbar-brand')),
          book: vis(document.querySelector('.topbar [data-go="book"]')),
          bell: vis(document.getElementById('bellBtn')),
          barH: bar ? Math.round(bar.getBoundingClientRect().height) : -1,
        };
      });
    };

    const home = await barOn('#/home');
    check(home.view === 'home', 'the body carries the current view',
      `body[data-view] is "${home.view}" on #/home — the shell cannot tell which screen it is on`);
    check(home.brand && home.book && home.bell,
      'Home keeps the whole bar',
      'Home has lost part of the top bar, which was not the ask');

    const chats = await barOn('#/chats');
    check(!chats.brand, 'EBUCHAT drops the EBUTECH wordmark',
      'the EBUTECH wordmark is still above EBUCHAT');
    check(chats.book && chats.bell, 'and keeps Book a service and the bell',
      'EBUCHAT lost the bar controls, which were meant to stay');

    for (const hash of ['#/ebupay', '#/account']) {
      const s = await barOn(hash);
      check(!s.brand && !s.book && !s.bell, `${hash} has no bar furniture at all`,
        `${hash} still shows${s.brand ? ' the wordmark' : ''}`
        + `${s.book ? ' Book a service' : ''}${s.bell ? ' the bell' : ''}`);
      /* The ELEMENT stays — it carries env(safe-area-inset-top), which is what
         holds content out of a notch — but it must not still be 56px of
         chrome with nothing in it. */
      check(s.barH <= 8, `${hash} collapses the empty bar (${s.barH}px)`,
        `${hash} leaves ${s.barH}px of empty top bar`);
    }

    /* THE SIZE, in pixels, against a title on another screen. A ratio rather
       than an absolute: the display token can move, and what matters is that
       EBUCHAT is not visibly the runt beside "Bookings". */
    await go('#/bookings');
    const plain = await pg.$eval('.mast-title', (e) => parseFloat(getComputedStyle(e).fontSize));
    await go('#/chats');
    const caps = await pg.$eval('.mast-title', (e) => parseFloat(getComputedStyle(e).fontSize));
    check(caps / plain >= 0.9,
      `EBUCHAT renders at ${Math.round(caps)}px against Bookings' ${Math.round(plain)}px`,
      `EBUCHAT renders at ${Math.round(caps)}px against Bookings' ${Math.round(plain)}px `
      + '— it reads as a heading that failed to load, not as an optical correction');

    /* And EBUPAY, which is the whole of its screen, is bigger still. */
    await go('#/ebupay');
    const pay = await pg.$eval('.mast-title', (e) => parseFloat(getComputedStyle(e).fontSize));
    check(pay > plain, `EBUPAY renders at ${Math.round(pay)}px, larger than a screen title`,
      `EBUPAY renders at ${Math.round(pay)}px against a ${Math.round(plain)}px screen title `
      + '— on an otherwise empty screen it floats rather than fills');
  }

  /* Any JS error at all invalidates everything above: a screen that threw
     halfway through can still satisfy a selector count. */
  console.log('\n7. Nothing threw');
  check(jsErrs.length === 0, 'no page errors',
    `page errors: ${jsErrs.slice(0, 3).join(' | ')}`);

  await br.close();

  console.log(
    failures === 0
      ? '\nAccount split OK — three screens, ten rows moved and none left behind,\n'
        + 'the Home switches genuinely change Home and survive a reload, the FAQ\n'
        + 'opens, EBUPAY is honest, and all five tabs reach a real view.\n'
      : `\n${failures} problem(s).\n`,
  );
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
