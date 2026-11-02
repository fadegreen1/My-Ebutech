// utils/supportArticlesSeed.js
// The first set of EBUTECH Support answers, written short on purpose: a
// question somebody would really type and two or three plain sentences.
//
// Seeded once by utils/ensureSupport.js, INSERT-IF-MISSING by slug, so an
// answer the team has edited in the dashboard is never overwritten by a
// deploy. To change an answer, edit it in the admin's Support tab.
//
// No em dashes: these are shown on screen (CLAUDE.md, check-copy).

'use strict';

const C = ['client', 'public'];
const W = ['worker'];
const ALL = ['client', 'worker', 'public'];

module.exports = [
  /* ── Orders and delivery (shop) ─────────────────────────────────────── */
  { slug: 'shop-how-to-order', category: 'orders', audience: C, order: 1,
    question: 'How do I order from the EBUTECH STORE?',
    answer: 'Open Store, pick a product and tap Add to basket. Then Check out, add where it goes, and pay. Your order appears in My orders straight away.',
    keywords: ['buy', 'purchase', 'basket', 'cart', 'checkout', 'solar', 'tank', 'x1'] },
  { slug: 'shop-delivery-time', category: 'orders', audience: C, order: 2,
    question: 'How long does delivery take?',
    answer: 'Each product page shows its delivery time and fee before you pay. Once your order ships, its page shows who is delivering it and a tracking number.',
    keywords: ['arrive', 'when', 'shipping', 'deliver', 'days', 'fee'] },
  { slug: 'shop-track-order', category: 'orders', audience: C, order: 3,
    question: 'Where is my order?',
    answer: 'Open Account, then My orders, then the order. Progress shows every step: placed, paid, being packed, on its way and delivered, with the time of each.',
    keywords: ['track', 'status', 'progress', 'shipped', 'tracking'] },
  { slug: 'shop-cancel-order', category: 'orders', audience: C, order: 4,
    question: 'Can I cancel an order?',
    answer: 'An unpaid order can be cancelled from its page. Once it is paid, message us here and a team member will help.',
    keywords: ['cancel', 'stop', 'change mind'] },
  { slug: 'shop-warranty', category: 'orders', audience: C, order: 5,
    question: 'Is there a warranty?',
    answer: 'Yes. The warranty for each product is on its page, and it is repaired by EBUTECH. If something is wrong with yours, message us here with your order number.',
    keywords: ['guarantee', 'faulty', 'broken', 'repair', 'not working'] },

  /* ── Payments and EBUPAY ────────────────────────────────────────────── */
  { slug: 'pay-how', category: 'payments', audience: C, order: 1,
    question: 'How do I pay?',
    answer: 'Every payment goes to EBUTECH, never to a person. Pay on the booking or the order page by card, by bank transfer to the EBUTECH account shown there, or from your EBUPAY balance.',
    keywords: ['card', 'transfer', 'method', 'paystack', 'ussd'] },
  { slug: 'pay-direct', category: 'payments', audience: ALL, order: 2,
    question: 'Can I pay the professional directly?',
    answer: 'No, and nobody should ask you to. EBUTECH collects every payment and pays the professional afterwards. If anyone asks you to pay them personally, tell us here.',
    keywords: ['cash', 'personal account', 'worker account', 'directly'] },
  { slug: 'pay-cost', category: 'payments', audience: C, order: 3,
    question: 'How much will a job cost?',
    answer: 'You pay when the work is done. You see the service fee, any materials or equipment, the EBUTECH platform fee (1% of the bill, never more than ₦1,000) and the total on your booking before you pay anything.',
    keywords: ['price', 'charge', 'fee', 'estimate', 'quote', 'platform fee'] },
  { slug: 'pay-receipt', category: 'payments', audience: C, order: 4,
    question: 'Where is my receipt?',
    answer: 'On the booking, once the payment is confirmed. It has a receipt number that never changes.',
    keywords: ['invoice', 'proof'] },
  { slug: 'ebupay-what', category: 'payments', audience: C, order: 5,
    question: 'What is EBUPAY?',
    answer: 'Your EBUTECH balance. Add money once, then pay for jobs and store orders in a tap with your 4-digit payment PIN.',
    keywords: ['wallet', 'balance', 'ebupay', 'top up'] },
  { slug: 'ebupay-add', category: 'payments', audience: C, order: 6,
    question: 'How do I add money to EBUPAY?',
    answer: 'Open EBUPAY and tap Add money. Choose an amount and pay by card or transfer. The balance updates once the payment is confirmed.',
    keywords: ['fund', 'top up', 'deposit', 'add money', 'load'] },
  { slug: 'ebupay-pin', category: 'payments', audience: C, order: 7,
    question: 'I forgot my payment PIN',
    answer: 'Settings, then Payment settings, then Forgot your PIN. We email you a code to set a new one. Never share your PIN with anyone, including someone who says they are from EBUTECH.',
    keywords: ['reset', 'forgot', 'change pin', 'pin'] },

  /* ── Bookings and services ──────────────────────────────────────────── */
  { slug: 'book-how', category: 'bookings', audience: C, order: 1,
    question: 'How do I book a professional?',
    answer: 'Tap Book a service on Home, choose what you need, say where and when, and send it. EBUTECH assigns a verified professional who is available, close by and rated for that work.',
    keywords: ['book', 'request', 'hire', 'service', 'electrician', 'plumber', 'cleaner'] },
  { slug: 'book-assigned', category: 'bookings', audience: C, order: 2,
    question: 'How long before someone is assigned?',
    answer: 'Usually within a few hours in working hours. You get a notification, and their name, photo and rating appear on your booking.',
    keywords: ['waiting', 'assign', 'nobody', 'when'] },
  { slug: 'book-cancel', category: 'bookings', audience: C, order: 3,
    question: 'Can I cancel a booking?',
    answer: 'Yes, from the booking, until the professional starts work.',
    keywords: ['cancel', 'stop'] },
  { slug: 'book-same-pro', category: 'bookings', audience: C, order: 4,
    question: 'Can I book the same professional again?',
    answer: 'Yes. On a finished booking, tap Book them again. If they are busy that day, we tell you before sending someone else.',
    keywords: ['again', 'same', 'rebook', 'favourite'] },
  { slug: 'book-arrival-code', category: 'bookings', audience: C, order: 5,
    question: 'What is the arrival code?',
    answer: 'A 6-digit code we give you, not the professional. Work starts officially when you give it to the person at your door, so nobody can claim a job they did not do.',
    keywords: ['code', 'arrival', 'six digit', 'start'] },
  { slug: 'book-messages-closed', category: 'bookings', audience: C, order: 6,
    question: 'Why can I no longer message my professional?',
    answer: 'A job chat closes four hours after the work is completed. It stays readable in EBUCHAT. For anything after that, message us here.',
    keywords: ['ebuchat', 'chat closed', 'message', 'contact professional'] },
  { slug: 'book-rating', category: 'bookings', audience: C, order: 7,
    question: 'Does my rating do anything?',
    answer: 'Yes. It decides who we send next time, for you and for everyone else. Flags for asking for direct payment or rudeness are checked by a person.',
    keywords: ['rate', 'review', 'stars'] },

  /* ── Account and security ───────────────────────────────────────────── */
  { slug: 'acct-password', category: 'account', audience: C, order: 1,
    question: 'Can I sign in with email and a password?',
    answer: 'Yes, once you set one in Settings, then Set a password. Accounts made with Google have no password until you set one.',
    keywords: ['sign in', 'login', 'log in', 'google', 'password'] },
  { slug: 'acct-details', category: 'account', audience: C, order: 2,
    question: 'How do I change my name, email or phone?',
    answer: 'Account, then Personal details. Use your real name, as your bank shows it, so payments and refunds match.',
    keywords: ['edit', 'update', 'name', 'email', 'phone', 'profile'] },
  { slug: 'acct-notifications', category: 'account', audience: C, order: 3,
    question: 'How do I get fewer notifications?',
    answer: 'Settings, then Notification settings. You can switch off offers and keep the ones about your own jobs and orders.',
    keywords: ['notifications', 'alerts', 'push', 'stop'] },
  { slug: 'acct-delete', category: 'account', audience: C, order: 4,
    question: 'How do I delete my account?',
    answer: 'At the bottom of the Account screen. It is permanent and removes your bookings and addresses with it.',
    keywords: ['delete', 'remove', 'close account'] },

  /* ── Safety (everyone) ──────────────────────────────────────────────── */
  { slug: 'safety-id', category: 'safety', audience: C, order: 1,
    question: 'How do I know the person at my door is from EBUTECH?',
    answer: 'Every professional has an EBUTECH ID, shown on your booking while they travel and at your door. Ask to see theirs. If it does not match, do not let them in, and tell us here.',
    keywords: ['verify', 'id', 'real', 'stranger', 'identity'] },
  { slug: 'safety-scam', category: 'safety', audience: ALL, order: 2,
    question: 'Someone asked me to pay outside EBUTECH',
    answer: 'Do not pay. EBUTECH never asks for payment by text, call or a personal account, and never asks for your password or PIN. Tell us here and we will deal with it.',
    keywords: ['scam', 'fraud', 'fake', 'link', 'outside'] },

  /* ── Workers: jobs ──────────────────────────────────────────────────── */
  { slug: 'w-get-jobs', category: 'jobs', audience: W, order: 1,
    question: 'How do I get jobs?',
    answer: 'Keep Available for work switched on at Home. EBUTECH assigns jobs that match your profession and area, and you accept or decline each one.',
    keywords: ['work', 'assign', 'available', 'online', 'offline', 'no jobs'] },
  { slug: 'w-arrival', category: 'jobs', audience: W, order: 2,
    question: 'How do I start a job at the client\'s door?',
    answer: 'Tap I\'ve arrived at the location, then ask the client for their 6-digit arrival code and enter it. Work starts officially once the code is accepted.',
    keywords: ['arrival code', 'arrived', 'start', 'code'] },
  { slug: 'w-finish', category: 'jobs', audience: W, order: 3,
    question: 'What do I do when the work is done?',
    answer: 'Tap Job done and add your service fee and the cost of any materials. The client sees the bill and pays EBUTECH.',
    keywords: ['complete', 'done', 'bill', 'materials', 'fee'] },

  /* ── Workers: earnings ──────────────────────────────────────────────── */
  { slug: 'w-payout-when', category: 'earnings', audience: W, order: 1,
    question: 'When do I get paid?',
    answer: 'Once the client has paid EBUTECH, the job joins your next payout. Payouts reach your account within two business days. Earnings show in US dollars.',
    keywords: ['payout', 'paid', 'money', 'earnings', 'salary'] },
  { slug: 'w-payout-account', category: 'earnings', audience: W, order: 2,
    question: 'How do I change my payout account?',
    answer: 'Settings, then Payout account. For your safety we email you when it changes.',
    keywords: ['bank', 'account', 'payout account', 'change'] },
  { slug: 'w-login', category: 'account', audience: W, order: 10,
    question: 'I cannot sign in to the worker app',
    answer: 'Sign in with your Worker Number and PIN. If you forgot your PIN, contact EBUTECH on WhatsApp and we will reset it.',
    keywords: ['worker number', 'pin', 'login', 'sign in'] },
];
