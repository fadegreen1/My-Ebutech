// models/ShopOrder.js
// AN ORDER FROM THE EBUTECH SHOP. Separate from a booking (ContactInquiry) on
// purpose: nobody is assigned, there is no arrival code and no journey, and a
// shop order's states (paid, processing, shipped, delivered) mean nothing on
// a job. What the two share is the money rule: everything is collected by
// EBUTECH, by Paystack or from the client's EBUPAY balance.
//
// EVERYTHING ON IT IS A COPY. Product names, photographs and unit prices are
// copied from the Product rows when the order is made, so the order says what
// was bought and for how much even after the catalogue changes.

'use strict';

const mongoose = require('mongoose');
const { ORDER_STAGES } = require('../utils/shopPricing');

const lineSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    slug: { type: String, trim: true },
    name: { type: String, trim: true, required: true },
    image: { type: String, trim: true, default: null },
    unitNaira: { type: Number, required: true, min: 0 },
    qty: { type: Number, required: true, min: 1, max: 20 },
    lineNaira: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const shopOrderSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true, index: true },
    client: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', required: true, index: true },

    items: { type: [lineSchema], validate: [(v) => v.length > 0, 'An order has at least one product'] },
    subtotalNaira: { type: Number, required: true, min: 0 },
    deliveryNaira: { type: Number, required: true, min: 0 },
    totalNaira: { type: Number, required: true, min: 1 },

    /* WHERE IT GOES. The client's own words; the phone is who the rider calls. */
    delivery: {
      name: { type: String, trim: true, maxlength: 120, required: true },
      phone: { type: String, trim: true, maxlength: 20, required: true },
      address: { type: String, trim: true, maxlength: 300, required: true },
      state: { type: String, trim: true, maxlength: 60, required: true },
      notes: { type: String, trim: true, maxlength: 300, default: '' },
    },

    status: { type: String, enum: ORDER_STAGES, default: 'pending_payment', index: true },
    history: [{
      status: { type: String, enum: ORDER_STAGES },
      at: { type: Date, default: Date.now },
      note: { type: String, trim: true, maxlength: 300 },
      /** WHO, for every move a person made: the admin's email, or 'client'
          or 'system'. The history is the audit trail of an order. */
      by: { type: String, trim: true, maxlength: 160 },
      _id: false,
    }],

    payment: {
      status: { type: String, enum: ['unpaid', 'paid'], default: 'unpaid' },
      channel: { type: String, trim: true, default: null },          // card, bank_transfer, ussd, ebupay
      /** OUR reference on the Paystack transaction: EBUS-<number>-<random>. */
      reference: { type: String, trim: true, default: null, index: true },
      checkoutUrl: { type: String, trim: true, default: null },
      gatewayReference: { type: String, trim: true, default: null },
      paidAt: { type: Date, default: null },
    },

    /** True while this order holds units out of stock; cleared when they go back. */
    stockHeld: { type: Boolean, default: false },
    /** Unpaid orders give their units back after this. */
    expiresAt: { type: Date, default: null, index: true },
    /** Something a person must look at: money arrived for an order that had
        already lapsed and whose units had been sold. Never a silent failure. */
    needsAttention: { type: String, trim: true, default: null },

    /* The courier's tracking line, when the admin adds one at "shipped". */
    trackingNote: { type: String, trim: true, maxlength: 200, default: '' },
  },
  { timestamps: true },
);

shopOrderSchema.index({ client: 1, createdAt: -1 });

module.exports = mongoose.models.ShopOrder || mongoose.model('ShopOrder', shopOrderSchema);
