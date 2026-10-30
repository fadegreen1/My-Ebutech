/**
 * utils/storeSeo.js — the EBUTECH STORE as search engines read it.
 *
 * The store is drawn by account-page.js in the browser, at /store with the
 * product in the hash (#/product/<slug>). A search engine ignores everything
 * after #, so a product had no address of its own to index, and the store's
 * shared head said `noindex` besides (it is the account shell). So EBUTECH
 * sold solar tanks and Google had never been told.
 *
 * This module gives each listed product a real address, /store/<slug>, and
 * everything a crawler reads off it without running the store: a title and
 * description, a canonical URL, schema.org Product data (name, photos, price
 * in naira, stock, delivery, brand and maker) so Google can show the price
 * and stock under the result, and a plain-HTML copy of the product inside
 * the page that the store's own drawing replaces for a person.
 *
 * Only what the admin has really published goes out: an active product with
 * a name and a price. Nothing here is invented. There is no rating markup
 * (EBUTECH collects none for products) and no return policy beyond the
 * public refund policy page; making either up would be the kind of claim
 * Google penalises and a customer could hold us to.
 */
const siteConfig = require('./siteConfig');

const LIST_TTL_MS = 5 * 60 * 1000;
let cache = { at: 0, rows: null };

/** Active, named, priced products, newest arrangement first. Cached briefly. */
let source = null;
async function listedProducts() {
  if (cache.rows && Date.now() - cache.at < LIST_TTL_MS) return cache.rows;
  if (source) { cache = { at: Date.now(), rows: (await source()).filter((p) => p.active !== false && p.priceNaira > 0 && p.slug && p.name) }; return cache.rows; }
  try {
    const Product = require('../models/Product');
    const rows = await Product.find({ active: true, priceNaira: { $gt: 0 } })
      .sort({ sortOrder: 1, createdAt: -1 })
      .select('slug name tagline description highlights specs images priceNaira compareAtNaira deliveryFeeNaira deliveryNote warranty stock updatedAt')
      .lean();
    cache = { at: Date.now(), rows: rows.filter((p) => p.slug && p.name) };
  } catch (e) {
    // No database (a check, a cold start): the store is simply not listed.
    cache = { at: Date.now(), rows: cache.rows || [] };
  }
  return cache.rows;
}
function _resetCache() { cache = { at: 0, rows: null }; }
/** For the stubs and checks: products from somewhere other than the database. */
function _setSource(fn) { source = fn; _resetCache(); }

const productPath = (slug) => siteConfig.LINKS.shop + '/' + encodeURIComponent(slug);
const plain = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n || 4000);
const inStock = (p) => p.stock === null || p.stock === undefined || Number(p.stock) > 0;

/** The search snippet: what it is, the price, and that EBUTECH makes it. */
function productDesc(p) {
  let lead = plain(p.tagline || p.description, 110);
  if (lead && !/[.!?]$/.test(lead)) lead += '.';
  const price = '₦' + Number(p.priceNaira).toLocaleString('en-NG');
  return plain(`${lead ? lead + ' ' : ''}${price}. Made by EBUTECH in Nigeria and delivered to your door.`, 160);
}

/** schema.org Product for one product, tied to the EBUTECH organisation. */
function productLd(p, origin) {
  const url = origin + productPath(p.slug);
  const orgId = origin + '/#organization';
  const images = (p.images || []).map((i) => i && i.url).filter((u) => /^https:\/\//.test(String(u || '')));
  const ld = {
    '@type': 'Product',
    '@id': url + '#product',
    name: plain(p.name, 120),
    url,
    sku: p.slug,
    description: plain(p.description || p.tagline, 4000) || productDesc(p),
    brand: { '@type': 'Brand', name: 'EBUTECH' },
    manufacturer: { '@id': orgId },
    offers: {
      '@type': 'Offer',
      url,
      priceCurrency: 'NGN',
      price: String(p.priceNaira),
      availability: inStock(p) ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      itemCondition: 'https://schema.org/NewCondition',
      seller: { '@id': orgId },
      shippingDetails: {
        '@type': 'OfferShippingDetails',
        shippingRate: { '@type': 'MonetaryAmount', value: String(p.deliveryFeeNaira || 0), currency: 'NGN' },
        shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'NG' },
      },
    },
  };
  if (images.length) ld.image = images;
  const props = (p.specs || []).filter((s) => s && s.label && s.value).slice(0, 12)
    .map((s) => ({ '@type': 'PropertyValue', name: plain(s.label, 60), value: plain(s.value, 160) }));
  if (props.length) ld.additionalProperty = props;
  return ld;
}

const crumbs = (origin, items) => ({
  '@type': 'BreadcrumbList',
  itemListElement: items.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: origin + c.path })),
});

/** The store page: a collection of the products, each with its own address. */
function storeLd(products, origin) {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        '@id': origin + siteConfig.LINKS.shop + '#store',
        url: origin + siteConfig.LINKS.shop,
        name: 'EBUTECH STORE',
        description: storeDesc(products),
        isPartOf: { '@id': origin + '/#website' },
        publisher: { '@id': origin + '/#organization' },
        mainEntity: {
          '@type': 'ItemList',
          itemListElement: products.map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: origin + productPath(p.slug), name: plain(p.name, 120) })),
        },
      },
      crumbs(origin, [{ name: 'Home', path: '/' }, { name: 'EBUTECH STORE', path: siteConfig.LINKS.shop }]),
    ],
  };
}

function productPageLd(p, origin) {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      productLd(p, origin),
      crumbs(origin, [{ name: 'Home', path: '/' }, { name: 'EBUTECH STORE', path: siteConfig.LINKS.shop }, { name: plain(p.name, 120), path: productPath(p.slug) }]),
    ],
  };
}

function storeDesc(products) {
  const names = products.slice(0, 3).map((p) => plain(p.name, 40)).join(', ');
  return plain(`Order solar tanks, solar panels and more from the EBUTECH STORE${names ? ': ' + names : ''}. Made by EBUTECH in Nigeria and delivered to your door.`, 160);
}

const escHtml = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nairaText = (n) => '₦' + Number(n || 0).toLocaleString('en-NG');

/**
 * What a route hands the page: the title, the description, and `seo` (the
 * canonical, the schema.org script, and a plain-HTML copy for <noscript>,
 * every value escaped here). One builder, so app.js and the stub render the
 * same page.
 */
function storeLocals(products, origin) {
  const desc = storeDesc(products);
  return {
    title: 'EBUTECH STORE | Solar Tanks and Solar Panels, Made in Nigeria',
    desc,
    seo: {
      canonical: origin + siteConfig.LINKS.shop,
      ld: ldScript(storeLd(products, origin)),
      html: '<h1>EBUTECH STORE</h1><p>' + escHtml(desc) + '</p><ul>' + products.map((p) =>
        '<li><a href="' + escHtml(productPath(p.slug)) + '">' + escHtml(p.name) + '</a> ' + escHtml(nairaText(p.priceNaira)) + '</li>').join('') +
        '</ul><p><a href="' + escHtml(siteConfig.LINKS.home) + '">Hire a verified professional with EBUTECH</a></p>',
    },
  };
}
function productLocals(p, origin) {
  const desc = productDesc(p);
  const photo = (p.images || [])[0];
  return {
    title: `${plain(p.name, 80)} | EBUTECH STORE`,
    desc,
    seo: {
      canonical: origin + productPath(p.slug),
      ld: ldScript(productPageLd(p, origin)),
      html: '<h1>' + escHtml(p.name) + '</h1>' +
        (photo && /^https:\/\//.test(photo.url || '') ? '<img src="' + escHtml(photo.url) + '" alt="' + escHtml(p.name) + '" width="600" />' : '') +
        '<p>' + escHtml(nairaText(p.priceNaira)) + (inStock(p) ? ', in stock' : ', out of stock') + '</p>' +
        '<p>' + escHtml(p.description || p.tagline || desc) + '</p>' +
        ((p.specs || []).length ? '<ul>' + p.specs.map((x) => '<li>' + escHtml(x.label) + ': ' + escHtml(x.value) + '</li>').join('') + '</ul>' : '') +
        '<p><a href="' + escHtml(siteConfig.LINKS.shop) + '">More from the EBUTECH STORE</a></p>',
    },
  };
}

/** Safe for a <script type="application/ld+json"> body. */
const ldScript = (obj) => JSON.stringify(obj).replace(/</g, '\\u003c');

module.exports = {
  listedProducts, productPath, productDesc, productLd, storeLd, productPageLd, storeDesc, ldScript, inStock, storeLocals, productLocals, _resetCache, _setSource,
};
