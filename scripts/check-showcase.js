/**
 * check-showcase.js — Home and the offer popup show only a product worth
 * showing off.
 *
 * THE OWNER'S RULE: a product reaches Home's store row or the offer popup
 * only when it is at least 70% complete, and complete is a photo, a name, a
 * price and stock. Those four are worth 70 of the 100 points
 * (utils/shopShowcase.js); a description and a second photo or specs are the
 * other 30, reported to the admin and never required.
 *
 * WHAT THIS PROVES, with no database:
 *   1. The score and `ready` for complete and incomplete products, each of
 *      the four missing on its own, and the admin's "needs ..." list.
 *   2. productView (what every client reads) carries `showcase`.
 *   3. The promo endpoint keeps only ready products (the real controller,
 *      with the model and settings replaced).
 *   4. The web account's Home row and offer read the same rule
 *      (showcaseReady) and the app's do too (src/showcase.ts, executed by the
 *      app's check-promo.js).
 *
 * Run: node scripts/check-showcase.js
 */
'use strict';
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const logger = require(path.join(ROOT, 'utils/logger'));
['info', 'warn', 'error', 'debug'].forEach((k) => { if (typeof logger[k] === 'function') logger[k] = () => {}; });
const { showcaseOf, showcaseOfDoc } = require(path.join(ROOT, 'utils/shopShowcase'));

let problems = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { problems += 1; console.log(`  FAIL  ${m}`); };
const check = (c, yes, no) => (c ? ok(yes) : bad(no || yes));

const full = {
  images: [{ url: 'https://x/a.jpg' }, { url: 'https://x/b.jpg' }], name: 'Solar Tank', priceNaira: 450000,
  availability: { state: 'in_stock' }, tagline: 'Power all night', highlights: ['5 in 1'], specs: [],
};

(async () => {
  console.log('\n1. The rule');
  const f = showcaseOf(full);
  check(f.ready && f.score === 100, 'a complete listing is ready, 100%', JSON.stringify(f));
  const bare = showcaseOf(Object.assign({}, full, { images: [full.images[0]], tagline: '', description: '', highlights: [], specs: [] }));
  check(bare.ready && bare.score === 70, 'photo, name, price and stock alone: ready, exactly 70%', JSON.stringify(bare));
  [['images', [], 'a photo'], ['name', '', 'a name'], ['priceNaira', 0, 'a price'],
    ['availability', { state: 'out_of_stock' }, 'stock']].forEach(([k, v, word]) => {
    const r = showcaseOf(Object.assign({}, full, { [k]: v }));
    check(!r.ready && r.missing.indexOf(word) !== -1, `missing ${word}: not ready, and the admin is told`, JSON.stringify(r));
  });
  const noPhotoButRich = showcaseOf(Object.assign({}, full, { images: [] }));
  check(!noPhotoButRich.ready, 'no photo is never ready, however much else is filled in', JSON.stringify(noPhotoButRich));
  const low = showcaseOf(Object.assign({}, full, { availability: { state: 'low', left: 2 } }));
  check(low.ready, 'low stock still counts as in stock');
  check(showcaseOfDoc({ images: full.images, name: 'A tank', priceNaira: 5, stock: 0 }).ready === false
    && showcaseOfDoc({ images: full.images, name: 'A tank', priceNaira: 5, stock: null }).ready === true,
    'on a stored product: stock 0 is sold out, untracked stock is in stock');

  console.log('\n2. Every client reads it');
  const shop = require(path.join(ROOT, 'controllers/shopController'));
  const view = shop._productView({ _id: 'p1', slug: 'tank', name: 'Solar Tank', priceNaira: 450000, stock: 3,
    images: [{ url: 'https://res.cloudinary.com/x/image/upload/v1/a.jpg' }] }, { protocol: 'https', get: () => 'x' });
  check(view.showcase && view.showcase.ready === true && typeof view.showcase.score === 'number',
    'productView carries showcase { ready, score }', JSON.stringify(view.showcase));

  console.log('\n3. The offer feed keeps only ready products');
  const Product = require(path.join(ROOT, 'models/Product'));
  const rows = [
    { _id: 'a', slug: 'ready', name: 'Ready one', priceNaira: 1000, stock: 4, images: [{ url: 'https://x/r.jpg' }], promo: { on: true } },
    { _id: 'b', slug: 'nophoto', name: 'No photo', priceNaira: 1000, stock: 4, images: [], promo: { on: true } },
    { _id: 'c', slug: 'free', name: 'Free', priceNaira: 0, stock: 4, images: [{ url: 'https://x/f.jpg' }], promo: { on: true } },
    { _id: 'd', slug: 'gone', name: 'Sold out', priceNaira: 1000, stock: 0, images: [{ url: 'https://x/g.jpg' }], promo: { on: true } },
  ];
  const chain = { sort() { return chain; }, limit() { return chain; }, lean() { return Promise.resolve(rows); } };
  Product.find = () => chain;
  const Settings = require(path.join(ROOT, 'models/ShopSettings'));
  Settings.findOne = () => ({ lean: () => Promise.resolve({ checkoutOpen: true }) });
  if (typeof Settings.getSingleton === 'function') Settings.getSingleton = async () => ({ checkoutOpen: true });
  let body = null;
  await shop.promo({ protocol: 'https', get: () => 'x' }, { json: (b) => { body = b; return this; } }, (e) => bad(`next(${e && e.message})`));
  const slugs = body ? body.data.map((p) => p.slug) : [];
  check(body && slugs.join(',') === 'ready', 'only the complete product is offered', `offered: ${slugs.join(',') || 'nothing'}`);

  console.log('\n4. The web account reads the same rule');
  const web = fs.readFileSync(path.join(ROOT, 'public/account-page.js'), 'utf8');
  const home = web.slice(web.indexOf('function homeShop('), web.indexOf('function homeShop(') + 1500);
  check(/filter\(showcaseReady\)/.test(home), 'Home\'s store row filters with showcaseReady');
  const pick = web.slice(web.indexOf('function pickPromo('), web.indexOf('function pickPromo(') + 600);
  check(/showcaseReady\(p\)/.test(pick), 'the offer picker checks showcaseReady');
  check(!/EBUTECH products<\/span>/.test(web), 'no "EBUTECH products" row on Home');

  console.log(problems ? `\n${problems} problem(s).` : '\nAll good.');
  process.exit(problems ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
