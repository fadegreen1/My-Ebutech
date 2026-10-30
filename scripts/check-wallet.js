// check-wallet.js — the EBUPAY money engine, hammered.
//
// This is the check for the one subsystem where being wrong costs real money
// in both directions: EBUTECH paying out more than a client put in, or a
// client losing a balance they funded. Everything else in this repo can be
// fixed with a deploy; this cannot be fixed at all once the money has gone.
//
// ══ WHAT IT RUNS AGAINST, AND WHAT THAT DOES AND DOES NOT PROVE ════════════
//
// There is no MongoDB in this environment, so the two models are replaced with
// an in-memory harness that reproduces the THREE database behaviours the
// engine depends on:
//
//   1. `findOneAndUpdate(filter, update)` is ATOMIC — filter and update apply
//      as one indivisible step. The harness runs its body with no internal
//      await, which in a single-threaded runtime is exactly that.
//   2. A UNIQUE INDEX rejects a second document with the same `reference`,
//      throwing code 11000.
//   3. Everything else yields, so the engine's own awaits interleave and the
//      races below are real races, not a story about one.
//
// So this proves the ENGINE is correct given those behaviours. It does not
// prove MongoDB provides them — that is documented behaviour we are relying
// on, and it is named here so nobody mistakes the scope.
//
// THE TEST THAT MATTERS MOST is "twenty payments, three payments' worth of
// money". Rewrite debit() the obvious way —
//     const w = await Wallet.findById(id);
//     if (w.balanceKobo >= amount) { w.balanceKobo -= amount; await w.save(); }
// — and the harness will happily let all twenty through, because that is what
// a real database would do too. Try it; the check goes red.
//
// Run: node scripts/check-wallet.js

'use strict';

const path = require('path');
const mongoose = require('mongoose');

const oid = () => new mongoose.Types.ObjectId();
const idOf = (v) => String(v && v._id ? v._id : v);

/* ── The in-memory harness ────────────────────────────────────────────────── */

/* An OPERATOR condition, as opposed to a value that happens to be an object.
   `typeof anObjectId === 'object'`, so testing for object-ness alone sends
   `{ _id: <ObjectId> }` down the `$gte`/`$ne` path, where it matches nothing
   and every lookup silently returns null. */
const isOperator = (c) => Boolean(
  c && typeof c === 'object' && !Array.isArray(c)
  && Object.keys(c).some((k) => k.charCodeAt(0) === 36 /* $ */),
);

/** Does `doc` satisfy this (small) subset of a Mongo filter? */
function matches(doc, filter) {
  const ID_KEYS = new Set(['_id', 'wallet', 'client']);
  return Object.entries(filter).every(([key, cond]) => {
    const value = ID_KEYS.has(key) ? idOf(doc[key]) : doc[key];
    if (isOperator(cond)) {
      if ('$gte' in cond) return Number(value) >= cond.$gte;
      if ('$ne' in cond) return value !== cond.$ne;
      if ('$lt' in cond) return Number(value) < cond.$lt;
      /* `$gt` arrived with the PIN reset, whose expiry is matched inside the
         update's filter rather than read and then compared. Dates on both
         sides, so both are coerced — `new Date() > new Date()` compares
         objects by reference and is always false. */
      if ('$gt' in cond) return Number(value) > Number(cond.$gt);
      return false;
    }
    return value === (ID_KEYS.has(key) ? idOf(cond) : cond);
  });
}

function applyUpdate(doc, update) {
  if (update.$inc) {
    for (const [k, n] of Object.entries(update.$inc)) doc[k] = (doc[k] || 0) + n;
  }
  if (update.$set) Object.assign(doc, update.$set);
  if (update.$unset) for (const k of Object.keys(update.$unset)) delete doc[k];
  if (update.$setOnInsert) { /* only on insert; handled in upsert */ }
}

function makeModel(name, { unique } = {}) {
  const docs = [];
  const api = {
    __docs: docs,
    __reset() { docs.length = 0; },

    async create(data) {
      // ATOMIC, and the unique index is enforced here — no await above this
      // line, so two callers cannot both pass the duplicate check.
      if (unique && docs.some((d) => d[unique] === data[unique])) {
        const e = new Error(`E11000 duplicate key on ${unique}`);
        e.code = 11000;
        throw e;
      }
      const doc = { _id: oid(), createdAt: new Date(), ...data };
      docs.push(doc);
      return { ...doc };
    },

    async findOneAndUpdate(filter, update, opts = {}) {
      // ATOMIC. This is the behaviour the whole design rests on.
      const doc = docs.find((d) => matches(d, filter));
      if (!doc) return null;
      applyUpdate(doc, update);
      return opts.new === false ? null : { ...doc };
    },

    async updateOne(filter, update, opts = {}) {
      const doc = docs.find((d) => matches(d, filter));
      if (!doc) {
        if (opts.upsert) {
          const seed = { ...(update.$setOnInsert || {}), ...(update.$set || {}) };
          if (unique && docs.some((d) => d[unique] === seed[unique])) {
            const e = new Error('E11000'); e.code = 11000; throw e;
          }
          docs.push({ _id: oid(), createdAt: new Date(), ...seed });
          return { matchedCount: 0, upsertedCount: 1 };
        }
        return { matchedCount: 0 };
      }
      applyUpdate(doc, update);
      return { matchedCount: 1 };
    },

    findOne(filter) {
      const run = async () => {
        const doc = docs.find((d) => matches(d, filter));
        return doc ? { ...doc } : null;
      };
      const p = run();
      // `.select()` is a no-op here: the harness has no projection, and the
      // engine only uses it to opt IN to the pin hash.
      p.select = () => p;
      return p;
    },

    findById(id) {
      return api.findOne({ _id: idOf(id) });
    },

    find(filter) {
      const run = async () => docs.filter((d) => matches(d, filter)).map((d) => ({ ...d }));
      const p = run();
      p.sort = () => p;
      p.select = () => p;
      p.lean = () => p;
      return p;
    },

    async aggregate(stages) {
      let rows = docs.slice();
      for (const s of stages) {
        if (s.$match) rows = rows.filter((d) => matches(d, s.$match));
        if (s.$group) {
          const total = rows.reduce((t, d) => t + (d[s.$group.total.$sum.slice(1)] || 0), 0);
          rows = [{ _id: null, total }];
        }
      }
      return rows;
    },
  };
  return api;
}

const Wallet = makeModel('Wallet');
const WalletEntry = makeModel('WalletEntry', { unique: 'reference' });

// Swap the models in before the engine is loaded.
const ROOT = path.join(__dirname, '..');
require.cache[require.resolve(path.join(ROOT, 'models/Wallet.js'))] = { exports: Wallet };
require.cache[require.resolve(path.join(ROOT, 'models/WalletEntry.js'))] = { exports: WalletEntry };
// Quiet logger — the engine narrates every movement and this runs hundreds.
require.cache[require.resolve(path.join(ROOT, 'utils/logger.js'))] = {
  exports: { info() {}, warn() {}, error() {}, debug() {} },
};

const w = require(path.join(ROOT, 'utils/wallet.js'));

/* ── Harness for the checks themselves ────────────────────────────────────── */

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); failures += 1; };
const check = (cond, good, ill) => (cond ? ok(good) : bad(ill));

const NAIRA = 100; // kobo per naira
const clientId = oid();

/**
 * An empty wallet, FUNDED THROUGH THE REAL CREDIT PATH.
 *
 * It used to seed `balanceKobo` directly, which quietly broke the one
 * invariant everything else rests on: a balance with no ledger entry behind it
 * can never re-derive, so reconciles() failed on every scenario and said the
 * engine had drifted when it was the fixture that was short a deposit. Money
 * only ever arrives one way here, and the fixture uses it too.
 */
async function freshWallet(naira, status = 'active') {
  Wallet.__reset();
  WalletEntry.__reset();
  const id = oid();
  Wallet.__docs.push({
    _id: id, client: clientId, balanceKobo: 0, currency: 'NGN',
    status: 'active', lifetimeFundedKobo: 0, lifetimeSpentKobo: 0,
  });
  if (naira > 0) {
    await w.credit({
      walletId: id, clientId, amountKobo: naira * NAIRA,
      reference: `PSK:opening-${id}`, kind: 'topup', channel: 'bank_transfer',
    });
  }
  // Frozen AFTER funding: a wallet is frozen by a human, on money already in.
  if (status !== 'active') await Wallet.updateOne({ _id: id }, { $set: { status } });
  return id;
}
const balanceOf = async (id) => (await Wallet.findById(id)).balanceKobo;

/** The invariant that must hold after every single scenario. */
async function reconciles(walletId, label) {
  const cached = await balanceOf(walletId);
  const derived = await w.deriveBalanceKobo(walletId);
  check(cached === derived,
    `${label}: the ledger re-derives the balance (₦${cached / 100})`,
    `${label}: cached ₦${cached / 100} but the ledger says ₦${derived / 100} — they have drifted`);
  check(cached >= 0, `${label}: the balance is not negative`,
    `${label}: the balance is ₦${cached / 100}`);
}

(async () => {
  /* ══ 1. The brief's bug, stated exactly ═════════════════════════════════ */
  console.log('\n1. A ₦2,000 balance cannot pay for a ₦5,000 job');
  {
    const id = await freshWallet(2000);
    const res = await w.debit({
      walletId: id, clientId, amountKobo: 5000 * NAIRA,
      reference: 'JOB:EBU-TEST01', jobCode: 'EBU-TEST01',
    });
    check(res.ok === false, 'the payment is refused',
      'a ₦5,000 payment went through on a ₦2,000 balance');
    check(res.reason === 'insufficient_funds', 'and it says why: insufficient_funds',
      `the refusal reason was "${res.reason}"`);
    check((await balanceOf(id)) === 2000 * NAIRA, 'not one kobo moved',
      `the balance changed to ₦${(await balanceOf(id)) / 100}`);
    /* Looked up by the WALLET, not by `JOB:EBU-TEST01`: a refusal hands that
       reference back so the client can top up and pay after all (scenario 5),
       and stamps the row with one of its own. The record still has to exist —
       that is what is being checked — it simply is not under the key any more. */
    const entry = await WalletEntry.findOne({ wallet: id, status: 'failed' });
    check(entry && entry.jobCode === 'EBU-TEST01', 'the attempt is recorded as failed',
      'the refused attempt left no record — support cannot see it happened');
    check(entry && !(await WalletEntry.findOne({ reference: 'JOB:EBU-TEST01' })),
      'and it no longer holds the job\'s reference',
      'the failed attempt still holds JOB:EBU-TEST01 — the client can never pay that job');
    await reconciles(id, 'after a refusal');
  }

  /* ══ 2. Exactly enough is enough ════════════════════════════════════════ */
  console.log('\n2. Exactly enough is enough, and one kobo short is short');
  {
    const id = await freshWallet(5000);
    const exact = await w.debit({
      walletId: id, clientId, amountKobo: 5000 * NAIRA, reference: 'JOB:EXACT',
    });
    check(exact.ok === true, 'paying the whole balance works',
      'a payment for exactly the balance was refused');
    check((await balanceOf(id)) === 0, 'and leaves zero', 'the balance is not zero');
    await reconciles(id, 'after spending everything');

    const id2 = await freshWallet(5000);
    const short = await w.debit({
      walletId: id2, clientId, amountKobo: 5000 * NAIRA + 1, reference: 'JOB:SHORT',
    });
    check(short.ok === false, 'one kobo more is refused',
      'a payment one kobo over the balance went through');
  }

  /* ══ 3. THE RACE. Twenty payments, three payments' worth of money ═══════
   *
   * This is the check that a read-then-write implementation fails. Twenty
   * concurrent debits of ₦1,000 against a ₦3,000 balance: exactly three may
   * post, the balance must land on zero, and it must never go below it. */
  console.log('\n3. Twenty concurrent payments against a balance covering three');
  {
    const id = await freshWallet(3000);
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => w.debit({
        walletId: id, clientId, amountKobo: 1000 * NAIRA,
        reference: `JOB:RACE-${i}`, jobCode: `EBU-RACE${i}`,
      })),
    );
    const posted = results.filter((r) => r.ok).length;
    check(posted === 3, `exactly 3 of 20 were paid (${posted})`,
      `${posted} of 20 payments went through on a balance that covers 3 — `
      + 'the conditional debit is not holding');
    check((await balanceOf(id)) === 0, 'the balance landed exactly on zero',
      `the balance is ₦${(await balanceOf(id)) / 100}, which should be impossible`);
    await reconciles(id, 'after the race');
  }

  /* ══ 4. Idempotency, in both directions ════════════════════════════════ */
  console.log('\n4. A replay never moves money twice');
  {
    const id = await freshWallet(0);
    const a = await w.credit({
      walletId: id, clientId, amountKobo: 10000 * NAIRA,
      reference: 'PSK:abc123', kind: 'topup', channel: 'bank_transfer',
    });
    const b = await w.credit({
      walletId: id, clientId, amountKobo: 10000 * NAIRA,
      reference: 'PSK:abc123', kind: 'topup', channel: 'bank_transfer',
    });
    check(a.duplicate === false && b.duplicate === true,
      'the second delivery of one webhook is recognised as a replay',
      'a replayed webhook was treated as a new payment');
    check((await balanceOf(id)) === 10000 * NAIRA,
      'the balance was credited once, not twice',
      `a ₦10,000 transfer credited ₦${(await balanceOf(id)) / 100}`);
    await reconciles(id, 'after a replayed credit');

    // Five webhook deliveries at once, which is what a retrying gateway does.
    const id2 = await freshWallet(0);
    await Promise.all(Array.from({ length: 5 }, () => w.credit({
      walletId: id2, clientId, amountKobo: 2500 * NAIRA, reference: 'PSK:storm',
    })));
    check((await balanceOf(id2)) === 2500 * NAIRA,
      'five simultaneous deliveries credit once',
      `five deliveries credited ₦${(await balanceOf(id2)) / 100}`);

    // And the double-tapped Pay button.
    const id3 = await freshWallet(9000);
    const taps = await Promise.all(Array.from({ length: 6 }, () => w.debit({
      walletId: id3, clientId, amountKobo: 3000 * NAIRA,
      reference: 'JOB:EBU-TAP001', jobCode: 'EBU-TAP001',
    })));
    check(taps.filter((t) => t.ok && !t.duplicate).length === 1,
      'six taps on Pay charge once',
      'a double-tapped Pay button charged more than once');
    check((await balanceOf(id3)) === 6000 * NAIRA,
      'and the balance dropped by exactly one payment',
      `the balance is ₦${(await balanceOf(id3)) / 100}, expected ₦6,000`);
    await reconciles(id3, 'after six taps');
  }

  /* ══ 5. A replayed FAILURE is still a failure ══════════════════════════
   *
   * The subtle one. A payment refused for insufficient funds claims its
   * reference. If the client tops up and taps Pay again, the reference is
   * taken — and reporting `ok: true` because "that reference exists" would
   * settle a job nobody paid for. */
  console.log('\n5. A payment refused for want of money can be made after topping up');
  {
    const id = await freshWallet(1000);
    const first = await w.debit({
      walletId: id, clientId, amountKobo: 5000 * NAIRA, reference: 'JOB:RETRY',
    });
    check(first.ok === false, 'the first attempt fails', 'the first attempt should have failed');
    check((await balanceOf(id)) === 1000 * NAIRA,
      'and nothing moved',
      `the balance moved to ₦${(await balanceOf(id)) / 100} on a refused payment`);

    await w.credit({ walletId: id, clientId, amountKobo: 9000 * NAIRA, reference: 'PSK:topup-retry' });

    /* THE RETRY MUST WORK. A failed attempt used to KEEP the `JOB:<code>`
       reference, so this second call found it taken and refused for ever — the
       client had the money, owed the job, and the controller answered "you
       need ₦0 more in EBUPAY". That job was unpayable from the balance by any
       means, permanently, and no screen could explain why. */
    const second = await w.debit({
      walletId: id, clientId, amountKobo: 5000 * NAIRA, reference: 'JOB:RETRY',
    });
    check(second.ok === true && !second.duplicate,
      'topping up and paying again works',
      'a refused payment locked the job out of EBUPAY for ever — the reference was never released');
    check((await balanceOf(id)) === 5000 * NAIRA,
      'and it moves the money exactly once',
      `the balance is ₦${(await balanceOf(id)) / 100}, expected ₦5,000`);

    /* THE REFUSED ATTEMPT IS STILL THERE. Releasing the reference must not
       delete the row: a client who tried to pay and could not is something
       support has to be able to see, and the wallet screen renders it. */
    const rows = await WalletEntry.find({ wallet: id });
    const failed = rows.filter((e) => e.status === 'failed');
    check(failed.length === 1 && /^JOB:RETRY:F:/.test(failed[0].reference),
      'the refused attempt stays in the ledger, under a reference of its own',
      `${failed.length} failed row(s) — the refusal must be visible, and must not hold JOB:RETRY`);

    /* AND ONE SUCCESS IS STILL THE LIMIT. Releasing on failure must not have
       loosened the rule the reference exists for. */
    const third = await w.debit({
      walletId: id, clientId, amountKobo: 5000 * NAIRA, reference: 'JOB:RETRY',
    });
    check(third.ok === true && third.duplicate === true,
      'a third attempt is the same payment, not a second one',
      'the job was debited twice — releasing on failure has broken idempotency');
    check((await balanceOf(id)) === 5000 * NAIRA,
      'and the balance is untouched by it',
      `the balance is ₦${(await balanceOf(id)) / 100} after a duplicate — money moved twice`);

    await reconciles(id, 'after a refusal, a top-up and a retry');

    /* ── AND THE DOUBLE TAP, which is the other half of the same rule ────
     *
     * A refusal hands its reference back; an attempt still IN FLIGHT must not.
     * Between claiming `JOB:<code>` and the balance moving there is a `pending`
     * row, and a second tap arriving in that window has to LOSE — reporting
     * success for a payment that has not happened yet would settle the job and
     * then, if the first attempt goes on to fail, leave it settled and unpaid.
     *
     * Seeded directly rather than raced, because a race that reproduces once in
     * a hundred runs is a check that passes for the wrong reason ninety-nine
     * times. This is exactly the state a double tap produces. */
    const id3 = await freshWallet(20000);
    await WalletEntry.create({
      wallet: id3, client: clientId, kind: 'payment',
      amountKobo: -(5000 * NAIRA), reference: 'JOB:INFLIGHT',
      channel: 'ebupay', status: 'pending',
    });
    const racer = await w.debit({
      walletId: id3, clientId, amountKobo: 5000 * NAIRA, reference: 'JOB:INFLIGHT',
    });
    check(racer.ok === false && racer.duplicate === true,
      'a second tap arriving mid-payment is refused, not reported as paid',
      'a payment still in flight was reported as already paid — the job would settle '
      + 'and stay settled even if the first attempt then failed');
    check((await balanceOf(id3)) === 20000 * NAIRA,
      'and nothing moved for it',
      `the balance moved to ₦${(await balanceOf(id3)) / 100} on a duplicate`);
  }

  /* ══ 6. Reversal gives money back, and never mints it ══════════════════ */
  console.log('\n6. A debit that cannot be completed is given back — once');
  {
    const id = await freshWallet(8000);
    await w.debit({
      walletId: id, clientId, amountKobo: 5000 * NAIRA,
      reference: 'JOB:REV01', jobCode: 'EBU-REV01',
    });
    check((await balanceOf(id)) === 3000 * NAIRA, 'the debit posted', 'the debit did not post');

    await w.reverse({ walletId: id, clientId, originalReference: 'JOB:REV01' });
    check((await balanceOf(id)) === 8000 * NAIRA, 'the reversal restores the balance',
      `after reversal the balance is ₦${(await balanceOf(id)) / 100}, expected ₦8,000`);

    await w.reverse({ walletId: id, clientId, originalReference: 'JOB:REV01' });
    check((await balanceOf(id)) === 8000 * NAIRA, 'reversing twice credits once',
      'a second reversal credited the wallet again — that mints money');
    await reconciles(id, 'after a reversal');

    /* REVERSING SOMETHING THAT NEVER POSTED WOULD MINT MONEY. A failed debit
       moved nothing, so giving it "back" creates naira out of a failure.
       Addressed by the failed row's OWN reference, because a refusal hands
       `JOB:<code>` back so the client can retry after topping up — see
       scenario 5. This is the same guard, at the row that actually exists. */
    const id2 = await freshWallet(500);
    await w.debit({ walletId: id2, clientId, amountKobo: 9000 * NAIRA, reference: 'JOB:NEVER' });
    const failedRow = await WalletEntry.findOne({ wallet: id2, status: 'failed' });
    const out = await w.reverse({
      walletId: id2, clientId, originalReference: failedRow.reference,
    });
    check(out.skipped === true, 'reversing a payment that never happened is refused',
      'a failed debit was reversed — that creates money from nothing');
    check((await balanceOf(id2)) === 500 * NAIRA, 'and the balance is untouched',
      `the balance became ₦${(await balanceOf(id2)) / 100}`);

    /* AND A REFERENCE THAT DOES NOT EXIST AT ALL THROWS, loudly. The only
       caller is the compensating path in walletController, which reaches it
       having ALREADY taken the client's money — a silent "nothing to do" there
       would leave them short with no record of why. */
    let threw = null;
    await w.reverse({ walletId: id2, clientId, originalReference: 'JOB:NOSUCHTHING' })
      .catch((e) => { threw = e; });
    check(threw && threw.code === 'NO_ENTRY',
      'and reversing a reference that never existed throws rather than shrugging',
      'reversing an unknown reference passed quietly — the compensating path would '
      + 'leave a client short with nothing in the log');
  }

  /* ══ 7. Amounts that are not amounts ═══════════════════════════════════ */
  console.log('\n7. Nonsense amounts are refused before they reach a balance');
  {
    const id = await freshWallet(10000);
    const nonsense = [
      ['a fraction of a kobo', 1234.56],
      ['zero', 0],
      ['negative', -5000],
      ['NaN', NaN],
      ['Infinity', Infinity],
      ['a string', '5000'],
      ['null', null],
      ['above the ceiling', w.MAX_KOBO + 1],
      ['unsafe integer', Number.MAX_SAFE_INTEGER + 10],
    ];
    for (const [label, amount] of nonsense) {
      let threw = false;
      try {
        await w.debit({ walletId: id, clientId, amountKobo: amount, reference: `JOB:BAD-${label}` });
      } catch (e) { threw = e.code === 'BAD_AMOUNT'; }
      check(threw, `${label} is refused`, `${label} (${amount}) was accepted as an amount`);
    }
    check((await balanceOf(id)) === 10000 * NAIRA, 'the balance is untouched by any of them',
      `the balance moved to ₦${(await balanceOf(id)) / 100}`);

    /* A CREDIT with a bad amount is the dangerous direction — it would invent
       money rather than merely losing a payment. */
    let creditThrew = false;
    try {
      await w.credit({ walletId: id, clientId, amountKobo: w.MAX_KOBO * 5, reference: 'PSK:huge' });
    } catch (e) { creditThrew = e.code === 'BAD_AMOUNT'; }
    check(creditThrew, 'an implausibly large credit is refused too',
      'a credit above the ceiling was accepted — that invents money');
  }

  /* ══ 8. A frozen wallet ════════════════════════════════════════════════ */
  console.log('\n8. A frozen wallet stops paying but keeps receiving');
  {
    const id = await freshWallet(10000, 'frozen');
    const out = await w.debit({
      walletId: id, clientId, amountKobo: 1000 * NAIRA, reference: 'JOB:FROZEN',
    });
    check(out.ok === false && out.reason === 'frozen', 'payment out is refused, and says so',
      `a frozen wallet paid out (reason "${out.reason}")`);

    /* Deliberate: a transfer already in flight must land somewhere. Refusing
       the credit would mean money the client has sent lands nowhere at all. */
    await w.credit({ walletId: id, clientId, amountKobo: 500 * NAIRA, reference: 'PSK:frozen-in' });
    check((await balanceOf(id)) === 10500 * NAIRA, 'money already sent still arrives',
      'a frozen wallet refused an incoming transfer — that money has nowhere to go');
    await reconciles(id, 'while frozen');
  }

  /* ══ 9. The PIN ════════════════════════════════════════════════════════ */
  console.log('\n9. The payment PIN');
  {
    const id = await freshWallet(1000);
    for (const weak of ['1234', '0000', '1111', '4321', '12', 'abcd', '']) {
      let threw = false;
      try { await w.setPin(id, weak); } catch (e) { threw = /PIN/.test(e.code || ''); }
      check(threw, `"${weak}" is refused as a PIN`, `"${weak}" was accepted as a PIN`);
    }

    await w.setPin(id, '5391');
    check((await w.verifyPin(id, '5391')).ok === true, 'the right PIN is accepted',
      'the correct PIN was refused');
    check((await w.verifyPin(id, '5392')).ok === false, 'a wrong PIN is refused',
      'a wrong PIN was accepted');

    // Five wrong tries and it stops answering. Four digits is ten thousand
    // possibilities, which a script walks in under a minute unthrottled.
    for (let i = 0; i < w.PIN_MAX_ATTEMPTS; i += 1) await w.verifyPin(id, '0001');
    const locked = await w.verifyPin(id, '5391');
    check(locked.ok === false && locked.reason === 'locked',
      `locked out after ${w.PIN_MAX_ATTEMPTS} wrong tries, even with the right PIN`,
      'the PIN can be guessed without limit');
  }

  /* ══ 10. Forgetting the PIN ════════════════════════════════════════════
   *
   * A reset link is a BYPASS of the one control between an unlocked phone and
   * somebody's money, so it is held to the stricter set of rules: it opens one
   * wallet, once, for half an hour, and the database never holds anything that
   * would open a wallet at all.
   */
  console.log('\n10. Forgetting the PIN');
  {
    const id = await freshWallet(1000);
    await w.setPin(id, '5391');

    const { token } = await w.startPinReset(id);

    /* ONLY THE HASH IS KEPT. A database dump, a log line or a backup that
       carries the plaintext is a dump that opens wallets. */
    const stored = Wallet.__docs.find((d) => idOf(d._id) === idOf(id));
    check(stored.pinResetHash && stored.pinResetHash !== token
      && JSON.stringify(stored).indexOf(token) === -1,
    'the wallet stores a hash of the reset token and never the token itself',
    'the plaintext reset token is stored on the wallet — a database dump opens wallets');

    // A token from nowhere opens nothing.
    check((await w.resetPinWithToken(id, 'f'.repeat(64), '7284')).ok === false,
      'a made-up token is refused',
      'a made-up token set a new PIN');
    check((await w.resetPinWithToken(id, '', '7284')).ok === false,
      'an empty token is refused',
      'an empty token set a new PIN');
    check((await w.verifyPin(id, '5391')).ok === true,
      'and the old PIN still works after those refusals',
      'a refused reset changed the PIN anyway');

    /* ANOTHER WALLET'S TOKEN. The filter is scoped by `_id` as well as by the
       hash, so a token minted for one wallet cannot be spent on another even
       if somebody gets hold of it. */
    {
      const otherId = oid();
      Wallet.__docs.push({
        _id: otherId, client: oid(), balanceKobo: 0, currency: 'NGN',
        status: 'active', lifetimeFundedKobo: 0, lifetimeSpentKobo: 0,
      });
      await w.setPin(otherId, '8462');
      check((await w.resetPinWithToken(otherId, token, '7284')).ok === false,
        "one wallet's reset token cannot set another wallet's PIN",
        "a reset token opened a DIFFERENT client's wallet");
      check((await w.verifyPin(otherId, '8462')).ok === true,
        'and that other wallet keeps its own PIN',
        "another wallet's PIN was changed by a token that was never minted for it");
    }

    // Now spend it for real.
    check((await w.resetPinWithToken(id, token, '7284')).ok === true,
      'the emailed token sets a new PIN',
      'a valid reset token was refused');
    check((await w.verifyPin(id, '7284')).ok === true
      && (await w.verifyPin(id, '5391')).ok === false,
    'the new PIN works and the old one does not',
    'the PIN did not actually change');

    /* ONCE. A link that keeps working is a link that keeps working for whoever
       else can read that inbox, months later. */
    check((await w.resetPinWithToken(id, token, '1937')).ok === false,
      'the same link cannot be used a second time',
      'a reset link still worked after it had been spent');

    /* ASKING AGAIN RETIRES THE LAST ONE, which is why the UI must not fire two
       requests for one tap: the link in the inbox would already be dead. */
    {
      const first = (await w.startPinReset(id)).token;
      const second = (await w.startPinReset(id)).token;
      check((await w.resetPinWithToken(id, first, '2648')).ok === false,
        'asking for a second link retires the first',
        'two reset links were live at once');
      check((await w.resetPinWithToken(id, second, '2648')).ok === true,
        'and the newest one works',
        'the newest reset link did not work');
    }

    /* THIRTY MINUTES. Wound forward past the expiry rather than waiting. */
    {
      const { token: stale } = await w.startPinReset(id);
      const doc = Wallet.__docs.find((d) => idOf(d._id) === idOf(id));
      doc.pinResetExpires = new Date(Date.now() - 1000);
      check((await w.resetPinWithToken(id, stale, '3715')).ok === false,
        'an expired link is refused',
        'an expired reset link still set a PIN');
      check(w.PIN_RESET_TTL_MS <= 60 * 60 * 1000,
        'the link lives an hour at most',
        `a reset link lives ${w.PIN_RESET_TTL_MS / 60000} minutes — too long for a bypass `
        + 'of the only control on the money');
    }

    /* THE LOCKOUT GOES WITH IT. Somebody who forgot their PIN has almost
       certainly just spent five wrong tries proving it, and a reset that
       leaves them locked out of the PIN they set this second is a fixed
       problem that still reads as broken. */
    {
      for (let i = 0; i < w.PIN_MAX_ATTEMPTS; i += 1) await w.verifyPin(id, '0001');
      check((await w.verifyPin(id, '2648')).reason === 'locked',
        'five wrong tries lock the wallet, as before',
        'the lockout did not engage');
      const { token: fresh } = await w.startPinReset(id);
      await w.resetPinWithToken(id, fresh, '9052');
      const after = await w.verifyPin(id, '9052');
      check(after.ok === true,
        'and a reset clears the lockout, so the new PIN works immediately',
        'the wallet stayed locked after a PIN reset — the client cannot use the PIN they just set');
    }

    /* A WEAK PIN IS STILL WEAK. The reset path must not be a way around the
       shape rules the create path enforces. */
    for (const weak of ['1234', '0000', '99', 'abcd']) {
      const { token: t2 } = await w.startPinReset(id);
      let threw = false;
      try { await w.resetPinWithToken(id, t2, weak); } catch (e) { threw = /PIN/.test(e.code || ''); }
      check(threw, `"${weak}" is refused on the reset path too`,
        `"${weak}" was accepted as a PIN via the reset link`);
    }

    /* SETTING A PIN NORMALLY KILLS ANY LIVE LINK. Otherwise a client who
       remembers their PIN and changes it still has a live bypass sitting in
       their inbox, which is the opposite of what changing it was for. */
    {
      const { token: live } = await w.startPinReset(id);
      await w.setPin(id, '6180');
      check((await w.resetPinWithToken(id, live, '4429')).ok === false,
        'changing the PIN the normal way retires any live reset link',
        'a reset link survived the PIN being changed — the inbox still holds a way in');
    }
  }

  /* ══ 11. No path writes a balance except these two ═════════════════════
   *
   * Source-level, and it is the rule the whole design rests on: if anything
   * else in the codebase learns to move `balanceKobo`, none of the checks
   * above cover it. */
  console.log('\n11. Nothing outside the engine moves a balance');
  {
    const fs = require('fs');
    const files = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === '.git') continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.js')) files.push(p);
      }
    };
    walk(ROOT);
    const offenders = files.filter((f) => {
      const rel = path.relative(ROOT, f);
      if (rel === 'utils/wallet.js' || rel === 'models/Wallet.js') return false;
      if (rel.startsWith('scripts/')) return false;   // checks and one-off tools
      return /balanceKobo\s*:\s*[-+]?\s*(?!\{)/.test(fs.readFileSync(f, 'utf8'))
        && /\$inc[\s\S]{0,120}balanceKobo/.test(fs.readFileSync(f, 'utf8'));
    }).map((f) => path.relative(ROOT, f));
    /* ── AN EBUW- REFERENCE NEVER BECOMES A JOB PAYMENT ─────────────────
     *
     * The webhook recognises a top-up first, then falls through to job
     * matching — and step 2 of that matching is CUSTOMER CODE PLUS AMOUNT,
     * which is loose enough for a ₦25,000 top-up to settle a ₦25,000 bill the
     * client never pointed it at. The money would be gone from the wallet's
     * point of view AND the job paid with it.
     *
     * So the top-up branch has to stop rather than fall through when it cannot
     * resolve the wallet. Asserted on the source because there is no MongoDB
     * here to run the webhook against — but the rule is a single early return,
     * and its absence is the entire bug. */
    const paySrc = fs.readFileSync(path.join(ROOT, 'controllers/paymentController.js'), 'utf8');

    /* ── NOTHING IS AWAITED AFTER THE JOB IS SAVED AS PAID ───────────────
     *
     * Failsafe 4 says: if the debit succeeds and `settleJobAsPaid` throws, give
     * the money back. That is only correct while a throw means the job did NOT
     * settle — and today it does, because `await job.save()` is the last await
     * in the function and everything after it (the worker's count, two emails,
     * two pushes) is fire-and-forget with its own `.catch()`.
     *
     * Add one `await sendReceipt(...)` after that save and the failsafe
     * inverts: a slow SMTP timeout on a job that really is paid hands the
     * client their money back and leaves the job settled. EBUTECH eats it, and
     * nothing anywhere reports a problem — the reversal looks like it worked.
     *
     * So the rule is structural and cheap to check: between `await job.save()`
     * and the end of the function there are no awaits. */
    {
      /* The job is recorded as paid by an atomic claim now (one conditional
         update, so two rails cannot both settle it), and `job.settledNow =
         true` is the line after the claim succeeded. The rule is unchanged:
         nothing after that point may await. */
      const fn = (paySrc.match(/async function settleJobAsPaid[\s\S]*?\n\}\n/) || [''])[0];
      const MARK = 'job.settledNow = true;';
      const afterSave = fn.slice(fn.indexOf(MARK) + 1);
      const strays = (afterSave.match(/\bawait\b/g) || []).length;
      check(fn.includes(MARK) && /ContactInquiry\.updateOne\(\s*\{ _id: job\._id, 'payment\.status': \{ \$ne: 'paid' \} \}/.test(fn) && strays === 0,
        'settleJobAsPaid claims the job atomically and awaits nothing after it is recorded as paid',
        `settleJobAsPaid has ${strays} await(s) after the job is recorded as paid (or no atomic claim) — a throw `
        + 'from one of them reverses the client\'s money on a job that IS paid, and EBUTECH absorbs it');
    }

    check(/if \(isTopUpRef\) \{[\s\S]{0,800}?holdForReview[\s\S]{0,200}?return '/.test(paySrc),
      'an EBUW- top-up that cannot find its wallet stops, rather than falling through to a job',
      'the webhook falls through from an unresolved top-up into job matching — '
      + 'the amount fallback there could settle a job with somebody\'s top-up');

    check(offenders.length === 0,
      'only utils/wallet.js moves balanceKobo',
      `these also move a balance directly: ${offenders.join(', ')}`);
  }

  console.log(
    failures === 0
      ? '\nEBUPAY money engine OK — a short balance cannot pay, twenty racing\n'
        + 'payments spend exactly what is there, replays move money once, a\n'
        + 'reversal gives back only what was taken, and the ledger always\n'
        + 're-derives the balance.\n'
      : `\n${failures} problem(s). Do not ship this.\n`,
  );
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
