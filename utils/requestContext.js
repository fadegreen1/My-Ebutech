// utils/requestContext.js
// Small helpers to describe *where* and *on what* an admin signed in, used by
// the session/device-limiting and new-device login-alert features.
//
//  - clientIp(req)      → best-effort real client IP (works behind Render/Nginx
//                         because app.js sets `trust proxy`).
//  - describeDevice(ua) → short human label like "Chrome on Android".
//  - geolocateIp(ip)    → "City, Region, Country" via a free HTTPS lookup, with
//                         a hard timeout so a slow/blocked lookup never delays
//                         login. Returns null on any failure (caller falls back
//                         to "Unknown location").

'use strict';

const https = require('https');
const logger = require('./logger');

function clientIp(req) {
  // trust proxy is on, so req.ip already unwraps X-Forwarded-For. Fall back to
  // the raw header / socket address just in case.
  const xff = (req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  let ip = req.ip || xff || (req.socket && req.socket.remoteAddress) || '';
  // Normalise IPv4-mapped IPv6 (::ffff:1.2.3.4) and IPv6 localhost.
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip === '::1') ip = '127.0.0.1';
  return ip;
}

function isPrivateIp(ip) {
  if (!ip) return true;
  return (
    ip === '127.0.0.1' ||
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(ip) ||
    ip.startsWith('169.254.') ||
    ip === '::1' ||
    ip.toLowerCase().startsWith('fc') ||
    ip.toLowerCase().startsWith('fd')
  );
}

function describeDevice(userAgent) {
  const ua = userAgent || '';
  if (!ua) return 'Unknown device';

  // OS
  let os = 'Unknown OS';
  if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows NT/i.test(ua)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  // Browser (order matters — Edge/Chrome both contain "Chrome")
  let browser = 'browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Chrome';
  else if (/CriOS/i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  return `${browser} on ${os}`;
}

function geolocateIp(ip) {
  return new Promise((resolve) => {
    if (isPrivateIp(ip)) return resolve('Local network');

    let settled = false;
    const done = (val) => { if (!settled) { settled = true; resolve(val); } };

    // ipapi.co has a free tier and serves over HTTPS (port 443), so it works
    // even where SMTP / other ports are blocked.
    const req = https.get(
      `https://ipapi.co/${encodeURIComponent(ip)}/json/`,
      { timeout: 3500, headers: { 'User-Agent': 'EBUTECH-Admin/1.0' } },
      (res) => {
        let data = '';
        res.on('data', (c) => { data += c; if (data.length > 20000) req.destroy(); });
        res.on('end', () => {
          try {
            const j = JSON.parse(data);
            const parts = [j.city, j.region, j.country_name].filter(Boolean);
            done(parts.length ? parts.join(', ') : null);
          } catch (_) { done(null); }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); done(null); });
    req.on('error', (e) => { logger.warn(`Geolocation lookup failed: ${e.message}`); done(null); });
  });
}

module.exports = { clientIp, describeDevice, geolocateIp, isPrivateIp };
