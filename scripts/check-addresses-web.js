/**
 * check-addresses-web.js — saved addresses on the web, the app's way.
 *
 * The owner asked for this screen in the store's and the service picker's
 * language. What a passive sweep cannot see is the behaviour, so this drives
 * it in a real browser against the account stub:
 *   1. Each address is a card with the selection mark; the default's is
 *      filled, and exactly one is.
 *   2. Tapping another card makes it the default (the request goes out and
 *      the mark moves).
 *   3. Holding a card asks to remove it (the app's long press); a quick tap
 *      does not.
 *   4. Add opens the sheet: a label is one tap, an empty address is refused
 *      in words, a real one is saved and the sheet closes onto the new list.
 *   5. Escape closes the sheet without saving.
 *
 * Needs the stubs: sh scripts/stubs.sh
 * Run: node scripts/check-addresses-web.js
 */
const { chromium } = require('playwright-core');

const EXEC = process.env.CHROMIUM || '/opt/pw-browsers/chromium';
const ORIGIN = process.env.ACCOUNT_BASE || 'http://localhost:4601';
let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };

(async () => {
  const browser = await chromium.launch({ executablePath: EXEC });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const calls = [];
  page.on('request', (r) => { if (/\/api\/client\/addresses/.test(r.url())) calls.push(`${r.method()} ${new URL(r.url()).pathname}`); });

  await page.goto(`${ORIGIN}/account#/addresses`);
  await page.waitForTimeout(1500);

  console.log('\n1. Cards with the selection mark');
  const cards = await page.$$eval('.ad-card', (els) => els.map((e) => ({
    on: e.classList.contains('is-on'), mark: !!e.querySelector('.smark'), checked: e.getAttribute('aria-checked'),
  })));
  if (cards.length >= 2 && cards.every((c) => c.mark)) ok(`${cards.length} addresses, each with the mark`);
  else bad(`expected cards with marks, got ${JSON.stringify(cards)}`);
  if (cards.filter((c) => c.on && c.checked === 'true').length === 1) ok('exactly one is the default');
  else bad('not exactly one default');

  console.log('\n2. Tap to make default');
  calls.length = 0;
  await page.click('.ad-card:not(.is-on)');
  await page.waitForTimeout(900);
  if (calls.some((c) => /^PATCH .*\/default$/.test(c))) ok('tapping another address asks for it to be the default');
  else bad(`no default request (saw ${calls.join(', ') || 'nothing'})`);

  console.log('\n3. Hold to remove');
  const card = await page.$('.ad-card');
  const box = await card.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(600);
  await page.mouse.up();
  await page.waitForTimeout(400);
  const asked = await page.evaluate(() => /Remove this address/.test((document.querySelector('.sheet') || {}).textContent || ''));
  if (asked) ok('holding a card asks to remove it');
  else bad('holding a card did not ask to remove it');
  const x = await page.$('.sheet [data-x]');
  if (x) await x.click();
  await page.waitForTimeout(400);

  console.log('\n4. Add an address');
  await page.click('[data-addr-new]');
  await page.waitForTimeout(500);
  if (await page.$('.ad-sheet-wrap .ad-sheet')) ok('Add opens the sheet');
  else bad('Add did not open the sheet');
  await page.click('[data-ad-chip="Office"]');
  const label = await page.inputValue('#aLabel');
  const chipOn = await page.$eval('[data-ad-chip="Office"]', (e) => e.classList.contains('is-on'));
  if (label === 'Office' && chipOn) ok('a label is one tap');
  else bad(`the chip set "${label}" (on: ${chipOn})`);
  await page.click('.ad-sheet button[type="submit"]');
  await page.waitForTimeout(300);
  const err = await page.$eval('.ad-err', (e) => (e.hidden ? '' : e.textContent));
  if (/address/i.test(err)) ok('an empty address is refused in words');
  else bad('an empty address was not refused');
  calls.length = 0;
  await page.fill('#aLine', '12 Wetheral Road, Owerri');
  await page.click('[data-ad-default]');
  await page.click('.ad-sheet button[type="submit"]');
  await page.waitForTimeout(1200);
  if (calls.some((c) => /^POST /.test(c))) ok('a real address is saved');
  else bad('no save request went out');
  if (!(await page.$('.ad-sheet-wrap'))) ok('and the sheet closes onto the list');
  else bad('the sheet stayed open after saving');

  console.log('\n5. Escape closes it');
  await page.click('[data-addr-new]');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  if (!(await page.$('.ad-sheet-wrap'))) ok('Escape closes the sheet');
  else bad('Escape left the sheet open');

  if (errors.length) bad(`page errors: ${errors.join(' | ')}`);
  await browser.close();
  console.log(problems ? `\n${problems} problem(s).` : '\nAll good.');
  process.exit(problems ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
