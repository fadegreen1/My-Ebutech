/**
 * check-store-seo.js — the EBUTECH STORE can be found in search.
 *
 * THE BUG. The store was never in Google. It rendered through the account
 * shell, whose head always said noindex, and every product lived behind a #
 * that crawlers ignore. The owner asked for the store to show up when people
 * search EBUTECH, as a rich result, beside booking a professional.
 *
 * WHAT THIS PROVES:
 *   1. (no server) utils/storeSeo.js builds a valid schema.org Product for a
 *      product: name, its own URL, the price in naira as a string, stock as
 *      InStock/OutOfStock, delivery, brand and maker; never a rating or a
 *      review it was not given; only active, priced products are listed.
 *   2. (against the account stub, which renders through the same builder)
 *      a guest's /store says index, has its canonical, its title names solar
 *      tanks, and its ItemList links every product at /store/<slug>; each
 *      product page says index with its own canonical and Product data; an
 *      unknown product is a 404; a signed-in copy stays noindex.
 *   3. In a real browser, /store/<slug> opens on that product.
 *   4. (off the source) the sitemap lists products, home's canonical is /,
 *      the Organization names the store, and the home title mentions it.
 *
 * Needs the stubs: sh scripts/stubs.sh
 * Run: node scripts/check-store-seo.js
 */
const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.resolve(__dirname, '..');
const ORIGIN = process.env.ACCOUNT_BASE || 'http://localhost:4601';
let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };
const get = (p) => new Promise((res) => {
  http.get(ORIGIN + p, (r) => { let b = ''; r.on('data', (c) => { b += c; }); r.on('end', () => res({ status: r.statusCode, body: b })); })
    .on('error', () => res({ status: 0, body: '' }));
});
const ldOf = (html) => { const m = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/); try { return m ? JSON.parse(m[1]) : null; } catch (e) { return 'BAD'; } };
const meta = (html, re) => (html.match(re) || [])[1] || '';

(async () => {
  console.log('\n1. The Product data');
  const seo = require('../utils/storeSeo');
  seo._setSource(async () => [
    { slug: 'tank-a', name: 'Tank A', tagline: 'Big tank', priceNaira: 450000, deliveryFeeNaira: 5000, stock: 3, active: true, images: [{ url: 'https://res.cloudinary.com/x/a.jpg' }], specs: [{ label: 'Capacity', value: '1000 L' }] },
    { slug: 'gone', name: 'Gone', priceNaira: 1000, stock: 0, active: true, images: [] },
    { slug: 'draft', name: 'Draft', priceNaira: 0, active: true },
    { slug: 'off', name: 'Off', priceNaira: 9000, active: false },
  ]);
  const list = await seo.listedProducts();
  if (list.map((p) => p.slug).join() === 'tank-a,gone') ok('only active, priced products are listed');
  else bad(`listed ${list.map((p) => p.slug).join()}`);
  const ld = seo.productLd(list[0], 'https://x.test');
  const o = ld.offers || {};
  if (ld['@type'] === 'Product' && ld.url === 'https://x.test/store/tank-a' && o.priceCurrency === 'NGN' && o.price === '450000'
    && o.availability === 'https://schema.org/InStock' && ld.brand && ld.brand.name === 'EBUTECH' && ld.image && ld.image[0].startsWith('https://'))
    ok('a Product with its own URL, the price in naira, in stock, the EBUTECH brand and its photo');
  else bad(`Product data wrong: ${JSON.stringify(ld).slice(0, 300)}`);
  if (seo.productLd(list[1], 'https://x.test').offers.availability === 'https://schema.org/OutOfStock') ok('a sold-out product says OutOfStock');
  else bad('a sold-out product does not say OutOfStock');
  if (!/aggregateRating|review/i.test(JSON.stringify(ld))) ok('no rating or review is claimed');
  else bad('the Product claims a rating or review EBUTECH never collected');
  if (/₦450,000\./.test(seo.productDesc(list[0])) && seo.productDesc(list[0]).length <= 160) ok(`snippet: "${seo.productDesc(list[0])}"`);
  else bad(`snippet: "${seo.productDesc(list[0])}"`);
  seo._setSource(null);

  console.log('\n2. The pages a crawler receives');
  const store = await get('/store');
  if (!store.status) { bad('the account stub is not running (sh scripts/stubs.sh)'); return finish(); }
  if (/<meta name="robots" content="index, follow/.test(store.body) && /<link rel="canonical" href="[^"]+\/store"/.test(store.body)) ok('/store is indexable, with its canonical');
  else bad('/store is not indexable or has no canonical');
  if (/solar tank/i.test(meta(store.body, /<title>([^<]*)<\/title>/))) ok(`/store title: "${meta(store.body, /<title>([^<]*)<\/title>/)}"`);
  else bad('the store title does not say what it sells');
  const sld = ldOf(store.body);
  const items = sld && sld['@graph'] && sld['@graph'][0].mainEntity ? sld['@graph'][0].mainEntity.itemListElement : [];
  if (items.length >= 2 && items.every((i) => /\/store\/[a-z0-9-]+$/.test(i.url))) ok(`the store lists ${items.length} products, each at /store/<slug>`);
  else bad(`the store's ItemList: ${JSON.stringify(items).slice(0, 200)}`);
  if (/<noscript><h1>EBUTECH STORE<\/h1>/.test(store.body)) ok('a plain copy of the store is there for crawlers without scripts');
  else bad('no plain copy of the store');
  for (const it of items) {
    const slug = it.url.split('/').pop();
    const pg = await get('/store/' + slug);
    const pld = ldOf(pg.body);
    const prod = pld && pld['@graph'] ? pld['@graph'][0] : null;
    if (pg.status === 200 && /content="index, follow/.test(pg.body) && new RegExp(`rel="canonical" href="[^"]+/store/${slug}"`).test(pg.body) && prod && prod['@type'] === 'Product' && prod.offers.priceCurrency === 'NGN')
      ok(`/store/${slug}: indexable, its own canonical, Product at ${prod.offers.price} NGN`);
    else bad(`/store/${slug} is not a complete product page`);
  }
  if ((await get('/store/no-such-product')).status === 404) ok('an unknown product is a 404');
  else bad('an unknown product is not a 404');
  if (/content="noindex/.test((await get('/store?signedin=1')).body)) ok('a signed-in copy stays noindex');
  else bad('a signed-in copy of the store is indexable');

  console.log('\n3. A product address opens that product');
  const { chromium } = require('playwright-core');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium' });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const slug0 = items[0] ? items[0].url.split('/').pop() : 'ebutech-solar-tank';
  await page.goto(ORIGIN + '/store/' + slug0);
  await page.waitForTimeout(1500);
  const shown = await page.evaluate(() => (document.getElementById('view') || {}).innerText || '');
  const name = items[0] ? items[0].name : '';
  if (name && shown.indexOf(name) !== -1 && /add to basket|buy|basket/i.test(shown)) ok(`/store/${slug0} opens on ${name}`);
  else bad(`/store/${slug0} shows: ${shown.slice(0, 120)}`);
  await browser.close();

  console.log('\n4. The site around it');
  const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  const head = fs.readFileSync(path.join(ROOT, 'views/partials/head-nav.ejs'), 'utf8');
  if (/storeSeo\.listedProducts\(\)\)\.map\(\(p\) => \(\{\s*path: storeSeo\.productPath/.test(app)) ok('the sitemap lists every product');
  else bad('the sitemap does not list the products');
  if (/_path === '\/home' \|\| _path === '\/'\) \? '\/'/.test(head)) ok("home's canonical is / whether it was reached at / or /home");
  else bad('home has two canonicals');
  if (/hasOfferCatalog[\s\S]{0,200}EBUTECH STORE/.test(head)) ok('the Organization names the EBUTECH STORE');
  else bad('the Organization does not mention the store');
  if (/title: 'EBUTECH \| [^']*Solar Tanks/.test(app)) ok('the home title mentions solar tanks');
  else bad('the home title does not mention the store');
  finish();
})().catch((e) => { console.error(e); process.exit(1); });

function finish() {
  console.log(problems ? `\n${problems} problem(s).` : '\nAll good.');
  process.exit(problems ? 1 : 0);
}
