// server.js
// Entry point – load env, connect DB, start HTTP server

'use strict';

// Load environment variables FIRST (before any other imports)
require('dotenv').config();

// Validate the security-critical environment BEFORE anything else loads or
// connects. A missing/weak JWT_SECRET would otherwise let the app run with
// crypto fallbacks that are published in this repo — see utils/validateEnv.js.
const validateEnv = require('./utils/validateEnv');
if (!validateEnv()) return; // validateEnv exits the process itself

const app = require('./app');
const { connectDB, disconnectDB } = require('./config/database');
const logger = require('./utils/logger');

const PORT = process.env.PORT || 5000;

// ── Start Server ──────────────────────────────────────────────────────────────
const startServer = async () => {
  await connectDB();

  // Ensure the admin/sub-admin role accounts exist and migrate any legacy
  // 'superadmin' role to 'admin' (idempotent — safe to run on every boot).
  const ensureAdmins = require('./utils/ensureAdmins');
  await ensureAdmins();

  // Repair Service Catalogue indexes after the 3-level → 2-level flatten
  // (drops the stale { group, name } unique index so group-less services can
  // be inserted). Idempotent; touches indexes only.
  const ensureCatalogueIndexes = require('./utils/ensureCatalogueIndexes');
  await ensureCatalogueIndexes();

  // Add catalogue categories that are in the master list but missing from the
  // live database. Until this existed, the only two ways in were a hand-run
  // seed and the admin's "Update Catalogue", which DROPS both collections
  // first — so adding Web Development to the master list changed nothing in
  // production, which is the whole of the bug M-1 describes. Additive and
  // idempotent: it never touches a category that is already there.
  const ensureCatalogueCategories = require('./utils/ensureCatalogueCategories');
  await ensureCatalogueCategories();

  // Move the per-audience category scoping out of code (utils/segmentRules.js)
  // and onto the categories themselves, so an admin controls it and a newly
  // added category shows up instead of silently appearing nowhere. Writes only
  // to categories that have never been scoped; idempotent, and never fatal.
  const ensureCatalogueSegments = require('./utils/ensureCatalogueSegments');
  await ensureCatalogueSegments();

  // Seed the profession list from what used to be three hardcoded arrays that
  // disagreed with each other, and link each role to the service categories it
  // covers. Runs once, only into an empty collection, and never fatal.
  const ensureProfessions = require('./utils/ensureProfessions');
  await ensureProfessions();

  // Fill `majorProfession` on applications submitted before the major/sub
  // split. The field is required on save, so without this an admin editing an
  // old application would be refused by a validator for something that
  // applicant was never asked. Idempotent, and never fatal.
  const ensureApplicationProfessions = require('./utils/ensureApplicationProfessions');
  await ensureApplicationProfessions();

  // A worker created before `isAvailable` existed has the field missing, not
  // true — and the assignment picker sorts available workers first, where Mongo
  // ranks a missing field below false. Without this the whole existing roster
  // would sort underneath the people who had gone off duty. Idempotent.
  const ensureWorkerAvailability = require('./utils/ensureWorkerAvailability');
  await ensureWorkerAvailability();

  // The building types the price grid is keyed on — "full building wiring" in a
  // home is not the same job as in a school, so a price against the service
  // alone is wrong for nearly everybody who reads it. Seeds the types only;
  // NO prices, because a made-up band quotes a client a number EBUTECH never
  // agreed to. Additive and idempotent.
  const ensurePropertyTypes = require('./utils/ensurePropertyTypes');
  await ensurePropertyTypes();

  // Populate `phone10` on bookings made before the field existed. Until it is
  // set, those bookings do not appear in the client's account history — and the
  // rule it replaces was worse, matching a regex against the raw typed phone so
  // that "+234 801 234 5678" simply never matched. Idempotent.
  const ensureBookingPhone10 = require('./utils/ensureBookingPhone10');
  await ensureBookingPhone10();

  // Repair unique indexes on clients that were built without a null-skipping
  // rule. One of those permits only a single document to omit the field, which
  // silently capped sign-ups at one account (see the file for the full story).
  // Idempotent, and never fatal.
  const { repairClientIndexes } = require('./utils/repairClientIndexes');
  await repairClientIndexes();

  // The shop's first product, the solar tank, as an inactive DRAFT with no
  // price, so the admin has something to finish. Only when the catalogue is
  // empty; never fatal.
  const ensureShopSeed = require('./utils/ensureShopSeed');
  await ensureShopSeed();

  // EBUTECH Support: indexes, the starter help articles (insert-if-missing),
  // and the daily sweep behind the 24-month retention. Never fatal.
  const ensureSupport = require('./utils/ensureSupport');
  await ensureSupport();
  setInterval(() => { ensureSupport.sweepOrphans().catch(() => {}); }, 24 * 60 * 60 * 1000).unref();

  // Unpaid shop orders give their units back when their hold lapses. The
  // busy read paths sweep too; this timer covers a quiet night. Unref'd so it
  // never keeps a shutting-down process alive.
  const { sweepLapsed } = require('./controllers/shopController');
  setInterval(() => { sweepLapsed().catch(() => {}); }, 10 * 60 * 1000).unref();

  // Payments reconciliation, every minute: stored webhook events that are
  // due, transfers nobody is watching, late successes after expiry, refunds
  // Paystack has not confirmed, balances against their ledgers. Bounded and
  // idempotent (utils/payments/reconcile.js). Never fatal.
  require('./utils/payments/reconcile').start();

  // How clients pay (the main admin's Paystack switch, utils/paymentMode.js),
  // read once now: the views that cannot wait for it (a client's `features`,
  // an order) would otherwise answer with the default until the first read.
  require('./utils/paymentMode').loadSettings({ fresh: true }).catch(() => {});

  // Non-blocking email connectivity check — surfaces a clear log at boot so a
  // blocked SMTP port (connect ETIMEDOUT) or misconfig is obvious before a form
  // is submitted. Provider-aware: true for SMTP *or* Brevo.
  const { verifyEmailTransport, emailEnabled } = require('./utils/email');
  if (emailEnabled()) {
    verifyEmailTransport()
      .then((r) => {
        if (r.ok) logger.info(`Email transport OK — ${r.detail}`);
        else logger.warn(
          `Email transport UNREACHABLE — ${r.detail}. Emails may not send. ` +
          `If on SMTP and blocked, set EMAIL_PROVIDER=brevo + BREVO_API_KEY (sends over HTTPS).`
        );
      })
      .catch(() => {});
  } else {
    logger.warn(
      'Email is not configured — notifications are disabled. Set EMAIL_PROVIDER=brevo + BREVO_API_KEY, ' +
      'or SMTP EMAIL_HOST + EMAIL_USER.'
    );
  }

  const server = app.listen(PORT, () => {
    logger.info(`
╔══════════════════════════════════════════════════╗
║       EBUTECH API Server                         ║
╠══════════════════════════════════════════════════╣
║  Environment : ${(process.env.NODE_ENV || 'development').padEnd(33)}║
║  Port        : ${String(PORT).padEnd(33)}║
║  URL         : http://localhost:${String(PORT).padEnd(18)}║
╚══════════════════════════════════════════════════╝
    `);
  });

  // ── Graceful Shutdown ───────────────────────────────────────────────────────
  const shutdown = (signal) => {
    logger.info(`${signal} received – shutting down gracefully…`);
    server.close(async () => {
      logger.info('HTTP server closed');
      await disconnectDB(); // was missing — left the Mongo connection open on every shutdown
      process.exit(0);
    });
    // Force exit after 10s if connections don't close
    setTimeout(() => process.exit(1), 10000);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // ── Unhandled Rejections ────────────────────────────────────────────────────
  process.on('unhandledRejection', (err) => {
    logger.error(`Unhandled Rejection: ${err.name} – ${err.message}`);
    shutdown('unhandledRejection');
  });

  // ── Uncaught Exceptions ─────────────────────────────────────────────────────
  process.on('uncaughtException', (err) => {
    logger.error(`Uncaught Exception: ${err.name} – ${err.message}`);
    process.exit(1);
  });
};

startServer();
