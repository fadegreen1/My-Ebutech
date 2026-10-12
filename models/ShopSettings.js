// models/ShopSettings.js
// ONE SWITCH: is the shop taking orders.
//
// The catalogue can be live while ordering is off. That is the order things
// should happen in: put the solar tank on the page, make one real payment in
// Paystack's test mode end to end (paid, one order, stock held once, the
// receipt arrived), and only then let the public place orders. Off by
// default, so a fresh deploy never takes money before that test.
//
// A single document (`_id: 'shop'`), changed only by the main admin from the
// dashboard, with who and when recorded beside it.

'use strict';

const mongoose = require('mongoose');

const shopSettingsSchema = new mongoose.Schema(
  {
    _id: { type: String, default: 'shop' },
    checkoutOpen: { type: Boolean, default: false },
    changedBy: { type: String, trim: true, default: null },
    changedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

module.exports = mongoose.models.ShopSettings || mongoose.model('ShopSettings', shopSettingsSchema);
