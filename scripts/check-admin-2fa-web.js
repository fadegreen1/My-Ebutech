/**
 * check-admin-2fa-web.js — the two-step screens of the admin panel, in a
 * real browser against the admin stub (which uses the real code generator).
 *
 *   1. Settings: Set up -> password -> a QR code and the key -> the code from
 *      the "phone" -> ten backup codes shown once -> the card says On.
 *   2. Sign-in: the password opens the code step, not the dashboard; a wrong
 *      code is refused in words; the right code lands on the dashboard.
 *   3. A backup code signs in from the "Lost your phone?" step.
 *
 * Needs the stubs: sh scripts/stubs.sh
 * Run: node scripts/check-admin-2fa-web.js
 */
const http = require('http');
const { chromium } = require('playwright-core');

const ORIGIN = process.env.ADMIN_BASE || 'http://localhost:4603';
let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };
const knob = (method, path) => new Promise((res) => {
  const r = http.request(ORIGIN + path, { method }, (x) => { let b = ''; x.on('data', (c) => { b += c; }); x.on('end', () => { try { res(JSON.parse(b)); } catch (e) { res({}); } }); });
  r.on('error', () => res({})); r.end();
});

(async () => {
  await knob('POST', '/__2fa/off');
  await knob('POST', '/__signed-in');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium' });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  console.log('\n1. Turning it on in Settings');
  await page.goto(ORIGIN + '/admin/dashboard');
  await page.waitForTimeout(1500);
  await page.evaluate(() => { const b = document.querySelector('[data-tab="settings"]'); if (b) b.click(); });
  await page.waitForTimeout(700);
  if (/Off/.test(await page.textContent('#tfaBody'))) ok('the card says Off, with Set up');
  else bad('the two-step card did not load');
  await page.click('#tfaSetupBtn');
  await page.fill('#tfaStep input[name=password]', 'right-password');
  await page.click('#tfaStep button[type=submit]');
  await page.waitForTimeout(800);
  const qr = await page.evaluate(() => { const i = document.querySelector('.tfa-qr'); return i && i.naturalWidth > 0 && /^data:image\/png/.test(i.src); });
  const key = await page.textContent('.tfa-key code').catch(() => '');
  if (qr && /[A-Z2-7]{4}( [A-Z2-7]{4}){7}/.test(key)) ok('a scannable QR code and the key in groups of four');
  else bad(`setup shows qr ${qr}, key "${key}"`);
  const { code } = await knob('GET', '/__2fa/code');
  await page.fill('#tfaStep input[name=code]', code);
  await page.click('#tfaStep button[type=submit]');
  await page.waitForTimeout(800);
  const shown = await page.$$eval('.tfa-codes li', (l) => l.length);
  if (shown === 10) ok('ten backup codes, shown once');
  else bad(`${shown} backup codes shown`);
  await page.click('#tfaSavedCodes');
  await page.waitForTimeout(600);
  if (/On/.test(await page.textContent('#tfaBody')) && /10 backup codes left/.test(await page.textContent('#tfaBody'))) ok('the card says On, with ten codes left');
  else bad('the card did not switch to On');

  console.log('\n2. Signing in with it on');
  await knob('POST', '/__signed-out');
  await page.goto(ORIGIN + '/admin');
  await page.waitForTimeout(800);
  await page.fill('#email', 'a@b.c');
  await page.fill('#password', 'right-password');
  await page.click('#loginBtn');
  await page.waitForTimeout(700);
  const onCode = await page.evaluate(() => !document.getElementById('panel2fa').classList.contains('hidden') && location.pathname === '/admin');
  if (onCode) ok('the right password opens the code step, not the dashboard');
  else bad('the password went straight past the code step');
  await page.fill('#tfaCode', '000000');
  await page.waitForTimeout(800);
  if (/not right/i.test(await page.textContent('#tfaAlert'))) ok('a wrong code is refused in words (six digits submit themselves)');
  else bad('a wrong code said nothing');
  const now = await knob('GET', '/__2fa/code');
  await page.fill('#tfaCode', now.code);
  await page.waitForURL(/\/admin\/dashboard/, { timeout: 5000 }).catch(() => {});
  if (/\/admin\/dashboard/.test(page.url())) ok('the right code lands on the dashboard');
  else bad(`after the code: ${page.url()}`);

  console.log('\n3. A backup code');
  await knob('POST', '/__signed-out');
  await page.goto(ORIGIN + '/admin');
  await page.waitForTimeout(800);
  await page.fill('#email', 'a@b.c');
  await page.fill('#password', 'right-password');
  await page.click('#loginBtn');
  await page.waitForTimeout(700);
  await page.click('#tfaBackupBtn');
  await page.fill('#tfaCode', now.backup);
  await page.click('#tfaBtn');
  await page.waitForURL(/\/admin\/dashboard/, { timeout: 5000 }).catch(() => {});
  if (/\/admin\/dashboard/.test(page.url())) ok('"Lost your phone?" takes a backup code');
  else bad(`after a backup code: ${page.url()}`);

  await knob('POST', '/__2fa/off');
  await knob('POST', '/__signed-in');   // leave the stub as every other check expects it
  if (errors.length) bad(`page errors: ${errors.join(' | ')}`);
  await browser.close();
  console.log(problems ? `\n${problems} problem(s).` : '\nAll good.');
  process.exit(problems ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
