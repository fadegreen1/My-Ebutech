// routes/supportRoutes.js
// EBUTECH Support, the public half: the Help Center's articles and the team's
// hours. Open without signing in, because the main site's Help Center is.
// The conversations themselves are behind sign-in, under /api/client/support
// and /api/worker/me/support (utils/supportLimits.js has their limits).

'use strict';

const express = require('express');
const support = require('../controllers/supportController');

const router = express.Router();

router.get('/meta', support.meta);
router.get('/articles', support.articles);

module.exports = router;
