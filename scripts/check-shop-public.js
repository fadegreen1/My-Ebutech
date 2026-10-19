/**
 * check-shop-public.js — the shop is open to guests, buying needs an
 * account, and placing an order goes straight to the payment.
 *
 * WHAT THE OWNER ASKED FOR. Somebody who has not signed in can open the
 * shop, look at every product and fill a basket; placing an order asks them
 * to sign in or create an account, then brings them back. The main site's
 * Shop link lands here.
 *
 * WHY IT IS A PAGE OF ITS OWN (/shop, app.js). /account is gated on the
 * server so a stranger never sees account furniture, and the server cannot
 * see "#/shop" (the browser never sends a hash). So the guest shop is /shop,
 * drawn by the same account-page.js in GUEST mode, and a guest who opens
 * /account#/shop is forwarded there by the sign-in page.
 *
 * WHAT THIS PROVES, against the account stub in a real browser
 *   1. The guest shell has no tabs and no bell in its HTML (not hidden: not
 *      sent), and offers Sign in and Create account.
 *   2. A guest sees the products and a product, and can add to the basket.
 *   3. While browsing, the guest calls ONLY public endpoints: nothing under
 *      /api/client and not the account's basket.
 *   4. The basket asks a guest to sign in to check out, returning to the
 *      account's checkout; #/checkout typed by hand stays in the shop.
 *   5. The sign-in page forwards /account#/shop to the public shop, carries
 *      any other account screen ("#/order/EBS-…") through sign-in, and
 *      refuses "/\evil.com" (an open redirect: browsers read it as another
 *      site).
 *   6. A signed-in client who opens /shop is moved to the account's shop at
 *      the same screen.
 *   7. Placing an order by bank transfer never draws "Your basket is empty"
 *      on the way to the payment, and Back from the payment is the order.
 *
 * Needs the stubs: (sh scripts/stubs.sh). Run: node scripts/check-shop-public.js
 */
const path = require('path');
const { chromium } = require('playwright-core');

const ORIGIN = (process.env.ACCOUNT_BASE || 'http://localhost:4601/account').replace(/\/account$/, '');
const EXEC = process.env.CHROMIUM || '/opt/pw-browsers/chromium';
const LINKS = require(path.join(__dirname, '..', 'utils', 'siteConfig')).LINKS;

let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };

(async () => {
  console.log('\ncheck-shop-public: the shop is open to guests, buying needs an account\n');
  const browser = await chromium.launch({ executablePath: EXEC });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => { try { localStorage.setItem('ebutech_promo_v1', JSON.stringify({ off: true })); } catch (e) { /* private */ } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  const knob = (p) => page.goto(ORIGIN + p, { waitUntil: 'domcontentloaded' });
  try {
    await knob('/__shop/reset');
  } catch (e) {
    console.log('  FAIL  the account stub is not running: sh scripts/stubs.sh');
    await browser.close();
    process.exit(1);
  }
  await knob('/__payments/paystack');
  await knob('/__transfer/reset');
  await page.evaluate(() => { try { localStorage.removeItem('ebutech_shop_cart_v1'); } catch (e) { /* private */ } });

  /* ── 1-3. A guest browses ─────────────────────────────────────────── */
  const calls = [];
  const onReq = (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/')) calls.push(`${r.method()} ${u.pathname}`); };
  page.on('request', onReq);
  const html = await (await page.goto(ORIGIN + LINKS.shop, { waitUntil: 'domcontentloaded' })).text();
  await page.waitForTimeout(1500);
  if (/data-guest="1"/.test(html) && !/class="tabs"/.test(html) && !/id="bellBtn"/.test(html)) ok('the guest shell is sent without the tabs and the bell');
  else bad('the guest page carries account furniture (tabs or the bell) in its HTML');
  const signIn = await page.locator('#guestSignIn').getAttribute('href').catch(() => null);
  const join = await page.locator('#guestJoin').getAttribute('href').catch(() => null);
  if (signIn && join && signIn.startsWith(LINKS.login + '?next=') && join.startsWith(LINKS.createAccount + '?next=')
    && decodeURIComponent(signIn.split('next=')[1]) === `${LINKS.account}#/store`) ok(`Sign in and Create account, back to ${LINKS.account}#/store`);
  else bad(`the guest top bar links are wrong: ${signIn} / ${join}`);
  const cards = await page.locator('[data-product]').count();
  if (cards > 0) ok(`a guest sees the products (${cards})`);
  else bad('the guest shop shows no products');
  const orders = await page.locator('text=My orders').count();
  if (!orders) ok('no "My orders" for a guest');
  else bad('the guest shop offers My orders');

  await page.locator('[data-product]').first().click();
  await page.waitForTimeout(1200);
  const onProduct = await page.evaluate(() => location.hash);
  if (/^#\/product\//.test(onProduct)) ok(`a product opens for a guest (${onProduct})`);
  else bad(`the product did not open: ${onProduct}`);
  await page.locator('[data-sp-add]').click();
  await page.waitForTimeout(600);
  const basket = await page.evaluate(() => { try { return JSON.parse(localStorage.getItem('ebutech_shop_cart_v1') || '[]').length; } catch (e) { return -1; } });
  if (basket === 1) ok('a guest can add it to the basket (kept in this browser)');
  else bad(`add to basket did not work for a guest (${basket} lines)`);

  await page.goto(ORIGIN + LINKS.shop + '#/cart', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const buy = await page.locator('.sp-bar a.bk-pay').getAttribute('href').catch(() => null);
  const buyText = (await page.locator('.sp-bar a.bk-pay').innerText().catch(() => '')).trim();
  if (buy && buyText === 'Sign in to check out' && decodeURIComponent(buy.split('next=')[1] || '') === `${LINKS.account}#/checkout`) {
    ok('the basket asks a guest to sign in, and returns them to the checkout');
  } else bad(`the guest basket button is wrong: "${buyText}" ${buy}`);
  const create = await page.locator('.sp-bar a.bk-sub').getAttribute('href').catch(() => null);
  if (create && create.startsWith(LINKS.createAccount + '?next=')) ok('and offers to create an account');
  else bad('the guest basket offers no way to create an account');

  await page.goto(ORIGIN + LINKS.shop + '#/checkout', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);
  const typed = await page.evaluate(() => document.body.dataset.view);
  if (typed === 'store') ok('#/checkout typed by a guest stays in the store');
  else bad(`a guest reached ${typed}`);

  page.off('request', onReq);
  const leaks = calls.filter((c) => /^\w+ \/api\/client\//.test(c) || /\/api\/shop\/(cart|orders)/.test(c));
  if (!leaks.length) ok(`a guest calls only public endpoints (${[...new Set(calls)].length} distinct)`);
  else bad(`a guest called signed-in endpoints: ${[...new Set(leaks)].join(', ')}`);

  /* ── 5. The sign-in page ──────────────────────────────────────────── */
  await page.goto(`${ORIGIN}${LINKS.login}?next=${encodeURIComponent(LINKS.account)}#/shop`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);
  const fwd = await page.evaluate(() => location.pathname + location.hash);
  // #/shop is the store's OLD address, still in links people saved: it lands on #/store.
  // ...and the store's own name is tidied off the hash: plain /store, not /store#/store.
  if (fwd === LINKS.shop) ok(`a guest opening the old ${LINKS.account}#/shop is forwarded to ${LINKS.shop}`);
  else bad(`${LINKS.account}#/shop for a guest landed on ${fwd}`);

  /* The old address, signed in: /account#/shop becomes /account#/store in
     place, with no extra history entry for Back to bounce into. */
  {
    // The baseline: the same visit straight to #/store, in its own tab.
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const p1 = await ctx2.newPage();
    await p1.goto(`${ORIGIN}${LINKS.account}#/store`, { waitUntil: 'domcontentloaded' });
    await p1.waitForTimeout(1500);
    const base = await p1.evaluate(() => history.length);
    const p2 = await ctx2.newPage();
    await p2.goto(`${ORIGIN}${LINKS.account}#/shop`, { waitUntil: 'domcontentloaded' });
    await p2.waitForTimeout(1500);
    const h = await p2.evaluate(() => ({ hash: location.hash, view: document.body.dataset.view, len: history.length }));
    if (h.hash === '#/store' && h.view === 'store' && h.len === base) ok(`the old ${LINKS.account}#/shop opens ${LINKS.account}#/store, with nothing extra in history`);
    else bad(`${LINKS.account}#/shop landed on ${h.hash} (view ${h.view}, history ${h.len}, a direct visit ${base})`);
    await ctx2.close();
  }

  await page.goto(`${ORIGIN}${LINKS.login}?next=${encodeURIComponent(LINKS.account)}#/order/EBS-WAITPY`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(600);
  const carried = await page.locator('#toCreate').getAttribute('href').catch(() => '');
  if (decodeURIComponent((carried || '').split('next=')[1] || '') === `${LINKS.account}#/order/EBS-WAITPY`) ok('an account link survives sign-in at the screen asked for');
  else bad(`the order link was not carried through sign-in: ${carried}`);

  await page.goto(`${ORIGIN}${LINKS.login}?next=${encodeURIComponent('/\\evil.example')}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(600);
  const evil = await page.locator('#toCreate').getAttribute('href').catch(() => '');
  if (!/evil/.test(decodeURIComponent(evil || ''))) ok('"/\\evil.example" is refused as a destination (open redirect closed)');
  else bad(`the sign-in page would send somebody to /\\evil.example: ${evil}`);

  /* ── 6. Signed in, on the public shop ─────────────────────────────── */
  await page.goto(`${ORIGIN}${LINKS.shop}?signedin=1#/product/ebutech-solar-panel`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const moved = await page.evaluate(() => location.pathname + location.hash);
  if (moved === `${LINKS.account}#/product/ebutech-solar-panel`) ok('a signed-in client on the public shop is moved to the account, same product');
  else bad(`a signed-in client on ${LINKS.shop} landed on ${moved}`);

  /* ── 7. Placing an order goes straight to the payment ─────────────── */
  await knob('/__payments/manual');
  await page.evaluate(() => {
    try { localStorage.setItem('ebutech_shop_cart_v1', JSON.stringify([{ productId: '650000000000000000000002', slug: 'ebutech-solar-panel', qty: 1 }])); } catch (e) { /* private */ }
  });
  await page.goto(ORIGIN + LINKS.account + '#/checkout', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1800);
  await page.evaluate(() => {
    window.__sawEmpty = 0;
    const v = document.getElementById('view');
    new MutationObserver(() => { if (/Your basket is empty/.test(v.innerText)) window.__sawEmpty += 1; })
      .observe(v, { childList: true, subtree: true, characterData: true });
  });
  const fill = async (sel, val) => { if (await page.locator(sel).count()) await page.fill(sel, val); };
  await fill('#coName', 'Ada Okafor');
  await fill('#coPhone', '08012345678');
  await fill('#coAddr', '12 Allen Avenue, Ikeja');
  if (await page.locator('#coState').count()) await page.selectOption('#coState', 'Lagos');
  await page.locator('[data-sp-place]').click();
  await page.waitForTimeout(2500);
  const at = await page.evaluate(() => location.hash);
  const flashes = await page.evaluate(() => window.__sawEmpty);
  if (/^#\/transfer\/EBUM-/.test(at) && flashes === 0) ok('Place order goes straight to the payment, no empty basket on the way');
  else bad(`after Place order: ${at}, empty basket drawn ${flashes} time(s)`);
  await page.goBack();
  await page.waitForTimeout(1200);
  const back = await page.evaluate(() => location.hash);
  if (/^#\/order\/EBS-/.test(back)) ok(`Back from the payment is the order (${back})`);
  else bad(`Back from the payment landed on ${back}`);
  await knob('/__payments/paystack');
  await knob('/__transfer/reset');
  await knob('/__shop/reset');

  if (errs.length) bad(`page errors: ${errs.join(' | ')}`);
  else ok('no page errors');
  await browser.close();
  console.log(problems ? `\n${problems} problem(s).\n` : '\nThe shop is open to guests, buying needs an account, and checkout goes straight to the payment.\n');
  process.exit(problems ? 1 : 0);
})().catch((e) => { console.error('check-shop-public crashed:', e.message); process.exit(1); });
