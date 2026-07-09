// server.js
// Entry point – load env, connect DB, start HTTP server

'use strict';

// Load environment variables FIRST (before any other imports)
require('dotenv').config();

const app = require('./app');
const { connectDB, disconnectDB } = require('./config/database');
const logger = require('./utils/logger');

const PORT = process.env.PORT || 5000;

// ── Start Server ──────────────────────────────────────────────────────────────
const startServer = async () => {
  await connectDB();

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
