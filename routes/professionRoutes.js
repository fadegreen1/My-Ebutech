// routes/professionRoutes.js
// Public read of the profession list. One list, read by the worker application
// form, the admin screens and the app — replacing three hardcoded copies that
// had drifted into disagreeing with each other.
//
// Read-only and unauthenticated on purpose: it is the list of jobs EBUTECH
// hires for, which is public information and is exactly what the application
// form needs before anybody has an account.

const express = require('express');
const router = express.Router();
const professionController = require('../controllers/professionController');

/**
 * GET /api/professions
 *   ?forApplication=1  only roles currently open to new applicants
 *   ?category=<id>     only roles covering that service category
 */
router.get('/', professionController.list);

module.exports = router;
