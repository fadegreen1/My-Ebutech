// utils/siteConfig.js
// THE single source of truth for every public URL, link and support contact
// EBUTECH exposes.
//
// Why this file exists
// -------------------
// Links were being hardcoded in three different places — email templates, the
// website, and (worst) inside the mobile app, which can only be corrected by
// shipping a new build through app review. When the site moved from the Render
// subdomain to ebutechglobal.com, and again when pages were renamed, those
// copies silently rotted: the app was still sending people to a /careers page
// that no longer exists, on a domain we no longer use.
//
// So: nothing outside this file should ever hardcode a path or an origin.
// Emails build links from `url()`. The website links to `LINKS`. The mobile app
// fetches GET /api/app-config at launch and uses whatever it returns.
//
// Change a URL here and it is correct everywhere, immediately, with no app
// release. That is the whole point.

'use strict';

// Canonical public origin, in priority order:
//   1. APP_BASE_URL          — pin it explicitly (set this on Render)
//   2. the production default — so links are right even if nobody set the env
//   3. the request's own host — development only
//
// Deliberately NOT "whatever host the request arrived on" in production. That
// looked automatic but simply mirrored the URL the admin happened to type, so
// signing in via the old Render subdomain produced emails full of Render links.
const PRODUCTION_ORIGIN = 'https://www.ebutechglobal.com';

function canonicalOrigin(req) {
  const pinned = String(process.env.APP_BASE_URL || '').trim().replace(/\/+$/, '');
  if (pinned) return pinned;
  if (process.env.NODE_ENV === 'production') return PRODUCTION_ORIGIN;
  if (req && typeof req.get === 'function') return `${req.protocol}://${req.get('host')}`;
  return 'http://localhost:' + (process.env.PORT || 5000);
}

/** Absolute URL for a path, on the canonical origin. url('/track') → https://…/track */
function url(pathname, req) {
  const p = String(pathname || '/');
  return canonicalOrigin(req) + (p.startsWith('/') ? p : '/' + p);
}

// Every public destination, by stable key. The KEY is the contract — the app
// and the emails reference keys, so a path can change here without breaking
// anything downstream.
const LINKS = {
  home: '/',
  services: '/services',
  book: '/book-a-service',
  track: '/track',
  contact: '/contact',
  about: '/about',
  professionals: '/our-professionals',

  // Careers. NOTE: an older /careers URL is still live in the wild (it shipped
  // in an early app build). app.js redirects it here — do not remove that.
  joinWorkforce: '/join-workforce',
  apply: '/apply',

  business: '/business',
  partnerships: '/business/partnerships',

  // Portals (clean paths — the old *.html URLs 301 here).
  adminPortal: '/admin',
  workerPortal: '/worker',
  workerDashboard: '/worker/dashboard',

  // Legal
  terms: '/terms',
  privacy: '/privacy',
  refunds: '/refund-policy',
  standards: '/community-standards',
  paymentSafety: '/payment-safety',
  workerAgreement: '/worker-agreement',

  receipt: '/receipt',
};

const SUPPORT = {
  email: 'ebutechglobalhubinnovation@gmail.com',
  phone: '+2348160125533',
  whatsapp: 'https://wa.me/2348160125533',
  address: 'Port Harcourt, Rivers State, Nigeria',
  companyName: 'EBUTECH Global Hub Innovation',
};

const LEGAL_DOCS = [
  { key: 'terms', title: 'Terms & Conditions', link: 'terms' },
  { key: 'privacy', title: 'Privacy Policy', link: 'privacy' },
  { key: 'refunds', title: 'Cancellation & Refund Policy', link: 'refunds' },
  { key: 'standards', title: 'Community Standards', link: 'standards' },
  { key: 'payment_safety', title: 'Payment Safety', link: 'paymentSafety' },
  { key: 'worker_agreement', title: 'Worker Agreement', link: 'workerAgreement' },
];

/** Absolute versions of every link, for clients that want them ready-made. */
function absoluteLinks(req) {
  const out = {};
  Object.entries(LINKS).forEach(([k, p]) => { out[k] = url(p, req); });
  return out;
}

module.exports = {
  PRODUCTION_ORIGIN,
  canonicalOrigin,
  url,
  LINKS,
  SUPPORT,
  LEGAL_DOCS,
  absoluteLinks,
};
