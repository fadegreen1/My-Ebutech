/**
 * utils/platformFee.js — what EBUTECH charges for running the thing.
 *
 * ONE PLACE. The fee is shown to the client on the booking, shown to the worker
 * as they type the job's figures, charged through Paystack, and reconciled at
 * payout — four surfaces that must agree to the naira. They agree because they
 * all call this file and nothing anywhere else knows the percentages.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THIS IS NOT `utils/payoutEngine.js`, AND THE DIFFERENCE MATTERS.
 *
 * The payout formula is company-confidential: its weights, its signals and its
 * NGN internals never leave the server, and a worker sees a USD total only
 * (CLAUDE.md rule 3). This file is the opposite — it is PUBLIC by design. The
 * client is shown the fee as a line on what they are paying, and the worker is
 * shown it live as they type, because a fee somebody is charged and cannot see
 * is the thing that makes a marketplace feel like it is taking something.
 *
 * Do not move any part of the payout engine in here, and do not move this out.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * THE RULE (the owner's, November 2026): ONE PER CENT OF EVERYTHING THE
 * CLIENT IS BILLED FOR, CAPPED AT ₦1,000.
 *
 *   base   = service fee + materials + equipment
 *   fee    = 1% of base, never more than ₦1,000
 *
 * It replaced stepped bands on the service fee alone (1% / 2% / 1.2%). The
 * cap is what makes it fair on a big job: a ₦450,000 solar install pays the
 * same ₦1,000 as a ₦100,000 one, so EBUTECH never earns more because the
 * client needed an expensive panel.
 *
 * INTEGER KOBO. The arithmetic runs in kobo so no float ever touches money:
 * 1% of N naira is exactly N kobo, the cap is 100,000 kobo, and the result is
 * rounded half up to the whole naira the rest of the bill is kept in.
 */

/** The ceiling on any single money field, in naira. A fat finger on the keypad
 *  is otherwise a real Paystack charge. */
const MAX_NAIRA = 100000000; // ₦100,000,000

/** The rate, in basis points (100 = 1%), and the cap, in kobo. */
const RATE_BPS = 100;
const CAP_KOBO = 100000; // ₦1,000

/** For the app-config `platformFee` block and the stored `platformRate`. */
const RATE = RATE_BPS / 10000;
const CAP_NAIRA = CAP_KOBO / 100;

/* KEPT FOR APP BUILDS ALREADY ON PHONES. Older builds preview the fee from
   `pricing.platformRates` bands on the service fee alone. One flat 1% band
   keeps their preview close (it cannot know the cap or the parts); the server
   computes the real fee either way, so the client is billed correctly. */
const RATES = [{ from: 0, rate: RATE }];

/** The rate as a fraction. Kept for callers that store it on the receipt. */
function platformRate() { return RATE; }

/**
 * EBUTECH's fee on a bill, in whole naira, from the subtotal in whole naira
 * (service fee + materials + equipment).
 */
function platformFee(subtotalNaira) {
  const n = Number(subtotalNaira);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const subtotalKobo = Math.round(n) * 100;
  // 1% in kobo, rounded half up, then the cap.
  const feeKobo = Math.min(Math.floor((subtotalKobo * RATE_BPS + 5000) / 10000), CAP_KOBO);
  return Math.floor((feeKobo + 50) / 100);
}

/** How many items a list may hold, and how long one name may be. */
const MAX_ITEMS = 30;
const MAX_ITEM_LEN = 60;

/**
 * A list of names from whatever a client sent: an array of strings, or (from
 * an older build) one comma-separated sentence. Empty entries and duplicates
 * go; each name is trimmed and cut to a sane length.
 */
function itemsOf(raw) {
  let list = [];
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === 'string') list = raw.split(/[,\n;]+/);
  const seen = new Set();
  const out = [];
  for (const v of list) {
    if (typeof v !== 'string') continue;
    const name = v.replace(/\s+/g, ' ').trim().slice(0, MAX_ITEM_LEN);
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= MAX_ITEMS) break;
  }
  return out;
}

function amountOf(v) {
  return v === '' || v == null ? 0 : Number(v);
}

/**
 * The whole price, from what a worker actually types:
 *
 *   serviceFee                    their fee, agreed with the client
 *   materials + materialItems     small parts: hinges, bolts, washers
 *   equipment + equipmentItems    big items: a solar panel, a tank, a generator
 *
 * `materialsNote` is what an older build sends for the material names; it is
 * read as the material list when `materialItems` is absent.
 *
 * THE ONLY WAY A `pricing` OBJECT SHOULD EVER BE BUILT. Neither the platform
 * fee nor the total is ever read from a request body: a worker who can set the
 * platform fee can set it to zero, and a total that arrives pre-added is a
 * total nobody has checked against its parts, and it is the figure a client
 * is charged.
 *
 * Returns `{ ok: false, message }` rather than throwing, so a controller can
 * hand the message straight back as a 400 in the worker's own words.
 */
function priceBreakdown(body = {}) {
  const fee = Number(body.serviceFee);
  const mat = amountOf(body.materials);
  const eq = amountOf(body.equipment);

  if (!Number.isFinite(fee) || fee <= 0) {
    return { ok: false, message: 'Enter your service fee for this job (in Naira).' };
  }
  if (!Number.isFinite(mat) || mat < 0) {
    return { ok: false, message: 'Enter the cost of materials, or leave it empty.' };
  }
  if (!Number.isFinite(eq) || eq < 0) {
    return { ok: false, message: 'Enter the cost of equipment, or leave it empty.' };
  }
  if (fee > MAX_NAIRA || mat > MAX_NAIRA || eq > MAX_NAIRA) {
    return { ok: false, message: 'That amount looks wrong. Please check it.' };
  }

  const materialItems = itemsOf(body.materialItems != null ? body.materialItems : body.materialsNote);
  const equipmentItems = itemsOf(body.equipmentItems);
  /* A list with no cost is a list the client is not paying for, so it does
     not belong on the bill. A cost with no list is allowed: an older build
     never asked for names. */
  if (materialItems.length && Math.round(mat) <= 0) {
    return { ok: false, message: 'Enter what the materials cost.' };
  }
  if (equipmentItems.length && Math.round(eq) <= 0) {
    return { ok: false, message: 'Enter what the equipment cost.' };
  }

  const service = Math.round(fee);
  const materials = Math.round(mat);
  const equipment = Math.round(eq);
  const platform = platformFee(service + materials + equipment);

  return {
    ok: true,
    pricing: {
      serviceFee: service,
      materials,
      materialItems,
      equipment,
      equipmentItems,
      // What an older client reads for the names under "Materials".
      materialsNote: materialItems.length ? materialItems.join(', ').slice(0, 200) : null,
      platformFee: platform,
      platformRate: RATE,
      // Never from the body. The sum, computed here, is what is charged.
      total: service + materials + equipment + platform,
      currency: 'NGN',
    },
  };
}

/**
 * The breakdown as it goes on the wire, or `null`.
 *
 * ONE SERIALISER, called by every surface that carries a price: the worker's
 * job view, the public tracker, the client's bookings list, the account.
 *
 * `null` rather than an object of nulls when a booking has no breakdown, so
 * both clients fall back to the single total.
 *
 * TWO SHAPES IN ONE OBJECT, for builds already on phones:
 *   `materials` and `materialsNote` are the PARTS TOTAL (materials plus
 *   equipment) and every name, so an older client's three rows still add up
 *   to the total it shows.
 *   `parts` is the new shape: each group with its own amount and names, and
 *   the label a client puts on the one row ("Material used", "Equipment used"
 *   or "Materials & equipment used").
 *
 * `platformRate` is deliberately NOT sent. The client is shown what they are
 * charged, in naira.
 */
function pricingView(job) {
  const p = job && job.pricing;
  if (!p || p.total == null || p.serviceFee == null) return null;
  const materials = p.materials || 0;
  const equipment = p.equipment || 0;
  const materialItems = (p.materialItems && p.materialItems.length)
    ? Array.from(p.materialItems)
    : itemsOf(p.materialsNote || '');
  const equipmentItems = p.equipmentItems ? Array.from(p.equipmentItems) : [];
  const hasM = materials > 0 || materialItems.length > 0;
  const hasE = equipment > 0 || equipmentItems.length > 0;
  const allNames = materialItems.concat(equipmentItems);
  return {
    serviceFee: p.serviceFee,
    materials: materials + equipment,
    materialsNote: allNames.length ? allNames.join(', ').slice(0, 200) : (p.materialsNote || null),
    platformFee: p.platformFee || 0,
    total: p.total,
    currency: p.currency || 'NGN',
    /* AN ONLINE JOB BUYS NO MATERIAL. A developer or designer pays, on the
       client's behalf, for SERVICES that keep running (a domain, hosting,
       business email, an app store fee) and for SOFTWARE bought once (a
       theme, a plugin, fonts, stock photos). Same two money fields, so the
       ledger and the fee are untouched; only the words are the job's. Each
       group carries its own `label`, which both clients print. */
    parts: (hasM || hasE) ? {
      label: job.isRemote
        ? (hasM && hasE ? 'Services & licences' : hasE ? 'Software and licences' : 'Services and subscriptions')
        : hasM && hasE ? 'Materials & equipment used' : hasE ? 'Equipment used' : 'Material used',
      amount: materials + equipment,
      materials: hasM ? { label: job.isRemote ? 'Services and subscriptions' : 'Materials', amount: materials, items: materialItems } : null,
      equipment: hasE ? { label: job.isRemote ? 'Software and licences' : 'Equipment', amount: equipment, items: equipmentItems } : null,
    } : null,
  };
}

module.exports = {
  platformFee, platformRate, priceBreakdown, pricingView, itemsOf,
  RATES, RATE, CAP_NAIRA, MAX_NAIRA,
};
