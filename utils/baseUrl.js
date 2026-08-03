// utils/baseUrl.js
// The public base URL used in email links (admin portal, password reset,
// worker set-PIN, payout notices, booking tracker).
//
// This is now a thin wrapper over utils/siteConfig.js so there is exactly one
// definition of "our domain" in the codebase.
//
// It used to mirror the incoming request's Host header, which looked automatic
// but wasn't: signing in through the old Render subdomain produced emails whose
// links pointed back at that subdomain. Now production always resolves to the
// canonical origin (APP_BASE_URL, else the production default), and only
// development falls back to the request host.

'use strict';

const { canonicalOrigin } = require('./siteConfig');

module.exports = function baseUrl(req) {
  return canonicalOrigin(req);
};
