// utils/supportContext.js
// What EBUTECH Support may know about the person it is talking to: their own
// bookings and shop orders, as short READ-ONLY summaries.
//
// THE SOURCE OF TRUTH IS THE RECORD, NEVER THE CHAT. Every status here is
// read from the booking, the order or the payment record at the moment it is
// asked for. A customer saying "I paid" or an assistant reply saying it does
// not change a single field anywhere; nothing in this file writes.
//
// OWNERSHIP is decided by the same rules the rest of the product uses:
// a client's bookings by clientController.bookingQuery (the rule their own
// history uses), their orders by `client`, a worker's jobs by
// `assignedWorker.id`. A code that is not theirs resolves to null, exactly as
// a code that does not exist (CLAUDE.md rule 7).
//
// The admin view (`adminContext`) adds contact details and payments, with
// payment references masked for everyone but the main admin.

'use strict';

const ContactInquiry = require('../models/ContactInquiry');
const ShopOrder = require('../models/ShopOrder');

const STAGE_WORDS = {
  requested: 'Booking received',
  assigned: 'Professional assigned',
  en_route: 'On the way',
  arrived: 'At the door',
  in_progress: 'Work in progress',
  completed: 'Work completed',
  awaiting_payment: 'Payment due',
  paid: 'Paid',
  closed: 'Closed',
  cancelled: 'Cancelled',
};
const ORDER_WORDS = {
  pending_payment: 'Waiting for payment',
  paid: 'Paid',
  processing: 'Being packed',
  shipped: 'On its way',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || null;
const naira = (n) => (typeof n === 'number' && Number.isFinite(n) ? `₦${Math.round(n).toLocaleString('en-NG')}` : null);

/** "••••4821": enough to match it on a call, not enough to use it. */
function mask(ref) {
  const s = String(ref || '');
  return s ? `••••${s.slice(-4)}` : null;
}

function bookingPayWords(p) {
  const st = p && p.status;
  if (st === 'paid') return 'Paid';
  if (st === 'pending') return 'Waiting for payment';
  if (st === 'failed') return 'Last payment attempt failed';
  return 'Not billed yet';
}

/** A booking as the customer (and the assistant) may see it. */
function bookingSummary(b) {
  if (!b) return null;
  return {
    kind: 'booking',
    ref: b.trackingCode,
    title: (b.specificService && b.specificService.name) || 'Booking',
    stage: b.stage || 'requested',
    status: STAGE_WORDS[b.stage] || 'Booking received',
    payment: bookingPayWords(b.payment),
    amount: b.payment && b.payment.status === 'paid' ? naira(b.payment.amount) : null,
    professional: firstName(b.assignedWorker && b.assignedWorker.name),
    date: b.preferredDate || null,
    updatedAt: b.updatedAt,
  };
}

/** A shop order as the customer (and the assistant) may see it. */
function orderSummary(o) {
  if (!o) return null;
  return {
    kind: 'order',
    ref: o.number,
    title: (o.items || []).map((l) => l.name).join(', ') || 'Order',
    stage: o.status,
    status: ORDER_WORDS[o.status] || o.status,
    payment: o.payment && o.payment.status === 'paid' ? 'Paid' : 'Not paid yet',
    amount: naira(o.totalNaira),
    tracking: o.trackingNote || null,
    updatedAt: o.updatedAt,
  };
}

function bookingOwnerQuery(customer) {
  if (customer.kind === 'worker') return { 'assignedWorker.id': customer.worker._id };
  // Required lazily: clientController pulls in a lot, and this file is also
  // loaded by the assistant.
  const { bookingQuery } = require('../controllers/clientController');
  return bookingQuery(customer.client);
}

/** The customer's five most recent bookings (or jobs) and orders. */
async function recentFor(customer, limit = 5) {
  const bookings = await ContactInquiry.find(bookingOwnerQuery(customer))
    .sort({ updatedAt: -1 }).limit(limit)
    .select('trackingCode specificService stage payment.status payment.amount assignedWorker.name preferredDate updatedAt')
    .lean();
  const orders = customer.kind === 'client'
    ? await ShopOrder.find({ client: customer.client._id }).sort({ updatedAt: -1 }).limit(limit)
      .select('number items.name status payment.status totalNaira trackingNote updatedAt').lean()
    : [];
  return { bookings: bookings.map(bookingSummary), orders: orders.map(orderSummary) };
}

/**
 * One booking or order, only if it is this customer's. null otherwise, and
 * the caller answers the same either way.
 */
async function resolveContext(customer, kind, ref) {
  const code = String(ref || '').trim().toUpperCase().slice(0, 40);
  if (!code) return null;
  if (kind === 'booking') {
    const b = await ContactInquiry.findOne({ $and: [{ trackingCode: code }, bookingOwnerQuery(customer)] }).lean();
    return bookingSummary(b);
  }
  if (kind === 'order' && customer.kind === 'client') {
    const o = await ShopOrder.findOne({ number: code, client: customer.client._id }).lean();
    return orderSummary(o);
  }
  return null;
}

/**
 * Everything the inbox's side panel shows. `role` decides how much of the
 * money it shows: the main admin sees payment references and the EBUPAY
 * balance; sub-admins and support staff see statuses and amounts only.
 */
async function adminContext(conversation, role) {
  const Client = require('../models/Client');
  const Worker = require('../models/Worker');
  const full = role === 'admin';
  const c = conversation.customer || {};
  let customer = null;
  let person = null;

  if (c.kind === 'client' && c.client) {
    person = await Client.findById(c.client).select('fullName email phone phoneVerifiedAt emailVerifiedAt createdAt isActive').lean();
    if (person) {
      customer = {
        kind: 'client', name: person.fullName || null, email: person.email || null, phone: person.phone || null,
        emailVerified: !!person.emailVerifiedAt, memberSince: person.createdAt, active: person.isActive !== false,
      };
    }
  } else if (c.kind === 'worker' && c.worker) {
    person = await Worker.findById(c.worker).select('fullName workerNumber phone email createdAt').lean();
    if (person) {
      customer = {
        kind: 'worker', name: person.fullName || null, workerNumber: person.workerNumber || null,
        email: person.email || null, phone: person.phone || null, memberSince: person.createdAt,
      };
    }
  }
  if (!customer) return { customer: null, recent: { bookings: [], orders: [] }, linked: null, payments: null };

  const who = c.kind === 'client' ? { kind: 'client', client: person } : { kind: 'worker', worker: person };
  const recent = await recentFor(who, 5);
  let linked = null;
  let payments = null;

  const ctx = conversation.context || {};
  if (ctx.kind === 'booking' && ctx.ref) {
    const b = await ContactInquiry.findOne({ $and: [{ trackingCode: ctx.ref }, bookingOwnerQuery(who)] }).lean();
    linked = bookingSummary(b);
    if (b) {
      const p = b.payment || {};
      payments = {
        status: p.status || 'none', amount: naira(p.amount), channel: p.channel || null, paidAt: p.paidAt || null,
        receipt: p.receiptNumber || null,
        reference: full ? (p.reference || null) : mask(p.reference),
      };
    }
  } else if (ctx.kind === 'order' && ctx.ref && c.kind === 'client') {
    const o = await ShopOrder.findOne({ number: ctx.ref, client: person._id }).lean();
    linked = orderSummary(o);
    if (o) {
      const p = o.payment || {};
      payments = {
        status: p.status || 'unpaid', amount: naira(o.totalNaira), channel: p.channel || null, paidAt: p.paidAt || null,
        reference: full ? (p.reference || null) : mask(p.reference),
      };
    }
  }

  if (full && c.kind === 'client') {
    const Wallet = require('../models/Wallet');
    const w = await Wallet.findOne({ client: person._id }).select('balanceKobo').lean().catch(() => null);
    if (w) customer.ebupay = naira(Math.floor((w.balanceKobo || 0) / 100));
  }
  return { customer, recent, linked, payments };
}

module.exports = {
  STAGE_WORDS, ORDER_WORDS, bookingSummary, orderSummary, recentFor, resolveContext, adminContext, mask,
};
