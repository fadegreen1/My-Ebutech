// routes/adminRoutes.js
// All /api/admin/* routes – auth, inquiry management, testimonials, stats, site content

const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();

const authController = require('../controllers/authController');
const contactController = require('../controllers/contactController');
const testimonialController = require('../controllers/testimonialController');
const siteContentController = require('../controllers/siteContentController');
const serviceCatalogController = require('../controllers/serviceCatalogController');
const servicePriceController = require('../controllers/servicePriceController');
const professionController = require('../controllers/professionController');
const workerController = require('../controllers/workerController');
const workerPayoutAccount = require('../controllers/workerPayoutAccountController');
const workerRecord = require('../controllers/workerRecordController');
const adminSupport = require('../controllers/adminSupportController');
const applicationController = require('../controllers/professionalApplicationController');
const adminWalletController = require('../controllers/adminWalletController');
const adminPayments = require('../controllers/adminPaymentsController');
const paymentSettings = require('../controllers/adminPaymentSettingsController');
const paymentController = require('../controllers/paymentController');
const jobIssueController = require('../controllers/jobIssueController');
const paymentRequestController = require('../controllers/paymentRequestController');
const clientReportController = require('../controllers/clientReportController');
const payoutController = require('../controllers/payoutController');
const shopController = require('../controllers/shopController');
const { uploadProductPhoto } = require('../middleware/avatarUpload');
const { protect, restrictTo } = require('../middleware/auth');
const {
  adminLoginRules,
  updateInquiryStatusRules,
  testimonialRules,
  serviceCategoryRules,
  serviceRules,
  workerRules,
  assignWorkerRules,
  validate,
} = require('../middleware/validators');

// Brute-force protection for admin authentication: at most 10 attempts per IP
// per 15 minutes across login + password-reset endpoints. This is far stricter
// than the global /api limiter and is the primary defence against password
// guessing and reset-link spam. Runs before the body validators so bad payloads
// still count toward the limit.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: {
    status: 'fail',
    message: 'Too many attempts from this device. Please try again in 15 minutes.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// ── Auth ──────────────────────────────────────────────────────────────────────
router.post('/auth/login',           authLimiter, adminLoginRules, validate, authController.login);
// The second step of signing in, and the authenticator app's settings.
router.post('/auth/login/2fa',       authLimiter, authController.loginTwoFactor);
router.get('/auth/2fa',              protect, authController.twoFactorStatus);
router.post('/auth/2fa/setup',       authLimiter, protect, authController.twoFactorSetup);
router.post('/auth/2fa/enable',      authLimiter, protect, authController.twoFactorEnable);
router.post('/auth/2fa/disable',     authLimiter, protect, authController.twoFactorDisable);
router.post('/auth/2fa/backup-codes', authLimiter, protect, authController.twoFactorNewBackupCodes);
router.post('/team/:id/2fa/reset',   protect, restrictTo('admin'), authController.twoFactorResetForMember);
router.post('/auth/logout',          protect, authController.logout);
router.get('/auth/me',               protect, authController.getMe);
router.patch('/auth/change-password', protect, authController.changePassword);

// Email delivery test (main admin only — restricted feature for sub-admins)
router.post('/test-email', protect, restrictTo('admin'), authController.sendTestEmail);

// Password reset (no auth needed – admin is locked out)
router.post('/auth/forgot-password',       authLimiter, authController.forgotPassword);
router.post('/auth/reset-password/:token', authLimiter, authController.resetPassword);

// ── Inquiries ────────────────────────────────────────────────────────────────
router.get('/inquiries/stats',  protect, contactController.getInquiryStats);
router.get('/inquiries/report', protect, contactController.getMonthlyReport);
router.get('/inquiries',        protect, contactController.getAllInquiries);
router.get('/inquiries/:id',   protect, contactController.getInquiry);
router.patch(
  '/inquiries/:id',
  protect,
  updateInquiryStatusRules,
  validate,
  contactController.updateInquiry
);
router.delete(
  '/inquiries/:id',
  protect,
  restrictTo('admin'),
  contactController.deleteInquiry
);
router.post(
  '/inquiries/:id/assign',
  protect,
  assignWorkerRules,
  validate,
  contactController.assignWorker
);
// (Re)create the Paystack payment request for a completed job.
router.post('/inquiries/:id/request-payment', protect, paymentController.requestPayment);

// ── Worker payouts (main-admin only) ─────────────────────────────────────────
router.get('/payouts/preview', protect, restrictTo('admin'), payoutController.previewPayouts);
router.post('/payouts/run',     protect, restrictTo('admin'), payoutController.runPayouts);
router.get('/payouts',          protect, payoutController.listPayouts);
router.patch('/payouts/:id',    protect, restrictTo('admin'), payoutController.updatePayout);

// ── Workers (Worker Management System) ────────────────────────────────────────
router.get('/workers', protect, workerController.getAllWorkers);
router.get('/workers/:id', protect, workerController.getWorker);
router.post('/workers', protect, workerRules, validate, workerController.createWorker);
// (Re)send a worker's portal login / set-PIN link.
router.post('/workers/:id/send-login', protect, restrictTo('admin'), workerController.sendWorkerLogin);
// Everything held about one worker, on one printable page. The bank account is
// masked on it unless a MAIN admin passes ?reveal=1, which is audited.
router.get('/workers/:id/record', protect, workerRecord.getWorkerRecord);
router.patch('/workers/:id', protect, workerController.updateWorker);
// Review a worker's payout account: approve a name that did not match, reject
// one, or (main admin only) lift the 48-hour change hold early.
router.patch('/workers/:id/payout', protect, workerPayoutAccount.adminSetPayoutStatus);
router.delete(
  '/workers/:id',
  protect,
  restrictTo('admin'),
  workerController.deleteWorker
);

// ── Professional Applications (Become an EBUTECH Professional) ───────────────
// Reads require a logged-in admin (protect). Document downloads are additionally
// audit-logged in the controller. Hard-delete is main-admin only.
router.get('/applications/stats', protect, applicationController.getApplicationStats);
router.get('/applications',       protect, applicationController.getAllApplications);
router.get('/applications/:id',   protect, applicationController.getApplication);
// The printable / downloadable personnel record. Same audience as the detail
// view; the identity number is masked on it unless a MAIN admin explicitly
// passes ?reveal=1, which the controller writes to the access log.
router.get('/applications/:id/record', protect, applicationController.getApplicationRecord);
router.get(
  '/applications/:id/documents/:docId',
  protect,
  restrictTo('admin', 'subadmin'),
  applicationController.downloadDocument
);
router.patch('/applications/:id/status',       protect, applicationController.updateApplicationStatus);
router.post('/applications/:id/request-info',  protect, applicationController.requestMoreInfo);
router.post('/applications/:id/notes',         protect, applicationController.addNote);
router.delete('/applications/:id', protect, restrictTo('admin'), applicationController.deleteApplication);

// ── Testimonials ──────────────────────────────────────────────────────────────
router.get('/testimonials',     protect, testimonialController.getAllTestimonials);
router.post('/testimonials',    protect, testimonialRules, validate, testimonialController.createTestimonial);
router.patch('/testimonials/:id', protect, testimonialController.updateTestimonial);
router.delete(
  '/testimonials/:id',
  protect,
  restrictTo('admin'),
  testimonialController.deleteTestimonial
);

// ── Site Content (CMS / Website Editor) ──────────────────────────────────────
// Main admin only — sub-admins cannot edit the live website content.
router.patch('/site-content', protect, restrictTo('admin'), siteContentController.updateSiteContent);

// ── Service Catalogue (Category → Group → Specific Service) ──────────────────
// Reading the tree is open to any admin, but creating/editing/deleting the
// catalogue is main-admin only — sub-admins cannot edit the Service Catalogue.
router.get('/services/tree', protect, serviceCatalogController.getAdminTree);

// ── Professions ─────────────────────────────────────────────────────────────
// What a worker does, as data rather than three hardcoded lists that disagreed.
// Adding one here puts it on the public application form without a deploy.
router.get('/professions', protect, professionController.adminList);
router.post('/professions', protect, restrictTo('admin'), professionController.create);
router.patch('/professions/:id', protect, restrictTo('admin'), professionController.update);
router.delete('/professions/:id', protect, restrictTo('admin'), professionController.remove);

/* ── Decide a worker's report ────────────────────────────────────────────────
 * The human in the middle. Approving a `missed_service` is what creates the
 * client's payment request — a worker cannot bill anybody on their own, which
 * is the whole reason this endpoint exists rather than the worker's one doing
 * it directly.
 *
 * `protect` and not `restrictTo('admin')`: a sub-admin dispatches jobs all day
 * and is exactly who should be answering these. Every decision is recorded with
 * the deciding admin's email either way.
 */
router.post('/inquiries/:id/issues/:issueId/decide', protect, jobIssueController.decideIssue);

/* ── Decide a payment request that needed a desk ─────────────────────────────
 * Only the ones that reached here: an amount far outside EBUTECH's own band
 * for the job, or a job already paid and closed. The rest went straight to the
 * client, because the figure was agreed with them in person and they pay it
 * themselves — see controllers/paymentRequestController.js.
 *
 * `protect` and not `restrictTo('admin')`, same as the issue decision above: a
 * sub-admin dispatching jobs all day is exactly who should be answering these,
 * and every decision records who made it.
 */
router.post('/inquiries/:id/payment-requests/:requestId/decide', protect, paymentRequestController.decideRequest);

/* ── Answer a client who said something went wrong ───────────────────────────
 * Records the decision and tells the client. MOVES NO MONEY: `refund-sent` is
 * a separate step somebody ticks once the transfer has actually left Paystack,
 * and keeping those apart is what stops this record claiming money has moved
 * when nobody has sent anything. See controllers/clientReportController.js.
 */
router.post('/inquiries/:id/reports/:reportId/decide', protect, clientReportController.decideReport);
router.post('/inquiries/:id/reports/:reportId/refund-sent', protect, clientReportController.markRefundSent);

/* ── THE PRICE GRID ──────────────────────────────────────────────────────────
 *
 * What each service costs in each kind of building — "full building wiring" in
 * a home is not the same job as in a school, so a price against the service
 * alone is wrong for nearly everybody who reads it.
 *
 * READING is open to any admin: a sub-admin dispatching a job needs to see
 * what EBUTECH quoted the client. WRITING is main-admin only, like the
 * catalogue it prices — a band is a commercial commitment, and it also sets
 * the ceiling under which a worker can bill a client with nobody approving it
 * (utils/estimator.js → withinBand), so widening a band quietly widens that
 * ceiling. That is not a dispatch decision.
 */
router.get('/property-types', protect, servicePriceController.listPropertyTypes);
router.post('/property-types', protect, restrictTo('admin'), servicePriceController.createPropertyType);
router.patch('/property-types/:id', protect, restrictTo('admin'), servicePriceController.updatePropertyType);
router.delete('/property-types/:id', protect, restrictTo('admin'), servicePriceController.deletePropertyType);

router.get('/price-grid', protect, servicePriceController.getGrid);
router.get('/price-grid/coverage', protect, servicePriceController.getCoverage);
router.put('/price-grid/cell', protect, restrictTo('admin'), servicePriceController.putCell);
router.post('/price-grid/bulk', protect, restrictTo('admin'), servicePriceController.bulkCells);
router.post('/price-grid/import', protect, restrictTo('admin'), servicePriceController.importGrid);

// Sync the live catalogue to the built-in master list (main-admin only).
router.post('/services/sync', protect, restrictTo('admin'), serviceCatalogController.syncCatalogueFromMaster);

router.post(
  '/services/categories',
  protect,
  restrictTo('admin'),
  serviceCategoryRules,
  validate,
  serviceCatalogController.createCategory
);
router.patch('/services/categories/:id', protect, restrictTo('admin'), serviceCatalogController.updateCategory);
router.delete(
  '/services/categories/:id',
  protect,
  restrictTo('admin'),
  serviceCatalogController.deleteCategory
);

// Services attach directly to a category now (the middle "group" layer was
// removed). The old /services/groups routes are gone.
router.post('/services', protect, restrictTo('admin'), serviceRules, validate, serviceCatalogController.createService);
router.patch('/services/:id', protect, restrictTo('admin'), serviceCatalogController.updateService);
router.delete('/services/:id', protect, restrictTo('admin'), serviceCatalogController.deleteService);

/* ── THE EBUPAY DESK ──────────────────────────────────────────────────────
 *
 * EBUPAY held real client money with no admin surface at all, so "I paid
 * ₦40,000 and it never arrived" could not be looked into and a refund could
 * not be issued short of a database shell.
 *
 * READING IS A SUB-ADMIN'S JOB. Answering a client about their own balance is
 * ordinary support work, and locking it to the main admin would mean nobody
 * can help until one person is free.
 *
 * ISSUING MONEY IS NOT. `restrictTo('admin')` on the refund, because a refund
 * moves real money out of EBUTECH's position on a human's say-so, and the
 * account that can do it should be the same one trusted with the catalogue and
 * the payouts. It is also the only path in the whole system that issues one:
 * nothing automatic anywhere refunds a job, deliberately, or "the client says
 * the work was bad" becomes a way to have a job done and keep the money.
 */
router.get('/wallets', protect, adminWalletController.search);
router.get('/wallets/:clientId', protect, adminWalletController.detail);
router.post('/wallets/:clientId/refund', protect, restrictTo('admin'), adminWalletController.refund);

/* ── PAYMENTS REVIEW ─────────────────────────────────────────────────────────
   Money that could not be applied automatically is held, never dropped, and
   decided here (controllers/adminPaymentsController.js). Reading is support
   work; deciding moves money, so it is the main admin's, like the refund
   above. */
router.get('/payments/health', protect, adminPayments.health);
router.get('/payments/attempts', protect, adminPayments.list);
router.get('/payments/attempts/:ref', protect, adminPayments.detail);
router.post('/payments/attempts/:ref/credit-wallet', protect, restrictTo('admin'), adminPayments.creditWallet);
router.post('/payments/attempts/:ref/refund', protect, restrictTo('admin'), adminPayments.refund);
router.post('/payments/attempts/:ref/manual-refund', protect, restrictTo('admin'), adminPayments.manualRefund);
router.post('/payments/reconcile', protect, restrictTo('admin'), adminPayments.reconcileNow);

/* ── PAYMENT SETTINGS: THE PAYSTACK SWITCH AND THE COMPANY ACCOUNT ───────────
   (controllers/adminPaymentSettingsController.js). Reading is every admin's:
   support has to be able to say where to pay. CHANGING ANY OF IT moves where
   EBUTECH's money goes, so it is the main admin's alone, and a new company
   account also needs the code emailed to ADMIN_EMAIL. The code is six digits,
   so asking for and trying codes is limited hard, on top of the five tries
   each code allows. */
const paymentSettingsLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { status: 'fail', message: 'Too many attempts. Please wait 15 minutes and try again.' },
  standardHeaders: true,
  legacyHeaders: false,
});
router.get('/payment-settings', protect, paymentSettings.get);
router.get('/payment-settings/banks', protect, restrictTo('admin'), paymentSettings.banks);
router.get('/payment-settings/pending', protect, restrictTo('admin'), paymentSettings.pending);
router.post('/payment-settings/account', protect, restrictTo('admin'), paymentSettingsLimiter, paymentSettings.requestAccountChange);
router.post('/payment-settings/account/confirm', protect, restrictTo('admin'), paymentSettingsLimiter, paymentSettings.confirmAccountChange);
router.delete('/payment-settings/account/pending', protect, restrictTo('admin'), paymentSettings.cancelAccountChange);
router.patch('/payment-settings/paystack', protect, restrictTo('admin'), paymentSettingsLimiter, paymentSettings.setPaystack);

/* ── BANK TRANSFERS TO THE COMPANY ACCOUNT, CONFIRMED BY HAND ────────────────
   While Paystack is off (utils/payments/manual.js). The queue is support work;
   confirming, holding and marking not received decide where money goes, so
   they are the main admin's. */
const manualPaymentsLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: { status: 'fail', message: 'Too many requests. Please wait a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});
router.get('/payments/manual', protect, paymentSettings.manualQueue);
router.post('/payments/manual/confirm', protect, restrictTo('admin'), manualPaymentsLimiter, paymentSettings.confirmManual);
router.post('/payments/manual/hold', protect, restrictTo('admin'), manualPaymentsLimiter, paymentSettings.holdManual);
router.post('/payments/manual/:ref/not-received', protect, restrictTo('admin'), manualPaymentsLimiter, paymentSettings.notReceived);

/* ── THE SHOP ────────────────────────────────────────────────────────────────
   EBUTECH's own products and the orders for them. The CATALOGUE is the main
   admin's: a product page carries a price. ORDERS are day-to-day work, so a
   sub-admin can see them and move them along (packed, sent, delivered); only
   the main admin can cancel one, because cancelling a paid order means a
   refund, and refunds stay manual (shopController.adminUpdateOrder). */
router.get('/shop/products', protect, restrictTo('admin'), shopController.adminListProducts);
router.post('/shop/products', protect, restrictTo('admin'), shopController.adminCreateProduct);
router.patch('/shop/products/:id', protect, restrictTo('admin'), shopController.adminUpdateProduct);
router.post('/shop/products/:id/photos', protect, restrictTo('admin'), uploadProductPhoto, shopController.adminAddPhoto);
router.get('/shop/settings', protect, restrictTo('admin', 'subadmin'), shopController.adminGetSettings);
router.patch('/shop/settings', protect, restrictTo('admin'), shopController.adminSetSettings);
router.get('/shop/orders', protect, restrictTo('admin', 'subadmin'), shopController.adminListOrders);
router.patch('/shop/orders/:number', protect, restrictTo('admin', 'subadmin'), shopController.adminUpdateOrder);

/* ── EBUTECH Support inbox (controllers/adminSupportController.js) ─────────
   The whole team, including 'support' accounts (which middleware/auth.js
   confines to these routes). Editing help articles and managing support
   accounts is the main admin's. Nothing here moves money. */
const team = restrictTo('admin', 'subadmin', 'support');
router.get('/support/stats', protect, team, adminSupport.stats);
router.get('/support/agents', protect, team, adminSupport.agents);
router.get('/support/conversations', protect, team, adminSupport.list);
router.get('/support/conversations/:id', protect, team, adminSupport.get);
router.post('/support/conversations/:id/messages', protect, team, adminSupport.reply);
router.post('/support/conversations/:id/notes', protect, team, adminSupport.note);
router.post('/support/conversations/:id/assign', protect, team, adminSupport.assign);
router.post('/support/conversations/:id/takeover', protect, team, adminSupport.takeover);
router.post('/support/conversations/:id/hand-to-ai', protect, team, adminSupport.handToAi);
router.patch('/support/conversations/:id', protect, team, adminSupport.update);
router.get('/support/articles', protect, team, adminSupport.listArticles);
router.post('/support/articles', protect, restrictTo('admin'), adminSupport.createArticle);
router.patch('/support/articles/:id', protect, restrictTo('admin'), adminSupport.updateArticle);
router.delete('/support/articles/:id', protect, restrictTo('admin'), adminSupport.deleteArticle);
router.get('/support/team', protect, restrictTo('admin'), adminSupport.listTeam);
router.post('/support/team', protect, restrictTo('admin'), adminSupport.createTeamMember);
router.patch('/support/team/:id', protect, restrictTo('admin'), adminSupport.updateTeamMember);

module.exports = router;
