// utils/geo.js
// Distance between two points on the earth.
//
// This is the floor of the ETA feature: it needs no API key, no network and no
// money, so it works on the day it ships and keeps working when a routing
// provider is down or unpaid.
//
// It is a STRAIGHT LINE. A 6 km straight line is rarely a 6 km drive — in Lagos
// it might be 9 km and forty minutes. Everything that renders this must say
// "about 6 km away" and never turn it into a time, because a fabricated arrival
// time is worse than no arrival time: the client plans around it, the worker
// gets blamed for it, and EBUTECH looks like it does not know where its own
// people are.

'use strict';

const EARTH_RADIUS_KM = 6371;
const toRad = (deg) => (deg * Math.PI) / 180;

/** Is this a usable coordinate pair? Rejects nulls, strings and (0,0). */
function isPoint(p) {
  if (!p) return false;
  const lat = Number(p.lat);
  const lng = Number(p.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
  // (0,0) is in the Gulf of Guinea — technically valid, and in practice always
  // an uninitialised variable rather than a booking off the coast of Ghana.
  if (lat === 0 && lng === 0) return false;
  return true;
}

/**
 * Great-circle distance in kilometres, or null if either end is unusable.
 * Rounded to one decimal: the input is a phone GPS fix and the output is shown
 * as "about 6 km", so more precision would be false confidence.
 */
function distanceKm(a, b) {
  if (!isPoint(a) || !isPoint(b)) return null;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  const km = 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(s)));
  return Math.round(km * 10) / 10;
}

/**
 * Read a coordinate pair out of a request body.
 *
 * They arrive as strings from a multipart form, and they are always optional —
 * a booking from the website, or from someone who declined the permission, has
 * none. A bad pair is dropped rather than rejected: nobody should fail to book
 * a plumber because their GPS returned nonsense.
 */
function readPoint(body, latKey = 'latitude', lngKey = 'longitude') {
  if (!body) return null;
  const p = { lat: Number(body[latKey]), lng: Number(body[lngKey]) };
  return isPoint(p) ? { lat: p.lat, lng: p.lng } : null;
}

module.exports = { distanceKm, isPoint, readPoint };
