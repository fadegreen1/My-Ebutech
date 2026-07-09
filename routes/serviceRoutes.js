// routes/serviceRoutes.js
// Public API for fetching the active Service Catalogue (Category → Group → Specific Service)
// Used by the website's Service Request Form to populate its cascading dropdowns dynamically.

const express = require('express');
const router = express.Router();
const serviceCatalogController = require('../controllers/serviceCatalogController');

/**
 * GET /api/services/tree
 * Returns only active categories/groups/services, nested.
 */
router.get('/tree', serviceCatalogController.getPublicTree);

module.exports = router;
