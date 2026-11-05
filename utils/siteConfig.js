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

/** A client's booking, on EBUTECH's own domain: the one link every booking
 *  email, SMS and Paystack callback uses. It was built by hand in eleven
 *  places (`${baseUrl(req)}/track?code=…`), which is rule 1 broken eleven
 *  times. The page opens the app where it is installed (app links). */
function trackUrl(code, req) {
  return url(`${LINKS.track}?code=${encodeURIComponent(String(code || ''))}`, req);
}

/** A job in the worker portal (worker-dashboard.js routes `#/job/<id>`). */
function workerJobUrl(id, req) {
  return url(`${LINKS.workerDashboard}#/job/${encodeURIComponent(String(id || ''))}`, req);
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
  /* The signed-in client account. It was reachable for a long time without
     being here, which was fine while nothing on the server ever LINKED to it —
     and stopped being fine the moment EBUPAY needed a Paystack callback URL to
     return somebody to their wallet. Rule 1: if it is a destination something
     links to, it lives here and nowhere else. */
  account: '/account',
  /* Where the web app's BOOKING flow starts. The three places a client can
     book are the guest form (`book`), this, and the mobile app — and the first
     one now points visitors here, because signing in buys them a saved
     address, their booking history and EBUPAY. Rule 1: it is a destination
     something links to, so it lives here. The hash is part of the path as far
     as a link is concerned; the account's own router reads it. */
  accountBook: '/account#/book',
  /* THE SHOP, inside the account. `accountOrder` is a prefix: the order
     number goes on the end (`/account#/order/EBS-K7M2QP`). It is where
     Paystack returns somebody after paying for an order, and where the
     order-paid email points, so it is a destination something links to and
     it lives here. */
  accountShop: '/account#/store',
  accountOrder: '/account#/order/',
  /* THE PUBLIC SHOP: the same web app shop, open to somebody who has not
     signed in (browse, a product, the basket). Placing an order asks them to
     sign in or create an account first. The main site's menu links here, and
     a guest who opens accountShop is forwarded here from the sign-in page.
     THE SHOP IS EBUTECH STORE: /shop and #/shop are old addresses now. /shop
     301s here (app.js) and #/shop is rewritten by the page; the KEY stays
     `shop` because shipped app builds read links.shop. */
  shop: '/store',
  /* The admin dashboard's payments review, where a payment that needs a
     person is resolved. The payments alert email links here (Rule 1). */
  adminPaymentsReview: '/admin/dashboard#payments',
  /* Paystack on/off and the company account clients pay while it is off
     (models/PaymentSettings.js), and the separate page where a new company
     account is confirmed from the emailed code or link. */
  adminPaymentSettings: '/admin/dashboard#payment-settings',
  adminManualPayments: '/admin/dashboard#manual-payments',
  adminVerifyPaymentAccount: '/admin/payment-account/verify',
  /* EBUTECH Support (docs/SUPPORT-PLAN.md). `support` is the public Help
     Center on the main site; the account and the app open their own chat.
     `adminSupport` is the team's inbox, which the support alert email opens. */
  support: '/support',
  accountSupport: '/account#/support',
  adminSupport: '/admin/dashboard#support',
  /* Sign-in and sign-up. These were referenced as bare strings in four files
     before the account page needed a server-side gate that redirects to one of
     them — and a redirect target is exactly the kind of destination rule 1
     exists for. */
  login: '/login',
  createAccount: '/create-account',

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

// Official profiles, emitted as schema.org `sameAs`.
//
// THIS IS THE SINGLE BIGGEST SEO LEVER LEFT. `sameAs` is how Google ties a
// website to a real-world company and builds a Knowledge Graph entity for it.
// With it empty, Google has little to distinguish "EBUTECH Global" from the
// similarly-spelled "Edutech" companies — which is exactly the search result
// problem we have today.
//
// Add the real URLs as each profile goes live (Google Business Profile first —
// it matters most for a local Nigerian services brand), then redeploy. Only
// add profiles that genuinely exist and are controlled by EBUTECH; a wrong or
// dead URL here actively hurts, because it tells Google the wrong entity.
//
//   googleBusiness: 'https://www.google.com/maps/place/…'
//   linkedin:       'https://www.linkedin.com/company/…'
//   facebook:       'https://www.facebook.com/…'
//   instagram:      'https://www.instagram.com/…'
const SOCIAL_PROFILES = [
  // Google Business Profile — the #1 entity signal for a local Nigerian
  // services brand, and the strongest lever against the "Edutech" confusion.
  // This is EBUTECH's own share link; Google follows its own short links to the
  // underlying Business Profile. If a direct Maps place URL is ever captured
  // (…/maps/place/…), it can replace this — marginally cleaner, not required.
  'https://share.google/Kpp6Ahdwtfk0KPjWE',
];

const LEGAL_DOCS = [
  { key: 'terms', title: 'Terms & Conditions', link: 'terms' },
  { key: 'privacy', title: 'Privacy Policy', link: 'privacy' },
  { key: 'refunds', title: 'Cancellation & Refund Policy', link: 'refunds' },
  { key: 'standards', title: 'Community Standards', link: 'standards' },
  { key: 'payment_safety', title: 'Payment Safety', link: 'paymentSafety' },
  { key: 'worker_agreement', title: 'Worker Agreement', link: 'workerAgreement' },
];

/* ── The link preview ────────────────────────────────────────────────────
 * ONE picture for every page somebody can share: the EBUTECH emblem and
 * wordmark at 1200x630, the size every platform asks for. Pages that did not
 * carry these tags (sign-in, the account, the worker and admin portals)
 * previewed as a bare favicon in WhatsApp, X and Slack. Every page now prints
 * the same block from here, so changing the picture is one line. */
const SHARE_IMAGE = {
  path: '/images/og-cover.jpg',
  type: 'image/jpeg',
  width: 1200,
  height: 630,
  alt: 'EBUTECH Global Hub Innovation',
};
/** EBUTECH STORE has its own card: the emblem over "STORE". Same size. */
const SHARE_IMAGE_STORE = { ...SHARE_IMAGE, path: '/images/og-store.jpg', alt: 'EBUTECH STORE' };

const escAttr = (v) => String(v == null ? '' : v)
  .replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The Open Graph and Twitter tags for one page, as HTML. `origin` is the
 * site's canonical origin (crawlers need absolute URLs), `path` the page's.
 */
function shareTags({ origin, path = '/', title, desc, image = SHARE_IMAGE }) {
  const img = origin + image.path;
  const t = escAttr(title || 'EBUTECH Global Hub Innovation');
  const d = escAttr(desc || 'Verified professionals for every job, booked and paid in one place.');
  const u = escAttr(origin + path);
  return [
    '<meta property="og:type" content="website" />',
    '<meta property="og:site_name" content="EBUTECH Global Hub Innovation" />',
    `<meta property="og:title" content="${t}" />`,
    `<meta property="og:description" content="${d}" />`,
    `<meta property="og:url" content="${u}" />`,
    '<meta property="og:locale" content="en_NG" />',
    `<meta property="og:image" content="${escAttr(img)}" />`,
    `<meta property="og:image:secure_url" content="${escAttr(img)}" />`,
    `<meta property="og:image:type" content="${image.type}" />`,
    `<meta property="og:image:width" content="${image.width}" />`,
    `<meta property="og:image:height" content="${image.height}" />`,
    `<meta property="og:image:alt" content="${escAttr(image.alt)}" />`,
    '<meta name="twitter:card" content="summary_large_image" />',
    `<meta name="twitter:title" content="${t}" />`,
    `<meta name="twitter:description" content="${d}" />`,
    `<meta name="twitter:image" content="${escAttr(img)}" />`,
    `<meta name="twitter:image:alt" content="${escAttr(image.alt)}" />`,
  ].join('\n  ');
}

/** Absolute versions of every link, for clients that want them ready-made. */
function absoluteLinks(req) {
  const out = {};
  Object.entries(LINKS).forEach(([k, p]) => { out[k] = url(p, req); });
  return out;
}

/* THE APP'S OWN BROWSER says who it is. The mobile app opens the legal pages
   in a browser screen of its own (app/browser.tsx) whose user agent ends in
   this word, and a page that sees it drops the website's chrome: the menu,
   the footer and the "Book a Service" banner, which inside the app led out of
   it into the web app. The app also adds `?app=1` to the first page. */
const APP_UA = 'EBUTECHApp';
function isInApp(req) {
  return new RegExp(`\\b${APP_UA}\\b`).test(String(req.get('user-agent') || ''))
    || String((req.query && req.query.app) || '') === '1';
}

/* EXTERNAL SERVICES the server reads from (never a page anyone is sent to).
   The exchange rates the worker's earnings can be SHOWN in: a public market
   rate, so a converted figure is close rather than exact, and the payout
   engine's own rate (utils/payoutEngine.js, confidential) is never used for
   it. Override with FX_RATES_URL; FX_RATES (JSON, per US dollar) is the
   fallback when the source cannot be reached. */
const EXTERNAL = {
  fxRates: process.env.FX_RATES_URL || 'https://open.er-api.com/v6/latest/USD',
};

module.exports = {
  EXTERNAL,
  PRODUCTION_ORIGIN,
  APP_UA,
  isInApp,
  canonicalOrigin,
  url,
  trackUrl,
  workerJobUrl,
  LINKS,
  SUPPORT,
  SOCIAL_PROFILES,
  LEGAL_DOCS,
  absoluteLinks,
  SHARE_IMAGE,
  SHARE_IMAGE_STORE,
  shareTags,
};
