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
  console.log('\n1. Full-bleed blocks share both edges');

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
      return { cats: box('.cats'), search: box('.isearch'), cue: box('.lv-cue') };
    });

    if (!m.cats) { bad(`${label}: no category grid on Home — nothing to measure against`); }
    else {
      [['the search bar', m.search], ['the arrival cue', m.cue]].forEach(([what, b]) => {
        if (!b) { bad(`${label}: ${what} is not on screen`); return; }
        // 1px of rounding is fine; a shifted or shrunken box is tens of px out.
        if (Math.abs(b.l - m.cats.l) > 1 || Math.abs(b.r - m.cats.r) > 1) {
          bad(`${label}: ${what} spans ${b.l}–${b.r} but the grid beside it spans `
            + `${m.cats.l}–${m.cats.r}. A negative side margin widens \`width: auto\` on a DIV, `
            + 'moves a fixed width, and does neither on a <button>, which sizes to its content.');
        }
      });
    }
    await pg.goto(`${ORIGIN}/__stage/reset`, { waitUntil: 'domcontentloaded' });
    await ctx.close();
  }
  console.log(`   ${SIZES.length} widths × 2 blocks`);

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
    const tiles = document.querySelectorAll('.cat');
    const cols = getComputedStyle(cats).gridTemplateColumns.split(' ').length;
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
    if (grid.catsBg !== grid.pageBg) {
      bad(`an empty cell would paint ${grid.catsBg} against a page of ${grid.pageBg} — `
        + 'the grid is drawing its hairlines with a container background again, '
        + 'which is invisible only while the last row happens to be full');
    }
  }
  console.log(`   ${grid ? grid.tiles : 0} tiles, ${grid ? grid.cols : 0} columns, `
    + `${grid ? grid.empty : 0} empty`);

  /* ── 3. Status folds away, and the bill comes up the screen ─────────────*/
  console.log('\n3. Status folds once the work is done, and the bill rises');

  const ctx3 = await browser.newContext(SIZES[0][1]);
  const pg3 = await ctx3.newPage();
  const errs = [];
  pg3.on('pageerror', (e) => errs.push(e.message));

  /** Where the price/payment block sits down the page, and the ledger state. */
  async function atStage(stage) {
    await pg3.goto(`${ORIGIN}/__stage/${stage}`, { waitUntil: 'domcontentloaded' });
    await pg3.goto(`${ORIGIN}/account#/booking/EBU-BILL01`, { waitUntil: 'domcontentloaded' });
    await pg3.waitForTimeout(1100);
    return pg3.evaluate(() => {
      const head = document.querySelector('.status-head');
      const tl = document.querySelector('.tl');
      const money = document.querySelector('.price-block') || document.querySelector('.pay-amount');
      return {
        head: !!head,
        label: head ? (head.textContent || '').replace(/\s+/g, ' ').trim() : '',
        open: head ? head.getAttribute('aria-expanded') === 'true' : null,
        ledger: !!(tl && tl.offsetHeight > 0),
        // The stage, where it actually belongs: the job header at the top.
        pill: (document.querySelector('.pill-stage') || {}).textContent
          ? document.querySelector('.pill-stage').textContent.trim() : '',
        moneyTop: money ? Math.round(money.getBoundingClientRect().top + window.scrollY) : null,
        viewport: window.innerHeight,
      };
    });
  }

  const live = await atStage('en_route');
  const done = await atStage('awaiting_payment');

  if (!live.head) bad('the booking screen has no Status header');
  if (!/Status/.test(live.label)) bad(`the header reads "${live.label}" — it must say Status`);
  if (/Progress/i.test(live.label)) bad('the header still says "Progress"');

  // While somebody is working, the record is the screen and stays open.
  if (!live.open || !live.ledger) {
    bad('the Status ledger is folded away while a professional is on the way — '
      + 'that is the one time it is the point of the screen');
  }
  // Once the work is done it folds, and the header still answers the question.
  if (done.open || done.ledger) {
    bad('the Status ledger is still open at awaiting_payment — it pushes the bill '
      + 'and the pay button below the fold, which is what the client came back for');
  }
  /* FOLDING HIDES THE HISTORY, NEVER THE ANSWER — and the answer lives in the
     stage pill at the top of the screen, not on this header. It was on both
     for a while, a few hundred pixels apart saying the same words, which reads
     as two facts until you work out it is one. So the assertion is that the
     pill is there and says the stage, and that the header does NOT repeat it. */
  if (!done.pill) {
    bad('a folded Status leaves no stage anywhere on the screen — the job header pill is gone');
  }
  if (done.label.replace(/Status/i, '').trim()) {
    bad(`the Status header reads "${done.label}" — the stage is already the pill above it, `
      + 'and one screen saying "Payment due" twice reads as two different facts');
  }

  // The measurement that matters: the bill has to come up the screen.
  if (done.moneyTop == null) bad('no price or payment block on a booking awaiting payment');
  else if (live.moneyTop != null && done.moneyTop >= live.moneyTop) {
    bad(`the bill sits at ${done.moneyTop}px folded and ${live.moneyTop}px open — folding freed nothing`);
  } else if (done.moneyTop > done.viewport) {
    bad(`the bill is still ${done.moneyTop}px down a ${done.viewport}px screen — `
      + 'a client still has to scroll to find what they owe');
  }

  /* And it opens again on a tap, because the record does not go away.
   *
   * TWO MEASUREMENTS NOW, and the first is the one that matters more. Opening
   * Status refetches the booking behind a loader for 1.5s, so a single check
   * 400ms after the tap found no ledger and reported the toggle broken — it
   * was looking at the loader. Asserting only the ledger, after a long enough
   * wait, would have hidden the opposite failure: a tap that shows NOTHING for
   * a second and a half while it fetches. So: the tap is acknowledged
   * immediately, and the ledger arrives after the settle. */
  await pg3.click('.status-head');
  await pg3.waitForTimeout(300);
  const acked = await pg3.evaluate(() => ({
    open: document.querySelector('.status-head').getAttribute('aria-expanded') === 'true',
    waiting: !!document.querySelector('.status-wait'),
    ledger: !!document.querySelector('.tl'),
  }));
  if (!acked.open) bad('tapping Status did not mark the header expanded');
  if (!acked.waiting && !acked.ledger) {
    bad('tapping Status showed neither a loader nor the ledger — the tap looks ignored');
  }

  await pg3.waitForTimeout(1800);
  const reopened = await pg3.evaluate(() => ({
    open: document.querySelector('.status-head').getAttribute('aria-expanded') === 'true',
    ledger: !!document.querySelector('.tl'),
    waiting: !!document.querySelector('.status-wait'),
  }));
  if (!reopened.open || !reopened.ledger) bad('tapping Status did not reopen the ledger');
  if (reopened.waiting) bad('the Status loader is still up after the settle — it never resolves');

  await pg3.goto(`${ORIGIN}/__stage/reset`, { waitUntil: 'domcontentloaded' });
  if (errs.length) bad(`page errors — ${errs.slice(0, 3).join(' | ')}`);
  console.log(`   bill at ${live.moneyTop}px open → ${done.moneyTop}px folded `
    + `(screen ${done.viewport}px)`);

  await browser.close();

  console.log('\n' + '─'.repeat(72));
  if (problems.length) {
    console.log(`✗ ${problems.length} problem${problems.length === 1 ? '' : 's'}\n`);
    problems.forEach((p, i) => console.log(`  ${i + 1}. ${p}`));
    console.log('');
    process.exit(1);
  }
  console.log('✓ full-bleed blocks share their edges, no empty cell paints, '
    + 'and the bill is on screen once the work is done\n');
})().catch((e) => {
  console.error('\n✗ check-account-layout crashed:', e.message);
  process.exit(1);
});
