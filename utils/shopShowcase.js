// utils/shopShowcase.js
// IS A PRODUCT READY TO BE SHOWN OFF?
//
// The owner's rule: Home and the offer popup only show a product that is at
// least 70% complete, and complete means it has a photo, a name, a price and
// stock. Those four ARE the 70%: each one alone is a reason not to put the
// product in front of somebody (a grey box, a nameless tile, a price of ₦0,
// an offer nobody can buy). The other 30% is what makes a good listing
// better and is reported, not required.
//
//   photo        30   at least one photograph
//   name         15   a name of two characters or more
//   price        15   a price above zero
//   in stock     10   not sold out
//   ── 70: the four that decide `ready`
//   description  15   a tagline or a description
//   more         15   a second photo, highlights or specs
//
// PURE: it takes the public product view (controllers/shopController.js
// productView), so the admin list, the catalogue and the promo endpoint all
// judge the same thing. The store itself still lists every active product,
// sold out included; this decides only what is SHOWCASED.

'use strict';

const READY_SCORE = 70;

function showcaseOf(v) {
  const has = {
    photo: Array.isArray(v.images) && v.images.length > 0 && !!(v.images[0] && v.images[0].url),
    name: String(v.name || '').trim().length >= 2,
    price: Number(v.priceNaira) > 0,
    stock: !!(v.availability && v.availability.state !== 'out_of_stock'),
    description: String(v.tagline || v.description || '').trim().length > 0,
    more: (Array.isArray(v.images) && v.images.length > 1)
      || (Array.isArray(v.highlights) && v.highlights.length > 0)
      || (Array.isArray(v.specs) && v.specs.length > 0),
  };
  const score = (has.photo ? 30 : 0) + (has.name ? 15 : 0) + (has.price ? 15 : 0)
    + (has.stock ? 10 : 0) + (has.description ? 15 : 0) + (has.more ? 15 : 0);
  const missing = [];
  if (!has.photo) missing.push('a photo');
  if (!has.name) missing.push('a name');
  if (!has.price) missing.push('a price');
  if (!has.stock) missing.push('stock');
  return { score, ready: has.photo && has.name && has.price && has.stock, missing };
}

/** The same judgement on a stored product (the model), for the views that
    are built from one: stock is a count there, and null means not tracked. */
function showcaseOfDoc(p) {
  const stock = p.stock;
  return showcaseOf({
    images: p.images, name: p.name, priceNaira: p.priceNaira,
    tagline: p.tagline, description: p.description, highlights: p.highlights, specs: p.specs,
    availability: { state: stock === null || stock === undefined || stock > 0 ? 'in_stock' : 'out_of_stock' },
  });
}

module.exports = { showcaseOf, showcaseOfDoc, READY_SCORE };
