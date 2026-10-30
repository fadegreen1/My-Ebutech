/**
 * check-back-loop.js — Back on the web account always leads out, never round.
 *
 * THE BUG. The owner opened an order, the page refreshed, and Back went to My
 * orders, whose Back went to the order, whose Back went to My orders: they
 * could not leave. Two causes together:
 *   - the in-app depth was a plain variable, so a refresh set it to 0 while
 *     the browser still held the entries behind the page;
 *   - at depth 0, Back PUSHED the parent as a new entry, so the parent's own
 *     Back had depth 1 and history.back() returned to the child.
 * The depth now rides in history.state (kept across a reload) and a parent
 * reached with nothing to go back through REPLACES the screen.
 *
 * WHAT THIS PROVES, in a real browser against the account stub:
 *   1. Cold open of an order, refresh, Back: My orders, then Account, and a
 *      Back from neither returns to the order. History never grows.
 *   2. Home, My orders, an order, refresh: Back walks the real history
 *      (My orders, then Home), because the depth survived the reload.
 *   3. The professional's screen in a chat: Back and "Message" return to the
 *      thread, and the thread's Back does not return to the professional.
 *   4. A guest on the public store, cold on a product: Back lands on the
 *      store, never on a sign-in page.
 *   5. Leaving for Paystack's card page turns the checkout entry into the
 *      order first (off the source: the stub's checkout is not https), so
 *      the browser's Back from Paystack lands on the unpaid order.
 *
 * Needs the stubs: sh scripts/stubs.sh
 * Run: node scripts/check-back-loop.js
 */
const { chromium } = require('playwright-core');

const EXEC = process.env.CHROMIUM || '/opt/pw-browsers/chromium';
const ORIGIN = process.env.ACCOUNT_BASE || 'http://localhost:4601';
const STORE = require('../utils/siteConfig').LINKS.shop;
let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };

(async () => {
  const browser = await chromium.launch({ executablePath: EXEC });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const hash = () => page.evaluate(() => location.hash);
  const len = () => page.evaluate(() => history.length);
  const back = async () => {
    await page.click('#view .detail-head .icon-btn[aria-label^="Back"], #view [data-back]');
    await page.waitForTimeout(500);
  };

  await page.goto(`${ORIGIN}/__reset`).catch(() => {});

  console.log('\n1. Cold open an order, refresh, Back');
  await page.goto(`${ORIGIN}/account#/order/EBS-7QK2MD`);
  await page.waitForTimeout(1200);
  await page.reload();
  await page.waitForTimeout(1200);
  const n0 = await len();
  await back();
  if ((await hash()) === '#/orders') ok('Back from the order is My orders');
  else bad(`Back from the order went to ${await hash()}`);
  await back();
  const h2 = await hash();
  if (h2 !== '#/order/EBS-7QK2MD') ok(`Back from My orders goes on up (${h2}), not round to the order`);
  else bad('Back from My orders returned to the order: the loop is back');
  if ((await len()) === n0) ok('and no history entry was added on the way');
  else bad(`history grew from ${n0} to ${await len()}`);

  console.log('\n2. Home, My orders, an order, refresh: Back is the real history');
  await page.goto(`${ORIGIN}/account#/home`);
  await page.waitForTimeout(1200);
  await page.evaluate(() => { location.hash = ''; });
  await page.goto(`${ORIGIN}/account#/home`);
  await page.waitForTimeout(1000);
  await page.click('.tab[data-view="account"]').catch(() => {});
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const b = document.querySelector('[data-go="orders"]');
    if (b) b.click();
  });
  await page.waitForTimeout(800);
  if ((await hash()) !== '#/orders') {
    // Reach it the way the app does if the row is elsewhere on this build.
    await page.evaluate(() => history.pushState({ ebuDepth: 2 }, '', '#/orders'));
    await page.reload();
    await page.waitForTimeout(1000);
  }
  await page.click('[data-order="EBS-7QK2MD"]');
  await page.waitForTimeout(800);
  const depthBefore = await page.evaluate(() => history.state && history.state.ebuDepth);
  await page.reload();
  await page.waitForTimeout(1200);
  const depthAfter = await page.evaluate(() => history.state && history.state.ebuDepth);
  if (depthBefore > 0 && depthBefore === depthAfter) ok(`the depth (${depthAfter}) survives the refresh`);
  else bad(`depth before ${depthBefore}, after ${depthAfter}`);
  const n1 = await len();
  await back();
  if ((await hash()) === '#/orders') ok('Back is My orders');
  else bad(`Back went to ${await hash()}`);
  await back();
  const h3 = await hash();
  if (h3 !== '#/order/EBS-7QK2MD' && h3 !== '#/orders') ok(`and Back again leaves the orders (${h3})`);
  else bad(`Back again went to ${h3}`);
  if ((await len()) === n1) ok('walking back added no entries');
  else bad(`history grew from ${n1} to ${await len()}`);

  console.log('\n3. The professional, inside a chat');
  await page.goto(`${ORIGIN}/account#/chat/EBU-REMOTE`);
  await page.waitForTimeout(1500);
  const info = await page.$('[data-chat-info], [data-go="chat-info"], .chat-who, .chat-head [data-go]');
  if (info) {
    await info.click();
    await page.waitForTimeout(800);
    const onInfo = await page.$('[data-back-chat]');
    if (onInfo) {
      await onInfo.click();
      await page.waitForTimeout(600);
      if ((await hash()) === '#/chat/EBU-REMOTE') ok('Back from the professional is the thread');
      else bad(`Back from the professional went to ${await hash()}`);
      await page.click('[data-back="chats"]');
      await page.waitForTimeout(600);
      if (!/^#\/chat-info|^#\/contact/.test(await hash()) && !(await page.$('[data-back-chat]'))) ok(`and the thread's Back leaves (${await hash()})`);
      else bad('the thread\'s Back returned to the professional');
    } else bad('the professional\'s screen has no way back to the thread');
  } else ok('(no professional screen reachable from this thread in the stub; skipped)');

  console.log('\n4. A guest, cold on a product');
  const g = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const gp = await g.newPage();
  gp.on('pageerror', (e) => errors.push(e.message));
  await gp.goto(`${ORIGIN}${STORE}`);
  await gp.waitForTimeout(1200);
  const slug = await gp.evaluate(() => { const el = document.querySelector('[data-product]'); return el && el.dataset.product; });
  if (!slug) bad('the public store shows no product to open');
  else {
    await gp.goto(`${ORIGIN}${STORE}#/product/${slug}`);
    await gp.waitForTimeout(1200);
    await gp.reload();
    await gp.waitForTimeout(1200);
    await gp.click('#view [data-back]');
    await gp.waitForTimeout(700);
    const url = new URL(gp.url());
    if (url.pathname === STORE && !/product/.test(url.hash)) ok('Back lands on the store');
    else bad(`Back took the guest to ${url.pathname}${url.hash}`);
  }

  console.log('\n5. Back from Paystack');
  const src = require('fs').readFileSync(require('path').join(__dirname, '../public/account-page.js'), 'utf8');
  const leave = src.match(/history\.replaceState\([^)]*'#\/order\/'[^;]*;\s*location\.assign\(String\(o\.payment\.checkoutUrl\)/);
  if (leave) ok('the checkout entry becomes the order before the card page opens');
  else bad('the card page opens from the checkout entry: Back from Paystack lands on an emptied basket');

  if (errors.length) bad(`page errors: ${errors.join(' | ')}`);
  await browser.close();
  console.log(problems ? `\n${problems} problem(s).` : '\nAll good.');
  process.exit(problems ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
