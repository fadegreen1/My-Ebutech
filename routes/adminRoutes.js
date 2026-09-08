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
const professionController = require('../controllers/professionController');
const workerController = require('../controllers/workerController');
const workerPayoutAccount = require('../controllers/workerPayoutAccountController');
const workerRecord = require('../controllers/workerRecordController');
const applicationController = require('../controllers/professionalApplicationController');
const adminWalletController = require('../controllers/adminWalletController');
const paymentController = require('../controllers/paymentController');
const payoutController = require('../controllers/payoutController');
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

module.exports = router;
