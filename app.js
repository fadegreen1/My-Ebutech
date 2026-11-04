// app.js
// Express app configuration – middleware stack, routes, error handling

const express = require('express');
const morgan = require('morgan');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const mongoSanitize = require('express-mongo-sanitize');
const hpp = require('hpp');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');

const logger = require('./utils/logger');
const AppError = require('./utils/AppError');
const siteConfig = require('./utils/siteConfig');
const errorHandler = require('./middleware/errorHandler');

// Route modules
const contactRoutes = require('./routes/contactRoutes');
const adminRoutes = require('./routes/adminRoutes');
const testimonialRoutes = require('./routes/testimonialRoutes');
const siteContentRoutes = require('./routes/siteContentRoutes');
const serviceRoutes = require('./routes/serviceRoutes');
const professionRoutes = require('./routes/professionRoutes');
const estimateRoutes = require('./routes/estimateRoutes');
const careerRoutes = require('./routes/careerRoutes');
const newsletterRoutes = require('./routes/newsletterRoutes');
const workerRoutes = require('./routes/workerRoutes');
const clientRoutes = require('./routes/clientRoutes');
const paymentRoutes = require('./routes/paymentRoutes');
const shopRoutes = require('./routes/shopRoutes');
const supportRoutes = require('./routes/supportRoutes');

const app = express();

// ── View Engine (EJS) ─────────────────────────────────────────────────────────
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// ── Trust proxy (for correct IP behind Nginx/Heroku/Railway) ─────────────────
app.set('trust proxy', 1);

// ── Security Headers (Helmet) ─────────────────────────────────────────────────
app.use(
  helmet({
    // Content-Security-Policy tuned to what the site actually loads. Everything
    // is same-origin except the Lucide icon SVGs (unpkg) and images we store in
    // Cloudinary, both loaded as <img>. We allow 'unsafe-inline' for
    // scripts/handlers/styles because the admin dashboard uses inline onclick
    // handlers and inline styles — but the real wins remain: no external
    // script/object can be injected, data can only be sent back to our own
    // origin (connect-src 'self' blocks exfiltration), and the app can't be
    // framed (frame-ancestors 'none' → clickjacking defence).
    //
    // res.cloudinary.com is REQUIRED, not optional. Worker profile photos are
    // stored there, and leaving it out silently blanked every one of them in
    // the browser while the mobile app — which has no CSP — showed them fine.
    // That asymmetry is exactly what makes this kind of bug hard to spot: the
    // photo is uploaded successfully, stored correctly, and returned by the
    // API, and only the browser refuses to paint it. If image uploads ever
    // move to another host, this list has to move with them.
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        scriptSrcAttr: ["'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: [
          "'self'", 'data:', 'blob:',
          'https://res.cloudinary.com',     // worker + client profile photos, uploads
          'https://lh3.googleusercontent.com', // Google avatars on accounts created via Google
        ],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        mediaSrc: ["'self'", 'blob:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: [],
      },
    },
    crossOriginEmbedderPolicy: false,
  })
);

// ── CORS ──────────────────────────────────────────────────────────────────────
const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'http://localhost:5000')
  .split(',')
  .map((o) => o.trim());

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (curl, Postman) in development
      if (!origin && process.env.NODE_ENV !== 'production') return callback(null, true);
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
      callback(new Error(`CORS policy: origin ${origin} not allowed`));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);

// ── Global Rate Limiter ───────────────────────────────────────────────────────
// NOTE ON THE LIMIT: this is per IP, and Nigerian mobile carriers put huge
// numbers of subscribers behind carrier-grade NAT — so a single IP here is
// often many real customers, not one. 100/15min was low enough that a busy
// period (or one person's app doing its normal launch fetches) could 429
// genuine traffic. Sensitive endpoints keep their own tighter, purpose-built
// limiters; this one is only a blunt backstop against runaway clients.
const globalLimiter = rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || 900000),
  max: parseInt(process.env.RATE_LIMIT_MAX || 1000),
  message: {
    status: 'fail',
    message: 'Too many requests from this IP. Please try again later.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api', globalLimiter);

// ── HTTP Request Logger ───────────────────────────────────────────────────────
if (process.env.NODE_ENV === 'development') {
  app.use(morgan('dev'));
} else {
  // Stream morgan output through winston
  app.use(
    morgan('combined', {
      stream: { write: (message) => logger.info(message.trim()) },
    })
  );
}

// ── Body Parsers ──────────────────────────────────────────────────────────────
// The Paystack webhook needs its RAW body to verify the signature, so it's
// excluded from the JSON parser and reads the raw Buffer in its own route.
const jsonParser = express.json({ limit: '10kb' }); // Reject very large payloads
app.use((req, res, next) => (req.path === '/api/payments/webhook' ? next() : jsonParser(req, res, next)));
app.use(express.urlencoded({ extended: true, limit: '10kb' }));
app.use(cookieParser());

// ── Data Sanitisation ─────────────────────────────────────────────────────────
app.use(mongoSanitize()); // Prevent NoSQL injection (strips $ and . from input)
app.use(hpp());           // Prevent HTTP parameter pollution

// ── Compression ───────────────────────────────────────────────────────────────
app.use(compression());

/* ── Portal URLs: clean paths, no .html ───────────────────────────────────────
 * The admin and worker portals are plain static HTML in /public, so their
 * natural URLs would be /admin-login.html — which looks unfinished and
 * advertises exactly which files sit on disk. These routes serve the same
 * files from proper paths instead:
 *
 *     /admin                  /worker
 *     /admin/dashboard        /worker/dashboard
 *     /admin/reset-password
 *
 * This block MUST stay above express.static: the static handler would
 * otherwise answer /admin-login.html itself and the redirects below would
 * never run. The old .html paths 301 to the new ones so existing bookmarks,
 * and the links already sitting in people's inboxes, keep working.
 *
 * Note for anyone editing the portal HTML: because /admin/dashboard is nested
 * one level deep, every asset reference in those files must be root-relative
 * ("/admin-dashboard.js", not "admin-dashboard.js"). A relative path would
 * resolve to /admin/admin-dashboard.js and 404.
 */
const PORTAL_PAGES = {
  '/admin': 'admin-login.html',
  '/admin/dashboard': 'admin-dashboard.html',
  '/admin/reset-password': 'admin-reset-password.html',
  // The company bank account's confirmation page, linked from the email sent
  // to ADMIN_EMAIL (siteConfig.LINKS.adminVerifyPaymentAccount).
  '/admin/payment-account/verify': 'admin-verify-account.html',
  '/worker': 'worker-login.html',
  '/worker/dashboard': 'worker-dashboard.html',
};
/* What a shared portal link says under its title. Short, and nothing private. */
const PORTAL_DESC = {
  '/admin': 'EBUTECH staff sign in.',
  '/admin/dashboard': 'EBUTECH staff sign in.',
  '/admin/reset-password': 'Reset your EBUTECH staff password.',
  '/admin/payment-account/verify': 'EBUTECH staff only.',
  '/worker': 'Sign in to your EBUTECH worker account.',
  '/worker/dashboard': 'Your EBUTECH jobs, earnings and payouts.',
};
Object.entries(PORTAL_PAGES).forEach(([urlPath, file]) => {
  app.get(urlPath, (req, res) => {
    // Portals must never be indexed, and must not be cached by a shared proxy.
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'no-cache, private');
    /* The link preview goes in on the way out, so a portal link pasted into
       WhatsApp shows the EBUTECH card rather than a bare favicon. The file
       stays plain HTML; a read failure falls back to sending it as it is. */
    fs.readFile(path.join(__dirname, 'public', file), 'utf8', (err, html) => {
      if (err) return res.sendFile(path.join(__dirname, 'public', file));
      const title = ((/<title>([^<]*)<\/title>/.exec(html) || [])[1] || 'EBUTECH').trim();
      const tags = siteConfig.shareTags({ origin: SITE_ORIGIN, path: urlPath, title, desc: PORTAL_DESC[urlPath] });
      res.type('html').send(html.replace('</head>', `  ${tags}\n</head>`));
    });
  });
});
// Old .html URLs → the clean equivalents (permanent, so they stop being used).
Object.entries(PORTAL_PAGES).forEach(([urlPath, file]) => {
  app.get('/' + file, (req, res) => res.redirect(301, urlPath));
});

// ── Static Files (serve assets — css, js, images — from /public) ─────────────
// Portal HTML also lives here, but is served through the clean-URL routes
// above rather than by its filename.
//
// Caching policy so visitors/admins never have to clear their cache to see an
// update: HTML/JS/CSS are served "no-cache" — the browser keeps a copy but
// revalidates with the server on every load (via ETag), getting an instant
// 304 when nothing changed and the fresh file the moment it does. Images and
// fonts rarely change, so they get a normal 7-day cache.
app.use(express.static(path.join(__dirname, 'public'), {
  etag: true,
  lastModified: true,
  setHeaders: (res, filePath) => {
    if (/\.(html|js|css)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'no-cache');
    } else if (/\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=604800');
    }
  },
}));

// ── Static Files (serve uploaded Service Request attachments) ────────────────
// These are client-supplied files. Stored names always carry a safe,
// mime-derived extension (see middleware/upload.js), and we add X-Content-Type-
// Options: nosniff so a browser can never re-interpret an attachment as HTML/JS
// and execute it in our origin.
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), {
  setHeaders: (res, filePath) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    /* A photo saved on disk (the fallback when Cloudinary is not set up)
       has a unique name that never changes, so a phone may keep it a week
       rather than download it again on every visit to the store. */
    if (/\.(jpe?g|png|webp|gif)$/i.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=604800');
  },
}));

// Server-rendered marketing pages: always revalidate so content updates show
// without a manual cache clear. (Static assets and the API set their own
// caching above/below; only fall through here for rendered HTML pages.)
app.use((req, res, next) => {
  if (req.method === 'GET' && !req.path.startsWith('/api') && !req.path.startsWith('/uploads')) {
    res.setHeader('Cache-Control', 'no-cache');
  }
  next();
});

// Expose the request path and canonical site origin to every rendered view
// (via res.locals) so the shared <head> can emit correct canonical/Open-Graph
// URLs without every route having to pass them in.
// Canonical origin for SEO tags, robots.txt and sitemap.xml. Resolved through
// utils/siteConfig.js so the whole codebase agrees on one domain — see the note
// there about links rotting when each place kept its own copy.
const SITE_ORIGIN = siteConfig.canonicalOrigin();
const { assetVersionOf } = require('./utils/assetVersion');
// One version covering every hero crop/format, so replacing any of them busts
// the cache (images are served with a long cache — see the static config above).
const HERO_FILES = [
  '/images/hero/hero-1.webp', '/images/hero/hero-1.jpg',
  '/images/hero/hero-1-mobile.webp', '/images/hero/hero-1-mobile.jpg',
];
app.use((req, res, next) => {
  res.locals.siteOrigin = SITE_ORIGIN;
  res.locals.currentPath = req.path;
  // The link preview, the same on every page (siteConfig.shareTags).
  res.locals.shareImage = siteConfig.SHARE_IMAGE.path;
  // A route can choose another card by setting res.locals.shareCard first (the store does).
  res.locals.shareTags = (title, desc) => siteConfig.shareTags({
    origin: SITE_ORIGIN, path: req.path, title, desc, image: res.locals.shareCard || siteConfig.SHARE_IMAGE,
  });
  // Official profile URLs for schema.org sameAs — the strongest signal Google
  // has for telling this brand apart from similarly-spelled ones.
  res.locals.socialProfiles = siteConfig.SOCIAL_PROFILES;
  /* Rule 1 reaches the TEMPLATES too. The scroll banner has to choose between
     the guest form and the web app, and a view that hardcoded either path would
     be a fourth copy of "our URLs" — which is the exact drift rule 1 exists to
     stop. One object, every template. */
  res.locals.LINKS = siteConfig.LINKS;
  res.locals.heroVer = assetVersionOf(HERO_FILES);
  // Opened inside the mobile app's own browser: the page is the document only.
  res.locals.inApp = siteConfig.isInApp(req);

  // Whether a client session cookie is present and valid, so the shared nav can
  // show "Account" instead of "Sign in". Cheap: verifies the JWT only, no DB
  // hit — the account page fetches the real details over the API.
  res.locals.isClientAuthed = false;
  res.locals.clientName = '';
  try {
    const t = req.cookies && req.cookies.cjwt;
    if (t) {
      const d = require('jsonwebtoken').verify(t, process.env.JWT_SECRET);
      if (d && d.kind === 'client') {
        res.locals.isClientAuthed = true;
        // Display-only name from the readable `cname` cookie (set at sign-in),
        // so the nav can greet by name without a DB hit. Re-sanitised here since
        // it's rendered — never trust a cookie's contents verbatim.
        const raw = (req.cookies && req.cookies.cname) || '';
        res.locals.clientName = String(raw).replace(/[^\p{L}\s'-]/gu, '').trim().slice(0, 40);
      }
    }
  } catch { /* not signed in, or an expired/tampered cookie — treat as guest */ }

  next();
});

// ── Marketing Site Pages (server-rendered EJS) ────────────────────────────────
// Shared navbar/footer live in views/partials/ and are included on every page,
// so they only ever need to be edited in one place.
const PAGES = {
  home: {
    view: 'pages/home',
    // Titles/descriptions lead with what the visitor can DO, not with what the
    // company is — this text is the link preview on WhatsApp/Telegram and the
    // snippet in Google, and "book a verified electrician" earns a tap in a way
    // that "trusted solutions company" does not. Descriptions are kept near
    // 155 characters so Google doesn't truncate them mid-sentence.
    // TWO THINGS NOW: hire a professional, and buy what EBUTECH makes. The
    // title stays under ~65 characters so Google shows all of it.
    title: 'EBUTECH | Hire Verified Technicians & Buy Solar Tanks in Nigeria',
    desc: 'Hire a verified electrician, plumber, solar or CCTV technician in minutes, or order EBUTECH solar tanks and solar panels, made in Nigeria and delivered to your door.',
  },
  about: {
    view: 'pages/about',
    title: 'About Us | EBUTECH Global Hub Innovation',
    desc: 'EBUTECH Global Hub Innovation is a Nigerian services company where homes and businesses book and hire verified professionals, electricians, plumbers, technicians, cleaners and artisans. Learn about our mission, vision and values.',
  },
  workforce: {
    view: 'pages/workforce',
    title: 'Hire Professionals | EBUTECH Global Hub Innovation',
    desc: 'Hire verified engineers, technicians, artisans, and skilled professionals on demand, available across Nigeria with rapid response.',
  },
  'join-workforce': {
    view: 'pages/join-workforce',
    title: 'Become an EBUTECH Professional | Join Our Verified Workforce',
    desc: 'Apply to join EBUTECH\'s verified workforce. Skilled engineers, technicians, and tradespeople can submit their CV and complete our professional screening to work on quality projects across Nigeria.',
  },
  apply: {
    view: 'pages/apply',
    title: 'Apply | Become an EBUTECH Professional',
    desc: 'Complete your application to join EBUTECH\'s verified workforce, step by step.',
  },
  services: {
    view: 'pages/services',
    title: 'Hire an Electrician, Plumber, Solar or CCTV Technician | EBUTECH',
    desc: 'Book a verified electrician, plumber, AC, solar, CCTV, painter or cleaner near you in Nigeria. Pick the service you need and get matched with a trusted professional in minutes.',
  },
  industries: {
    view: 'pages/industries',
    title: 'Industries We Serve | EBUTECH Global Hub Innovation',
    desc: 'Healthcare, commercial, residential, industrial, hospitality, government, and more. EBUTECH serves every sector across Nigeria.',
  },
  'why-us': {
    view: 'pages/why-us',
    title: 'Why EBUTECH | EBUTECH Global Hub Innovation',
    desc: 'Why thousands trust EBUTECH, verified professionals, fast response, transparent pricing, and corporate-quality service delivery.',
  },
  contact: {
    view: 'pages/contact',
    title: 'Contact Us | EBUTECH Global Hub Innovation',
    desc: 'Get in touch with EBUTECH Global Hub Innovation. Call, WhatsApp, or email our customer care team.',
  },
  'book-a-service': {
    view: 'pages/book-a-service',
    title: 'Book a Verified Professional Near You | EBUTECH Nigeria',
    desc: 'Tell us what you need, electrical, plumbing, solar, CCTV, AC or cleaning, and we match you with a verified professional near you, usually within 24 hours. Track them to your door and pay securely.',
  },
  'our-professionals': {
    view: 'pages/our-professionals',
    title: 'Hire Verified Engineers, Technicians & Artisans | EBUTECH',
    desc: 'Every EBUTECH professional is identity-checked, skills-screened and reviewed before they work for you. See how we verify the engineers, technicians and artisans you hire in Nigeria.',
  },
  residential: {
    view: 'pages/residential',
    title: 'Hire Home Service Professionals in Nigeria | EBUTECH',
    desc: 'Hire verified professionals for your home in Nigeria, electricians, plumbers, AC and solar technicians, cleaners, security, and household staff like personal chefs and drivers.',
  },
  commercial: {
    view: 'pages/commercial',
    title: 'Commercial Services | EBUTECH Global Hub Innovation',
    desc: 'Services for shops, offices, hotels, and restaurants, fit-out, cleaning, security, maintenance, and hospitality staff.',
  },
  institutions: {
    view: 'pages/institutions',
    title: 'Services for Institutions | EBUTECH Global Hub Innovation',
    desc: 'Reliable service for schools, churches, hospitals, and estates, power, security, water systems, cleaning, and maintenance.',
  },
  business: {
    view: 'pages/business',
    title: 'EBUTECH for Business | Work With Us',
    desc: 'Work with EBUTECH, become a verified worker, register your service business, or partner with us on projects and contracts.',
    mode: 'business',
  },
  'business-register': {
    view: 'pages/business-register',
    title: 'Register Your Business | EBUTECH for Business',
    desc: 'List your service business on EBUTECH to reach new customers, win bigger jobs, and grow under a trusted brand.',
    mode: 'business',
  },
  'business-partnerships': {
    view: 'pages/business-partnerships',
    title: 'Partnerships | EBUTECH for Business',
    desc: 'Partner with EBUTECH to deliver projects, contracts, and workforce supply at scale with a vetted network of professionals.',
    mode: 'business',
  },
  privacy: {
    view: 'pages/privacy',
    title: 'Privacy Policy | EBUTECH Global Hub Innovation',
    desc: 'How EBUTECH Global Hub Innovation collects, uses, and protects your information.',
  },
  terms: {
    view: 'pages/terms',
    title: 'Terms & Conditions | EBUTECH Global Hub Innovation',
    desc: 'The terms that govern your use of the EBUTECH website, app, and services.',
  },
  'refund-policy': {
    view: 'pages/refund-policy',
    title: 'Cancellation & Refund Policy | EBUTECH Global Hub Innovation',
    desc: 'When you can cancel an EBUTECH booking, when a charge applies, and how refunds are handled.',
  },
  support: {
    view: 'pages/support',
    title: 'EBUTECH Support: Help Center | EBUTECH Global Hub Innovation',
    desc: 'Answers about bookings, payments, EBUTECH STORE orders and your account, and a chat with the EBUTECH team.',
  },
  'payment-safety': {
    view: 'pages/payment-safety',
    title: 'Payment Safety | EBUTECH Global Hub Innovation',
    desc: 'Always pay EBUTECH, never an individual. How to spot payment fraud and what to do about it.',
  },
  receipt: {
    view: 'pages/receipt',
    title: 'Payment Receipt | EBUTECH Global Hub Innovation',
    desc: 'Your EBUTECH payment receipt.',
  },
  'community-standards': {
    view: 'pages/community-standards',
    title: 'Community Standards | EBUTECH Global Hub Innovation',
    desc: 'What clients and professionals on EBUTECH can expect from each other, and what is never acceptable.',
  },
  'worker-agreement': {
    view: 'pages/worker-agreement',
    title: 'Worker Agreement | EBUTECH Global Hub Innovation',
    desc: 'The terms of working as an EBUTECH professional: how the worker system works, conduct rules, payment, safety, and account security.',
  },
};

function renderPage(key) {
  const meta = PAGES[key];
  return (req, res) => {
    res.render(meta.view, {
      title: meta.title,
      desc: meta.desc,
      active: key,
      mode: meta.mode || 'personal',
    });
  };
}

app.get(['/', '/home'], renderPage('home'));
app.get('/about', renderPage('about'));
// "Become a Worker" is the Business-side worker-application flow, so both the
// landing and the wizard render in Business mode with the "become-worker" nav
// item highlighted.
app.get('/join-workforce', (req, res) => {
  res.render(PAGES['join-workforce'].view, { title: PAGES['join-workforce'].title, desc: PAGES['join-workforce'].desc, active: 'become-worker', mode: 'business' });
});
// The application wizard runs in FOCUS MODE: `bodyClass` strips the site nav,
// hero and footer so an applicant filling eleven steps of forms sees the form
// and nothing else. The wizard renders its own slim bar with the way out.
app.get('/apply', (req, res) => {
  res.render(PAGES.apply.view, {
    title: PAGES.apply.title, desc: PAGES.apply.desc,
    active: 'become-worker', mode: 'business', bodyClass: 'focus-mode',
  });
});
// Services is a rich display page rendered from the master service catalogue
// (the same list the Contact form uses), so it always matches what clients can
// actually request. It is display-only — no admin management is attached to it.
app.get('/services', (req, res) => {
  const serviceCatalogue = require('./utils/serviceCatalogueData');
  const slugify = (s) => String(s).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  // Catalogue is Category → Service (the middle "group" layer was removed).
  const catalogue = serviceCatalogue.map((cat) => ({
    ...cat,
    slug: slugify(cat.name),
    services: cat.services || [],
    serviceCount: (cat.services || []).length,
  }));
  res.render(PAGES.services.view, {
    title: PAGES.services.title,
    desc: PAGES.services.desc,
    active: 'services',
    catalogue,
  });
});
app.get('/industries', renderPage('industries'));
app.get('/contact', renderPage('contact'));

// ── Personal experience: audience + booking pages ────────────────────────────
app.get('/residential', renderPage('residential'));
app.get('/commercial', renderPage('commercial'));
app.get('/institutions', renderPage('institutions'));
app.get('/book-a-service', (req, res) => {
  const meta = PAGES['book-a-service'];
  const allowed = ['residential', 'commercial', 'institutions', 'general'];
  const segment = allowed.includes(req.query.segment) ? req.query.segment : 'general';
  // The audience is all the page needs to know. Which categories that audience
  // sees is decided by the catalogue itself — GET /api/services/tree?segment=…
  // — because it is data an admin edits, not a list baked into a deploy.
  res.render(meta.view, { title: meta.title, desc: meta.desc, active: 'book-a-service', mode: 'personal', segment });
});
app.get('/our-professionals', renderPage('our-professionals'));

// ── Client account pages (email + password, or Google) ───────────────────────
// Thin server-rendered shells; the forms talk to the existing /api/client/auth
// endpoints over the same-origin `cjwt` cookie. noindex — these are personal
// pages, not marketing surface.
//
// Sign-in, sign-up, forgot-password and verify-email are deliberately OPEN —
// somebody who cannot get in has to be able to reach them. `/account` is not;
// see the note on its route below.
const { requireClientPage } = require('./middleware/clientAuth');
const clientPage = (view, title, desc, active) => (req, res) =>
  res.render(view, {
    title, desc, active, mode: 'personal', noindex: true,
    // Only offer "Continue with Google" when the web OAuth client is actually
    // configured — same flag the app reads from /api/app-config. Hiding it beats
    // showing a button that can only bounce back with an error.
    googleEnabled: require('./controllers/clientAuthController').googleOAuthEnabled(),
  });

/* ALREADY SIGNED IN: straight on, not the form again. A client who taps
   Sign in from the main site, or opens an old /login bookmark, used to be
   shown the sign-in form over a session that was already valid. They go to
   where they were headed (`next`, our own paths only) or their account. */
function signedInGoesOn(req, res, next) {
  const { hasClientSession: signedIn } = require('./middleware/clientAuth');
  if (!signedIn(req)) return next();
  const want = String(req.query.next || '');
  return res.redirect(302, /^\/(?![\/\\])/.test(want) ? want : siteConfig.LINKS.account);
}
app.get('/login', signedInGoesOn, clientPage(
  'pages/login', 'Sign in | EBUTECH', 'Sign in to your EBUTECH account.', 'login'));
app.get('/create-account', signedInGoesOn, clientPage(
  'pages/create-account', 'Create your account | EBUTECH',
  'Create an EBUTECH account to book verified professionals and track your jobs.', 'create-account'));
app.get('/forgot-password', clientPage(
  'pages/forgot-password', 'Reset your password | EBUTECH', 'Reset your EBUTECH password.', 'login'));
app.get('/verify-email', clientPage(
  'pages/verify-email', 'Verify your email | EBUTECH', 'Confirm your EBUTECH email address.', 'login'));
/* ⚠️  GATED BEFORE RENDER, and that is the whole point.
   `/account` is the signed-in web app, and it used to be served to anybody:
   the HTML rendered, the shell painted, and account-page.js then called
   /api/client/auth/me and redirected to /login when it failed. So a stranger
   opening the link SAW THE INSIDE OF THE APP — the shell, the tabs, the empty
   EBUPAY card, the booking screens — for as long as that round trip took. On a
   slow connection that is a second of somebody else's account furniture, and on
   a throttled one it never redirected at all.

   No client-side check can fix that: the content it is hiding has already been
   sent. `requireClientPage` verifies the token's SIGNATURE and redirects to
   sign-in before `res.render`, so an unauthenticated request receives a
   redirect and no markup at all. See middleware/clientAuth.js. */
app.get('/account', requireClientPage, clientPage(
  'pages/account', 'My account | EBUTECH', 'Your EBUTECH account, bookings and saved addresses.', 'account'));

/* THE PUBLIC SHOP. The same shell and the same account-page.js, drawn in
   GUEST mode for somebody who is not signed in: the shop, a product and the
   basket, with Sign in and Create account where the tabs and the bell would
   be, and nothing else of the account (no tabs, no bookings, no EBUPAY). The
   catalogue and the quote are already public API; the basket lives in the
   browser. Placing an order sends them to sign in and back to the basket.

   This does NOT reopen what the gate on /account closed: that gate exists so
   a stranger never sees account furniture, and the guest shell draws none.
   A signed-in client who lands here is moved to the account's own shop by
   the page itself, because only the browser knows the #/product they asked
   for. */
const { hasClientSession } = require('./middleware/clientAuth');
/* /shop WAS this page's address before the shop became EBUTECH STORE. It
   is in links already shared, so it 301s, carrying any query along. */
app.get('/shop', (req, res) => {
  const q = req.originalUrl.indexOf('?');
  res.redirect(301, siteConfig.LINKS.shop + (q === -1 ? '' : req.originalUrl.slice(q)));
});
/* THE STORE IS INDEXED NOW (utils/storeSeo.js). It rendered through the
   account shell, whose head always said noindex, and every product lived
   behind a # a crawler never reads, so the store had never been in Google.
   A guest's /store, and each product at /store/<slug>, now carry an index
   robots line, a canonical URL, schema.org data (the products, each with its
   price and stock) and a plain copy of the page in <noscript>. A signed-in
   client's copy stays noindex: it is the same page with an account around it. */
const storeSeo = require('./utils/storeSeo');
function storePage(req, res, page) {
  const guest = !hasClientSession(req);
  res.locals.shareCard = siteConfig.SHARE_IMAGE_STORE;
  res.render('pages/account', {
    title: page.title, desc: page.desc,
    active: 'shop', mode: 'personal', noindex: !guest, guest,
    seo: guest ? page.seo : null,
    googleEnabled: require('./controllers/clientAuthController').googleOAuthEnabled(),
  });
}
app.get(siteConfig.LINKS.shop, async (req, res) => {
  storePage(req, res, storeSeo.storeLocals(await storeSeo.listedProducts(), SITE_ORIGIN));
});
/* One product, at an address of its own. The page is the store, opened on
   that product (account-page.js reads the path). An unknown or withdrawn
   product is a real 404, so no dead product lingers in an index. */
app.get(siteConfig.LINKS.shop + '/:slug', async (req, res, next) => {
  const slug = String(req.params.slug || '').toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return next();
  const p = (await storeSeo.listedProducts()).find((x) => x.slug === slug);
  if (!p) return next();
  storePage(req, res, storeSeo.productLocals(p, SITE_ORIGIN));
});

// Friendly entry point for the worker portal (the static login page).
// (/worker and /worker/dashboard are served by the portal routes above.)

// Public booking-status tracker (client enters/opens their reference code).
app.get('/track', (req, res) => {
  res.render('pages/track', {
    title: 'Track Your Booking | EBUTECH Global Hub Innovation',
    desc: 'Check the status of your EBUTECH service request with your booking reference code.',
    active: '',
    mode: 'personal',
  });
});

// ── Business experience (separate site version) ──────────────────────────────
app.get('/business', renderPage('business'));
// active keys match the Business nav link keys so the current page highlights.
// "Register a Business" is still under development and turned off for now.
// The links are visually muted in the UI; guard the route too so a direct
// URL visit lands back on the business hub rather than an unfinished page.
app.get('/business/register', (req, res) => res.redirect(302, '/business'));
app.get('/business/partnerships', (req, res) => {
  const m = PAGES['business-partnerships'];
  res.render(m.view, { title: m.title, desc: m.desc, active: 'partnerships', mode: 'business' });
});
app.get('/business/contact', (req, res) => {
  const m = PAGES.contact;
  res.render(m.view, { title: m.title, desc: m.desc, active: 'contact', mode: 'business' });
});

// "Hire Professionals" + "Why EBUTECH" were merged into "Our Professionals";
// keep the old URLs working by redirecting them.
app.get(['/workforce', '/why-us'], (req, res) => res.redirect(301, '/our-professionals'));

/* Legacy URLs that are still live in the wild — old app builds, old emails,
 * anything already indexed. Each 301s to the page that replaced it, so a link
 * we changed years ago never dead-ends on a 404.
 *
 * /careers in particular shipped inside an early mobile build pointing at the
 * old Render subdomain, and that build cannot be corrected retroactively — so
 * this redirect is load-bearing, not decorative. Don't remove it. */
app.get(['/careers', '/career', '/jobs', '/vacancies', '/become-a-professional'],
  (req, res) => res.redirect(301, '/join-workforce'));
app.get(['/apply-now', '/application'], (req, res) => res.redirect(301, '/apply'));
app.get(['/book', '/request-a-service', '/get-a-quote'], (req, res) => res.redirect(301, '/book-a-service'));
app.get(['/tracking', '/track-booking'], (req, res) => res.redirect(301, '/track'));
/* /support WAS a redirect to /contact, from before there was a Help Center.
   Registered ahead of the Help Center's own route, it answered first and the
   page could never be reached. /support is the Help Center now (below);
   /help, the other name people type, goes to it. */
app.get(['/help', '/help-center', '/faq'], (req, res) => res.redirect(301, siteConfig.LINKS.support));
app.get('/privacy', renderPage('privacy'));
app.get('/terms', renderPage('terms'));
app.get('/refund-policy', renderPage('refund-policy'));
app.get('/payment-safety', renderPage('payment-safety'));
/* EBUTECH Support's public Help Center (docs/SUPPORT-PLAN.md). The answers
   are the published "public" articles, rendered here so they are indexable
   and readable without JavaScript; never fatal if the database is slow. */
app.get(siteConfig.LINKS.support, async (req, res) => {
  const meta = PAGES.support;
  const TOPICS = [['orders', 'Orders and delivery'], ['payments', 'Payments and EBUPAY'],
    ['bookings', 'Bookings and services'], ['account', 'Account and security'], ['safety', 'Safety']];
  let rows = [];
  try {
    rows = await require('./utils/supportService').articlesFor('public');
  } catch (e) { rows = []; }
  if (!rows.length) rows = require('./utils/supportArticlesSeed').filter((a) => a.audience.includes('public'));
  const { hours } = require('./utils/supportKnowledge');
  res.render(meta.view, {
    title: meta.title, desc: meta.desc, active: 'support', mode: 'personal',
    topics: TOPICS.map(([key, title]) => ({ key, title, items: rows.filter((a) => a.category === key) })).filter((t) => t.items.length),
    hoursLine: hours().line,
    chatUrl: siteConfig.LINKS.accountSupport,
    whatsapp: siteConfig.SUPPORT.whatsapp,
  });
});
app.get('/community-standards', renderPage('community-standards'));
app.get('/worker-agreement', renderPage('worker-agreement'));
// Old/alternate paths a link might use → the canonical one.
app.get(['/worker-terms', '/professional-agreement', '/worker-agreement.html'], (req, res) => res.redirect(301, '/worker-agreement'));
// Shareable receipt for a paid job: /receipt?code=EBU-XXXXXX (noindex).
app.get('/receipt', (req, res) => {
  res.render('pages/receipt', {
    title: PAGES.receipt.title, desc: PAGES.receipt.desc,
    active: 'receipt', mode: 'personal', noindex: true,
  });
});
// Common alternate spellings people (and app stores) try.
app.get(['/legal', '/legal/privacy'], (req, res) => res.redirect(301, '/privacy'));
app.get(['/terms-and-conditions', '/legal/terms'], (req, res) => res.redirect(301, '/terms'));
app.get(['/privacy-policy', '/privacy-notice'], (req, res) => res.redirect(301, '/privacy'));
app.get(['/refunds', '/cancellation-policy'], (req, res) => res.redirect(301, '/refund-policy'));

/**
 * GET /api/app-config   ← the mobile app's remote config
 *
 * The app must NEVER hardcode a URL. It fetches this once at launch (cache the
 * result, fall back to the cached copy offline) and uses whatever comes back.
 *
 * This exists because hardcoded links rot silently: an early app build pointed
 * at `<render-subdomain>/careers`, and both the domain and that page are long
 * gone — but the app kept sending people there, and only a new app-store
 * release could have fixed it. Now a path changes in utils/siteConfig.js and
 * every client is correct on their next launch.
 *
 * Read links by KEY (`links.joinWorkforce`), never by copying the string.
 */
app.get('/api/app-config', (req, res) => {
  res.status(200).json({
    status: 'success',
    data: {
      // Bump when the shape changes in a way clients must notice.
      configVersion: 1,
      updatedAt: '2026-08-03',
      origin: siteConfig.canonicalOrigin(req),
      apiBaseUrl: siteConfig.canonicalOrigin(req),
      googleClientId: process.env.GOOGLE_CLIENT_ID || null,

      // Every public destination, absolute and ready to open.
      links: siteConfig.absoluteLinks(req),

      /* THE PLATFORM FEE BANDS, so a worker can watch the total add up as they
         type rather than finding out what they billed after they billed it.
         Served rather than hardcoded in either client for the obvious reason:
         two copies of a percentage is how a worker is shown one figure and a
         client is charged another.

         THE PREVIEW IS NEVER THE CHARGE. Whatever a client computes from these
         is a courtesy; the server recomputes the fee and the total from the
         two figures the worker submits (utils/platformFee.js) and stores its
         own answer. A client that is out of date shows a stale preview and
         still bills correctly. */
      pricing: {
        currency: 'NGN',
        // Highest floor first, the same order the server evaluates them in.
        platformRates: platformRates.map((b) => ({ from: b.from, rate: b.rate })),
        /* THE CURRENT RULE, for builds that know it: `rate` of the whole
           subtotal (service fee + materials + equipment), never more than
           `capNaira`. `platformRates` above stays for older builds. */
        platformFee: { rate: platformRate(), capNaira: PLATFORM_CAP_NAIRA, base: 'subtotal' },
      },

      /* THE CURRENCIES a worker's earnings can be shown in (utils/fxRates.js):
         each with its rate per US dollar, at a public market rate. The
         earnings stay worked out in dollars; a converted figure is "≈". */
      currencies: require('./utils/fxRates').view(),

      legal: siteConfig.LEGAL_DOCS.map((d) => ({
        key: d.key,
        title: d.title,
        url: siteConfig.url(siteConfig.LINKS[d.link], req),
      })),

      support: {
        email: siteConfig.SUPPORT.email,
        phone: siteConfig.SUPPORT.phone,
        whatsapp: siteConfig.SUPPORT.whatsapp,
        address: siteConfig.SUPPORT.address,
        companyName: siteConfig.SUPPORT.companyName,
      },

      // Server-controlled switches, so a feature can be turned off for every
      // client without an app release.
      features: {
        clientAccounts: true,
        // Email + password is the primary sign-in for app accounts.
        emailAuth: true,
        // Email verification is built: the app shows the verify banner + screen
        // and gates booking on it. (NEW-12)
        clientEmailVerify: true,
        push: String(process.env.PUSH_ENABLED || '').toLowerCase() !== 'false',
        payments: Boolean(process.env.PAYSTACK_SECRET_KEY),
        sms: Boolean(process.env.TERMII_API_KEY),
        workerEmailGate: true,
        // Flips to true once the *browser-mediated* Google flow is fully
        // configured (web client id + secret). The app reads this to show the
        // "Continue with Google" button — until then it stays hidden, so nobody
        // taps a button that would dead-end on an unconfigured /start.
        googleSignIn: require('./controllers/clientAuthController').googleOAuthEnabled(),
        // EBUTECH Support: the in-app Help Center and chat (docs/SUPPORT-PLAN.md).
        // Off here means the apps fall back to WhatsApp and email.
        support: String(process.env.SUPPORT_CHAT || '').toLowerCase() !== 'off',
        liveTracking: false, // Phase 7, not built yet
      },

      // Which Google pieces are configured. Booleans only — never the values.
      // Exists because "googleSignIn: false" alone is undebuggable: it can't
      // tell you *which* env var is missing, so a mistyped name looks exactly
      // like a broken feature. The app's connection test surfaces this.
      diagnostics: {
        googleClientIdSet: Boolean(
          (process.env.GOOGLE_OAUTH_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '').trim()
        ),
        googleClientSecretSet: Boolean(
          (process.env.GOOGLE_OAUTH_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || '').trim()
        ),
        emailConfigured: require('./utils/email').emailEnabled(),
      },

      // Soft/hard upgrade prompts. `minSupportedVersion` is the version below
      // which the app should block and force an update.
      app: {
        minSupportedVersion: '1.0.0',
        latestVersion: '1.0.0',
        storeUrls: { ios: null, android: null },
      },
    },
  });
});

/**
 * GET /api/legal
 * Kept as-is for the app's Account → Legal section. /api/app-config carries the
 * same documents plus everything else; this stays so an older build keeps
 * working.
 */
app.get('/api/legal', (req, res) => {
  res.status(200).json({
    status: 'success',
    data: {
      updatedAt: '2026-08-03',
      documents: siteConfig.LEGAL_DOCS.map((d) => ({
        key: d.key,
        title: d.title,
        url: siteConfig.url(siteConfig.LINKS[d.link], req),
      })),
      support: {
        email: siteConfig.SUPPORT.email,
        phone: siteConfig.SUPPORT.phone,
        whatsapp: siteConfig.SUPPORT.whatsapp,
      },
    },
  });
});

// ── SEO: robots.txt + sitemap.xml (generated with the live origin) ────────────
// Each page carries a priority + change frequency so crawlers spend their
// budget on the pages that matter most.
const SEO_PAGES = [
  { path: '/',                       priority: '1.0', freq: 'weekly' },  // canonical home (/home points here)
  { path: '/services',               priority: '0.9', freq: 'weekly' },
  { path: '/book-a-service',         priority: '0.9', freq: 'weekly' },
  { path: '/residential',            priority: '0.8', freq: 'weekly' },
  { path: '/commercial',             priority: '0.8', freq: 'weekly' },
  { path: '/institutions',           priority: '0.8', freq: 'weekly' },
  { path: '/our-professionals',      priority: '0.8', freq: 'monthly' },
  { path: '/business',               priority: '0.8', freq: 'monthly' },
  { path: '/about',                  priority: '0.6', freq: 'monthly' },
  { path: '/contact',                priority: '0.6', freq: 'monthly' },
  { path: '/join-workforce',         priority: '0.7', freq: 'monthly' },
  { path: '/apply',                  priority: '0.6', freq: 'monthly' },
  { path: '/business/partnerships',  priority: '0.6', freq: 'monthly' },
  { path: '/track',                  priority: '0.4', freq: 'monthly' },
  { path: '/payment-safety',         priority: '0.5', freq: 'monthly' },
  { path: '/support',                priority: '0.6', freq: 'weekly' },
  { path: siteConfig.LINKS.shop,      priority: '0.9', freq: 'weekly' },   // EBUTECH STORE, public and indexed
  { path: '/community-standards',    priority: '0.4', freq: 'yearly' },
  { path: '/worker-agreement',       priority: '0.4', freq: 'yearly' },
  { path: '/privacy',                priority: '0.3', freq: 'yearly' },
  { path: '/terms',                  priority: '0.3', freq: 'yearly' },
  { path: '/refund-policy',          priority: '0.3', freq: 'yearly' },
];
app.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(
    'User-agent: *\n' +
    'Allow: /\n' +
    'Disallow: /admin\n' +
    'Disallow: /worker\n' +
    'Disallow: /receipt\n' +
    'Disallow: /api/\n' +
    'Disallow: /uploads/\n\n' +
    `Sitemap: ${SITE_ORIGIN}/sitemap.xml\n`
  );
});
app.get('/sitemap.xml', async (req, res) => {
  const today = new Date().toISOString().split('T')[0];
  /* Every listed product, at its own address, dated by its last edit, so a
     price change is re-read rather than waiting for a crawl to happen by. */
  const products = (await storeSeo.listedProducts()).map((p) => ({
    path: storeSeo.productPath(p.slug), priority: '0.7', freq: 'weekly',
    lastmod: p.updatedAt ? new Date(p.updatedAt).toISOString().split('T')[0] : today,
  }));
  const urls = SEO_PAGES.concat(products).map((p) =>
    `  <url>\n    <loc>${SITE_ORIGIN}${p.path}</loc>\n    <lastmod>${p.lastmod || today}</lastmod>\n` +
    `    <changefreq>${p.freq}</changefreq>\n    <priority>${p.priority}</priority>\n  </url>`
  ).join('\n');
  res.type('application/xml').send(
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`
  );
});

// ── API Routes ────────────────────────────────────────────────────────────────
app.use('/api/contact', contactRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/testimonials', testimonialRoutes);
app.use('/api/site-content', siteContentRoutes); // Public CMS content for the main website
app.use('/api/services', serviceRoutes); // Public Service Catalogue (Category → Group → Specific Service)
app.use('/api/professions', professionRoutes); // Public profession list (worker application form, app)
/* The price grid's public half: which building types exist, and what a
   selection costs in one of them. Separate from /api/services because it is a
   different question — the catalogue says what EBUTECH sells, this says what
   it costs — and because every booking surface reads it, so it gets a mount of
   its own rather than hiding under the catalogue. See utils/estimator.js. */
app.use('/api', estimateRoutes);
app.use('/api/careers', careerRoutes);   // Public "Become an EBUTECH Professional" applications
app.use('/api/subscribe', newsletterRoutes); // Public footer newsletter signups
app.use('/api/worker', workerRoutes); // Worker portal: auth + job lifecycle
app.use('/api/client', clientRoutes); // Client accounts (app): OTP auth, bookings, addresses
app.use('/api/payments', paymentRoutes); // Paystack: webhook + client pay status
/* The EBUTECH shop: EBUTECH's own products (the solar tank first). The
   catalogue and the quote are public; orders are behind the client session.
   The admin half is under /api/admin/shop. See controllers/shopController. */
app.use('/api/shop', shopRoutes);
app.use('/api/support', supportRoutes); // EBUTECH Support: public Help Center articles + hours

// ── Keep-alive ping ───────────────────────────────────────────────────────────
// Ultra-light endpoint for uptime pingers (UptimeRobot/cron-job.org) to keep the
// free Render instance awake. No DB, no JSON build — just an instant 200 "pong".
app.get('/api/ping', (req, res) => {
  res.type('text/plain').status(200).send('pong');
});

// ── Arrival QR image (signed; only the client's emailed link works) ──────────
const arrivalQr = require('./utils/arrivalQr');
const { RATES: platformRates, platformRate, CAP_NAIRA: PLATFORM_CAP_NAIRA } = require('./utils/platformFee');
// The display exchange rates refresh in the background (never blocks a request).
require('./utils/fxRates').start();
app.get('/api/qr/arrival/:id', async (req, res) => {
  try {
    if (!/^[a-f\d]{24}$/i.test(req.params.id) || !arrivalQr.verify(req.params.id, req.query.t)) {
      return res.status(403).end();
    }
    const ContactInquiry = require('./models/ContactInquiry');
    const job = await ContactInquiry.findById(req.params.id).select('+arrival.code');
    if (!job || !job.arrival || !job.arrival.code || job.arrival.validatedAt) return res.status(404).end();
    const buf = await arrivalQr.png(job.arrival.code);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(buf);
  } catch (e) {
    res.status(500).end();
  }
});

// ── Health Check ──────────────────────────────────────────────────────────────
// Render polls this as `healthCheckPath` (see render.yaml). A single 5xx from a
// health probe is enough for the load balancer to stop routing traffic to the
// container, so this endpoint must NEVER go red just because a downstream
// dependency wobbled — the app-not-reachable outage the user then sees is far
// worse than a brief unhandled DB error on the one endpoint that needed Mongo.
//
// The rule: 200 whenever this Node process is up and answering. The DB state
// is reported in the body for anyone (dashboard, ops) who cares — mongoose
// auto-reconnects on its own, and endpoints that actually query Mongo will
// error out cleanly through the app's error handler if the connection is
// down when they run.
//
// We also actually PING mongo (not just check readyState) so a browser call to
// this endpoint doubles as a live diagnostic: readyState can lie briefly during
// SDAM topology changes, but `db.admin().ping()` is the driver's own "am I
// alive?" and its latency tells us whether Atlas is slow or fine. The ping is
// wrapped in a short timeout so a truly broken connection can't stall the
// probe itself.
// ── Universal Links / App Links ──────────────────────────────────────────────
// These two files are how iOS and Android decide that ebutechglobal.com links
// may open the EBUTECH app instead of a browser. That is what lets a payment
// email link to OUR domain and still land the customer in the app, which is the
// whole point: the email never carries a payment-provider link, so a spoofed
// "pay now" mail has nothing legitimate to imitate.
//
// Both are served from env so a signing-certificate change never needs a code
// deploy. Until IOS_APP_ID / ANDROID_CERT_SHA256 are set the routes 404, which
// simply means the OS falls back to opening the website — nothing breaks.
app.get('/.well-known/apple-app-site-association', (req, res) => {
  const appId = String(process.env.IOS_APP_ID || '').trim(); // "<TEAMID>.com.ebutech.app"
  if (!appId) return res.status(404).json({ status: 'fail', message: 'Not configured.' });
  // Must be served as JSON, with no .json extension and no redirect.
  res.type('application/json').json({
    applinks: {
      details: [{ appID: appId, paths: ['/track', '/track?*', '/booking/*'] }],
    },
  });
});

app.get('/.well-known/assetlinks.json', (req, res) => {
  // Comma-separated so a release key and an upload key can both be listed.
  const fps = String(process.env.ANDROID_CERT_SHA256 || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  if (!fps.length) return res.status(404).json({ status: 'fail', message: 'Not configured.' });
  res.type('application/json').json([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: process.env.ANDROID_PACKAGE || 'com.ebutech.app',
      sha256_cert_fingerprints: fps,
    },
  }]);
});

/**
 * POST /api/health — the app's connectivity probe.
 *
 * The in-app diagnostics need to prove that a *POST* (not just a GET) reaches
 * the API, because the two fail differently: a redirect or a proxy can drop a
 * POST body while GETs sail through, which is exactly the bug that once made
 * sign-up hang. It used to probe /api/client/auth/register with a junk email,
 * which worked but spent the real sign-up rate limit — so a user running
 * diagnostics a few times could lock themselves out of actually registering.
 * This endpoint costs nothing, touches no account, and shares no limiter.
 */
app.post('/api/health', (req, res) => {
  res.status(200).json({ status: 'success', method: 'POST', ok: true });
});

app.get('/api/health', async (req, res) => {
  const mongoose = require('mongoose');
  const states = { 0: 'disconnected', 1: 'connected', 2: 'connecting', 3: 'disconnecting' };
  const readyState = mongoose.connection.readyState;

  let dbPingOk = false;
  let dbPingMs = null;
  let dbPingError = null;
  if (readyState === 1 && mongoose.connection.db) {
    const started = Date.now();
    try {
      await Promise.race([
        mongoose.connection.db.admin().ping(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('ping timeout after 2000ms')), 2000)),
      ]);
      dbPingOk = true;
      dbPingMs = Date.now() - started;
    } catch (err) {
      dbPingError = err.message;
      dbPingMs = Date.now() - started;
    }
  }

  // Health responses must not be cached — a stale 200 from a proxy would mask
  // a real outage, and a stale 503 from an earlier bug would keep traffic
  // held after the process recovered.
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');

  res.status(200).json({
    status: dbPingOk ? 'success' : 'degraded',
    message: 'EBUTECH API is running',
    db: states[readyState] || 'unknown',
    dbConnected: readyState === 1,
    dbPingOk,
    dbPingMs,
    dbPingError,
    uptimeSeconds: Math.floor(process.uptime()),
    environment: process.env.NODE_ENV,
    timestamp: new Date().toISOString(),
  });
});

// ── 404 Fallback (this is a multi-page site, not a SPA) ───────────────────────
// If express.static and the page routes above didn't match, render the
// branded 404 page.
app.get('*', (req, res, next) => {
  // Don't intercept API routes
  if (req.originalUrl.startsWith('/api')) {
    return next(new AppError(`Cannot ${req.method} ${req.originalUrl}`, 404));
  }
  res.status(404).render('pages/404', {
    title: 'Page Not Found | EBUTECH Global Hub Innovation',
    desc: 'The page you are looking for could not be found.',
    active: '',
    noindex: true,
  });
});

// ── 404 for unmatched API routes ──────────────────────────────────────────────
app.use('/api/*', (req, res, next) => {
  next(new AppError(`Cannot find ${req.originalUrl} on this server`, 404));
});

// ── Global Error Handler ──────────────────────────────────────────────────────
app.use(errorHandler);

module.exports = app;
