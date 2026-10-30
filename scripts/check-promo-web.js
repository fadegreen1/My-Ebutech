#!/usr/bin/env node
/**
 * check-promo-web.js — the web account's offer card shows now and then, and
 * goes when told. The app's rules (src/promo.ts, its check-promo.js) in a
 * real browser, against the account stub:
 *
 *   1. A quiet Home (no job moving, nothing owed, no EBUPAY card asking)
 *      shows the offer a beat after it settles, with its tag.
 *   2. "Not now" closes it, and coming back to Home does not bring it back.
 *   3. The next day the closed product stays away, and a different one may
 *      be offered instead.
 *   4. "Hide offers for a week" hides every offer, the next day included.
 *   5. A Home with a professional on the way shows no offer at all.
 *   6. With the shop closed, the feed is empty and nothing shows.
 *   7. "See it" opens the product's own page.
 *
 * Needs the account stub on 4601 (sh scripts/stubs.sh). Puts every knob it
 * touches back.
 *
 * Run: node scripts/check-promo-web.js
 */
'use strict';

const { chromium } = require('playwright-core');

const ORIGIN = process.env.ORIGIN || 'http://localhost:4601';
const problems = [];
const bad = (m) => problems.push(m);
const ok = (m) => console.log(`  ok    ${m}`);
const knob = (p) => fetch(`${ORIGIN}${p}`).then((r) => r.text()).catch(() => '');
const DAY = 24 * 60 * 60 * 1000;

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium' });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));

  await knob('/__live/0');
  await knob('/__shop/reset');
  await knob('/__shop/promo');
  await knob('/__wallet/pin');
  await knob('/__wallet/rich');

  const sheet = () => page.evaluate(() => {
    const r = document.querySelector('[data-promo-root]');
    if (!r || r.classList.contains('is-out')) return null;
    return {
      name: (r.querySelector('.of-name') || {}).textContent || '',
      tag: ((r.querySelector('.of-tag') || {}).textContent || '').trim(),
    };
  });
  /* A REAL NEW VISIT each time: the same URL with only a hash would not
     reload the page, and the session flag would answer instead of the rules
     stored on the device, which are what is being checked. */
  const home = async () => {
    await page.goto('about:blank');
    await page.goto(`${ORIGIN}/account#/home`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3600);
  };
  /* "The next day": move the last-shown time back a day, leave the rest. */
  const nextDay = () => page.evaluate((d) => {
    const s = JSON.parse(localStorage.getItem('ebutech_promo_v1') || '{}');
    if (s.lastShownAt) s.lastShownAt -= d;
    localStorage.setItem('ebutech_promo_v1', JSON.stringify(s));
  }, DAY + 60000);

  console.log('\n1. A quiet Home shows one offer');
  await home();
  const first = await sheet();
  if (!first) bad('a quiet Home with a product on offer showed no card');
  else if (!/Solar Tank/.test(first.name) || !/Hot/.test(first.tag)) bad(`the card showed "${first.name}" tagged "${first.tag}", expected the solar tank, Hot`);
  else ok(`the offer arrives: ${first.name}, "${first.tag}"`);

  console.log('\n2. Not now is an answer');
  await page.click('[data-promo-root] .of-out:not(.is-quiet)').catch(() => {});
  await page.waitForTimeout(400);
  if (await sheet()) bad('"Not now" did not close the card');
  await home();
  if (await sheet()) bad('the card came straight back on the next visit to Home');
  else ok('closed, and a fresh visit later the same day is quiet');

  console.log('\n3. The next day: the closed product stays away');
  await nextDay();
  await home();
  const second = await sheet();
  if (second && /Solar Tank/.test(second.name)) bad('the solar tank came back the day after "Not now"');
  else if (!second || !/Panel/.test(second.name)) bad('a different product on offer was not shown the next day');
  else ok(`the tank stays away, and "${second.name}" may be offered instead`);

  console.log('\n4. Hide offers for a week');
  await page.click('[data-promo-root] .of-out.is-quiet').catch(() => {});
  await page.waitForTimeout(400);
  await nextDay();
  await home();
  if (await sheet()) bad('an offer showed the day after "Hide offers for a week"');
  else ok('the next day, nothing of any product');

  console.log('\n5. Never over a moving job');
  await page.evaluate(() => localStorage.removeItem('ebutech_promo_v1'));
  await knob('/__live/all');
  await home();
  if (await sheet()) bad('the offer appeared over Home while a professional is on the way');
  else ok('with a job moving, no card');
  await knob('/__live/0');

  console.log('\n6. A closed shop offers nothing');
  await knob('/__shop/closed');
  await page.evaluate(() => localStorage.removeItem('ebutech_promo_v1'));
  await home();
  if (await sheet()) bad('an offer showed while the shop is not taking orders');
  else ok('shop closed, no card');
  await knob('/__shop/open');

  console.log('\n7. See it opens the product');
  await page.evaluate(() => localStorage.removeItem('ebutech_promo_v1'));
  await home();
  await page.click('[data-promo-root] .of-go').catch(() => {});
  await page.waitForTimeout(900);
  const hash = await page.evaluate(() => location.hash);
  if (hash !== '#/product/ebutech-solar-tank') bad(`"See it" went to ${hash}, not the product`);
  else ok('"See it" opens the product page');

  if (errs.length) bad(`page errors: ${errs.slice(0, 3).join(' | ')}`);
  await knob('/__live/all');
  await knob('/__shop/reset');
  await knob('/__wallet/reset');
  await browser.close();

  if (problems.length) {
    console.log('\nISSUES:');
    problems.forEach((p) => console.log(' - ' + p));
    process.exit(1);
  }
  console.log('\nPASS: one offer on a quiet Home, gone when closed, a closed product away for days,'
    + '\nall of them away for a week on request, never over a moving job or a closed shop.\n');
})().catch((e) => { console.error(e); process.exit(1); });
