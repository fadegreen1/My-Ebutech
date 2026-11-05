// Drives the REAL customer account against a stub, checking every point raised
// about EBUCHAT — and the things that were wrong but not reported.
//
// The last round of this passed while the send button was an empty gold circle,
// because it only asserted the button existed. Existence is not the property
// that matters for an icon; having a size is. Several checks here are written
// against that lesson: measure what a person would see, not what is in the DOM.

const { chromium } = require('playwright-core');
const HERE = require('os').tmpdir();
const URL = 'http://localhost:4601/account';

// viewport:{} — passing width/height at the top level is silently ignored and
// you get the default 1280px desktop, which is how a "phone" run once measured
// the two-pane layout and reported it as a phone bug.
const PHONE = { viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const DESK = { viewport: { width: 1280, height: 860 } };

(async () => {
  const errs = [];
  const note = (m) => errs.push(m);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium' });

  /* ══════════════════════════════════════════════════════════════════════
     PHONE
     ══════════════════════════════════════════════════════════════════════ */
  let ctx = await browser.newContext(PHONE);
  let pg = await ctx.newPage();
  const consoleErrs = [];
  const bad = [];
  const watchFailures = (page) => page.on('response', (r) => {
    // The broken photo is deliberate — it is how the initials fallback is tested.
    if (r.status() >= 400 && !/__no-such-photo|favicon|logo36/.test(r.url())) bad.push(r.status() + ' ' + r.url());
  });
  watchFailures(pg);
  pg.on('console', (m) => { if (m.type() === 'error') consoleErrs.push(m.text()); });
  pg.on('pageerror', (e) => consoleErrs.push('PAGEERROR ' + e.message));

  await pg.goto(URL, { waitUntil: 'networkidle' });
  await pg.waitForTimeout(700);

  /* ── The unread badge, before EBUCHAT is opened ──
     ON THE EBUCHAT TAB, not Bookings. Messaging used to be a row inside
     Bookings and borrowed its badge; it has its own tab now, and each tab
     badges the thing that tab is about. The PROPERTY is unchanged and is the
     only reason this assertion exists: a reply waiting for you has to be
     visible from the tab bar without opening anything. */
  const badge = await pg.$eval('#chatsBadge', (e) => (e.hidden ? '' : e.textContent)).catch(() => 'MISSING');
  if (badge !== '2') note(`EBUCHAT badge shows "${badge}", expected the 2 unread messages`);

  /* And Bookings badges something ELSE — jobs needing the client to act. Both
     must not count the same thing, or one of them is decoration. */
  const bBadge = await pg.$eval('#bookingsBadge', (e) => (e.hidden ? '' : e.textContent)).catch(() => 'MISSING');
  if (bBadge === '2') {
    note('the Bookings badge also reads "2" — it is still counting unread messages '
       + 'rather than bookings that need the client to do something');
  }

  // ── Reaching EBUCHAT from Bookings ──
  await pg.click('[data-view="bookings"]');
  await pg.waitForTimeout(400);
  const fromBookings = await pg.$$eval('.tab[data-view="chats"]', (els) => els.length);
  if (!fromBookings) note('no EBUCHAT entry point on the Bookings screen');

  await pg.click('.tab[data-view="chats"]');
  await pg.waitForTimeout(600);

  // ── The inbox ──
  const rows = await pg.$$eval('.chat-row[data-chat]', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  // Three fixtures: one live, one closed by stage, one whose four-hour window
  // ran out. See THREAD_STATE in scripts/account-stub.js.
  if (rows.length !== 3) note(`inbox rendered ${rows.length} rows, expected 3`);
  const photos = await pg.$$eval('.chat-row[data-chat] img.chat-photo', (els) => els.length);
  if (photos !== 1) {
    note(`inbox shows ${photos} photos — one row has a real photo, one has a broken URL that must fall back to initials`);
  }

  /* THE 2026 REDESIGN: the EBUTECH Assistant pinned at the top with the gold
     tick, and filters that really filter. Conversation rows are
     `.chat-row[data-chat]`; the pin is a `.chat-row` too but is not one. */
  const pin = await pg.$$eval('.chat-pin', (els) => els.map((e) => ({ tick: !!e.querySelector('.vtick'), text: e.textContent })));
  if (pin.length !== 1 || !pin[0].tick || !/EBUTECH Assistant/.test(pin[0].text)) {
    note('the EBUTECH Assistant is not pinned at the top of the inbox with the gold tick');
  }
  /* WHATSAPP'S LIST (the owner's "not too much text"): All and Unread only,
     no section headings, and a row is two lines with no service line. */
  if (await pg.$$eval('[data-chat-filter="open"]', (e) => e.length)) note('the inbox still offers an Open filter');
  if (await pg.$$eval('.chat-sec, .chat-row .chat-service', (e) => e.length)) note('the inbox still prints section headings or a service line');
  const unreadAll = await pg.$$eval('.chat-row[data-chat].is-unread', (els) => els.length);
  await pg.click('[data-chat-filter="unread"]');
  await pg.waitForTimeout(300);
  const unreadRows = await pg.$$eval('.chat-row[data-chat]', (els) => els.length);
  if (unreadRows !== unreadAll) note(`the Unread filter shows ${unreadRows} conversations, expected the ${unreadAll} with unread messages`);
  await pg.click('[data-chat-filter="all"]');
  await pg.waitForTimeout(300);

  /* The tab lit while inside EBUCHAT — its own, now that it has one. The rule
     is unchanged: a tab lights when you are inside ITS stack, never someone
     else's. It used to light Bookings because that is where EBUCHAT lived. */
  let lit = await pg.$eval('.tab[aria-selected="true"]', (e) => e.dataset.view).catch(() => '');
  if (lit !== 'chats') note(`inbox lights the "${lit}" tab, expected chats`);

  // The shell is still a normal page here — the inbox is not full-bleed.
  let chromeVisible = await pg.evaluate(() => ({
    topbar: !!document.querySelector('.topbar')?.offsetHeight,
    tabs: !!document.querySelector('.tabs')?.offsetHeight,
  }));
  if (!chromeVisible.topbar || !chromeVisible.tabs) note('the inbox hid the top bar or the tabs — only a conversation should');

  // ── Open a conversation ──
  await pg.click('.chat-row[data-chat]');
  await pg.waitForTimeout(800);

  // THE ASK: the chat fills the entire page.
  chromeVisible = await pg.evaluate(() => ({
    topbar: !!document.querySelector('.topbar')?.offsetHeight,
    tabs: !!document.querySelector('.tabs')?.offsetHeight,
  }));
  if (chromeVisible.topbar) note('the EBUTECH top bar is still on screen inside a conversation');
  if (chromeVisible.tabs) note('the Home/Bookings/Account tabs are still on screen inside a conversation');

  const fills = await pg.evaluate(() => {
    const t = document.querySelector('.chat-thread');
    if (!t) return null;
    const r = t.getBoundingClientRect();
    return { top: Math.round(r.top), height: Math.round(r.height), vh: window.innerHeight };
  });
  if (!fills) note('no .chat-thread rendered');
  else {
    if (fills.top > 2) note(`the conversation starts ${fills.top}px down instead of at the top`);
    if (Math.abs(fills.height - fills.vh) > 4) {
      note(`the conversation is ${fills.height}px tall in a ${fills.vh}px viewport — it should fill it`);
    }
  }

  // THE REPORTED BUG: the send icon.
  const send = await pg.evaluate(() => {
    const svg = document.querySelector('.chat-send svg');
    if (!svg) return null;
    const r = svg.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (!send) note('the send button has no icon in it at all');
  else if (send.w < 12 || send.h < 12) {
    note(`the send icon renders ${send.w}x${send.h} — it is an empty circle, which is the reported bug`);
  }

  // The header shows the professional, with their photo.
  const headName = await pg.$eval('.chat-head-name', (e) => e.textContent).catch(() => '');
  if (headName !== 'Chidi Obi') note(`conversation header shows "${headName}"`);
  const headPhoto = await pg.$$eval('.chat-head img.chat-photo', (els) => els.length);
  if (!headPhoto) note('no photo on the person you are talking to');

  // Nothing may scroll sideways.
  let of = await pg.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  if (of) note('conversation: HORIZONTAL OVERFLOW at 390px');


  // The newest message must be fully visible, not half-hidden behind the
  // composer — that is the message you opened the conversation to read.
  const pinned = await pg.evaluate(() => {
    const body = document.getElementById('chatBody');
    const msgs = body ? body.querySelectorAll('.msg') : [];
    const last = msgs[msgs.length - 1];
    if (!body || !last) return { ok: true };
    const b = body.getBoundingClientRect();
    const m = last.getBoundingClientRect();
    return { ok: m.bottom <= b.bottom + 1, clipped: Math.round(m.bottom - b.bottom) };
  });
  if (!pinned.ok) note(`the newest message is ${pinned.clipped}px below the bottom of the thread`);
  await pg.screenshot({ path: HERE + '/v2-phone-chat.png' });

  // ── THE ASK: the keyboard must not cover the composer ──
  // A headless browser has no keyboard, so the thing that actually breaks is
  // simulated: window.visualViewport shrinking, which is exactly what iOS does
  // when the keys come up. If the conversation is sized against the LAYOUT
  // viewport (100dvh, or `position: fixed; bottom: 0`) the composer stays where
  // it was and the keys land on top of it. If it is sized against the visual
  // viewport, it moves with it.
  const kb = await pg.evaluate(async () => {
    const vv = window.visualViewport;
    const before = document.querySelector('.chat-composer').getBoundingClientRect().bottom;
    const KEYS = 300;

    // Stand in for the keyboard: the visible area shrinks from the bottom.
    Object.defineProperty(vv, 'height', { configurable: true, value: window.innerHeight - KEYS });
    Object.defineProperty(vv, 'offsetTop', { configurable: true, value: 0 });
    vv.dispatchEvent(new Event('resize'));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    const after = document.querySelector('.chat-composer').getBoundingClientRect().bottom;
    const visibleBottom = window.innerHeight - KEYS;
    const kbOpen = document.body.classList.contains('kb-open');

    // Put it back.
    delete vv.height; delete vv.offsetTop;
    vv.dispatchEvent(new Event('resize'));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    return { before: Math.round(before), after: Math.round(after), visibleBottom, kbOpen };
  });
  if (kb.after > kb.visibleBottom + 2) {
    note(`the keyboard covers the composer: it sits at ${kb.after}px with only ${kb.visibleBottom}px visible`);
  }
  if (kb.after >= kb.before) note('the composer did not move when the visible area shrank');
  if (!kb.kbOpen) note('the page does not notice the keyboard is open (no kb-open class)');

  // ── The composer grows with the message ──
  const grew = await pg.evaluate(async () => {
    const box = document.getElementById('chatBox');
    const before = box.getBoundingClientRect().height;
    box.value = 'A'.repeat(200);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 60));
    const after = box.getBoundingClientRect().height;
    box.value = '';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    return { before: Math.round(before), after: Math.round(after) };
  });
  if (grew.after <= grew.before) {
    note(`the composer does not grow with the message (${grew.before}px → ${grew.after}px)`);
  }

  // ── Sending ──
  const before = await pg.$$eval('.msg-body', (els) => els.length);
  await pg.fill('#chatBox', 'Sounds good, sending the logo now.');
  await pg.click('.chat-send');
  await pg.waitForTimeout(900);
  const after = await pg.$$eval('.msg-body', (els) => els.length);
  if (after !== before + 1) note(`send did not append (${before} → ${after})`);
  if ((await pg.inputValue('#chatBox')) !== '') note('the composer was not cleared after a successful send');
  const mine = await pg.$$eval('.msg-mine .msg-body', (els) => els.map((e) => e.textContent.trim()));
  if (!mine.includes('Sounds good, sending the logo now.')) note("the sent message is not aligned as the client's own");

  // ── Back out: the shell comes back ──
  await pg.click('.chat-back');
  await pg.waitForTimeout(600);
  chromeVisible = await pg.evaluate(() => ({
    topbar: !!document.querySelector('.topbar')?.offsetHeight,
    tabs: !!document.querySelector('.tabs')?.offsetHeight,
    bodyClass: document.body.className,
  }));
  if (!chromeVisible.topbar || !chromeVisible.tabs) {
    note('leaving a conversation did not bring the top bar and tabs back: ' + chromeVisible.bodyClass);
  }

  /* A closed conversation says so instead of offering a composer.
     BY INDEX, NOT :nth-child. The search box is the list's first child, so
     `.chat-row:nth-child(2)` is the FIRST row — this used to open the live
     conversation and assert it was closed. */
  await (await pg.$$('.chat-row[data-chat]'))[1].click();
  await pg.waitForTimeout(700);
  const closed = await pg.$$eval('.chat-closed-bar', (els) => els.length);
  const composerOnClosed = await pg.$$eval('.chat-composer', (els) => els.length);
  if (!closed) note('a closed job does not say the conversation is read-only');
  if (composerOnClosed) note('a closed job still offers a composer');

  /* The pin opens the SAME support thread as the Help Center's "Chat with
     EBUTECH": a support chat, not an EBUCHAT thread. */
  await pg.goto(URL + '#/chats', { waitUntil: 'networkidle' });
  await pg.waitForTimeout(900);
  await pg.click('.chat-pin');
  await pg.waitForTimeout(700);
  const pinHash = await pg.evaluate(() => location.hash);
  if (!/^#\/support-chat\/([a-f0-9]{24}|new)$/.test(pinHash)) note(`the pinned Assistant opened ${pinHash}, expected a support chat`);

  await ctx.close();

  /* ══════════════════════════════════════════════════════════════════════
     DESKTOP
     ══════════════════════════════════════════════════════════════════════ */
  ctx = await browser.newContext(DESK);
  pg = await ctx.newPage();
  watchFailures(pg);
  pg.on('console', (m) => { if (m.type() === 'error') consoleErrs.push('desktop: ' + m.text()); });
  pg.on('pageerror', (e) => consoleErrs.push('desktop PAGEERROR ' + e.message));

  await pg.goto(URL + '#/chats', { waitUntil: 'networkidle' });
  await pg.waitForTimeout(900);

  // Both panes, side by side, with nothing open yet.
  let panes = await pg.evaluate(() => {
    const side = document.querySelector('.chat-side');
    const blank = document.querySelector('.chat-blank');
    return {
      side: side ? Math.round(side.getBoundingClientRect().width) : 0,
      blank: !!(blank && blank.offsetHeight),
    };
  });
  if (panes.side < 200) note(`desktop: the conversation list is ${panes.side}px wide`);
  if (!panes.blank) note('desktop: nothing explains the empty right-hand pane before a conversation is picked');

  await pg.click('.chat-row[data-chat]');
  await pg.waitForTimeout(800);

  panes = await pg.evaluate(() => {
    const side = document.querySelector('.chat-side');
    const thread = document.querySelector('.chat-thread');
    const back = document.querySelector('.chat-back');
    const open = document.querySelector('.chat-row.is-open');
    return {
      sideVisible: !!(side && side.offsetWidth),
      sideRight: side ? Math.round(side.getBoundingClientRect().right) : 0,
      threadLeft: thread ? Math.round(thread.getBoundingClientRect().left) : 0,
      backVisible: !!(back && back.offsetWidth),
      marked: !!open,
      topbar: !!document.querySelector('.topbar')?.offsetHeight,
    };
  });
  if (!panes.sideVisible) note('desktop: opening a conversation hid the list — that is the phone layout');
  if (panes.threadLeft < panes.sideRight) note('desktop: the conversation is not beside the list');
  if (panes.backVisible) note('desktop: a back button is showing with the list already on screen');
  if (!panes.marked) note('desktop: the open conversation is not marked in the list');
  if (!panes.topbar) note('desktop: the top bar was hidden — full-bleed is a phone behaviour');

  // Enter sends where there is a real keyboard.
  const beforeD = await pg.$$eval('.msg-body', (els) => els.length);
  await pg.fill('#chatBox', 'Confirming Friday.');
  await pg.press('#chatBox', 'Enter');
  await pg.waitForTimeout(900);
  const afterD = await pg.$$eval('.msg-body', (els) => els.length);
  if (afterD !== beforeD + 1) note(`desktop: Enter did not send (${beforeD} → ${afterD})`);

  // Shift+Enter must write a newline instead.
  await pg.fill('#chatBox', 'line one');
  await pg.press('#chatBox', 'Shift+Enter');
  await pg.waitForTimeout(200);
  const val = await pg.inputValue('#chatBox');
  if (!val.includes('\n')) note('desktop: Shift+Enter did not start a new line');
  await pg.fill('#chatBox', '');

  // The conversation must be wide enough to actually read in.
  const width = await pg.evaluate(() => {
    const t = document.querySelector('.chat-thread');
    const m = document.querySelector('.msg');
    return { thread: t ? Math.round(t.getBoundingClientRect().width) : 0,
             msg: m ? Math.round(m.getBoundingClientRect().width) : 0 };
  });
  if (width.thread < 480) {
    note(`desktop: the conversation pane is only ${width.thread}px wide — messages wrap after a few words`);
  }
  if (width.msg < 220) note(`desktop: a message bubble is only ${width.msg}px wide`);

  await pg.screenshot({ path: HERE + '/v2-desktop-chat.png' });

  // ── The rail collapses, and stays collapsed ──
  const railBefore = await pg.$eval('.tabs', (e) => Math.round(e.getBoundingClientRect().width));
  await pg.click('#railBtn');
  await pg.waitForTimeout(400);
  const railAfter = await pg.$eval('.tabs', (e) => Math.round(e.getBoundingClientRect().width));
  if (railAfter >= railBefore) note(`the rail did not collapse (${railBefore}px → ${railAfter}px)`);
  const labelShown = await pg.evaluate(() => {
    const s = document.querySelector('.tab span:not(.tab-badge)');
    return s ? s.getBoundingClientRect().width > 10 : true;
  });
  if (labelShown) note('the collapsed rail still shows its labels');

  await pg.screenshot({ path: HERE + '/v2-desktop-rail-mini.png' });

  await pg.reload({ waitUntil: 'networkidle' });
  await pg.waitForTimeout(700);
  const railKept = await pg.$eval('.tabs', (e) => Math.round(e.getBoundingClientRect().width));
  if (railKept !== railAfter) note(`the collapsed rail was not remembered across a reload (${railAfter}px → ${railKept}px)`);

  await pg.click('#railBtn');
  await pg.waitForTimeout(400);
  const railBack = await pg.$eval('.tabs', (e) => Math.round(e.getBoundingClientRect().width));
  if (railBack !== railBefore) note(`the rail did not expand again (${railBefore}px → ${railBack}px)`);

  of = await pg.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  if (of) note('desktop: HORIZONTAL OVERFLOW');

  await ctx.close();
  await browser.close();

  const real = consoleErrs.filter((e) => !/Failed to load resource/i.test(e));
  if (real.length) note('console errors: ' + real.slice(0, 4).join(' | '));
  if (bad.length) note('failed requests: ' + [...new Set(bad)].slice(0, 4).join(' | '));

  console.log(errs.length ? '\nISSUES:\n - ' + errs.join('\n - ') + '\n'
                          : '\nNO ISSUES — client EBUCHAT works\n');
  process.exit(errs.length ? 1 : 0);
})();
