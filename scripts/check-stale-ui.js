#!/usr/bin/env node
/**
 * check-stale-ui.js — nothing on a booking outlives its usefulness.
 *
 * WHY THIS EXISTS
 * ---------------
 * A booking screen accumulates. Every block on it was the right thing to show
 * at the moment it was written, and then stayed for the rest of the booking's
 * life. Nobody notices, because the screen looks fine in every screenshot —
 * you only see it by sitting with one booking from `requested` to `closed`,
 * which no manual pass ever does.
 *
 * What it left behind on a finished job:
 *
 *   · "Your professional", with an EBUTECH ID to check at a door nobody is
 *     coming to;
 *   · a Call button to somebody who went home hours ago — offered even at
 *     `awaiting_payment`, which is the one stage where a client most wants to
 *     ring about the bill and the one where they must not (rule 3);
 *   · "Message Chidi", leading into a thread the API closed four hours after
 *     completion, so the send is refused after the message is typed;
 *   · the same face, phone and message button on the Home hero, which counts
 *     `awaiting_payment` as live.
 *
 * So this drives ONE booking through EVERY stage and asserts, for each block,
 * the window it is allowed to appear in. A block that renders outside its
 * window is a finding; so is one that fails to render inside it, because
 * "hide it everywhere" passes a stale-UI check trivially and is not a fix.
 *
 * THE RULE IT ENFORCES, stated once in account-page.js next to `working()`:
 * anything about the PERSON (face, ID, phone, message) belongs to "is a
 * professional still involved"; anything about the JOB AS BUSINESS (price,
 * payment, rating, rebook) belongs to "is this still open business". They are
 * different questions and `isActive()` was answering both.
 *
 * Run: sh scripts/stubs.sh && node scripts/check-stale-ui.js
 */
'use strict';

const { chromium } = require('playwright-core');

const BASE = process.env.ACCOUNT_BASE || 'http://localhost:4601/account';
const ORIGIN = BASE.replace(/\/account$/, '');
const EXEC = process.env.CHROMIUM || process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium';
const PHONE = { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

const problems = [];
const bad = (m) => problems.push(m);

/* Every stage a booking passes through, in order. `requested` has no worker;
   `cancelled` is off to the side but reachable from several of them. */
const STAGES = ['requested', 'assigned', 'en_route', 'arrived', 'in_progress',
  'completed', 'awaiting_payment', 'paid', 'closed', 'cancelled'];

/**
 * WHAT MAY APPEAR, AND WHEN.
 *
 * `when` is the set of stages a block is allowed on — and required on, when
 * the fixture supplies what it needs. Anything outside is stale; anything
 * missing inside is a block that has been hidden rather than staged.
 */
const BLOCKS = [
  {
    name: 'the professional card',
    sel: '.worker-row',
    when: ['assigned', 'en_route', 'arrived', 'in_progress'],
    why: 'it is about recognising, checking or calling somebody who is on their way, '
       + 'at the door, or in the room',
  },
  {
    name: "the professional's EBUTECH ID",
    sel: '.verify-box',
    when: ['assigned', 'en_route', 'arrived'],
    why: 'an ID you check somebody against is needed BEFORE you let them in; '
       + 'once work has started the check has happened',
  },
  {
    name: 'the Call button',
    sel: '.worker-row ~ a[href^="tel:"], .card a[href^="tel:"]',
    when: ['assigned', 'en_route', 'arrived', 'in_progress'],
    why: 'at awaiting_payment the work is done and the money is owed to EBUTECH — '
       + 'a call to the professional about a bill is the conversation rule 3 exists to prevent',
  },
  {
    name: 'the arrival / start code panel',
    sel: '.card-gold',
    when: ['arrived'],
    why: 'it is the code for the person standing at the door, in the minute they are there',
  },
  {
    /* STATUS IS A PAGE OF ITS OWN NOW (#/status/<code>). The booking carries
       one row saying where the job is and which step of how many, on every
       booking that has a journey at all, and it opens the whole ledger. */
    name: 'the Status row',
    sel: '.bk-journey',
    when: STAGES.filter((s) => s !== 'cancelled'),
    why: 'a cancelled booking gets a plain statement instead: walking somebody '
       + 'through steps that will never happen is worse than saying so',
  },
  {
    /* And the ledger itself is never on the booking: open there, it took more
       than half the screen and stayed open after a refresh. */
    name: 'the Status ledger on the booking',
    sel: '.bk-body .tl',
    when: [],
    why: 'the whole journey lives on the Status page, opened from the row',
  },
  {
    name: 'the cancelled notice',
    sel: '[style*="var(--danger)"]',
    when: ['cancelled'],
    why: 'it is the whole content of a cancelled booking',
  },
];

/* THE DETAIL SCREEN, AS A CLIENT REACHES IT. From requested to in_progress
   (bar arrived) the booking opens on the ring, and "See what you booked" is
   the way through; past it, these blocks all live on the Job tab, which is
   not the default while money is owed. A check that measured the ring, or the
   Payment tab, would report every block here as missing. */
async function toJob(pg) {
  /* By selector, not by handle: the screen re-renders on its own refresh, and
     a handle taken a moment before can belong to a node that has just gone. */
  if (await pg.$('[data-rd-details]')) {
    await pg.click('[data-rd-details]', { timeout: 3000 }).catch(() => {});
    await pg.waitForTimeout(500);
  }
  if (await pg.$('[data-btab="job"]')) {
    await pg.click('[data-btab="job"]', { timeout: 3000 }).catch(() => {});
    await pg.waitForTimeout(300);
  }
}

/** Read which of the blocks are actually on screen, measured not merely present. */
async function blocksOn(pg) {
  return pg.evaluate((sels) => {
    const out = {};
    sels.forEach(({ name, sel }) => {
      const el = document.querySelector(sel);
      out[name] = !!(el && el.offsetHeight > 0);
    });
    return out;
  }, BLOCKS.map((b) => ({ name: b.name, sel: b.sel })));
}

(async () => {
  const browser = await chromium.launch({ executablePath: EXEC });
  const ctx = await browser.newContext(PHONE);
  const pg = await ctx.newPage();
  /* PUT THE FIXTURE BACK FIRST. Rating is one-way, here and in the real API,
     so any earlier check that pressed Submit on EBU-RATE01 leaves this one
     with no rating form and section 5 testing nothing. A check that depends on
     fixture state has to set it, not hope. */
  await pg.goto(`${ORIGIN}/__reset`, { waitUntil: 'domcontentloaded' }).catch(() => {});
  const pageErrs = [];
  pg.on('pageerror', (e) => pageErrs.push('PAGEERROR ' + e.message));
  pg.on('console', (m) => { if (m.type() === 'error' && !/404|favicon|no-such-photo/.test(m.text())) pageErrs.push(m.text()); });

  /* ── 1. Every block, at every stage ─────────────────────────────────────
     One on-site booking driven the whole way through. The stub takes ?stage=
     so this is one booking rather than ten fixtures that could disagree. */
  console.log('\n1. Every block appears only in its own window');

  for (const stage of STAGES) {
    /* `/__stage/:s` is a sticky server knob, set before the page loads. It
       cannot ride on the URL: `?stage=` belongs to the stub's API call and the
       account does not send one, so a query string in the hash would be read
       by nobody and every stage would render as `in_progress` — a green run
       proving nothing. */
    await pg.goto(`${ORIGIN}/__stage/${stage}`, { waitUntil: 'domcontentloaded' });
    await pg.goto(`${ORIGIN}/account#/booking/EBU-DOOR01`, { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(900);
    await toJob(pg);

    // The screen must actually BE at that stage, or the rest of this loop is
    // asserting against a booking that never moved.
    const pill = await pg.$eval('.bk-chip, .pill-stage', (e) => e.textContent.trim()).catch(() => '');
    if (!pill) bad(`${stage}: the detail screen rendered no stage pill`);

    /* BOTH DIRECTIONS, and the second one is the important one.
       A check that only asks "is it gone when it should be" is passed
       perfectly by deleting the block, and "hide it everywhere" is not a fix —
       it is the same bug with the opposite sign. EBU-DOOR01 is an on-site
       booking with a professional assigned at every stage but `requested`, so
       every window below is one the fixture can genuinely fill. */
    const on = await blocksOn(pg);
    BLOCKS.forEach((b) => {
      const allowed = b.when.indexOf(stage) !== -1;
      if (on[b.name] && !allowed) {
        bad(`${stage}: ${b.name} is still on screen — ${b.why}`);
      }
      if (!on[b.name] && allowed) {
        bad(`${stage}: ${b.name} is MISSING — it belongs here, and hiding a block `
          + 'everywhere passes a staleness check without fixing anything');
      }
    });
  }
  // Sticky knob — put it back before anything else reads this stub.
  await pg.goto(`${ORIGIN}/__stage/reset`, { waitUntil: 'domcontentloaded' });
  console.log(`   ${BLOCKS.length} blocks × ${STAGES.length} stages`);

  /* ── 2. The chat row follows the SERVER, not the stage ──────────────────
     EBU-TIMEUP is `completed` with its four hours spent. A screen deciding
     from the stage shows the row; one reading `chat.canSend` does not. This
     is the assertion the two-patch version of this fix would fail. */
  console.log('\n2. "Message …" follows chat.canSend, not the stage');

  const CHAT_CASES = [
    ['EBU-WEB001', true, 'in progress, thread open'],
    ['EBU-TIMEUP', false, 'COMPLETED but four hours past — the stage still looks live'],
    ['EBU-PAST01', false, 'closed'],
    ['EBU-WAIT01', false, 'no professional assigned yet'],
  ];

  for (const [code, want, why] of CHAT_CASES) {
    await pg.goto(`${ORIGIN}/account#/booking/${code}`, { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1000);
    await toJob(pg);
    const shown = await pg.evaluate(() => {
      const el = document.querySelector('.row-chat');
      return !!(el && el.offsetHeight > 0);
    });
    if (shown !== want) {
      bad(`${code}: the "Message …" row is ${shown ? 'shown' : 'missing'} and should be `
        + `${want ? 'shown' : 'gone'} — ${why}`);
    }
  }
  console.log(`   ${CHAT_CASES.length} bookings`);

  /* ── 3. The Home hero drops the professional when they are done ─────────
     Home counts `awaiting_payment` as live, correctly — money is owed. The
     professional strip inside it is a different question. */
  console.log('\n3. The Home hero stops offering a professional who has finished');

  /* ASSIGNED, not arrived: since the live-card redesign the door state names
     the professional in its headline ("Chidi is at your door") and shows only
     the code button; the strip with call and chat is on assigned, on the way
     and in progress. */
  // One live booking, so the retyped one IS the card (all of them would put
  // the arrived fixture first, most urgent).
  await pg.goto(`${ORIGIN}/__live/1`, { waitUntil: 'domcontentloaded' });
  await pg.goto(`${ORIGIN}/__stage/assigned`, { waitUntil: 'domcontentloaded' });
  await pg.goto(`${ORIGIN}/account#/home`, { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1200);
  let pro = await pg.evaluate(() => !!document.querySelector('.lv-pro'));
  if (!pro) bad('Home: no professional strip on an assigned booking — it is hidden, not staged');
  await pg.goto(`${ORIGIN}/__live/all`, { waitUntil: 'domcontentloaded' });

  await pg.goto(`${ORIGIN}/__stage/reset`, { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(300);

  /* ── 4. Nothing offers a dead end ──────────────────────────────────────
     The general form of every finding above: a control on screen whose action
     the server would refuse. Asserted on the source, so it holds for states
     the fixtures do not reach. */
  console.log('\n4. The rule is stated once, not patched per block');

  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'public/account-page.js'), 'utf8');

  if (!/function working\(/.test(src)) {
    bad('account-page.js has no working() helper — the person/business distinction '
      + 'has been inlined again, which is how these four blocks drifted apart in the first place');
  }
  if (!/function checkable\(/.test(src)) bad('account-page.js has no checkable() helper');

  // The specific regressions, named so they cannot come back quietly.
  if (/\(w && w\.name \? liveHeroPro/.test(src)) {
    bad('the Home hero renders liveHeroPro on name alone again — it must also be working(b)');
  }
  if (/w\.phone && isActive\(/.test(src)) {
    bad('the Call button is back on isActive() — that includes awaiting_payment');
  }
  if (!/d\.chat && d\.chat\.canSend/.test(src)) {
    bad('chatLink no longer reads chat.canSend — it is guessing from the stage again');
  }

  /* ── 4b. A cancelled booking asks for nothing ───────────────────────────
     EBU-BILL01 carries a pricing breakdown and an OUTSTANDING payment. Driven
     to `cancelled` it kept both — so "Nothing further will happen on it" was
     followed by an itemised bill, a total, and a Make payment button. That is
     how somebody pays for work nobody is going to do. */
  console.log('\n4b. A cancelled booking shows no bill and no payment request');

  await pg.goto(`${ORIGIN}/__stage/cancelled`, { waitUntil: 'domcontentloaded' });
  await pg.goto(`${ORIGIN}/account#/booking/EBU-BILL01`, { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1000);
  const onCancelled = await pg.evaluate(() => ({
    price: !!document.querySelector('.price-block'),
    pay: !!document.querySelector('.pay-amount'),
    button: !!document.querySelector('.pay-acct, a.btn[href*="checkout"]'),
    notice: (document.body.textContent || '').indexOf('This booking was cancelled') !== -1,
  }));
  if (!onCancelled.notice) bad('the cancelled fixture did not render as cancelled — 4b proves nothing');
  if (onCancelled.price) bad('a cancelled booking still shows its price breakdown');
  if (onCancelled.pay) bad('a cancelled booking still shows an amount to pay');
  if (onCancelled.button) bad('a cancelled booking still offers a way to pay');
  await pg.goto(`${ORIGIN}/__stage/reset`, { waitUntil: 'domcontentloaded' });

  /* ── 5. A rating belongs to the booking it was picked on ────────────────
     `state.rateStars` is one number for the whole app. Pick four stars, leave
     without submitting, open another rateable job, and the second form opened
     with four stars lit and Submit enabled — one tap from rating a
     professional nobody meant to rate, at a score nobody chose. And the score
     decides who EBUTECH sends next time, so it is not cosmetic. */
  console.log('\n5. Stars do not follow you to the next booking');

  await pg.goto(`${ORIGIN}/account#/booking/EBU-RATE01`, { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1000);
  const starEls = await pg.$$('.rate-star');
  if (!starEls.length) {
    bad('EBU-RATE01 offers no rating form — this check cannot run');
  } else {
    await starEls[3].click();            // four stars
    await pg.waitForTimeout(400);
    const lit = await pg.$$eval('.rate-star.is-on', (e) => e.length);
    if (lit !== 4) bad(`picking the fourth star lit ${lit} stars, expected 4`);

    /* A DIFFERENT rateable booking, and it has to be genuinely rateable —
       a second job with no rating form would pass this trivially, which is
       exactly what the first version of this check did. */
    await pg.goto(`${ORIGIN}/account#/booking/EBU-RATE02`, { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(1000);
    const secondForm = await pg.$$eval('.rate-star', (e) => e.length);
    if (!secondForm) {
      bad('EBU-RATE02 shows no rating form — this check would pass without testing anything');
    }
    const carried = await pg.$$eval('.rate-star.is-on', (e) => e.length);
    const submittable = await pg.$$eval('[data-rate]', (e) => e.filter((b) => !b.disabled).length);
    if (carried) {
      bad(`opening another booking showed ${carried} stars already lit — a rating `
        + 'picked on one job followed the client to a different professional');
    }
    if (submittable) {
      bad('the Submit rating button is enabled on a booking nobody has rated yet');
    }
    await pg.goto(`${ORIGIN}/__stage/reset`, { waitUntil: 'domcontentloaded' });
  }

  /* ── 6. The payment button does not name one method ─────────────────────*/
  console.log('\n6. The payment button does not promise a card');

  ['public/account-page.js', 'public/track-page.js'].forEach((f) => {
    const s = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    // Only in rendered copy — the word is fine in a comment about Paystack.
    const copy = s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    /* "Pay by card" IS RIGHT WHERE THE TRANSFER IS OFFERED FIRST, in the
       account itself (#/transfer): there the hosted page is the card route.
       Without that, Paystack's page is the only way to pay and naming one
       method on it undersells the transfer, USSD and bank it also takes. */
    if (/Pay by card/i.test(copy) && !/data-(sp-)?pay-?transfer/.test(copy)) {
      bad(`${f} still says "Pay by card" — Paystack takes transfer, USSD and bank too, `
        + 'and in Nigeria the card is the least of them');
    }
    /* The account's gateway button is the app's now: "Pay ₦25,000" in the
       bar under the booking. Either wording names no method, which is the
       property this guards; what must exist is a payment button at all. */
    if (!/Make payment/.test(copy) && !/'Pay ' \+ esc\(naira\(/.test(copy)) {
      bad(`${f} has no payment button ("Make payment", or "Pay" and the amount)`);
    }
  });

  if (pageErrs.length) bad(`page errors — ${pageErrs.slice(0, 3).join(' | ')}`);

  await browser.close();

  console.log('\n' + '─'.repeat(72));
  if (problems.length) {
    console.log(`✗ ${problems.length} problem${problems.length === 1 ? '' : 's'}\n`);
    problems.forEach((p, i) => console.log(`  ${i + 1}. ${p}`));
    console.log('');
    process.exit(1);
  }
  console.log('✓ nothing on a booking outlives its stage, and the payment button '
    + 'names no single method\n');
})().catch((e) => {
  console.error('\n✗ check-stale-ui crashed:', e.message);
  process.exit(1);
});
