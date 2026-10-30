// One profession, all the way through.
//
// The claim being checked is the one the whole design rests on: a profession
// added in the admin panel reaches every form that offers one, without a
// deploy. That claim spans four files and two servers, so asserting it in any
// one of them proves nothing.
//
// Also checks the rule that a client sees the profession matching the job they
// booked — including the deliberate limit that it will never present a worker
// under a profession they do not actually hold. That limit is the difference
// between a label that reads well and a claim about someone's qualifications
// on a platform that sends people into homes to do electrical work.
//
// Needs the admin stub on 4603.

const { chromium } = require('playwright-core');
const assert = require('assert');
const http = require('http');

const ADMIN = 'http://localhost:4603';
// Unique per run: the stub holds its professions in memory, so a fixed name
// means a second run silently measures the first run's row.
const NEW_NAME = 'Mobile App Developer ' + Date.now().toString().slice(-5);

const get = (path) => new Promise((res, rej) => {
  http.get(ADMIN + path, (r) => {
    let b = '';
    r.on('data', (c) => { b += c; });
    r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
  }).on('error', rej);
});

let pass = 0; const fails = [];
const ok = (name, fn) => {
  try { fn(); pass++; console.log('  ok    ' + name); }
  catch (e) { fails.push(name); console.log('  FAIL  ' + name + '\n        ' + e.message); }
};

(async () => {
  console.log('\n1. The admin can add a profession, and it goes where it is needed');

  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium',
  });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(() => { try { localStorage.setItem('ebutech_admin_token', 'stub'); } catch (e) {} });
  const pg = await ctx.newPage();
  const pageErrs = [];
  pg.on('pageerror', (e) => pageErrs.push(e.message));

  await pg.goto(ADMIN + '/admin/dashboard', { waitUntil: 'domcontentloaded' });
  await pg.waitForTimeout(1500);
  await pg.click('[data-tab="services"]');
  await pg.waitForTimeout(1000);

  const listed = await pg.$$eval('#professionsWrap tbody tr td:first-child',
    (els) => els.map((e) => e.textContent.trim()));
  ok('the Professions screen exists and lists what is there', () => {
    assert(listed.length >= 4, 'listed: ' + JSON.stringify(listed));
    assert(listed.includes('Electrical Engineer'), 'missing a known profession');
  });

  // Add one through the real UI.
  await pg.click('#addProfessionBtn');
  await pg.waitForTimeout(400);

  const catsOffered = await pg.$$eval('#pfCategories .check-row span', (els) => els.map((e) => e.textContent.trim()));
  ok('the category list comes from the catalogue on the same screen', () => {
    assert(catsOffered.includes('Web Development'),
      'categories offered: ' + JSON.stringify(catsOffered));
  });

  await pg.fill('#pfName', NEW_NAME);
  // Tick Web Development, so it can win the contextual match.
  await pg.evaluate(() => {
    document.querySelectorAll('#pfCategories .check-row').forEach((row) => {
      if (row.textContent.includes('Web Development')) row.querySelector('input').click();
    });
  });
  await pg.click('#saveProfessionBtn');
  await pg.waitForTimeout(900);

  const after = await pg.$$eval('#professionsWrap tbody tr td:first-child',
    (els) => els.map((e) => e.textContent.trim()));
  ok('it appears on the screen straight away', () => {
    assert(after.includes(NEW_NAME), 'after adding: ' + JSON.stringify(after));
  });

  console.log('\n2. It reaches the forms that offer a profession');

  const publicList = await get('/api/professions?forApplication=1');
  const publicNames = (publicList.data || []).map((p) => p.name);
  ok('the worker application form is offering it', () => {
    assert(publicNames.includes(NEW_NAME),
      'GET /api/professions?forApplication=1 → ' + JSON.stringify(publicNames));
  });

  ok('one turned OFF for applications is not offered', () => {
    assert(!publicNames.includes('Backend Developer'),
      'a profession marked hidden was still on the application form');
  });

  const byCategory = await get('/api/professions?category=507f1f77bcf86cd799439011');
  ok('it is filed under the category it was ticked for', () => {
    assert((byCategory.data || []).map((p) => p.name).includes(NEW_NAME),
      'not returned for Web Development');
  });

  console.log('\n3. Editing and retiring work');

  // Find the row by its text and click its own Edit button — a positional
  // selector picks up buttons in the sidebar instead.
  await pg.evaluate((name) => {
    const row = [...document.querySelectorAll('#professionsWrap tbody tr')]
      .find((r) => r.textContent.includes(name));
    row.querySelector('[data-prof-edit]').click();
  }, NEW_NAME);
  await pg.waitForTimeout(400);
  const loadedName = await pg.inputValue('#pfName');
  ok('the edit form is pre-filled', () => {
    assert.strictEqual(loadedName, NEW_NAME);
  });

  await pg.uncheck('#pfShowOnApplication');
  await pg.click('#saveProfessionBtn');
  await pg.waitForTimeout(900);

  const afterHide = await get('/api/professions?forApplication=1');
  ok('turning it off removes it from the application form', () => {
    assert(!(afterHide.data || []).map((p) => p.name).includes(NEW_NAME),
      'still offered after being hidden');
  });

  ok('no page errors while doing any of that', () => {
    assert.strictEqual(pageErrs.length, 0, pageErrs.join(' | '));
  });

  await ctx.close();
  await browser.close();

  console.log('\n4. The client sees the profession that fits the job they booked');

  // The real resolver, against stubbed model lookups.
  const ROOT = require('path').join(__dirname, '..');
  const Profession = require(ROOT + '/models/Profession');
  const { professionForJob } = require(ROOT + '/utils/professionForJob');

  const SOLAR = { id: 'cat-solar', name: 'Solar' };
  const ELEC = { id: 'cat-elec', name: 'Electrical' };
  const PLUMB = { id: 'cat-plumb', name: 'Plumbing' };

  // Four professions, as the request described.
  const ROWS = {
    'cat-solar': [{ name: 'Solar Engineer' }],
    'cat-elec': [{ name: 'Electrical Engineer' }],
    'cat-plumb': [{ name: 'Plumber' }],
    'cat-hvac': [{ name: 'HVAC Technician' }],
  };
  Profession.find = (q) => ({ select: () => ({ lean: async () => ROWS[String(q.categories)] || [] }) });

  const fourTrades = {
    profession: 'Electrical Engineer',
    professions: ['Solar Engineer', 'Plumber', 'HVAC Technician'],
  };

  const shown = {
    solar: await professionForJob(fourTrades, SOLAR),
    elec: await professionForJob(fourTrades, ELEC),
    plumb: await professionForJob(fourTrades, PLUMB),
  };

  ok('booked for solar, a sub-profession, the client sees Solar Engineer', () => {
    assert.strictEqual(shown.solar, 'Solar Engineer',
      'the client was shown "' + shown.solar + '" for a solar job');
  });
  ok('booked for plumbing, another sub-profession, they see Plumber', () => {
    assert.strictEqual(shown.plumb, 'Plumber');
  });
  ok('booked for electrical, the main one, they see Electrical Engineer', () => {
    assert.strictEqual(shown.elec, 'Electrical Engineer');
  });

  const onlyElectrician = { profession: 'Electrical Engineer', professions: [] };
  const sentToSolar = await professionForJob(onlyElectrician, SOLAR);
  ok('an electrician sent to a solar job is NOT relabelled a Solar Engineer', () => {
    assert.strictEqual(sentToSolar, 'Electrical Engineer',
      'a worker was presented under a qualification they do not hold — this is the '
      + 'one thing the resolver must never do');
  });

  const plural = { profession: 'Plumbers', professions: ['Electrical Engineers'] };
  const legacy = await professionForJob(plural, PLUMB);
  ok('a worker stored under the old plural labels still matches', () => {
    assert.strictEqual(legacy, 'Plumbers',
      'legacy "Plumbers" did not resolve — every pre-migration worker would fall back');
  });

  console.log(`\n${pass} passed, ${fails.length} failed\n`);
  process.exit(fails.length ? 1 : 0);
})();
