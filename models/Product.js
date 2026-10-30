// models/Product.js
// SOMETHING EBUTECH MAKES AND SELLS. The first is the solar tank: a portable
// 5-in-1 solar generator. The shop sits beside the services marketplace and
// shares its money rule (everything is paid to EBUTECH) and its design, but
// not its lifecycle: a product is bought, paid for, packed and delivered, and
// nobody is assigned to it.
//
// PRICES ARE WHOLE NAIRA, and they live here and only here. A basket that
// reaches the server carries product ids and quantities, never a price; the
// price is read from this row at the moment the order is made and copied onto
// the order, so a later price change never rewrites what somebody paid.
//
// STOCK IS UNITS ON THE SHELF, NET OF UNPAID ORDERS. An order reserves its
// units when it is placed (one atomic decrement that refuses to go below zero)
// and gives them back if it is cancelled or never paid. `null` means EBUTECH
// does not count this product, which is how something made to order is sold.

'use strict';

const mongoose = require('mongoose');

const productSchema = new mongoose.Schema(
  {
    /* The address of the product page. Lower case, words joined by hyphens,
       and unique, because the app and the website both route on it. */
    slug: {
      type: String, required: true, unique: true, trim: true, lowercase: true,
      maxlength: 80, match: [/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lower-case words joined by hyphens'],
    },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    /** One line under the name: what it is, in the words a buyer uses. */
    tagline: { type: String, trim: true, maxlength: 160, default: '' },
    description: { type: String, trim: true, maxlength: 4000, default: '' },
    /** Up to eight short points, shown as a list ("Runs a fridge overnight"). */
    highlights: {
      type: [{ type: String, trim: true, maxlength: 120 }],
      default: [],
      validate: [(v) => v.length <= 8, 'At most eight highlights'],
    },
    /** The specification table: label and value, in the order the admin set. */
    specs: {
      type: [{ label: { type: String, trim: true, maxlength: 60 }, value: { type: String, trim: true, maxlength: 160 } }],
      default: [],
      validate: [(v) => v.length <= 24, 'At most 24 specification rows'],
    },
    /** Photographs, first is the cover. Hosted on Cloudinary (utils/cloudinary). */
    images: {
      type: [{ url: { type: String, trim: true, maxlength: 600 }, publicId: { type: String, trim: true, maxlength: 300 } }],
      default: [],
      validate: [(v) => v.length <= 8, 'At most eight photographs'],
    },

    priceNaira: {
      type: Number, required: true, min: 0, max: 100000000,
      validate: [Number.isInteger, 'A price is a whole number of naira'],
    },
    /** A previous price, shown struck through. Optional; never charged. */
    compareAtNaira: {
      type: Number, default: null, min: 0, max: 100000000,
      validate: [(v) => v === null || Number.isInteger(v), 'A price is a whole number of naira'],
    },
    /** Delivery for an order containing this product. One delivery per order,
        at the highest fee among its products (utils/shopPricing). 0 is free. */
    deliveryFeeNaira: {
      type: Number, default: 0, min: 0, max: 10000000,
      validate: [Number.isInteger, 'A fee is a whole number of naira'],
    },
    /** What the delivery promise is, in a sentence ("Delivered in 3 to 5 days"). */
    deliveryNote: { type: String, trim: true, maxlength: 160, default: '' },
    warranty: { type: String, trim: true, maxlength: 120, default: '' },

    stock: { type: Number, default: null, min: 0 },
    maxPerOrder: { type: Number, default: 5, min: 1, max: 20 },

    /** Off until the admin has set a price and switched it on; the dashboard
        will not switch on a product with no price (shopController). */
    active: { type: Boolean, default: false, index: true },
    sortOrder: { type: Number, default: 0 },

    /* AN OFFER ON HOME. Switched on by the admin for a product worth putting
       in front of people ("Hot", "Trending", "New"), with one line of their
       own words. The app and the website show it now and then as a card the
       client can close, put off, or hide for a week; how often is decided on
       the device (src/promo.ts, account-page.js), never pushed. Only an
       active product, while the shop is taking orders and it is not sold
       out, is ever offered: an ad for something nobody can buy is a dead
       end (GET /api/shop/promo). */
    promo: {
      on: { type: Boolean, default: false },
      label: { type: String, enum: ['hot', 'trending', 'new'], default: 'hot' },
      headline: { type: String, trim: true, maxlength: 90, default: '' },
    },
  },
  { timestamps: true },
);

productSchema.index({ active: 1, sortOrder: 1, createdAt: -1 });

module.exports = mongoose.models.Product || mongoose.model('Product', productSchema);
