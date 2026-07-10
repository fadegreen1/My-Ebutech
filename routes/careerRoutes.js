// routes/careerRoutes.js
// Public "Become an EBUTECH Professional" application submission.

const express = require('express');
const router = express.Router();

const { uploadApplicationFiles } = require('../middleware/applicationUpload');
const applicationController = require('../controllers/professionalApplicationController');

// POST /api/careers/apply  (multipart: personal details + document uploads)
router.post('/apply', uploadApplicationFiles, applicationController.submitApplication);

module.exports = router;
