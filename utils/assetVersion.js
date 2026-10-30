// utils/assetVersion.js
// Content-hash cache busting for static assets.
//
// Why this exists: images/fonts are served with a long cache (7 days, see
// app.js). That's good for speed, but it means replacing a file *in place*
// (same filename) leaves every returning visitor looking at the stale version
// until their cache expires. Appending a short hash of the file's contents as
// ?v= gives the new file a new URL, so browsers fetch it immediately — while
// unchanged files keep their hash and stay cached.
//
// Hashes are computed once per file on first use and cached in memory (files
// don't change while the server is running), so this costs nothing per request.

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const logger = require('./logger');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const cache = new Map();

/**
 * Short content hash for a file under /public.
 * @param {string} publicPath e.g. '/images/hero/hero-1.webp'
 * @returns {string} 8-char hash, or '' if the file can't be read.
 */
function assetVersion(publicPath) {
  if (cache.has(publicPath)) return cache.get(publicPath);
  let v = '';
  try {
    const abs = path.join(PUBLIC_DIR, publicPath.replace(/^\/+/, ''));
    // Stay inside /public — never let a caller escape the directory.
    if (abs.startsWith(PUBLIC_DIR)) {
      v = crypto.createHash('sha1').update(fs.readFileSync(abs)).digest('hex').slice(0, 8);
    }
  } catch (err) {
    logger.warn(`assetVersion: could not hash ${publicPath} (${err.code || err.message})`);
  }
  cache.set(publicPath, v);
  return v;
}

/** Convenience: '/path/file.webp' -> '/path/file.webp?v=abc12345' */
function versioned(publicPath) {
  const v = assetVersion(publicPath);
  return v ? `${publicPath}?v=${v}` : publicPath;
}

/**
 * One shared hash covering several files, for a set of assets that are swapped
 * together and served under a single version (e.g. the desktop + mobile crops
 * of the same hero photo). Changing ANY file in the set changes the hash, so
 * replacing only one variant still busts the cache.
 * @param {string[]} publicPaths
 */
function assetVersionOf(publicPaths) {
  const key = publicPaths.join('|');
  if (cache.has(key)) return cache.get(key);
  const combined = publicPaths.map((p) => assetVersion(p)).join('');
  const v = combined
    ? crypto.createHash('sha1').update(combined).digest('hex').slice(0, 8)
    : '';
  cache.set(key, v);
  return v;
}

module.exports = { assetVersion, assetVersionOf, versioned };
