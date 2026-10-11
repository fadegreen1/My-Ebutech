// utils/ensureShopSeed.js
// Put the first EBUTECH product in the catalogue as a DRAFT, so the admin has
// something to open and finish rather than a blank form.
//
// THE DRAFT IS OFF AND HAS NO PRICE. Nothing here invents a figure, a
// capacity or a specification EBUTECH has not published: the price, the
// photographs, the five functions and the delivery terms are the admin's to
// enter, and the product cannot be switched on until it has a price
// (shopController.adminUpdateProduct refuses). So a fresh deploy shows an
// empty shop to clients, never a made-up one.
//
// Only writes when there are no products at all, so it seeds once and never
// overrules an admin afterwards. Never fatal: without it the shop is simply
// empty until a product is added from the dashboard.

'use strict';

const Product = require('../models/Product');
const logger = require('./logger');

const DRAFT = {
  slug: 'ebutech-solar-tank',
  name: 'EBUTECH Solar Tank',
  tagline: 'Portable 5-in-1 solar generator',
  description: '',
  highlights: [],
  specs: [],
  images: [],
  priceNaira: 0,
  deliveryFeeNaira: 0,
  stock: null,
  maxPerOrder: 5,
  active: false,
  sortOrder: 0,
};

module.exports = async function ensureShopSeed() {
  try {
    const any = await Product.estimatedDocumentCount();
    if (any > 0) return;
    await Product.create(DRAFT);
    logger.info('Shop: added the EBUTECH Solar Tank as a draft. Set its price and photographs in the admin dashboard, then switch it on.');
  } catch (e) {
    logger.warn(`Shop seed skipped: ${e.message}`);
  }
};

module.exports.DRAFT = DRAFT;
