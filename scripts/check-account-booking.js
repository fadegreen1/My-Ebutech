#!/usr/bin/env node
/**
 * check-account-booking.js — drive the account's booking form in a browser
 * and prove a client can book more than one service.
 *
 * WHY A BROWSER AND NOT A REGEX. The complaint was "on the web app I can't
 * book multiple services", and every part of that is behaviour: a counter that
 * updates, a row that ticks, a second trade that is refused with a sentence, a
 * category change that forgets what came before, and a POST body carrying
 * every id. None of it is visible in the source — the form read correctly for
 * months while shipping one service, because the `<select>` could only hold
 * one and nothing anywhere said so.
 *
 * It drives the REAL page (views/pages/account.ejs + public/account-page.js)
 * against scripts/account-stub.js, which stands in for the API with no
 * database. The POST is intercepted so nothing is created: what is asserted is
 * the body the page would have sent.
 *
 * Phone width, 390px, because that is what most clients are on.
 *
 * Run: node scripts/check-account-booking.js
 */
'use strict';

const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 4601;
const BASE = `http://localhost:${PORT}`;
/* The machine's own Chromium, same env vars the other browser checks read.
   Never a download: playwright-core and the installed browser build drift
   apart, and `launch()` without this asks for a build that is not here. */
const EXEC = process.env.CHROMIUM || process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium';

let chromium;
try {
  ({ chromium } = require('playwright-core'));
} catch {
  console.log('check-account-booking — SKIPPED');
  console.log('');
  console.log('  playwright-core is not installed, so the form cannot be driven.');
  console.log('  `npm i -D playwright-core` and run this again. Chromium itself');
  console.log('  is already on the machine (PLAYWRIGHT_BROWSERS_PATH).');
  process.exit(0);
}

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { failures += 1; console.log(`  FAIL  ${m}`); };
const check = (cond, good, why) => (cond ? ok(good) : bad(why));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer(tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`${BASE}/api/services/tree`);
      if (r.ok) return true;
    } catch { /* not up yet */ }
    await sleep(250);
  }
  return false;
}

(async () => {
  console.log('\ncheck-account-booking — can a client book more than one service?\n');

  /* REFUSE A STUB THAT IS ALREADY RUNNING: a stale one from a crashed run
     serves old code, ours fails to bind silently, and the check then tests
     the stale copy. See check-web-radial.js, where that happened. */
  try {
    if ((await fetch(`${BASE}/api/services/tree`)).ok) {
      console.log('✗ something is already serving on 4601, probably a stale stub.');
      console.log('  Stop it by its pid (not pkill -f) and run this again.');
      process.exit(1);
    }
  } catch { /* nothing there, which is what we want */ }

  const stub = spawn(process.execPath, [path.join(ROOT, 'scripts/account-stub.js')],
    { cwd: ROOT, stdio: 'ignore' });
  let browser;

  try {
    if (!await waitForServer()) {
      console.log('✗ the stub never came up on ' + PORT);
      process.exit(1);
    }

    browser = await chromium.launch({ executablePath: EXEC });
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });

    /* The POST never leaves. What matters is the body the page assembled. */
    let posted = null;
    await page.route('**/api/contact', async (route) => {
      posted = JSON.parse(route.request().postData() || '{}');
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'success', data: { trackingCode: 'EBU-TEST01' } }),
      });
    });

    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message)));

    /* SERVICES ARE CHOSEN ON THE CATEGORY SCREEN NOW (NEW-59): the form has
       no services step, and Book with nothing chosen opens the categories. */
    await page.goto(`${BASE}/account#/book`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1200);
    const emptyBook = await page.evaluate(() => location.hash);
    await page.goto(`${BASE}/account#/category/cat-elec`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-pick]', { timeout: 15000 });

    /* ── 1. The rule loaded at all ───────────────────────────────────────── */
    console.log('1. The shared rule is on the page, and the form is not where services are chosen');
    {
      const cap = await page.evaluate(() => (window.EBUBasket
        ? window.EBUBasket.cap({ maxServicesPerBooking: 1 }) : null));
      check(cap === 1, 'EBUBasket is loaded and answers for a cap of one',
        'window.EBUBasket is missing or wrong. /basket.js did not load before '
        + '/account-page.js, and every picker on the page is then broken.');
      check(emptyBook === '#/categories', 'Book with nothing chosen opens the categories',
        `#/book with an empty basket landed on "${emptyBook}". The form has no services `
        + 'step any more (the owner asked for "What do you need?" to go).');
    }

    /* ── 2. A trade category takes five ──────────────────────────────────── */
    console.log('\n2. An electrician can be booked for more than one job');
    {
      const rows = await page.locator('[data-pick]').count();
      check(rows === 2, `${rows} services on screen as rows, not a dropdown`,
        `expected the category's 2 services as tickable rows, saw ${rows}.`);

      const lede = ((await page.locator('.svc-lede').first().textContent()) || '').trim();
      check(/up to 5/.test(lede), `the screen says "${lede}" before anything is picked`,
        `the lede reads "${lede}". Saying "up to 5" is what tells somebody they `
        + 'may pick more than one BEFORE they have, which is the whole feature.');

      await page.locator('[data-pick]', { hasText: 'Fan repairs' }).click();
      await page.locator('[data-pick]', { hasText: 'Full wiring' }).click();
      await page.waitForTimeout(150);

      const on = await page.locator('[data-pick][aria-checked="true"]').count();
      const badge = ((await page.locator('.bsk-badge').first().textContent().catch(() => '')) || '').trim();
      check(on === 2 && badge === '2',
        `two services ticked, and Continue carries ${badge}`,
        `${on} row(s) ticked and Continue says "${badge}". This is the `
        + 'complaint itself: a client who books switches, sockets and a rewire '
        + 'as one job on their phone must be able to do it here.');
    }

    /* ── 3. Change goes back to the category, and the description survives ─ */
    console.log('\n3. Change returns to the category with the ticks, and keeps what was typed');
    {
      await page.locator('[data-basket-go]').click();
      await page.waitForSelector('#bkMessage', { timeout: 10000 });
      const chips = await page.locator('.bf-for-chip').count();
      check(chips === 2, `Describe shows the ${chips} chosen services as chips beside Change`,
        `Describe shows ${chips} service chip(s) for two chosen.`);
      await page.fill('#bkMessage', 'Three sockets dead and the DB trips at night.');
      await page.locator('[data-bk-change]').click();
      await page.waitForSelector('[data-pick]', { timeout: 10000 });
      const there = await page.evaluate(() => location.hash);
      const still = await page.locator('[data-pick][aria-checked="true"]').count();
      check(there === '#/category/cat-elec' && still === 2,
        'Change goes back to the category, both services still ticked',
        `Change went to "${there}" with ${still} ticked.`);
      await page.locator('[data-basket-go]').click();
      await page.waitForSelector('#bkMessage', { timeout: 10000 });
      const msg = await page.inputValue('#bkMessage');
      check(msg.indexOf('sockets') !== -1,
        'and the description is still there on the way back',
        'going back to change the services took the description with it. '
        + 'Losing a job description to a tap is the kind of thing nobody '
        + 'reports — they just stop using it.');
    }

    /* ── 4. Web Development takes exactly one, and says why ──────────────── */
    console.log('\n4. Web Development takes one, and the screen says why');
    {
      await page.goto(`${BASE}/account#/category/cat-web`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-pick]', { timeout: 10000 });
      const emptied = await page.locator('[data-pick][aria-checked="true"]').count();
      check(emptied === 0, 'a different category starts with nothing ticked',
        `${emptied} row(s) were already ticked. Everything in a basket belongs `
        + 'to the category it was picked under — one booking goes to one professional.');
      const lede = ((await page.locator('.svc-lede').first().textContent()) || '').trim();
      check(/Choose one/.test(lede) && /own piece of work/.test(lede),
        `and it says "${lede}"`,
        `the screen reads "${lede}". A backend developer is not a frontend developer.`);
      await page.locator('[data-pick]', { hasText: 'Website build' }).click();
      await page.locator('[data-pick]', { hasText: 'E-commerce store' }).click();
      await page.waitForTimeout(150);
      const on = await page.locator('[data-pick][aria-checked="true"]').count();
      const kept = ((await page.locator('[data-pick][aria-checked="true"]').first().textContent().catch(() => '')) || '');
      check(on === 1 && /E-commerce/.test(kept), 'a second tap swaps the one choice, as a radio does',
        `${on} rows are ticked ("${kept.trim()}"); under a cap of one the last tap is the choice.`);
    }

    /* ── 5. Every service picked reaches the server ──────────────────────── */
    console.log('\n5. Every service picked is in the request, and the account is who books');
    {
      await page.goto(`${BASE}/account#/category/cat-elec`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-pick]', { timeout: 10000 });
      await page.locator('[data-pick]', { hasText: 'Fan repairs' }).click();
      await page.locator('[data-pick]', { hasText: 'Full wiring' }).click();
      await page.locator('[data-basket-go]').click();
      await page.waitForSelector('#bkMessage', { timeout: 10000 });
      await page.fill('#bkMessage', 'Three sockets dead and the DB trips at night.');
      await page.locator('.bf-go').click();
      await page.waitForSelector('[data-bk-addr]', { timeout: 10000 });

      const where = await page.evaluate(() => ({
        hash: location.hash,
        chosen: (document.querySelector('[data-bk-addr][aria-checked="true"] .ad-label') || {}).textContent || '',
        personal: document.querySelectorAll('#bookForm input[type="email"], #bookForm input[inputmode="tel"], #bookForm input[type="tel"]').length,
        stateSelect: !!document.querySelector('#bookForm select[data-book="state"], #bkState'),
      }));
      check(where.hash === '#/book/where' && /Home/.test(where.chosen),
        'Where opens with the default address already chosen',
        `on ${where.hash} the chosen address was "${where.chosen}". The default `
        + 'is chosen on arrival, so most bookings never touch this step.');
      check(where.personal === 0 && !where.stateSelect,
        'and asks for no email, no phone and no state: the account answers those',
        `Where carries ${where.personal} personal field(s)${where.stateSelect ? ' and a State select' : ''}. `
        + 'Personal details change in Personal details, never mid-booking.');

      // Back walks one step, and forward returns to Where.
      await page.locator('.detail-head [data-back]').click();
      await page.waitForTimeout(500);
      const stepBack = await page.evaluate(() => location.hash);
      // Describe is the form's first address: #/book, or #/book/describe.
      const onDescribe = await page.locator('#bkMessage').count();
      check((stepBack === '#/book' || stepBack === '#/book/describe') && onDescribe === 1,
        'Back from Where goes to Describe',
        `Back from Where went to "${stepBack}". The owner's complaint: Back took `
        + 'them to the service list instead of the step before.');
      await page.goForward();
      await page.waitForSelector('[data-bk-addr]', { timeout: 10000 });

      await page.locator('.bf-go').click();
      for (let i = 0; i < 40 && !posted; i++) await sleep(150);

      check(!!posted, 'the form submitted',
        'no POST to /api/contact was made. Something above it refused, and '
        + 'the error under the field says which.');
      if (posted) {
        const ids = posted.specificServiceIds || [];
        check(Array.isArray(ids) && ids.length === 2,
          `both service ids were sent (${ids.join(', ')})`,
          `the body carried ${JSON.stringify(ids)}. The form would collect two `
          + 'and book one, which is the version of this bug nobody can see on '
          + 'the screen.');
        check(ids[0] === 'svc-fan' && ids[1] === 'svc-wire',
          'in the order they were ticked',
          `order was ${JSON.stringify(ids)}. The first is the one the booking `
          + 'is named after.');
        check(posted.specificServiceId === 'svc-fan',
          'and the first also goes in the old single field',
          `specificServiceId was ${JSON.stringify(posted.specificServiceId)}. `
          + 'Readers on the server still reach for it; dropping it is a quiet '
          + 'regression for anything that does.');
        check(posted.name === 'Ada Okafor' && posted.email === 'ada@example.com' && !!posted.phone,
          'who is booking came from the account',
          `name/email/phone were ${JSON.stringify([posted.name, posted.email, posted.phone])}.`);
        check(/Mbaise/.test(posted.address || '') && posted.state === 'Imo' && posted.propertyType === 'Duplex',
          'and the address, state and building came from the chosen saved address',
          `address/state/type were ${JSON.stringify([posted.address, posted.state, posted.propertyType])}.`);
      }
    }

    /* ── 5b. A new address is three things, and its state is read ──────── */
    console.log('\n5b. Add address: a name, where it is, what kind of building');
    {
      const p3 = await browser.newPage({ viewport: { width: 390, height: 900 } });
      p3.on('pageerror', (e) => errors.push(String(e.message)));
      let sent = null;
      await p3.route('**/api/contact', async (route) => {
        sent = JSON.parse(route.request().postData() || '{}');
        await route.fulfill({ status: 201, contentType: 'application/json',
          body: JSON.stringify({ status: 'success', data: { trackingCode: 'EBU-TEST02' } }) });
      });
      await p3.goto(`${BASE}/account#/category/cat-elec`, { waitUntil: 'domcontentloaded' });
      await p3.waitForSelector('[data-pick]', { timeout: 15000 });
      await p3.locator('[data-pick]', { hasText: 'Fan repairs' }).click();
      await p3.locator('[data-basket-go]').click();
      await p3.waitForSelector('#bkMessage', { timeout: 10000 });
      await p3.fill('#bkMessage', 'The AC at the office drips water.');
      await p3.locator('.bf-go').click();
      await p3.locator('[data-bk-go="place"]').click();
      await p3.waitForSelector('#bkDraftAddress', { timeout: 10000 });
      const fields = await p3.evaluate(() => ({
        state: !!document.querySelector('#bookForm select, #bookForm input[placeholder="Imo"]'),
        personal: document.querySelectorAll('#bookForm input[type="email"], #bookForm input[type="tel"], #bookForm input[inputmode="tel"]').length,
      }));
      check(!fields.state && fields.personal === 0,
        'no State, email or phone field on it',
        'the Add address page asks for a state, an email or a phone.');
      await p3.locator('[data-bk-name="Office"]').click();
      await p3.fill('#bkDraftAddress', 'Plot 4 Trans Amadi Layout, Port Harcourt');
      const tag = ((await p3.locator('#bkDraftFacts .bf-fact span').first().textContent().catch(() => '')) || '').trim();
      check(tag === 'Rivers', `the state is read off the address ("${tag}")`,
        `the state tag reads "${tag}" for an address in Port Harcourt.`);
      await p3.locator('[data-bk-type="Office"]').click();
      await p3.locator('.bf-go').click();
      await p3.waitForSelector('[data-bk-addr]', { timeout: 10000 });
      const chosen = ((await p3.locator('[data-bk-addr][aria-checked="true"] .ad-label').textContent().catch(() => '')) || '').trim();
      check(chosen === 'Office' && (await p3.evaluate(() => location.hash)) === '#/book/where',
        'saving it returns to Where with the new address chosen',
        `after saving, the chosen address is "${chosen}".`);
      await p3.locator('.bf-go').click();
      for (let i = 0; i < 40 && !sent; i++) await sleep(150);
      check(!!sent && sent.state === 'Rivers' && sent.propertyType === 'Office' && /Trans Amadi/.test(sent.address || ''),
        'and the booking goes there, in Rivers, to an office',
        `the booking carried ${JSON.stringify(sent && [sent.address, sent.state, sent.propertyType])}.`);
      await p3.close();
    }

    /* ── 6. A category screen starts its own basket ──────────────────────
       FOUND BY LOOKING AT A SCREENSHOT, not by this check: a Web Development
       pick on the form followed the client to the Plumbing screen, so every
       row there was refused and the bar named a service from another trade. */
    console.log('\n6. A category screen does not inherit another trade\'s basket');
    {
      /* A FRESH PAGE: step 5 submitted and moved to the new booking, and a
         hash-only navigation on that document does not start the form over. */
      const p2 = await browser.newPage({ viewport: { width: 390, height: 900 } });
      p2.on('pageerror', (e) => errors.push(String(e.message)));
      await p2.goto(`${BASE}/account#/category/cat-web`, { waitUntil: 'domcontentloaded' });
      await p2.waitForSelector('[data-pick]', { timeout: 15000 });
      await p2.locator('[data-pick]', { hasText: 'Website build' }).click();
      await p2.goto(`${BASE}/account#/category/cat-plumb`, { waitUntil: 'domcontentloaded' });
      await p2.waitForSelector('[data-pick]', { timeout: 10000 });
      await p2.locator('[data-pick]', { hasText: 'Leaking tap' }).click();
      await p2.locator('[data-pick]', { hasText: 'Borehole' }).click();
      await p2.waitForTimeout(200);
      const ticked = await p2.locator('[data-pick][aria-checked="true"]').count();
      // The bar is the app's now (count on a badge, no list of names); what it
      // carries is said on Continue's label.
      const bar = (await p2.locator('[data-basket-go]').getAttribute('aria-label').catch(() => '')) || '';
      check(ticked === 2 && !/Website/.test(bar),
        'two plumbing services tick, and nothing from Web Development is carried in',
        `${ticked} ticked, and the bar reads "${bar.trim()}". A basket from another `
        + 'category turns every row on this screen into a refusal.');
      await p2.close();
    }

    /* ── 7. Nothing threw along the way ─────────────────────────────────── */
    console.log('\n7. The page threw nothing while being driven');
    check(errors.length === 0, 'no uncaught error on the page',
      `the page threw: ${errors.slice(0, 3).join(' | ')}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    stub.kill('SIGTERM');
  }

  if (failures) {
    console.log(`\n${failures} problem(s). Do not ship this.\n`);
    process.exit(1);
  }
  console.log('\nPASS — the account books up to five services from a trade, exactly\n'
    + 'one under Web Development, and sends every id it collected.\n');
})().catch((e) => {
  console.log(`\n✗ check-account-booking crashed: ${e && e.message}\n`);
  process.exit(1);
});
