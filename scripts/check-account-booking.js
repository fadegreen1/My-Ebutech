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

    await page.goto(`${BASE}/account#/book`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#bookForm', { timeout: 15000 });

    /* ── 1. The rule loaded at all ───────────────────────────────────────── */
    console.log('1. The shared rule is on the page');
    {
      const cap = await page.evaluate(() => (window.EBUBasket
        ? window.EBUBasket.cap({ maxServicesPerBooking: 1 }) : null));
      check(cap === 1, 'EBUBasket is loaded and answers for a cap of one',
        'window.EBUBasket is missing or wrong. /basket.js did not load before '
        + '/account-page.js, and every picker on the page is then broken.');
    }

    /* ── 2. A trade category takes five ──────────────────────────────────── */
    console.log('\n2. An electrician can be booked for more than one job');
    {
      await page.selectOption('#bkCategory', 'cat-elec');
      await page.waitForSelector('.pick-row', { timeout: 10000 });

      const rows = await page.locator('.pick-row').count();
      check(rows === 2, `${rows} services on screen as rows, not a dropdown`,
        `expected the category's 2 services as tickable rows, saw ${rows}. A `
        + '<select> cannot express more than one, which is the bug.');

      const before = (await page.locator('.pick-count').first().textContent() || '').trim();
      check(before === '0 of 5', `the counter reads "${before}" before anything is picked`,
        `the counter reads "${before}". "0 of 5" is what tells somebody they `
        + 'may pick more than one BEFORE they have, which is the whole feature.');

      await page.locator('.pick-row', { hasText: 'Fan repairs' }).click();
      await page.locator('.pick-row', { hasText: 'Full wiring' }).click();
      await page.waitForTimeout(150);

      const after = (await page.locator('.pick-count').first().textContent() || '').trim();
      const on = await page.locator('.pick-row.is-on').count();
      check(on === 2 && after === '2 of 5',
        `two services ticked, and the counter says "${after}"`,
        `${on} row(s) ticked and the counter says "${after}". This is the `
        + 'complaint itself: a client who books switches, sockets and a rewire '
        + 'as one job on their phone must be able to do it here.');
    }

    /* ── 3. A half-typed description survives going back to the services ──
       The form is a flow now (NEW-58): what, describe, where. Going back to
       change the services must not throw the description away. */
    console.log('\n3. Changing the services does not wipe what was typed');
    {
      await page.locator('.bf-go').click();
      await page.waitForSelector('#bkMessage', { timeout: 10000 });
      await page.fill('#bkMessage', 'Three sockets dead and the DB trips at night.');
      await page.locator('[data-bk-go="what"]').click();
      await page.waitForSelector('.pick-row', { timeout: 10000 });
      await page.locator('.pick-row', { hasText: 'Fan repairs' }).click();
      await page.locator('.pick-row', { hasText: 'Fan repairs' }).click();
      await page.locator('.bf-go').click();
      await page.waitForSelector('#bkMessage', { timeout: 10000 });
      const msg = await page.inputValue('#bkMessage');
      check(msg.indexOf('sockets') !== -1,
        'the job description is still there after changing the services',
        'going back to the services took the half-typed description with it. '
        + 'Losing a job description to a tap is the kind of thing nobody '
        + 'reports — they just stop using it.');
      const back = await page.evaluate(() => location.hash);
      check(back === '#/book/describe' || back === '#/book',
        `and Continue returned to the same Describe step (${back}), not a new one stacked on top`,
        `Continue from the services went to ${back}. Stacking a second Describe `
        + 'makes Back walk describe, services, describe: a loop.');
      // Back to the services, for section 4.
      await page.locator('[data-bk-go="what"]').click();
      await page.waitForSelector('.pick-row', { timeout: 10000 });
    }

    /* ── 4. Web Development takes exactly one, and says why ──────────────── */
    console.log('\n4. Web Development takes one, and the refusal says why');
    {
      await page.selectOption('#bkCategory', 'cat-web');
      await page.waitForSelector('.pick-row', { timeout: 10000 });

      const emptied = await page.locator('.pick-row.is-on').count();
      check(emptied === 0, 'changing the category emptied the basket',
        `${emptied} row(s) were still ticked after switching category. `
        + 'Everything in a basket belongs to the category it was picked '
        + 'under — one booking goes to one professional.');

      const cap = (await page.locator('.pick-count').first().textContent() || '').trim();
      check(cap === '0 of 1', `the counter reads "${cap}" under Web Development`,
        `the counter reads "${cap}". The cap must come off the catalogue, and `
        + 'this category sends 1.');

      await page.locator('.pick-row', { hasText: 'Website build' }).click();
      await page.locator('.pick-row', { hasText: 'E-commerce store' }).click();
      await page.waitForTimeout(150);

      const on = await page.locator('.pick-row.is-on').count();
      check(on === 1, 'a second service under it does not make two',
        `${on} rows are ticked. A backend developer is not a frontend `
        + 'developer; bundling both assigns somebody a job they cannot deliver.');

      /* A CHOICE OF ONE SWAPS NOW, as a radio does and as the app's category
         screen does: the second tap takes the place of the first rather than
         being refused. What must still be true is that one stays chosen, it
         is the one tapped last, and the reason is on screen. */
      const kept = await page.locator('.pick-row.is-on').first().textContent().catch(() => '');
      check(/E-commerce/.test(kept || ''), 'the second tap swapped the choice',
        `the row still chosen is "${(kept || '').trim()}"; under a cap of one the `
        + 'last tap is the choice.');
      const why = (await page.locator('#bookForm .hint').filter({ hasText: /different\s+professional/ }).first()
        .textContent().catch(() => '')) || '';
      check(/different\s+professional/.test(why),
        'and the reason on screen is that they go to different professionals',
        `the refusal on screen was "${why.trim()}". A row that goes quiet is a `
        + 'row somebody taps three times and then decides the site is broken, '
        + 'and "1 is the most this can carry" reads as a limit to work around.');
    }

    /* ── 5. Every service picked reaches the server ──────────────────────── */
    console.log('\n5. Every service picked is in the request, and the account is who books');
    {
      await page.selectOption('#bkCategory', 'cat-elec');
      await page.waitForSelector('.pick-row', { timeout: 10000 });
      await page.locator('.pick-row', { hasText: 'Fan repairs' }).click();
      await page.locator('.pick-row', { hasText: 'Full wiring' }).click();
      await page.locator('.bf-go').click();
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
      check(stepBack === '#/book/describe', 'Back from Where goes to Describe',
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
      await p3.goto(`${BASE}/account#/book`, { waitUntil: 'domcontentloaded' });
      await p3.waitForSelector('#bkCategory', { timeout: 15000 });
      await p3.selectOption('#bkCategory', 'cat-elec');
      await p3.locator('.pick-row', { hasText: 'Fan repairs' }).click();
      await p3.locator('.bf-go').click();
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
      await p2.goto(`${BASE}/account#/book`, { waitUntil: 'domcontentloaded' });
      await p2.waitForSelector('#bookForm', { timeout: 15000 });
      await p2.selectOption('#bkCategory', 'cat-web');
      await p2.waitForSelector('.pick-row', { timeout: 10000 });
      await p2.locator('.pick-row', { hasText: 'Website build' }).click();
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
