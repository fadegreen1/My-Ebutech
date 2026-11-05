#!/usr/bin/env node
/* render-emails.js: every email EBUTECH sends, rendered from the real
 * templates in utils/email.js, in every branch a journey can reach (on site
 * and online, Paystack and bank transfer, one service and several), written
 * to OUT as .html (to look at) and .txt (the words a reader sees).
 *
 * Nothing is sent: the Brevo transport is selected with a placeholder key and
 * fetch is replaced by a recorder, so no request leaves the machine.
 *
 *   OUT=/some/dir node scripts/render-emails.js
 *
 * scripts/check-emails.js runs the same fixtures and holds the words to the
 * rules (no em dash, no doorstep words on an online job, no long rules, ...).
 */
'use strict';
const fs = require('fs');
const path = require('path');

process.env.EMAIL_PROVIDER = 'brevo';
process.env.BREVO_API_KEY = 'render-only-not-a-key';
process.env.EMAIL_FROM = 'EBUTECH <no-reply@ebutechglobal.com>';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL_FIXTURE || 'ops@ebutech.example';
process.env.APP_BASE_URL = 'https://www.ebutechglobal.com';

const SENT = [];
global.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  SENT.push({ to: body.to[0].email, subject: body.subject, html: body.htmlContent, text: body.textContent });
  return { ok: true, json: async () => ({}), text: async () => '' };
};
const logger = require('../utils/logger');
['info', 'warn', 'debug', 'error', 'http'].forEach((k) => { logger[k] = () => {}; });
const email = require('../utils/email');

const T = 'https://www.ebutechglobal.com/track?code=EBU-7KQ2MX';
const worker = { name: 'Chidi Obi', phone: '0803 555 0142', profession: 'Electrician', verificationCode: 'EBW-4471' };
const manual = { bankName: 'Fidelity Bank', accountNumber: '5601768330', accountName: 'EBUTECH GLOBAL HUB INNOVATIONS', narration: 'EBU-7KQ2MX-PMW355N9C', payerName: 'Ada Okafor' };
const items = [{ name: '200Ah battery', qty: 1, amount: 120000 }, { name: 'Mounting rails', qty: 4, amount: 5000 }];
const job = (over) => ({
  clientName: 'Ada Okafor', clientPhone: '0801 234 5678', address: '12 Wetheral Road, Owerri', state: 'Imo',
  propertyType: 'Duplex', serviceCategoryName: 'Electrical Services', specificServiceName: 'Fan repairs',
  serviceNames: ['Fan repairs'], preferredDate: null, message: 'The ceiling fan in the sitting room hums and will not spin.',
  assignedAt: new Date('2026-11-05T09:12:00Z'), ...over,
});

/* [file name, sender, args, journey note] */
const CASES = [
  // ── client: a booking's life ────────────────────────────────────────────
  ['c01-booking-received', 'sendClientAutoReply', { name: 'Ada Okafor', email: 'ada@example.com', serviceCategoryName: 'Electrical Services', specificServiceName: 'Fan repairs', serviceNames: ['Fan repairs'], trackingCode: 'EBU-7KQ2MX', trackUrl: T }],
  ['c02-booking-received-multi', 'sendClientAutoReply', { name: 'Ada Okafor', email: 'ada@example.com', serviceCategoryName: 'Electrical Services', specificServiceName: 'Fan repairs', serviceNames: ['Fan repairs', 'Socket replacement', 'Full wiring / rewiring'], trackingCode: 'EBU-7KQ2MX', trackUrl: T }],
  ['c03-booking-received-remote', 'sendClientAutoReply', { name: 'Ada Okafor', email: 'ada@example.com', serviceCategoryName: 'Web Development', specificServiceName: 'Website build', serviceNames: ['Website build', 'E-commerce store'], trackingCode: 'EBU-7KQ2MX', trackUrl: T, remote: true }],
  ['c04-worker-assigned', 'sendClientAssignmentEmail', { name: 'Ada Okafor', email: 'ada@example.com', worker, trackUrl: T, code: 'EBU-7KQ2MX' }],
  ['c05-worker-assigned-remote', 'sendClientAssignmentEmail', { name: 'Ada Okafor', email: 'ada@example.com', worker: { ...worker, profession: 'Web developer' }, trackUrl: T, remote: true }],
  ['c06-arrival-code', 'sendClientArrivalCodeEmail', { name: 'Ada Okafor', email: 'ada@example.com', code: '482913', qrUrl: 'https://www.ebutechglobal.com/qr/abc.png', worker }],
  ['c07-start-code-remote', 'sendClientArrivalCodeEmail', { name: 'Ada Okafor', email: 'ada@example.com', code: '482913', remote: true, worker: { ...worker, profession: 'Web developer' } }],
  ['c08-bill-paystack', 'sendClientPaymentRequestEmail', { name: 'Ada Okafor', email: 'ada@example.com', amount: 46460, account: { bank: 'Wema Bank', accountNumber: '9912345678', accountName: 'EBUTECH/EBU-7KQ2MX' }, code: 'EBU-7KQ2MX', trackUrl: T }],
  ['c09-bill-manual', 'sendClientPaymentRequestEmail', { name: 'Ada Okafor', email: 'ada@example.com', amount: 46460, account: { bank: 'Fidelity Bank', accountNumber: '5601768330', accountName: 'EBUTECH GLOBAL HUB INNOVATIONS' }, narration: 'EBU-7KQ2MX', payerName: 'Ada Okafor', code: 'EBU-7KQ2MX', trackUrl: T }],
  ['c10-request-paystack', 'sendClientWorkPaymentRequestEmail', { name: 'Ada Okafor', email: 'ada@example.com', code: 'EBU-7KQ2MX', purpose: 'materials', purposeLabel: 'Materials and equipment', purposeHint: 'What the professional needs to buy before the work can be done.', amount: 140000, items, workerName: 'Chidi Obi', blocksWork: true, checkoutUrl: 'https://checkout.paystack.com/x', trackUrl: T }],
  ['c11-request-manual', 'sendClientWorkPaymentRequestEmail', { name: 'Ada Okafor', email: 'ada@example.com', code: 'EBU-7KQ2MX', purpose: 'materials', purposeLabel: 'Materials and equipment', purposeHint: 'What the professional needs to buy before the work can be done.', amount: 140000, items, workerName: 'Chidi Obi', blocksWork: true, manual, trackUrl: T }],
  ['c12-request-remote-milestone', 'sendClientWorkPaymentRequestEmail', { name: 'Ada Okafor', email: 'ada@example.com', code: 'EBU-7KQ2MX', purpose: 'labour', purposeLabel: 'Milestone', purposeHint: 'Payment for a finished stage of your project.', amount: 150000, reason: 'The home page and menu are live for you to review.', items: [], workerName: 'Chidi Obi', blocksWork: false, checkoutUrl: 'https://checkout.paystack.com/x', trackUrl: T }],
  ['c13-price-adjustment', 'sendClientPriceAdjustmentEmail', { name: 'Ada Okafor', email: 'ada@example.com', code: 'EBU-7KQ2MX', amount: 6000, reason: 'The fan needs a new capacitor, not just cleaning.', workerName: 'Chidi Obi', estimateTypical: 25000, cap: 10000, trackUrl: T }],
  ['c13b-price-adjustment-remote', 'sendClientPriceAdjustmentEmail', { name: 'Ada Okafor', email: 'ada@example.com', code: 'EBU-7KQ2MX', amount: 8000, reason: 'A booking page was added to the brief.', workerName: 'Chidi Obi', estimateTypical: 250000, cap: 10000, trackUrl: T, remote: true }],
  ['c14-additional-charge-manual', 'sendClientAdditionalChargeEmail', { name: 'Ada Okafor', email: 'ada@example.com', amount: 12000, serviceName: 'Fan repairs', workerName: 'Chidi Obi', code: 'EBU-7KQ2MX', note: 'A second fan was repaired at your request.', manual, trackUrl: T }],
  ['c14b-additional-charge-paystack', 'sendClientAdditionalChargeEmail', { name: 'Ada Okafor', email: 'ada@example.com', amount: 12000, serviceName: 'Fan repairs', workerName: 'Chidi Obi', code: 'EBU-7KQ2MX', note: 'A second fan was repaired at your request.', checkoutUrl: 'https://checkout.paystack.com/abc123', trackUrl: T }],
  ['c15-receipt', 'sendClientPaymentReceiptEmail', { name: 'Ada Okafor', email: 'ada@example.com', amount: 46460, trackUrl: T, code: 'EBU-7KQ2MX', serviceName: 'Fan repairs', workerName: 'Chidi Obi', paidAt: new Date('2026-11-05T14:02:00Z') }],
  ['c16-refund-refund', 'sendClientRefundDecisionEmail', { name: 'Ada Okafor', email: 'ada@example.com', code: 'EBU-7KQ2MX', kindLabel: 'Charged for work not done', outcome: 'refund', amount: 12000, note: 'The second fan was not repaired.', trackUrl: T }],
  ['c17-refund-declined', 'sendClientRefundDecisionEmail', { name: 'Ada Okafor', email: 'ada@example.com', code: 'EBU-7KQ2MX', kindLabel: 'Overcharged', outcome: 'declined', note: 'The bill matches the agreed price.', trackUrl: T }],
  ['c18-bookings-list', 'sendClientBookingsList', { email: 'ada@example.com', bookings: [{ code: 'EBU-7KQ2MX', service: 'Fan repairs', createdAt: new Date('2026-11-01'), stage: 'paid' }, { code: 'EBU-2PL9QA', service: 'Website build', createdAt: new Date('2026-10-12'), stage: 'in_progress' }], trackUrl: 'https://www.ebutechglobal.com/track' }],
  // ── client: the account ─────────────────────────────────────────────────
  ['c20-verify-email', 'sendClientEmailVerification', { name: 'Ada Okafor', email: 'ada@example.com', code: '583120', link: 'https://www.ebutechglobal.com/verify-email?t=x', minutes: 30 }],
  ['c21-password-code', 'sendClientPasswordResetCode', { name: 'Ada Okafor', email: 'ada@example.com', code: '771204', minutes: 15 }],
  ['c22-wallet-pin-reset', 'sendClientWalletPinResetEmail', { name: 'Ada Okafor', email: 'ada@example.com', resetUrl: 'https://www.ebutechglobal.com/account#/wallet-pin?t=x', minutes: 30 }],
  ['c23-store-order-paid', 'sendShopOrderPaidEmail', { name: 'Ada Okafor', email: 'ada@example.com', order: { number: 'EBS-K7M2QP', items: [{ name: 'X1 Pro solar tank', qty: 1, lineNaira: 380000 }], subtotalNaira: 380000, deliveryNaira: 15000, totalNaira: 395000, delivery: { address: '12 Wetheral Road, Owerri', state: 'Imo' } }, orderUrl: 'https://www.ebutechglobal.com/account#/order/EBS-K7M2QP' }],
  // ── worker ──────────────────────────────────────────────────────────────
  ['w01-job-assigned', 'sendWorkerAssignmentEmail', { worker: { name: 'Chidi Obi', email: 'chidi@example.com', verificationCode: 'EBW-4471' }, job: job({ portalUrl: 'https://www.ebutechglobal.com/worker/dashboard#/job/x' }) }],
  ['w02-job-assigned-multi', 'sendWorkerAssignmentEmail', { worker: { name: 'Chidi Obi', email: 'chidi@example.com', verificationCode: 'EBW-4471' }, job: job({ serviceNames: ['Fan repairs', 'Socket replacement', 'Full wiring / rewiring'] }) }],
  ['w03-job-assigned-remote', 'sendWorkerAssignmentEmail', { worker: { name: 'Chidi Obi', email: 'chidi@example.com', verificationCode: 'EBW-4471' }, job: job({ address: undefined, propertyType: undefined, serviceCategoryName: 'Web Development', specificServiceName: 'Website build', serviceNames: ['Website build'], preferredDate: new Date('2026-11-19'), message: 'A small website for my bakery with a menu and a contact form.', remote: true }) }],
  ['w04-login-setup', 'sendWorkerLoginSetupEmail', { name: 'Chidi Obi', email: 'chidi@example.com', workerNumber: 'EBW-0012', setupUrl: 'https://www.ebutechglobal.com/worker/setup?t=x' }],
  ['w05-verify-email', 'sendWorkerEmailVerification', { name: 'Chidi Obi', email: 'chidi@example.com', code: '402118', minutes: 15 }],
  ['w06-pin-change-code', 'sendWorkerPinChangeCode', { name: 'Chidi Obi', email: 'chidi@example.com', code: '660231', minutes: 10 }],
  ['w07-pin-changed', 'sendWorkerPinChangedNotice', { name: 'Chidi Obi', email: 'chidi@example.com' }],
  ['w08-payout-processing', 'sendWorkerPayoutEmail', { name: 'Chidi Obi', email: 'chidi@example.com', amountUsd: 96.25, status: 'processing', portalUrl: 'https://www.ebutechglobal.com/worker/dashboard#/earnings' }],
  ['w09-payout-paid', 'sendWorkerPayoutEmail', { name: 'Chidi Obi', email: 'chidi@example.com', amountUsd: 212.4, status: 'paid', portalUrl: 'https://www.ebutechglobal.com/worker/dashboard#/earnings' }],
  ['w10-payout-account-changed', 'sendPayoutAccountChangedEmail', { name: 'Chidi Obi', email: 'chidi@example.com', bankName: 'GTBank', last4: '4821', isChange: true, holdUntil: new Date('2026-11-07T09:00:00Z') }],
  ['w11-application-received', 'sendApplicationReceivedEmail', { name: 'Chidi Obi', email: 'chidi@example.com', profession: 'Electrician', reference: 'APP-7Q2K' }],
  ['w12-application-screening', 'sendApplicationStatusEmail', { name: 'Chidi Obi', email: 'chidi@example.com', kind: 'screening' }],
  ['w13-application-interview', 'sendApplicationStatusEmail', { name: 'Chidi Obi', email: 'chidi@example.com', kind: 'interview' }],
  ['w14-application-approved', 'sendApplicationStatusEmail', { name: 'Chidi Obi', email: 'chidi@example.com', kind: 'approved' }],
  ['w15-application-rejected', 'sendApplicationStatusEmail', { name: 'Chidi Obi', email: 'chidi@example.com', kind: 'rejected', note: 'We need two more years of experience for this trade.' }],
  ['w16-application-hired', 'sendApplicationStatusEmail', { name: 'Chidi Obi', email: 'chidi@example.com', kind: 'hired' }],
  // ── admin ───────────────────────────────────────────────────────────────
  ['a01-new-booking', 'sendContactFormEmail', { name: 'Ada Okafor', email: 'ada@example.com', phone: '0801 234 5678', serviceLabel: 'Electrical Services › Fan repairs', message: 'The ceiling fan hums and will not spin.', state: 'Imo', address: '12 Wetheral Road, Owerri', propertyType: 'Duplex', segment: 'residential', serviceCategoryName: 'Electrical Services', specificServiceName: 'Fan repairs', serviceNames: ['Fan repairs'], trackingCode: 'EBU-7KQ2MX', estimate: { typical: 25000, min: 18000, max: 35000, basis: 'full', excludesMaterials: true }, portalUrl: 'https://www.ebutechglobal.com/admin' }],
  ['a02-new-booking-remote', 'sendContactFormEmail', { name: 'Ada Okafor', email: 'ada@example.com', phone: '0801 234 5678', serviceLabel: 'Web Development › Website build', message: 'A small website for my bakery.', state: 'Imo', address: undefined, propertyType: undefined, preferredDate: new Date('2026-11-19'), segment: 'general', serviceCategoryName: 'Web Development', specificServiceName: 'Website build', serviceNames: ['Website build', 'E-commerce store'], trackingCode: 'EBU-7KQ2MX', portalUrl: 'https://www.ebutechglobal.com/admin', remote: true }],
  ['a03-application', 'sendApplicationAdminEmail', { name: 'Chidi Obi', profession: 'Electrician', years: 6, email: 'chidi@example.com', phone: '0803 555 0142', portalUrl: 'https://www.ebutechglobal.com/admin', reference: 'APP-7Q2K' }],
  ['a04-store-order', 'sendShopOrderAdminEmail', { order: { number: 'EBS-K7M2QP', items: [{ name: 'X1 Pro solar tank', qty: 1, lineNaira: 380000 }], subtotalNaira: 380000, deliveryNaira: 15000, totalNaira: 395000, delivery: { name: 'Ada Okafor', phone: '0801 234 5678', address: '12 Wetheral Road, Owerri', state: 'Imo' } }, adminUrl: 'https://www.ebutechglobal.com/admin' }],
  ['a05-support-alert', 'sendSupportAlertEmail', { reason: 'payment_problem', priority: 'urgent', kind: 'client', adminUrl: 'https://www.ebutechglobal.com/admin#support' }],
  ['a06-payments-alert', 'sendPaymentsAlertEmail', { title: 'A transfer needs review', lines: ['EBUM-3ABSC7YECKJX: amount does not match (₦46,000 of ₦46,460).'], adminUrl: 'https://www.ebutechglobal.com/admin#payments' }],
  ['a07-payment-account-verify', 'sendPaymentAccountVerifyEmail', { code: '219044', link: 'https://www.ebutechglobal.com/admin/payment-account/verify?t=x', bankName: 'Fidelity Bank', accountNumber: '5601768330', accountName: 'EBUTECH GLOBAL HUB INNOVATIONS', bankVerified: true, requestedBy: 'Main admin', minutes: 30 }],
  ['a12-transfer-sent', 'sendTransferSentEmail', { amount: '₦46,460', target: 'booking EBU-7KQ2MX', adminUrl: 'https://www.ebutechglobal.com/admin#manual' }],
  ['a08-payment-settings-notice', 'sendPaymentSettingsNoticeEmail', { title: 'Paystack is off', lines: ['Clients now pay EBUTECH\'s company account by bank transfer.', 'Changed by Main admin.'], adminUrl: 'https://www.ebutechglobal.com/admin#payments' }],
  ['a09-new-device-login', 'sendNewDeviceLoginEmail', { to: 'ops@ebutech.example', name: 'Main admin', device: 'Chrome on Windows', location: 'Lagos, NG', ip: '102.89.1.4', time: '5 Nov 2026, 10:12', evicted: false }],
  ['a10-admin-password-reset', 'sendPasswordResetEmail', { name: 'Main admin', email: 'ops@ebutech.example', resetURL: 'https://www.ebutechglobal.com/admin/reset/x' }],
  ['a11-test', 'sendTestEmail', { to: 'ops@ebutech.example' }],
  // ── not wired (kept for completeness, see clientNotify.js) ──────────────
  ['x01-welcome-unused', 'sendClientWelcomeEmail', { name: 'Ada Okafor', email: 'ada@example.com' }],
  ['x02-en-route-unused', 'sendClientWorkerEnRouteEmail', { name: 'Ada Okafor', email: 'ada@example.com', worker, travel: { line: 'About 12 minutes away' } }],
  ['x03-rating-unused', 'sendClientRatingRequest', { name: 'Ada Okafor', email: 'ada@example.com', workerName: 'Chidi Obi', rateUrl: T }],
];

/** What a reader sees: tags out, entities in, whitespace folded. */
function visibleText(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<div style="display:none[\s\S]*?<\/div>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|h1|h2|tr|div|li|table)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&middot;/g, '·').replace(/&rarr;/g, '→').replace(/&copy;/g, '©')
    .replace(/&#8203;/g, '').replace(/&times;/g, '×').replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

async function renderAll() {
  const out = [];
  for (const [file, fn, args] of CASES) {
    SENT.length = 0;
    let error = null;
    try {
      if (typeof email[fn] !== 'function') throw new Error(`no ${fn} in utils/email.js`);
      await email[fn](args);
    } catch (e) { error = e.message; }
    const m = SENT[0] || null;
    out.push({ file, fn, args, mail: m, error, visible: m ? visibleText(m.html) : '' });
  }
  return out;
}

module.exports = { CASES, renderAll, visibleText };

if (require.main === module) {
  const OUT = process.env.OUT || path.join(require('os').tmpdir(), 'ebutech-emails');
  fs.mkdirSync(OUT, { recursive: true });
  renderAll().then((all) => {
    for (const r of all) {
      if (r.error || !r.mail) { console.log(`  ${r.file}: ${r.error || 'nothing sent'}`); continue; }
      fs.writeFileSync(path.join(OUT, `${r.file}.html`), r.mail.html);
      fs.writeFileSync(path.join(OUT, `${r.file}.txt`),
        `TO: ${r.mail.to}\nSUBJECT: ${r.mail.subject}\n\n--- what the email shows ---\n${r.visible}\n\n--- plain-text part ---\n${r.mail.text || '(none)'}\n`);
    }
    console.log(`${all.filter((r) => r.mail).length} of ${all.length} emails written to ${OUT}`);
  });
}
