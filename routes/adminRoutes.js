// routes/adminRoutes.js
// All /api/admin/* routes – auth, inquiry management, testimonials, stats, site content

const express = require('express');
const router = express.Router();

const authController = require('../controllers/authController');
const contactController = require('../controllers/contactController');
const testimonialController = require('../controllers/testimonialController');
const siteContentController = require('../controllers/siteContentController');
const serviceCatalogController = require('../controllers/serviceCatalogController');
const workerController = require('../controllers/workerController');
const applicationController = require('../controllers/professionalApplicationController');
const { protect, restrictTo } = require('../middleware/auth');
const {
  adminLoginRules,
  updateInquiryStatusRules,
  testimonialRules,
  serviceCategoryRules,
  serviceGroupRules,
  serviceRules,
  workerRules,
  assignWorkerRules,
  validate,
} = require('../middleware/validators');

// ── Auth ──────────────────────────────────────────────────────────────────────
router.post('/auth/login',           adminLoginRules, validate, authController.login);
router.post('/auth/logout',          protect, authController.logout);
router.get('/auth/me',               protect, authController.getMe);
router.patch('/auth/change-password', protect, authController.changePassword);

// Email delivery test (admin utility)
router.post('/test-email', protect, authController.sendTestEmail);

// Password reset (no auth needed – admin is locked out)
router.post('/auth/forgot-password',       authController.forgotPassword);
router.post('/auth/reset-password/:token', authController.resetPassword);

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
  restrictTo('superadmin'),
  contactController.deleteInquiry
);
router.post(
  '/inquiries/:id/assign',
  protect,
  assignWorkerRules,
  validate,
  contactController.assignWorker
);

// ── Workers (Worker Management System) ────────────────────────────────────────
router.get('/workers', protect, workerController.getAllWorkers);
router.get('/workers/:id', protect, workerController.getWorker);
router.post('/workers', protect, workerRules, validate, workerController.createWorker);
router.patch('/workers/:id', protect, workerController.updateWorker);
router.delete(
  '/workers/:id',
  protect,
  restrictTo('superadmin'),
  workerController.deleteWorker
);

// ── Professional Applications (Become an EBUTECH Professional) ───────────────
// Reads require a logged-in admin (protect). Document downloads are additionally
// audit-logged in the controller. Hard-delete is superadmin only.
router.get('/applications/stats', protect, applicationController.getApplicationStats);
router.get('/applications',       protect, applicationController.getAllApplications);
router.get('/applications/:id',   protect, applicationController.getApplication);
router.get(
  '/applications/:id/documents/:docId',
  protect,
  restrictTo('superadmin', 'admin'),
  applicationController.downloadDocument
);
router.patch('/applications/:id/status',       protect, applicationController.updateApplicationStatus);
router.post('/applications/:id/request-info',  protect, applicationController.requestMoreInfo);
router.post('/applications/:id/notes',         protect, applicationController.addNote);
router.delete('/applications/:id', protect, restrictTo('superadmin'), applicationController.deleteApplication);

// ── Testimonials ──────────────────────────────────────────────────────────────
router.get('/testimonials',     protect, testimonialController.getAllTestimonials);
router.post('/testimonials',    protect, testimonialRules, validate, testimonialController.createTestimonial);
router.patch('/testimonials/:id', protect, testimonialController.updateTestimonial);
router.delete(
  '/testimonials/:id',
  protect,
  restrictTo('superadmin'),
  testimonialController.deleteTestimonial
);

// ── Site Content (CMS) ────────────────────────────────────────────────────────
router.patch('/site-content', protect, siteContentController.updateSiteContent);

// ── Service Catalogue (Category → Group → Specific Service) ──────────────────
// Lets administrators add/edit/delete/enable/disable services without code changes.
router.get('/services/tree', protect, serviceCatalogController.getAdminTree);

router.post(
  '/services/categories',
  protect,
  serviceCategoryRules,
  validate,
  serviceCatalogController.createCategory
);
router.patch('/services/categories/:id', protect, serviceCatalogController.updateCategory);
router.delete(
  '/services/categories/:id',
  protect,
  restrictTo('superadmin'),
  serviceCatalogController.deleteCategory
);

router.post('/services/groups', protect, serviceGroupRules, validate, serviceCatalogController.createGroup);
router.patch('/services/groups/:id', protect, serviceCatalogController.updateGroup);
router.delete(
  '/services/groups/:id',
  protect,
  restrictTo('superadmin'),
  serviceCatalogController.deleteGroup
);

router.post('/services', protect, serviceRules, validate, serviceCatalogController.createService);
router.patch('/services/:id', protect, serviceCatalogController.updateService);
router.delete('/services/:id', protect, restrictTo('superadmin'), serviceCatalogController.deleteService);

module.exports = router;
