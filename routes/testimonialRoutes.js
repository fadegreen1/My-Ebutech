// routes/testimonialRoutes.js
// Public API for fetching published testimonials

const express = require('express');
const router = express.Router();
const testimonialController = require('../controllers/testimonialController');

/**
 * GET /api/testimonials
 * Returns published testimonials for the website's testimonials section
 */
router.get('/', testimonialController.getTestimonials);

module.exports = router;
