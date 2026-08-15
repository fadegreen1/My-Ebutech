// utils/regions.js
// The one place the backend knows about Nigerian states and which of them
// EBUTECH currently serves.
//
// "Serves" == has at least one ACTIVE verified worker located there. A state
// turns on automatically the moment a worker in it is added/activated, and off
// again if the last worker there is deactivated — no separate toggle to keep in
// sync. Both the availability endpoint (GET /api/services/active-states) and the
// booking-create guard resolve through here, so the rule can never drift between
// "what the form offers" and "what the server accepts".

'use strict';

const Worker = require('../models/Worker');

// Canonical list — byte-for-byte what the client forms use (app constants +
// public/script.js + public/apply.js + admin). Worker.state is chosen from this
// same list in the admin, so values line up.
const NIGERIA_STATES = [
  'Abia', 'Adamawa', 'Akwa Ibom', 'Anambra', 'Bauchi', 'Bayelsa', 'Benue', 'Borno',
  'Cross River', 'Delta', 'Ebonyi', 'Edo', 'Ekiti', 'Enugu', 'FCT - Abuja', 'Gombe',
  'Imo', 'Jigawa', 'Kaduna', 'Kano', 'Katsina', 'Kebbi', 'Kogi', 'Kwara', 'Lagos',
  'Nasarawa', 'Niger', 'Ogun', 'Ondo', 'Osun', 'Oyo', 'Plateau', 'Rivers', 'Sokoto',
  'Taraba', 'Yobe', 'Zamfara',
];

// Case/whitespace-insensitive lookup back to the canonical spelling, so a stray
// "rivers" or " Rivers " a worker record might hold still resolves correctly.
const CANON = new Map(NIGERIA_STATES.map((s) => [s.toLowerCase(), s]));
function canonicalState(s) {
  return CANON.get(String(s || '').trim().toLowerCase()) || null;
}

/**
 * The canonical states that currently have at least one active worker, in the
 * canonical order. This is what "available for booking" means.
 */
async function getActiveStates() {
  const raw = await Worker.distinct('state', { isActive: true });
  const set = new Set();
  raw.forEach((s) => {
    const c = canonicalState(s);
    if (c) set.add(c);
  });
  return NIGERIA_STATES.filter((s) => set.has(s));
}

/**
 * Whether a booking may be placed in `state`.
 *
 * Deliberately FAIL-OPEN: if no state has any active worker yet (an empty roster
 * or a mis-entered `state` on every worker), this returns true so the guard
 * can't silently block every booking on the whole platform. Once even one state
 * has a worker, the guard is live and only that state (and any others with
 * workers) passes.
 */
async function isStateActive(state) {
  const c = canonicalState(state);
  if (!c) return false;
  const active = await getActiveStates();
  if (active.length === 0) return true; // fail-open: nothing configured yet
  return active.includes(c);
}

module.exports = { NIGERIA_STATES, canonicalState, getActiveStates, isStateActive };
