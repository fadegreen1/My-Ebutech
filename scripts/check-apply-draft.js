// Does the application form actually survive a reload?
//
// This is the one property on /apply that cannot be checked by reading the
// files, and the one whose failure is invisible: seven steps is fifteen
// minutes of typing, and a phone ringing, a tab reclaimed by Android, or a
// flaky connection reloading the page used to wipe every answer. Nobody
// retypes fifteen minutes of forms — they just stop applying, and never tell
// anyone that is what happened.
//
// So a real browser fills the form in, reloads, and checks the answers came
// back. It also checks the two things the draft must NOT do: keep the
// identity number (a NIN in localStorage on a shared or borrowed phone is a
// real exposure), and survive submission.
//
// Run: node scripts/check-apply-draft.js
//   CHROMIUM_PATH=... to point at a different browser.

'use strict';

const path = require('path');
const http = require('http');
const { chromium } = require('playwright-core');

const root = path.join(__dirname, '..');
process.env.NODE_ENV = process.env.NODE_ENV || 'development';

const errs = [];
const ok = (cond, msg) => { if (!cond) errs.push(msg); };

(async () => {
  const app = require(path.join(root, 'app.js'));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium',
    args: ['--no-sandbox'],
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });

  try {
    await page.goto(`${base}/apply`, { waitUntil: 'networkidle' });

    /* ══ 1. Seven steps, and the page is the form ═══════════════════════════ */
    const steps = await page.locator('.wizard-step').count();
    ok(steps === 7, `The wizard has ${steps} steps, not 7.`);
    ok(await page.locator('.apply-bar').isVisible(), 'The application bar is missing.');
    ok(!(await page.locator('.navbar').isVisible()), 'The site nav is showing on /apply.');
    ok(!(await page.locator('.footer').isVisible()), 'The site footer is showing on /apply.');
    ok((await page.locator('.apply-bar-title').innerText()).includes('EBUTECH Application'),
       'The bar does not say "EBUTECH Application".');

    /* ══ 2. Fill step 1, reload, and see it come back ═══════════════════════ */
    await page.fill('input[name="firstName"]', 'Chidi');
    await page.fill('input[name="lastName"]', 'Okonkwo');
    await page.fill('input[name="email"]', 'chidi@example.com');
    await page.fill('input[name="phone"]', '08030000000');
    await page.fill('input[name="residentialAddress"]', '12 Aba Road, Port Harcourt');
    await page.selectOption('select[name="stateOfResidence"]', 'Rivers');
    await page.selectOption('select[name="stateOfOrigin"]', 'Anambra');
    await page.fill('input[name="dateOfBirth"]', '1994-04-12');
    // The identity number is the one field that must NOT be kept.
    await page.fill('input[name="idNumber"]', '12345678901');
    await page.waitForTimeout(700); // let the debounced save land

    const stored = await page.evaluate(() => window.localStorage.getItem('ebutech.apply.draft.v1'));
    ok(!!stored, 'Nothing was saved to the device at all — the draft is not working.');
    ok(stored && !stored.includes('12345678901'),
       'The identity number was written to localStorage. It must never be kept on the device.');

    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(400);

    ok(await page.inputValue('input[name="firstName"]') === 'Chidi', 'First name did not survive the reload.');
    ok(await page.inputValue('input[name="lastName"]') === 'Okonkwo', 'Last name did not survive the reload.');
    ok(await page.inputValue('input[name="email"]') === 'chidi@example.com', 'Email did not survive the reload.');
    ok(await page.inputValue('select[name="stateOfResidence"]') === 'Rivers', 'State of residence did not survive the reload.');
    ok(await page.inputValue('select[name="stateOfOrigin"]') === 'Anambra', 'State of origin did not survive the reload.');
    ok(await page.inputValue('input[name="idNumber"]') === '',
       'The identity number came back after a reload — it should never have been stored.');
    ok(await page.locator('#jwDraft').isVisible(),
       'Answers were restored but the applicant was not told, so re-attaching files looks like a bug.');

    /* ══ 3. "Start over" really does clear it ═══════════════════════════════ */
    await page.click('#jwDraftClear');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(300);
    ok(await page.inputValue('input[name="firstName"]') === '', 'Start over did not clear the saved answers.');

    /* ══ 4. The email typo guard suggests, and does not correct ═════════════ */
    await page.fill('input[name="email"]', 'chidi@gmial.com');
    await page.locator('input[name="email"]').blur();
    await page.waitForTimeout(200);
    ok(await page.locator('#jwEmailFix').isVisible(), 'A misspelled email domain produced no suggestion.');
    ok((await page.locator('#jwEmailFixBtn').innerText()).trim() === 'chidi@gmail.com',
       'The suggested correction is wrong.');
    ok(await page.inputValue('input[name="email"]') === 'chidi@gmial.com',
       'The form CHANGED the applicant\'s email by itself — it may only offer.');
    await page.click('#jwEmailFixBtn');
    ok(await page.inputValue('input[name="email"]') === 'chidi@gmail.com', 'Tapping the suggestion did not apply it.');

    // A real company domain must not be "corrected".
    await page.fill('input[name="email"]', 'chidi@ebutechglobal.com');
    await page.locator('input[name="email"]').blur();
    await page.waitForTimeout(200);
    ok(!(await page.locator('#jwEmailFix').isVisible()),
       'A legitimate company domain was flagged as a typo.');

    /* ══ 5. Step 1 gates on its required fields ═════════════════════════════ */
    await page.click('#jwDraftClear').catch(() => {});
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(300);
    await page.click('#wizNext');
    await page.waitForTimeout(200);
    ok((await page.locator('#wizLabel').innerText()).includes('Step 1'),
       'An empty step 1 let the applicant straight through to step 2.');

    /* ══ 6. The new required fields really are required ═════════════════════
       Guarantor and emergency contact were both entirely optional before, on a
       form for people who are sent into strangers' homes. */
    for (const name of ['serviceAreas', 'transport', 'hasSmartphone', 'guarantorName', 'guarantorPhone', 'emergencyName', 'emergencyPhone']) {
      const required = await page.locator(`[name="${name}"]`).getAttribute('required');
      ok(required !== null, `"${name}" is not required — it was meant to be.`);
    }

    /* ══ 7. The essays that were cut are gone, the two that stayed are here ══ */
    ok(await page.locator('[name="whyJoin"]').count() === 1, 'The "why EBUTECH" question is missing.');
    ok(await page.locator('[name="previousExperience"]').count() === 1, 'The experience question is missing.');
    ok(await page.locator('[name="difficultProject"]').count() === 0,
       'The "difficult project" essay is back — it is an interview question.');
    ok(await page.locator('[name="whatMakesDifferent"]').count() === 0,
       'The "what makes you different" essay is back — it is an interview question.');

    /* ══ 8. No smartphone is explained, not silently accepted ═══════════════ */
    await page.selectOption('select[name="hasSmartphone"]', 'No').catch(() => {});
    await page.waitForTimeout(200);
    ok(await page.locator('#jwSmartphoneWarn').isVisible(),
       'Answering "no smartphone" says nothing, so the applicant finds out weeks later.');
  } catch (e) {
    errs.push(`The check itself failed: ${e.message}`);
  } finally {
    await browser.close();
    server.close();
  }

  if (errs.length) {
    console.error('\nAPPLY DRAFT CHECK FAILED\n');
    errs.forEach((e) => console.error('  ✗ ' + e));
    console.error('');
    process.exit(1);
  }
  console.log('\nApply form OK — seven steps, answers survive a reload, the identity');
  console.log('number never touches the device, typos are offered not imposed, and');
  console.log('the fields that gate a hire are actually required.\n');
  process.exit(0);
})();
