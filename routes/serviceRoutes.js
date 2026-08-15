// routes/serviceRoutes.js
// Public API for fetching the active Service Catalogue (Category → Group → Specific Service)
// Used by the website's Service Request Form to populate its cascading dropdowns dynamically.

const express = require('express');
const router = express.Router();
const serviceCatalogController = require('../controllers/serviceCatalogController');
const { getActiveStates, NIGERIA_STATES } = require('../utils/regions');

/**
 * GET /api/services/tree
 * Returns only active categories/groups/services, nested.
 */
router.get('/tree', serviceCatalogController.getPublicTree);

/**
 * GET /api/services/active-states
 * Which states EBUTECH currently serves (have an active worker), plus the full
 * canonical list so a client can render every state and grey out the rest.
 *   { status, data: { active: [...], all: [...] } }
 * The app and website both read this to enable/disable the booking state picker.
 */
router.get('/active-states', async (req, res, next) => {
  try {
    const active = await getActiveStates();
    res.status(200).json({ status: 'success', data: { active, all: NIGERIA_STATES } });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
