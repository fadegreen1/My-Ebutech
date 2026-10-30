/**
 * check-auth-web.js — the web sign-in and sign-up, and a new client's way in.
 *
 * The owner asked for the auth pages to be finer, cleaner and the app's, and
 * for the onboarding to be checked end to end. This drives it in a real
 * browser against the account stub, at phone width:
 *   1. The look: sentence-case labels (no tracked capitals), each field a
 *      box with its icon, "or" with no rule either side, the eye shows and
 *      hides the password, "Forgot password?" sits under its field.
 *   2. A wrong answer marks its own field, not only a sentence above.
 *   3. A new client: create account -> "Check your email" with their own
 *      address -> a wrong code is refused in words -> the right code lands on
 *      their account. Where they were headed (`next`) survives the trip.
 *   4. Signing in: a wrong password is refused; the right one lands on the
 *      account.
 *   5. (off the source) a signed-in visitor to /login or /create-account is
 *      sent on, not shown the form again.
 *
 * Needs the stubs: sh scripts/stubs.sh
 * Run: node scripts/check-auth-web.js
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const ORIGIN = process.env.ACCOUNT_BASE || 'http://localhost:4601';
let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium' });
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  console.log('\n1. The look');
  await page.goto(ORIGIN + '/login');
  await page.waitForTimeout(500);
  const look = await page.evaluate(() => {
    const lab = document.querySelector('.auth-label');
    const or = document.querySelector('.auth-or');
    const before = or ? getComputedStyle(or, '::before') : null;
    return {
      upper: lab ? getComputedStyle(lab).textTransform : '',
      boxes: document.querySelectorAll('.auth-box .auth-ic').length,
      orLine: before ? (before.content !== 'none' && before.content !== 'normal' && parseFloat(before.height) > 0) : false,
      forgotAfterField: !!document.querySelector('.auth-pw ~ .auth-aside#forgotLink'),
    };
  });
  const brand = await page.evaluate(() => {
    const i = document.querySelector('.auth-brand img').getBoundingClientRect();
    const rg = document.createRange(); rg.selectNodeContents(document.querySelector('.auth-brand-word'));
    const t = rg.getBoundingClientRect();
    const h = document.querySelector('.auth-title').getBoundingClientRect();
    return { off: Math.abs((i.top + i.height / 2) - (t.top + t.height / 2)), left: Math.abs(i.left - h.left) };
  });
  // An older rule gave the mark a 12px bottom margin and lifted it 6px off the word.
  if (brand.off <= 1.5 && brand.left <= 1) ok('the EBUTECH mark sits level with its word and in line with the title');
  else bad(`the mark is ${brand.off.toFixed(1)}px off the word's centre and ${brand.left.toFixed(1)}px off the title's edge`);
  if (look.upper !== 'uppercase') ok('labels in sentence case');
  else bad('labels are still tracked capitals');
  if (look.boxes >= 2) ok('each field a box with its icon');
  else bad(`only ${look.boxes} fields carry an icon`);
  if (!look.orLine) ok('"or" stands in space, with no rule beside it');
  else bad('"or" still has a line either side');
  if (look.forgotAfterField) ok('"Forgot password?" sits under the password');
  else bad('"Forgot password?" is not under the password field');
  await page.fill('#loginPassword', 'secret123');
  await page.click('.auth-pw-toggle');
  const shown = await page.evaluate(() => [document.getElementById('loginPassword').type, document.querySelector('.auth-pw-toggle').getAttribute('aria-pressed')]);
  await page.click('.auth-pw-toggle');
  const hidden = await page.evaluate(() => document.getElementById('loginPassword').type);
  if (shown[0] === 'text' && shown[1] === 'true' && hidden === 'password') ok('the eye shows and hides the password');
  else bad(`the eye: ${JSON.stringify(shown)}, then ${hidden}`);

  console.log('\n2. A wrong answer marks its field');
  await page.goto(ORIGIN + '/create-account');
  await page.waitForTimeout(400);
  await page.fill('#createName', 'Ada');
  await page.click('#createSubmit');
  await page.waitForTimeout(200);
  const marked = await page.evaluate(() => ({
    bad: !!document.querySelector('#createName').closest('.auth-box.is-bad'),
    focused: document.activeElement && document.activeElement.id,
    alert: (document.getElementById('authAlert') || {}).textContent || '',
  }));
  if (marked.bad && marked.focused === 'createName' && /first and last name/.test(marked.alert)) ok('one name: the name box is marked and focused, and it says why');
  else bad(`one name: ${JSON.stringify(marked)}`);

  console.log('\n3. A new client, start to finish');
  await page.goto(ORIGIN + '/create-account?next=' + encodeURIComponent('/account#/store'));
  await page.waitForTimeout(400);
  await page.fill('#createName', 'Ada Okafor');
  await page.fill('#createEmail', 'ada.new@example.com');
  await page.fill('#createPassword', 'longpassword');
  const ruleOk = await page.evaluate(() => document.getElementById('createPwRule').classList.contains('is-ok'));
  if (ruleOk) ok('the 8-character rule lights as it is met');
  else bad('the password rule did not light');
  await page.click('#createSubmit');
  await page.waitForURL(/\/verify-email/, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(900);
  const v = await page.evaluate(() => ({ url: location.pathname + location.search, title: (document.querySelector('.auth-title') || {}).textContent, email: (document.getElementById('verifyEmail') || {}).textContent }));
  if (/^\/verify-email\?next=/.test(v.url) && /Check your email/.test(v.title)) ok(`signing up lands on "${v.title}", carrying where they were going`);
  else bad(`after sign up: ${JSON.stringify(v)}`);
  await page.fill('#verifyCode', '111111');
  await page.click('#verifySubmit');
  await page.waitForTimeout(500);
  const refused = await page.evaluate(() => (document.getElementById('authAlert') || {}).textContent || '');
  if (/code/i.test(refused)) ok('a wrong code is refused in words');
  else bad('a wrong code said nothing');
  await page.fill('#verifyCode', '123456');
  await page.click('#verifySubmit');
  await page.waitForURL(/\/account/, { timeout: 8000 }).catch(() => {});
  if (/\/account#\/store$/.test(page.url())) ok('the right code lands on the account, at the page they were headed to');
  else bad(`after verifying: ${page.url()}`);

  console.log('\n4. Signing in');
  await page.goto(ORIGIN + '/login');
  await page.waitForTimeout(400);
  await page.fill('#loginEmail', 'ada@example.com');
  await page.fill('#loginPassword', 'wrong');
  await page.click('#loginSubmit');
  await page.waitForTimeout(500);
  if (/incorrect/i.test(await page.evaluate(() => document.getElementById('authAlert').textContent))) ok('a wrong password is refused');
  else bad('a wrong password was not refused');
  await page.fill('#loginPassword', 'rightpassword');
  await page.click('#loginSubmit');
  await page.waitForURL(/\/account/, { timeout: 8000 }).catch(() => {});
  if (/\/account/.test(page.url())) ok('the right one lands on the account');
  else bad(`after signing in: ${page.url()}`);

  console.log('\n5. Already signed in');
  const app = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');
  if (/app\.get\('\/login', signedInGoesOn,/.test(app) && /app\.get\('\/create-account', signedInGoesOn,/.test(app)) ok('/login and /create-account send a signed-in visitor on');
  else bad('a signed-in visitor is shown the sign-in form again');

  if (errors.length) bad(`page errors: ${errors.join(' | ')}`);
  await browser.close();
  console.log(problems ? `\n${problems} problem(s).` : '\nAll good.');
  process.exit(problems ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
