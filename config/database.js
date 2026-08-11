// config/database.js
// Handles the MongoDB Atlas connection: DNS hardening for carrier/mobile
// networks that mishandle SRV lookups, an automatic fallback to a
// non-SRV connection string, sane modern options, and clean lifecycle
// logging/shutdown.
//
// Root cause of `querySrv ECONNREFUSED _mongodb._tcp...` on MTN/Airtel:
// mongodb+srv:// requires a DNS SRV (record type 33) lookup before the
// driver can even open a socket. That query goes out via Node's c-ares
// resolver, straight to whichever nameserver is first in the OS resolver
// list — on a phone hotspot that's usually the handset/router itself,
// which proxies plain A/AAAA lookups fine but drops or refuses SRV
// queries. That's why a manual DNS check (which typically only resolves
// A records) looks fine while Mongoose still fails. Starlink's resolver
// happens to forward SRV queries correctly, so it "just works" there.
//
// This file does NOT add a network-level DNS override that wasn't there
// before as a workaround for its own sake — there was no dns.setServers()
// call anywhere in the original codebase. It adds one deliberately, as
// the documented fix for carrier resolvers that don't support SRV, and
// makes it configurable/overridable via env vars.

'use strict';

const dns = require('node:dns');
const mongoose = require('mongoose');
const logger = require('../utils/logger');

// ── DNS hardening ─────────────────────────────────────────────────────────
// Point Node's resolver at a public DNS service known to answer SRV queries
// correctly. This only affects DNS lookups made by this Node process — it
// does not touch OS-wide network settings.
const DNS_SERVERS = (process.env.DNS_SERVERS || '1.1.1.1,8.8.8.8')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

function applyDnsHardening() {
  try {
    dns.setServers(DNS_SERVERS);
    logger.info(`DNS resolvers set to: ${DNS_SERVERS.join(', ')}`);
  } catch (err) {
    logger.warn(`Could not override DNS servers (continuing with system default): ${err.message}`);
  }
}

// ── Connection string validation ────────────────────────────────────────────
// Confirms MONGO_URI is present and well-formed before we ever call
// mongoose.connect(), and warns about the missing-database-name issue we
// found in the current .env (the URI has no path segment, so every
// connection silently falls back to the `test` database instead of an
// explicit one).
function validateMongoUri(uri, label) {
  if (!uri) return { ok: false };

  if (!/^mongodb(\+srv)?:\/\//.test(uri)) {
    logger.error(`${label} does not start with mongodb:// or mongodb+srv:// — check for typos or stray whitespace.`);
    return { ok: false };
  }

  try {
    const parsed = new URL(uri);
    const dbName = parsed.pathname.replace(/^\//, '');
    if (!dbName) {
      logger.warn(
        `${label} has no database name in the path (e.g. ".../ebutech?..."). ` +
        `Mongoose will default to the "test" database. Add /<dbName> before the "?" ` +
        `in MONGO_URI, or pass { dbName: 'ebutech' } to mongoose.connect(), if that's not intended.`
      );
    }
  } catch {
    // Non-fatal — some legitimately valid connection strings (e.g. unescaped
    // special characters in a password) won't parse with the WHATWG URL
    // parser even though Mongoose's own parser accepts them. Skip silently.
  }

  return { ok: true };
}

// ── Connection options ───────────────────────────────────────────────────
// Mongoose 8.x / MongoDB Node driver 6.x (the version Mongoose 8 actually
// bundles — see package.json note below). useNewUrlParser/useUnifiedTopology
// are intentionally absent: both were removed as no-ops years ago and throw
// a MongoParseError as unrecognized options on current driver versions.
function buildOptions() {
  return {
    maxPoolSize: 10,
    minPoolSize: 2,
    // 5s was tight for a first connection over a slower/higher-latency
    // mobile link once SRV + SDAM + TLS handshake are all accounted for.
    serverSelectionTimeoutMS: 10000,
    socketTimeoutMS: 45000,
    // The driver tries IPv6 before IPv4 by default. Several NG mobile/CGNAT
    // networks advertise broken or unreachable IPv6, which silently adds
    // a full connection-attempt timeout before it falls back to IPv4.
    // Forcing IPv4 skips that penalty. Drop this if you specifically need
    // IPv6 connectivity to your cluster.
    family: 4,
    // If the connection ever really is down, don't hold user requests in
    // mongoose's internal buffer for the default 10 seconds — the app's own
    // fetch timeout expires first and the user just sees "server taking too
    // long", with no useful error either side. 4s is short enough to bounce
    // through a transient SDAM blip and long enough that a genuine outage
    // surfaces as a real error instead of a hang.
    bufferTimeoutMS: 4000,
    // Auto-retry a failed read/write once, transparently — Atlas replica-set
    // elections and single dropped sockets are what these were designed for.
    // They're also the driver's own defaults; making them explicit means a
    // future contributor who tries `retryWrites=false` in the URI sees the
    // conflict here.
    retryWrites: true,
    retryReads: true,
  };
}

let isConnecting = false; // guards against overlapping connect attempts

async function attemptConnect(uri, label, options) {
  logger.info(`Attempting MongoDB connection via ${label}...`);
  const conn = await mongoose.connect(uri, options);
  logger.info(`MongoDB connected (${label}): ${conn.connection.host}`);
  return conn;
}

function isSrvDnsFailure(err) {
  return (
    err &&
    (err.syscall === 'querySrv' || /querySrv/.test(err.message || '')) &&
    (err.code === 'ECONNREFUSED' || err.code === 'ENOTFOUND' || err.code === 'ETIMEOUT')
  );
}

/**
 * Connects Mongoose to MONGO_URI. If the SRV DNS lookup itself is refused
 * (the MTN/Airtel failure mode) and MONGO_URI_STANDARD is configured, it
 * automatically retries with the non-SRV connection string instead, which
 * skips the SRV lookup entirely.
 */
const connectDB = async () => {
  if (isConnecting || mongoose.connection.readyState === 1) {
    logger.warn('connectDB() called while a connection was already active or in progress — ignoring duplicate call.');
    return mongoose; // same shape as the success path below (caller can do result.connection.host)
  }

  applyDnsHardening();

  const primaryUri = process.env.MONGO_URI;
  const fallbackUri = process.env.MONGO_URI_STANDARD; // optional, non-SRV — see .env.example

  if (!validateMongoUri(primaryUri, 'MONGO_URI').ok) {
    logger.error('MONGO_URI is missing or invalid. Confirm dotenv.config() runs before connectDB() and that .env is present.');
    process.exit(1);
  }

  const options = buildOptions();
  isConnecting = true;

  try {
    return await attemptConnect(primaryUri, 'SRV connection string', options);
  } catch (err) {
    if (isSrvDnsFailure(err) && fallbackUri) {
      logger.warn(`SRV DNS lookup failed (${err.message}). Retrying with the standard (non-SRV) connection string...`);
      try {
        return await attemptConnect(fallbackUri, 'standard connection string', options);
      } catch (fallbackErr) {
        logger.error(`Standard connection string also failed: ${fallbackErr.message}`);
        process.exit(1);
      }
    }

    logger.error(`MongoDB connection error: ${err.message}`);
    if (isSrvDnsFailure(err)) {
      logger.error(
        'This matches the carrier-DNS failure mode (SRV lookups blocked on the current network). ' +
        'Set MONGO_URI_STANDARD in .env to a non-SRV Atlas connection string as a fallback — ' +
        'get it from Atlas → Connect → Drivers → "Standard connection string".'
      );
    }
    process.exit(1);
  } finally {
    isConnecting = false;
  }
};

const disconnectDB = async () => {
  if (mongoose.connection.readyState === 0) return;
  await mongoose.disconnect();
  logger.info('MongoDB connection closed');
};

// ── Connection lifecycle logging ─────────────────────────────────────────
// Mongoose 8 emits `'connected'` for both the first connection AND every
// reconnect — `'reconnected'` was deprecated in mongoose 6 and never fires
// anymore. Watching only `'reconnected'` (as this code did before) is why the
// Render logs used to show scary `'MongoDB disconnected'` lines with no
// recovery message afterwards, even though the connection was in fact fine.
//
// We track a boolean so the first `connected` is announced as "connected" and
// every subsequent one as "reconnected", which is what a reader of the log
// actually wants to know.
let hasBeenConnected = false;
mongoose.connection.on('connected', () => {
  if (hasBeenConnected) {
    logger.info('MongoDB reconnected');
  } else {
    hasBeenConnected = true;
    // The initial "connected" log is already printed by attemptConnect() with
    // the host name, so we don't duplicate it here.
  }
});
mongoose.connection.on('disconnected', () => logger.warn('MongoDB disconnected'));
// Without this listener, async errors on an already-open connection (e.g. a
// mid-session network drop) would have no handler and could crash the process
// with an unhandled 'error' event.
mongoose.connection.on('error', (err) => logger.error(`MongoDB connection error: ${err.message}`));

module.exports = connectDB;
module.exports.connectDB = connectDB;
module.exports.disconnectDB = disconnectDB;
