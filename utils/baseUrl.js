// utils/baseUrl.js
// Resolve the public base URL used in email links (admin portal, password reset).
//
// By default this is derived from the incoming request, so it "just works" in
// every environment — localhost in dev, your real domain once deployed
// (req.get('host') is the deployment/custom domain, and req.protocol is https
// behind a host proxy because app.js sets `trust proxy`).
//
// Set APP_BASE_URL in .env to PIN a canonical URL (e.g. https://www.ebutechhub.com)
// regardless of which host the request arrived on — useful behind multiple
// domains/CDNs, or for links generated outside a request.

'use strict';

module.exports = function baseUrl(req) {
  const pinned = (process.env.APP_BASE_URL || '').trim().replace(/\/+$/, '');
  if (pinned) return pinned;
  if (req && typeof req.get === 'function') {
    return `${req.protocol}://${req.get('host')}`;
  }
  return 'http://localhost:' + (process.env.PORT || 5000);
};
