// routes/siteContentRoutes.js
// Public endpoint for the main website to fetch editable content

const express = require('express');
const router = express.Router();
const { getSiteContent } = require('../controllers/siteContentController');

// GET /api/site-content — no auth required (serves the main website)
router.get('/', getSiteContent);

module.exports = router;
