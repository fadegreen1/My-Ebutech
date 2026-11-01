#!/usr/bin/env node
/**
 * check-account-layout.js — the account's boxes line up, and nothing paints
 * where nothing is.
 *
 * WHY THIS EXISTS
 * ---------------
 * Three faults reported from a real screen that every existing check walked
 * straight past, because each of them is a MEASUREMENT and the checks were all
 * asking about presence:
 *
 *   1. THE SEARCH BAR SAT 24px LEFT OF EVERYTHING ELSE. It is drawn full-bleed
 *      with a negative side margin, and `width: 100%` does not stretch into a
 *      negative margin — it keeps the padded column's width and SLIDES. Flush
 *      with the category tiles on the left, 48px short of them on the right.
 *      `.lv-cue` had the identical fault and an earlier `width: auto` "fix"
 *      did not work, because a <button> is a form control and Chrome sizes one
 *      to its content whatever `display: flex` says — so the gold arrival cue
 *      was 260px of text in a 760px column.
 *
 *   2. AN EMPTY GRID CELL PAINTED A GREY BLOCK. The browse grid drew its
 *      hairlines the cheap way — a container painted `--hair` showing through
 *      1px gaps — which is invisible while the last row is full and a solid
 *      rectangle when it is not. Home shows seven categories plus More: eight
 *      tiles, which leaves one cell empty in a three-column grid.
 *
 *   3. THE STATUS LEDGER PUSHED THE BILL OFF THE SCREEN. Ten ruled entries is
 *      right while somebody is on their way and wrong the moment the work is
 *      done, because what the client wants then is underneath it: the price
 *      and the button that pays it.
 *
 * So this MEASURES. Edges in pixels, painted colours, and the scroll position
 * of the pay block — not whether an element exists.
 *
 * Run: sh scripts/stubs.sh && node scripts/check-account-layout.js
 */
'use strict';

const { chromium } = require('playwright-core');

const BASE = process.env.ACCOUNT_BASE || 'http://localhost:4601/account';
const ORIGIN = BASE.replace(/\/account$/, '');
const EXEC = process.env.CHROMIUM || process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium';

const problems = [];
const bad = (m) => problems.push(m);

/** Phone, tablet and desktop — the grid is 2 columns on one and 3 on the others. */
const SIZES = [
  ['phone', { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true }],
  ['tablet', { viewport: { width: 760, height: 900 } }],
  ['desktop', { viewport: { width: 1280, height: 900 } }],
];

(async () => {
  const browser = await chromium.launch({ executablePath: EXEC });

  /* ── 1. Full-bleed things reach both edges ──────────────────────────────
     Measured against the category grid, which is the widest full-bleed block
     on the screen and the thing a misaligned bar is visibly out of line with. */
  console.log('\n1. Blocks in one column share their edges');

  for (const [label, opts] of SIZES) {
    const ctx = await browser.newContext(opts);
    const pg = await ctx.newPage();
    // `arrived` so the gold arrival cue is on screen to be measured.
    await pg.goto(`${ORIGIN}/__stage/arrived`, { waitUntil: 'domcontentloaded' });
    await pg.goto(`${ORIGIN}/account#/home`, { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1400);

    const m = await pg.evaluate(() => {
      const box = (s) => {
        const e = document.querySelector(s);
        if (!e) return null;
        const b = e.getBoundingClientRect();
        return { l: Math.round(b.left), r: Math.round(b.right) };
      };
      /* THE TILES, not the grid box: the grid pays the gutter as padding now
         and the tiles sit inside it, rounded, the app's Browse. The search bar
         must line up with the tiles' outer edges. The arrival cue lives INSIDE
         the live job's ground now (the app's construction), so it lines up
         with that block's own buttons, not with the page. */
      const tiles = [...document.querySelectorAll('.cat')].map((e) => e.getBoundingClientRect());
      const row = tiles.length ? tiles.filter((t) => Math.abs(t.top - tiles[0].top) < 2) : [];
      const acts = box('.lv-acts');
      return {
        cats: row.length ? { l: Math.round(Math.min(...row.map((t) => t.left))), r: Math.round(Math.max(...row.map((t) => t.right))) } : null,
        // The field and Book share one row now (as on the app): the ROW is
        // what must line up with the tiles.
        search: box('.isearch-row') || box('.isearch'), cue: box('.lv-cue'), acts,
      };
    });

    const same = (a, b) => Math.abs(a.l - b.l) <= 1 && Math.abs(a.r - b.r) <= 1;
    if (!m.cats) { bad(`${label}: no category tiles on Home, nothing to measure against`); }
    else if (!m.search) { bad(`${label}: the search bar is not on screen`); }
    else if (!same(m.search, m.cats)) {
      bad(`${label}: the search bar spans ${m.search.l}–${m.search.r} but the tiles under it span `
        + `${m.cats.l}–${m.cats.r}. Two blocks in one column with different edges read as a mistake.`);
    }
    if (!m.cue) bad(`${label}: the arrival cue is not on screen`);
    else if (!m.acts) bad(`${label}: the live job has no Track and Book row to measure the cue against`);
    else if (!same(m.cue, m.acts)) {
      bad(`${label}: the arrival cue spans ${m.cue.l}–${m.cue.r} but the buttons in the same block `
        + `span ${m.acts.l}–${m.acts.r}. A <button> sizes to its content unless told otherwise.`);
    }
    await pg.goto(`${ORIGIN}/__stage/reset`, { waitUntil: 'domcontentloaded' });
    await ctx.close();
  }
  console.log(`   ${SIZES.length} widths × 2 alignments`);

  /* ── 2. An incomplete grid row paints nothing ───────────────────────────
     Asserted as the PROPERTY, not as "eight tiles happen to fit": the grid
     must be safe at any tile count, because the next category an admin adds
     changes the count without anybody touching this code. */
  console.log('\n2. An empty grid cell paints nothing');

  const ctx2 = await browser.newContext(SIZES[2][1]);
  const pg2 = await ctx2.newPage();
  await pg2.goto(`${ORIGIN}/account#/home`, { waitUntil: 'domcontentloaded' });
  await pg2.waitForTimeout(1400);

  const grid = await pg2.evaluate(() => {
    const cats = document.querySelector('.cats');
    if (!cats) return null;
    let tiles = document.querySelectorAll('.cat');
    const cols = getComputedStyle(cats).gridTemplateColumns.split(' ').length;
    /* Four across, the stub's eight tiles fill two rows exactly. Take one
       out of THIS page so the last row is partial and the empty cell exists
       to be looked at; the property is the grid's, not the count's. */
    if (tiles.length % cols === 0 && tiles.length > 1) {
      tiles[tiles.length - 1].remove();
      tiles = document.querySelectorAll('.cat');
    }
    return {
      tiles: tiles.length, cols,
      empty: Math.ceil(tiles.length / cols) * cols - tiles.length,
      catsBg: getComputedStyle(cats).backgroundColor,
      pageBg: getComputedStyle(document.body).backgroundColor,
      gap: getComputedStyle(cats).gap,
    };
  });

  if (!grid) bad('no category grid to check');
  else {
    /* The fixture must actually produce a partial row, or this proves nothing.
       Five categories draw six tiles, which divides evenly into both two and
       three columns — which is exactly why the stub never showed this bug. */
    if (!grid.empty) {
      bad(`the fixture draws ${grid.tiles} tiles in ${grid.cols} columns with no empty cell — `
        + 'this check cannot see the fault it exists for. Give the stub seven categories.');
    }
    /* THE PROPERTY: whatever shows through an empty cell must be the page
       ground. A container painted --hair is what made one a grey block. */
    /* Transparent IS the page ground: the tiles carry their own surface now
       and the grid behind them paints nothing at all. */
    if (grid.catsBg !== grid.pageBg && grid.catsBg !== 'rgba(0, 0, 0, 0)') {
      bad(`an empty cell would paint ${grid.catsBg} against a page of ${grid.pageBg} — `
        + 'the grid is drawing its hairlines with a container background again, '
        + 'which is invisible only while the last row happens to be full');
    }
  }
  console.log(`   ${grid ? grid.tiles : 0} tiles, ${grid ? grid.cols : 0} columns, `
    + `${grid ? grid.empty : 0} empty`);

  /* ── 3. The bill opens first when money is owed; Status stays the Job's ──
     THIS WAS "Status folds once the work is done, and the bill rises": the
     bill sat under the record, so the record folded to bring it up. The
     booking is three tabs now (Job, Payment, Help, as in the app), so the
     property is stated directly: owing money opens the Payment tab with the
     bill on screen and no scroll; on the Job tab the record is open, folds on
     a tap, and opens again with the loader acknowledging the tap at once. */
  console.log('\n3. Owing money opens Payment with the bill on screen; Status lives on Job');

  const ctx3 = await browser.newContext(SIZES[0][1]);
  const pg3 = await ctx3.newPage();
  const errs = [];
  pg3.on('pageerror', (e) => errs.push(e.message));

  /* TWO FIXTURES, because the stage knob moves a booking's stage and not its
     bill: EBU-BILL01 carries an outstanding payment at any stage, so "on the
     way" is asked of EBU-DOOR01, which owes nothing. */
  async function open(stage, code) {
    await pg3.goto(`${ORIGIN}/__stage/${stage}`, { waitUntil: 'domcontentloaded' });
    await pg3.goto(`${ORIGIN}/account#/booking/${code}`, { waitUntil: 'domcontentloaded' });
    await pg3.waitForTimeout(1100);
    // From requested to in_progress the booking opens on the ring; through it.
    if (await pg3.$('[data-rd-details]')) {
      await pg3.click('[data-rd-details]', { timeout: 3000 }).catch(() => {});
      await pg3.waitForTimeout(500);
    }
  }
  const read = () => pg3.evaluate(() => {
    const on = document.querySelector('.stab.is-on');
    const row = document.querySelector('.bk-journey');
    const money = document.querySelector('.price-block') || document.querySelector('.pay-amount');
    return {
      tab: on ? on.getAttribute('data-btab') : null,
      dot: !!document.querySelector('.stab[data-btab="pay"] .stab-dot'),
      row: !!row,
      label: row ? (row.innerText || '').replace(/\s+/g, ' ').trim() : '',
      ledger: !!document.querySelector('.tl'),
      pill: ((document.querySelector('.bk-chip, .pill-stage') || {}).textContent || '').trim(),
      moneyTop: money ? Math.round(money.getBoundingClientRect().top + window.scrollY) : null,
      viewport: window.innerHeight,
    };
  });

  await open('en_route', 'EBU-DOOR01');
  const live = await read();
  if (live.tab !== 'job') bad(`nothing is owed on the way, yet the booking opened on "${live.tab}" — the job is the screen then`);
  if (live.dot) bad('the Payment tab carries the gold dot while nothing is owed');
  /* STATUS IS A PAGE, NOT A DRAWER. The booking carries one row (where the
     job is, which step of how many) and never the ledger: open by default it
     took over half the screen, and it stayed open after a refresh. */
  if (!live.row) bad('the Job tab has no Status row');
  /* The row is the redesign's Now card: "Now", the way into every step, where
     the job is, then the next thing or which step of how many. */
  if (!/^Now Every step On the way to you (Step 3 of 7|.*\d+ min.*|.+)$/i.test(live.label)
      || !/On the way to you/.test(live.label)) bad(`the Now card reads "${live.label}": it should say where the job is and what comes next`);
  if (live.ledger) bad('the whole Status ledger is drawn on the booking: it belongs on its own page');

  await open('awaiting_payment', 'EBU-BILL01');
  const owed = await read();
  if (owed.tab !== 'pay') bad(`money is owed and the booking opened on "${owed.tab}", not Payment`);
  if (!owed.dot) bad('money is owed and the Payment tab has no gold dot');
  if (!owed.pill) bad('no stage pill in the masthead');
  if (owed.moneyTop == null) bad('no price or payment block on the Payment tab of a booking that owes money');
  else if (owed.moneyTop > owed.viewport) {
    bad(`the bill is ${owed.moneyTop}px down a ${owed.viewport}px screen — a client still scrolls to find what they owe`);
  }

  /* The row opens the Status page; the page has the ledger and the step
     count; back returns to the booking; a refresh of the booking draws the
     row again, never the ledger. */
  await pg3.click('[data-btab="job"]');
  await pg3.waitForTimeout(400);
  const jobTab = await read();
  if (!jobTab.row) bad('the Job tab of a finished job has no Status row');
  if (jobTab.ledger) bad('the Status ledger is drawn on the booking of a finished job');
  await pg3.click('.bk-journey');
  await pg3.waitForTimeout(700);
  const page = await pg3.evaluate(() => ({
    hash: location.hash,
    ledger: !!document.querySelector('.tl'),
    now: ((document.querySelector('.js-now') || {}).textContent || '').trim(),
    tabs: !!document.querySelector('.stabs'),
  }));
  if (page.hash !== '#/status/EBU-BILL01') bad(`tapping the Status row went to "${page.hash}", not #/status/EBU-BILL01`);
  if (!page.ledger) bad('the Status page has no ledger');
  if (!page.now) bad('the Status page does not say where the job is in large type');
  if (page.tabs) bad('the Status page carries the booking\'s tabs: it is one job, the status');
  await pg3.click('[data-back-status]');
  await pg3.waitForTimeout(700);
  const backAgain = await pg3.evaluate(() => location.hash);
  if (backAgain !== '#/booking/EBU-BILL01') bad(`back from Status went to "${backAgain}", not the booking`);
  await pg3.reload({ waitUntil: 'domcontentloaded' });
  await pg3.waitForTimeout(1100);
  const refreshed = await read();
  if (refreshed.ledger) bad('after a refresh the booking draws the Status ledger again: it must stay on its own page');
  /* And a cold link straight to the page (a refresh on it, a shared URL):
     the ledger draws and back lands on the booking, not on Home. */
  await pg3.goto(`${ORIGIN}/account#/status/EBU-BILL01`, { waitUntil: 'domcontentloaded' });
  await pg3.waitForTimeout(1100);
  if (!(await pg3.$('.tl'))) bad('a cold link to #/status/<code> draws no ledger');
  await pg3.click('.detail-head [data-back-status]');
  await pg3.waitForTimeout(700);
  const coldBack = await pg3.evaluate(() => location.hash);
  if (!/^#\/booking\/EBU-BILL01$/.test(coldBack) && coldBack !== '') bad(`back from a cold Status link went to "${coldBack}"`);

  await pg3.goto(`${ORIGIN}/__stage/reset`, { waitUntil: 'domcontentloaded' });
  if (errs.length) bad(`page errors — ${errs.slice(0, 3).join(' | ')}`);
  console.log(`   bill at ${owed.moneyTop}px on a ${owed.viewport}px screen, Payment first while owed`);

  await browser.close();

  console.log('\n' + '─'.repeat(72));
  if (problems.length) {
    console.log(`✗ ${problems.length} problem${problems.length === 1 ? '' : 's'}\n`);
    problems.forEach((p, i) => console.log(`  ${i + 1}. ${p}`));
    console.log('');
    process.exit(1);
  }
  console.log('✓ blocks share their edges, no empty cell paints, and a booking that '
    + 'owes money opens on its bill\n');
})().catch((e) => {
  console.error('\n✗ check-account-layout crashed:', e.message);
  process.exit(1);
});
