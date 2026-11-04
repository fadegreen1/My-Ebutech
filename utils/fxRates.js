// utils/fxRates.js: the rates a worker's earnings can be SHOWN in.
//
// THE OWNER'S CALL (second pass): NAIRA IS THE MAIN CURRENCY of a worker's
// earnings page, and the US dollar is there as a conversion for a worker who
// wants to see it that way. Euro and pound were offered once and are gone
// for now. The figures themselves are still worked out and owed in US
// dollars on the server (rule 3); the naira a worker sees is that dollar
// figure at a PUBLIC market rate, so it is close rather than exact, and the
// clients mark the headline "≈". The payout engine's own rate is never used
// here: dividing by it would hand every worker the confidential naira figure.
//
// Integrations degrade, never crash (rule 6): the rates are fetched in the
// background every few hours and cached in memory. If the source cannot be
// reached, FX_RATES (JSON, per US dollar, e.g. {"NGN":1550,"EUR":0.92}) is
// used; with neither, only the US dollar is offered (the apps fall back to it
// on their own) and nothing breaks.

'use strict';

const logger = require('./logger');
const { EXTERNAL } = require('./siteConfig');

/** The currencies offered, in the order the picker lists them. */
const CURRENCIES = [
  { code: 'NGN', symbol: '₦', name: 'Nigerian naira' },
  { code: 'USD', symbol: '$', name: 'US dollar' },
];
/** What a worker sees until they choose: naira, when there is a rate for it. */
const DEFAULT_CODE = 'NGN';
const CODES = CURRENCIES.map((c) => c.code);
const REFRESH_MS = 6 * 60 * 60 * 1000;
const TIMEOUT_MS = 5000;

let cache = { rates: null, asOf: null, source: null };

function fromEnv() {
  try {
    const raw = process.env.FX_RATES ? JSON.parse(process.env.FX_RATES) : null;
    if (!raw || typeof raw !== 'object') return null;
    const out = { USD: 1 };
    CODES.forEach((c) => { const v = Number(raw[c]); if (c !== 'USD' && v > 0) out[c] = v; });
    return Object.keys(out).length > 1 ? out : null;
  } catch (e) {
    logger.warn('FX_RATES is not valid JSON; ignoring it.');
    return null;
  }
}

async function refresh() {
  if (typeof fetch !== 'function') return;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(EXTERNAL.fxRates, { signal: ctl.signal });
    const body = await res.json();
    const r = body && (body.rates || body.conversion_rates);
    if (!res.ok || !r) throw new Error(`no rates (HTTP ${res.status})`);
    const out = { USD: 1 };
    CODES.forEach((c) => { const v = Number(r[c]); if (c !== 'USD' && v > 0) out[c] = v; });
    if (Object.keys(out).length > 1) cache = { rates: out, asOf: new Date().toISOString(), source: 'market' };
  } catch (e) {
    logger.warn(`Exchange rates not refreshed, keeping the last ones: ${e.message}`);
  } finally {
    clearTimeout(t);
  }
}

let timer = null;
/** Start the background refresh (once). Never throws. */
function start() {
  if (timer || process.env.NODE_ENV === 'test') return;
  refresh();
  timer = setInterval(refresh, REFRESH_MS);
  if (timer.unref) timer.unref();
}

/**
 * What the apps are told: every currency that has a rate right now. The US
 * dollar always does; the rest only when a rate is known.
 */
function view() {
  const rates = cache.rates || fromEnv() || { USD: 1 };
  return {
    base: 'USD',
    asOf: cache.rates ? cache.asOf : null,
    options: CURRENCIES.filter((c) => rates[c.code] > 0).map((c) => ({ ...c, rate: rates[c.code] })),
  };
}

module.exports = { CURRENCIES, CODES, DEFAULT_CODE, view, start, refresh, __set: (c) => { cache = c; } };
