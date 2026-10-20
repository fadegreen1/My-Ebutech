// The worker portal's half of the EBUCHAT checks — the same properties as the
// client drive, because "one surface" is only true if both sides hold it.

const { chromium } = require('playwright-core');
const HERE = require('os').tmpdir();
const BASE = 'http://localhost:4602';

const PHONE = { viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const DESK = { viewport: { width: 1280, height: 860 } };

const seedToken = (ctx) => ctx.addInitScript(() => {
  localStorage.setItem('ebutech_worker_token', 'stub-token');
});

(async () => {
  const errs = [];
  const note = (m) => errs.push(m);
  const bad = [];
  const pageErrs = [];
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium' });

  const watch = (pg, tag) => {
    pg.on('response', (r) => {
      if (r.status() >= 400 && !/__no-such-photo|favicon|logo36/.test(r.url())) bad.push(r.status() + ' ' + r.url());
    });
    pg.on('pageerror', (e) => pageErrs.push(tag + ': ' + e.message));
  };

  /* ── PHONE ────────────────────────────────────────────────────────────── */
  let ctx = await browser.newContext(PHONE);
  await seedToken(ctx);
  let pg = await ctx.newPage();
  watch(pg, 'phone');

  await pg.goto(BASE + '/worker/dashboard', { waitUntil: 'networkidle' });
  await pg.waitForTimeout(900);

  /* THE BADGE MOVED WITH THE TAB. EBUCHAT used to be a screen pushed from
     inside Jobs, so it had to borrow the Jobs badge to say a client had
     written — a number on Jobs that was not about jobs. It has its own slot in
     the bar now, and its own badge. */
  const badge = await pg.$eval('#chatsBadge', (e) => (e.hidden ? '' : e.textContent)).catch(() => 'MISSING');
  if (badge !== '2') note(`EBUCHAT badge shows "${badge}", expected the 2 unread messages`);
  const strayJobsBadge = await pg.$$eval('#jobsBadge', (els) => els.length);
  if (strayJobsBadge) note('the Jobs tab still carries an unread-message badge');

  // Its own tab, which is also the tab that stays lit while it is open.
  await pg.click('[data-view="chats"]');
  await pg.waitForTimeout(700);
  let lit = await pg.$eval('.tab[aria-selected="true"]', (e) => e.dataset.view).catch(() => '');
  if (lit !== 'chats') note(`EBUCHAT lights the "${lit}" tab, expected chats`);

  const rows = await pg.$$eval('.chat-row[data-chat]', (els) => els.length);
  // Three fixtures: live, closed by stage, and closed by the four-hour window.
  // See THREAD_STATE in scripts/worker-stub.js.
  if (rows !== 3) note(`inbox rendered ${rows} rows, expected 3`);
  const photos = await pg.$$eval('.chat-row[data-chat] img.chat-photo', (els) => els.length);
  if (photos !== 1) note(`inbox shows ${photos} photos — one real, one broken URL that must fall back to initials`);

  // Open a conversation: it takes the whole screen.
  await pg.click('.chat-row[data-chat]');
  await pg.waitForTimeout(900);

  const chrome = await pg.evaluate(() => ({
    topbar: !!document.querySelector('.topbar')?.offsetHeight,
    tabs: !!document.querySelector('.tabs')?.offsetHeight,
  }));
  if (chrome.topbar) note('the EBUTECH top bar is still on screen inside a conversation');
  if (chrome.tabs) note('the bottom tabs are still on screen inside a conversation');

  const fills = await pg.evaluate(() => {
    const t = document.querySelector('.chat-thread');
    if (!t) return null;
    const r = t.getBoundingClientRect();
    return { top: Math.round(r.top), height: Math.round(r.height), vh: window.innerHeight };
  });
  if (!fills) note('no .chat-thread rendered');
  else if (Math.abs(fills.height - fills.vh) > 4 || fills.top > 2) {
    note(`the conversation is ${fills.height}px at y=${fills.top} in a ${fills.vh}px viewport`);
  }

  const send = await pg.evaluate(() => {
    const svg = document.querySelector('.chat-send svg');
    if (!svg) return null;
    const r = svg.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (!send) note('the send button has no icon in it');
  else if (send.w < 12 || send.h < 12) note(`the send icon renders ${send.w}x${send.h} — an empty circle`);

  // The header is the CLIENT, from the thread itself.
  const headName = await pg.$eval('.chat-head-name', (e) => e.textContent).catch(() => '');
  if (headName !== 'Ada Okafor') note(`conversation header shows "${headName}", expected the client`);
  if (!(await pg.$$eval('.chat-head img.chat-photo', (els) => els.length))) note('no photo on the client');
  if (!(await pg.$$eval('a[href^="tel:"]', (els) => els.length))) note('no call button in the header');

  // The client's messages are not drawn as the worker's own.
  const total = await pg.$$eval('.msg-body', (els) => els.length);
  const mine = await pg.$$eval('.msg-mine .msg-body', (els) => els.length);
  if (total - mine < 2) note("the client's messages are aligned as the worker's own");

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
  await pg.screenshot({ path: HERE + '/v2-worker-phone-chat.png' });

  // Send.
  await pg.fill('#chatBox', 'Starting Monday, draft by Friday.');
  await pg.click('.chat-send');
  await pg.waitForTimeout(1000);
  const after = await pg.$$eval('.msg-body', (els) => els.length);
  if (after !== total + 1) note(`send did not append (${total} → ${after})`);
  if ((await pg.inputValue('#chatBox')) !== '') note('the composer was not cleared after a successful send');
  const mineAfter = await pg.$$eval('.msg-mine .msg-body', (els) => els.length);
  if (mineAfter !== mine + 1) note("the worker's own message is not aligned as mine");

  // Back out: the shell returns.
  await pg.click('.chat-back');
  await pg.waitForTimeout(600);
  const backChrome = await pg.evaluate(() => ({
    topbar: !!document.querySelector('.topbar')?.offsetHeight,
    tabs: !!document.querySelector('.tabs')?.offsetHeight,
  }));
  if (!backChrome.topbar || !backChrome.tabs) note('leaving a conversation did not bring the shell back');

  /* A closed job is read-only. By index, not :nth-child — the search box is
     the list's first child, so `.chat-row:nth-child(2)` is the FIRST row. */
  await (await pg.$$('.chat-row[data-chat]'))[1].click();
  await pg.waitForTimeout(800);
  if (!(await pg.$$eval('.chat-closed-bar', (e) => e.length))) note('a closed job does not say the thread is read-only');
  if (await pg.$$eval('.chat-composer', (e) => e.length)) note('a closed job still offers a composer');

  /* A JOB LINKS INTO EBUCHAT rather than embedding a thread — but the link is
     on the JOB now, not on the list.

     Jobs used to render every job in full and carried a Message button per
     card; it is a list of summaries now, and the whole row opens the job. So
     the assertion follows the button: the list must carry the unread COUNT (a
     worker scanning the list has to see that somebody is waiting) and the job
     screen must carry the way to answer it. */
  await pg.click('.chat-back');
  await pg.waitForTimeout(500);
  await pg.click('[data-view="jobs"]');
  await pg.waitForTimeout(600);
  const jobsHtml = await pg.$eval('#view', (e) => e.innerHTML);
  if (/data-thread-input|data-action="thread"/.test(jobsHtml)) note('the old collapsed thread is still on job cards');
  if (!/data-job-open=/.test(jobsHtml)) note('the jobs list has no rows that open a job');
  if (!/chat-badge/.test(jobsHtml)) {
    note('the jobs list shows no unread count, so a worker scanning it cannot '
      + 'see that a client is waiting on a reply');
  }

  const firstJob = await pg.$('[data-job-open]');
  if (!firstJob) note('no job to open');
  else {
    await firstJob.click();
    // The job screen holds its loader for a second on purpose (openJob).
    await pg.waitForTimeout(1600);
    const jobHtml = await pg.$eval('#view', (e) => e.innerHTML);
    if (!/data-action="chat"/.test(jobHtml)) note('a job has no link into its conversation');
    if (/data-thread-input/.test(jobHtml)) note('the old collapsed thread is on the job screen');
  }

  await ctx.close();

  /* ── DESKTOP ──────────────────────────────────────────────────────────── */
  ctx = await browser.newContext(DESK);
  await seedToken(ctx);
  pg = await ctx.newPage();
  watch(pg, 'desktop');

  await pg.goto(BASE + '/worker/dashboard', { waitUntil: 'networkidle' });
  await pg.waitForTimeout(900);
  await pg.click('[data-view="chats"]');
  await pg.waitForTimeout(700);
  await pg.click('.chat-row[data-chat]');
  await pg.waitForTimeout(900);

  const panes = await pg.evaluate(() => {
    const side = document.querySelector('.chat-side');
    const thread = document.querySelector('.chat-thread');
    const back = document.querySelector('.chat-back');
    return {
      sideVisible: !!(side && side.offsetWidth),
      sideRight: side ? Math.round(side.getBoundingClientRect().right) : 0,
      threadLeft: thread ? Math.round(thread.getBoundingClientRect().left) : 0,
      threadWidth: thread ? Math.round(thread.getBoundingClientRect().width) : 0,
      backVisible: !!(back && back.offsetWidth),
      marked: !!document.querySelector('.chat-row.is-open'),
      topbar: !!document.querySelector('.topbar')?.offsetHeight,
    };
  });
  if (!panes.sideVisible) note('desktop: opening a conversation hid the list');
  if (panes.threadLeft < panes.sideRight) note('desktop: the conversation is not beside the list');
  if (panes.threadWidth < 480) note(`desktop: the conversation pane is only ${panes.threadWidth}px wide`);
  if (panes.backVisible) note('desktop: a back button is showing with the list already on screen');
  if (!panes.marked) note('desktop: the open conversation is not marked in the list');
  if (!panes.topbar) note('desktop: the top bar was hidden — full-bleed is a phone behaviour');

  await pg.screenshot({ path: HERE + '/v2-worker-desktop-chat.png' });

  // The rail collapses and is remembered.
  const railBefore = await pg.$eval('.tabs', (e) => Math.round(e.getBoundingClientRect().width));
  await pg.click('#railBtn');
  await pg.waitForTimeout(400);
  const railAfter = await pg.$eval('.tabs', (e) => Math.round(e.getBoundingClientRect().width));
  if (railAfter >= railBefore) note(`the rail did not collapse (${railBefore}px → ${railAfter}px)`);
  await pg.reload({ waitUntil: 'networkidle' });
  await pg.waitForTimeout(800);
  const railKept = await pg.$eval('.tabs', (e) => Math.round(e.getBoundingClientRect().width));
  if (railKept !== railAfter) note(`the collapsed rail was not remembered (${railAfter}px → ${railKept}px)`);

  of = await pg.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  if (of) note('desktop: HORIZONTAL OVERFLOW');

  await ctx.close();
  await browser.close();

  if (pageErrs.length) note('page errors: ' + [...new Set(pageErrs)].slice(0, 3).join(' | '));
  if (bad.length) note('failed requests: ' + [...new Set(bad)].slice(0, 4).join(' | '));

  console.log(errs.length ? '\nISSUES:\n - ' + errs.join('\n - ') + '\n'
                          : '\nNO ISSUES — worker EBUCHAT works\n');
  process.exit(errs.length ? 1 : 0);
})();
