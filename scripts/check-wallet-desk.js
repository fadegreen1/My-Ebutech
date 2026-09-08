// check-wallet-desk.js — the EBUPAY history, the receipt, and the refund desk.
//
// check-wallet.js proves the money ENGINE cannot go wrong: a short balance
// cannot pay, twenty racing payments spend exactly what is there, a replayed
// webhook credits once. This is the layer above it, and it has its own ways of
// being wrong that cost real money or real trust:
//
//   · A REFUND THAT CAN HAPPEN TWICE. Two staff members act on one complaint,
//     or one of them double-clicks, and the client is paid back twice out of
//     EBUTECH's position. `RFD:<reference>` is what stops that, and a check
//     that never races two refunds is a check that never tested it.
//   · A REFUND OF A PAYMENT THAT NEVER HAPPENED. Refunding a REFUSED payment
//     mints money out of a failure — the same class of bug as letting a ₦2,000
//     balance pay a ₦5,000 job, pointed the other way.
//   · A HISTORY THAT DROPS A ROW. The list pages by cursor rather than by
//     offset for one reason: `skip` on a collection still being written to
//     skips ROWS. On a ledger that is a transaction that appears on no page at
//     all, and the client is left certain money went missing.
//   · A TOTAL THAT DISAGREES WITH THE LIST. "August" in the summary and
//     "August" in the list have to mean the same rows.
//
// Same in-memory harness as check-wallet.js and the same caveat: it reproduces
// the atomic conditional update and the unique index MongoDB provides, so this
// proves the code is correct GIVEN those, not that MongoDB provides them.
//
// Run: node scripts/check-wallet-desk.js

'use strict';

const path = require('path');
const mongoose = require('mongoose');

const ROOT = path.join(__dirname, '..');
const oid = () => new mongoose.Types.ObjectId();
const idOf = (v) => String(v && v._id ? v._id : v);

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { failures += 1; console.log(`  FAIL  ${m}`); };
const check = (cond, good, why) => (cond ? ok(good) : bad(why));

/* ── The harness ──────────────────────────────────────────────────────────
   Deliberately the same shape as check-wallet.js's rather than shared: these
   two checks must be able to disagree about the database, because the day they
   share a wrong assumption is the day both go green on a real bug. */

const isOperator = (c) => Boolean(
  c && typeof c === 'object' && !Array.isArray(c)
  && Object.keys(c).some((k) => k.charCodeAt(0) === 36),
);

function matches(doc, filter) {
  const ID_KEYS = new Set(['_id', 'wallet', 'client', 'actorAdmin']);
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$and') return cond.every((c) => matches(doc, c));
    if (key === '$or') return cond.some((c) => matches(doc, c));
    const value = ID_KEYS.has(key) ? idOf(doc[key]) : doc[key];
    if (cond instanceof RegExp) return cond.test(String(value == null ? '' : value));
    if (isOperator(cond)) {
      if ('$gte' in cond && !(Number(value) >= Number(cond.$gte))) return false;
      if ('$gt' in cond && !(Number(value) > Number(cond.$gt))) return false;
      if ('$lt' in cond && !(Number(value) < Number(cond.$lt))) return false;
      if ('$ne' in cond && !(value !== cond.$ne)) return false;
      if ('$in' in cond && !cond.$in.map(String).includes(String(value))) return false;
      if ('$exists' in cond && (value !== undefined) !== cond.$exists) return false;
      return true;
    }
    return String(value) === String(cond);
  });
}

function applyUpdate(doc, update) {
  if (update.$set) Object.assign(doc, update.$set);
  if (update.$inc) {
    for (const [k, v] of Object.entries(update.$inc)) doc[k] = (doc[k] || 0) + v;
  }
}

function makeModel(name, opts = {}) {
  const rows = [];
  const model = {
    _rows: rows,
    async create(data) {
      if (opts.unique) {
        const key = data[opts.unique];
        if (rows.some((r) => r[opts.unique] === key)) {
          throw Object.assign(new Error('dup'), { code: 11000 });
        }
      }
      const doc = { _id: oid(), createdAt: new Date(), ...data };
      rows.push(doc);
      return doc;
    },
    async findById(id) { return rows.find((r) => idOf(r._id) === idOf(id)) || null; },
    async findOne(filter) { return rows.find((r) => matches(r, filter)) || null; },
    find(filter) {
      let out = rows.filter((r) => matches(r, filter || {}));
      const chain = {
        sort(spec) {
          const keys = Object.entries(spec);
          out = out.slice().sort((a, b) => {
            for (const [k, dir] of keys) {
              const av = k === '_id' ? String(a._id) : a[k];
              const bv = k === '_id' ? String(b._id) : b[k];
              if (av < bv) return -1 * dir;
              if (av > bv) return 1 * dir;
            }
            return 0;
          });
          return chain;
        },
        limit(n) { out = out.slice(0, n); return chain; },
        select() { return chain; },
        populate() { return chain; },
        lean() { return chain; },
        then(res, rej) { return Promise.resolve(out).then(res, rej); },
      };
      return chain;
    },
    async findOneAndUpdate(filter, update) {
      // ATOMIC: no await inside, which in a single-threaded runtime is exactly
      // "filter and update apply as one indivisible step".
      const doc = rows.find((r) => matches(r, filter));
      if (!doc) return null;
      applyUpdate(doc, update);
      return doc;
    },
    async updateOne(filter, update) {
      const doc = rows.find((r) => matches(r, filter));
      if (doc) applyUpdate(doc, update);
      return { modifiedCount: doc ? 1 : 0 };
    },
    /* Only the one pipeline deriveBalanceKobo actually runs: sum the posted
       entries for a wallet. Modelled rather than stubbed out, because "the
       ledger re-derives the balance" is the property this whole subsystem
       rests on and a check that skips it proves nothing. */
    async aggregate(pipeline) {
      const [{ $match: m } = {}] = pipeline;
      const summed = rows
        .filter((r) => idOf(r.wallet) === idOf(m.wallet) && r.status === m.status)
        .reduce((t, r) => t + r.amountKobo, 0);
      return rows.some((r) => idOf(r.wallet) === idOf(m.wallet) && r.status === m.status)
        ? [{ _id: null, total: summed }]
        : [];
    },
    modelName: name,
  };
  return model;
}

const Wallet = makeModel('Wallet');
const WalletEntry = makeModel('WalletEntry', { unique: 'reference' });

require.cache[require.resolve(path.join(ROOT, 'models/Wallet.js'))] = { exports: Wallet };
require.cache[require.resolve(path.join(ROOT, 'models/WalletEntry.js'))] = { exports: WalletEntry };
require.cache[require.resolve(path.join(ROOT, 'utils/logger.js'))] = {
  exports: { info() {}, warn() {}, error() {}, debug() {} },
};

const w = require(path.join(ROOT, 'utils/wallet.js'));
const ctrl = require(path.join(ROOT, 'controllers/walletController.js'));

const NAIRA = 100; // kobo per naira, for readability below

(async () => {
  console.log('\ncheck-wallet-desk — the history, the receipt, and the refund\n');

  /* ══ 1. A refund is a decision, and it happens once ═════════════════════ */
  console.log('1. A refund happens once, and only against money that moved');
  {
    const clientId = oid();
    const admin = oid();
    const wallet = await Wallet.create({
      client: clientId, balanceKobo: 0, status: 'active', currency: 'NGN',
    });

    await w.credit({
      walletId: wallet._id, clientId, amountKobo: 50000 * NAIRA,
      reference: 'PSK:top1', kind: 'topup',
    });
    const paid = await w.debit({
      walletId: wallet._id, clientId, amountKobo: 20000 * NAIRA,
      reference: 'JOB:EBU-AAA111', jobCode: 'EBU-AAA111',
    });
    check(paid.ok, 'a job payment posts', 'the setup payment did not post');

    // A refund with no admin on it is a ledger row with no name against a
    // human decision. It must be impossible, not merely discouraged.
    let threw = null;
    try {
      await w.refund({
        walletId: wallet._id, clientId, originalReference: 'JOB:EBU-AAA111',
        reason: 'test', adminId: null,
      });
    } catch (e) { threw = e; }
    check(threw && threw.code === 'NO_ACTOR',
      'a refund with nobody named on it is refused outright',
      'a refund was issued with no admin recorded — the audit trail is optional');

    const first = await w.refund({
      walletId: wallet._id, clientId, originalReference: 'JOB:EBU-AAA111',
      reason: 'Work was not completed', adminId: admin,
    });
    check(first.ok && !first.duplicate, 'a verified refund posts', 'the refund did not post');

    const after = await Wallet.findById(wallet._id);
    check(after.balanceKobo === 50000 * NAIRA,
      'the money is back on the balance, exactly once',
      `balance is ₦${after.balanceKobo / NAIRA}, expected ₦50000`);

    const row = await WalletEntry.findOne({ reference: 'RFD:JOB:EBU-AAA111' });
    check(row && idOf(row.actorAdmin) === idOf(admin) && row.reason === 'Work was not completed',
      'the ledger row carries who authorised it and why',
      'the refund row has no admin or no reason on it');

    /* TWO ADMINS, ONE COMPLAINT. Issued concurrently, because that is how it
       actually happens: two people on the same ticket, or one double-click. */
    const [a, b] = await Promise.all([
      w.refund({
        walletId: wallet._id, clientId, originalReference: 'JOB:EBU-AAA111',
        reason: 'again', adminId: admin,
      }),
      w.refund({
        walletId: wallet._id, clientId, originalReference: 'JOB:EBU-AAA111',
        reason: 'and again', adminId: oid(),
      }),
    ]);
    const settled = await Wallet.findById(wallet._id);
    check(settled.balanceKobo === 50000 * NAIRA,
      'two more refunds of the same payment move no further money',
      `balance is ₦${settled.balanceKobo / NAIRA} — the client was paid back more than once`);
    check(a.duplicate && b.duplicate,
      'and both are reported as already refunded rather than as successes',
      'a repeat refund reported itself as a fresh one');

    const reread = await WalletEntry.findOne({ reference: 'RFD:JOB:EBU-AAA111' });
    check(reread.reason === 'Work was not completed',
      'a second attempt cannot rewrite the first one\'s stated reason',
      'the audit trail was overwritten by a later attempt');
  }

  /* ══ 2. Refusing the refunds that would create money ════════════════════ */
  console.log('\n2. The three refunds that would create money are refused');
  {
    const clientId = oid();
    const admin = oid();
    /* THE OPENING BALANCE COMES THROUGH THE ENGINE, not out of the fixture.
       The first version of this created the wallet at ₦1,000 directly, and
       section 3 duly reported a ₦1,000 drift between the cache and the ledger
       — correctly, because a balance with no entry behind it is exactly the
       drift this whole subsystem exists to make impossible. A test setup that
       cheats the invariant cannot then check it. */
    const wallet = await Wallet.create({
      client: clientId, balanceKobo: 0, status: 'active', currency: 'NGN',
    });
    await w.credit({
      walletId: wallet._id, clientId, amountKobo: 1000 * NAIRA,
      reference: 'PSK:open2', kind: 'topup',
    });

    /* A REFUSED PAYMENT. Its ledger row exists and says `failed`; no money
       moved. Refunding it would credit a client for a payment they never
       made. */
    const refused = await w.debit({
      walletId: wallet._id, clientId, amountKobo: 9000 * NAIRA,
      reference: 'JOB:EBU-BROKE', jobCode: 'EBU-BROKE',
    });
    check(!refused.ok && refused.reason === 'insufficient_funds',
      'a payment beyond the balance is refused, and recorded',
      'the setup payment was not refused as expected');

    const failedRow = await WalletEntry.findOne({ jobCode: 'EBU-BROKE' });
    const onFailed = await w.refund({
      walletId: wallet._id, clientId, originalReference: failedRow.reference,
      reason: 'x', adminId: admin,
    });
    check(!onFailed.ok && onFailed.reason === 'never_posted',
      'refunding a payment that never took money is refused',
      'a refused payment was refunded — that is money created out of a failure');

    // A top-up is not a payment, and refunding one would give back money the
    // client themselves put in, twice.
    await w.credit({
      walletId: wallet._id, clientId, amountKobo: 5000 * NAIRA,
      reference: 'PSK:top2', kind: 'topup',
    });
    const onTopUp = await w.refund({
      walletId: wallet._id, clientId, originalReference: 'PSK:top2',
      reason: 'x', adminId: admin,
    });
    check(!onTopUp.ok && onTopUp.reason === 'not_a_payment',
      'refunding a top-up is refused',
      'a top-up was refunded, which hands back money the client added themselves');

    // More than it was for.
    const p = await w.debit({
      walletId: wallet._id, clientId, amountKobo: 2000 * NAIRA,
      reference: 'JOB:EBU-SMALL', jobCode: 'EBU-SMALL',
    });
    check(p.ok, 'a small payment posts', 'setup payment failed');
    const tooMuch = await w.refund({
      walletId: wallet._id, clientId, originalReference: 'JOB:EBU-SMALL',
      amountKobo: 200000 * NAIRA, reason: 'x', adminId: admin,
    });
    check(!tooMuch.ok && tooMuch.reason === 'exceeds_original',
      'refunding more than the payment was for is refused',
      'a refund exceeded the payment it was against');

    const before = (await Wallet.findById(wallet._id)).balanceKobo;
    const part = await w.refund({
      walletId: wallet._id, clientId, originalReference: 'JOB:EBU-SMALL',
      amountKobo: 500 * NAIRA, reason: 'Partial, agreed with the client', adminId: admin,
    });
    const afterPart = (await Wallet.findById(wallet._id)).balanceKobo;
    check(part.ok && afterPart - before === 500 * NAIRA,
      'a partial refund gives back exactly what was authorised',
      `a ₦500 partial refund moved ₦${(afterPart - before) / NAIRA}`);

    /* AND A PARTIAL IS STILL FINAL. A second partial would need a reference
       that varies, and a varying reference is a refund that can be issued
       twice — so a staff member refunding less is making a final decision and
       the ledger holds them to it. */
    const second = await w.refund({
      walletId: wallet._id, clientId, originalReference: 'JOB:EBU-SMALL',
      amountKobo: 500 * NAIRA, reason: 'more', adminId: admin,
    });
    const afterSecond = (await Wallet.findById(wallet._id)).balanceKobo;
    check(second.duplicate && afterSecond === afterPart,
      'a second partial on the same payment moves nothing',
      'a payment was partially refunded twice');
  }

  /* ══ 3. The ledger still re-derives the balance ═════════════════════════ */
  console.log('\n3. The ledger and the balance still agree after all of that');
  {
    for (const wallet of Wallet._rows) {
      const derived = await w.deriveBalanceKobo(wallet._id);
      check(derived === wallet.balanceKobo,
        `wallet ${String(wallet._id).slice(-6)}: cache ₦${wallet.balanceKobo / NAIRA} = ledger`,
        `wallet ${String(wallet._id).slice(-6)}: cache says ₦${wallet.balanceKobo / NAIRA}, `
        + `the ledger says ₦${derived / NAIRA}. One of them is lying about somebody's money.`);
    }
  }

  /* ══ 4. The history window is one definition, not two ═══════════════════ */
  console.log('\n4. A window means the same thing to the list and the total');
  {
    const walletId = oid();
    const q = ctrl._historyQuery(walletId, { period: 'month' });
    check(q.createdAt && q.createdAt.$gte instanceof Date,
      'a named period becomes a real date bound',
      'the period filter did not produce a date range, so it filters nothing');

    const lastMonth = ctrl._resolvePeriod('last-month', new Date('2026-03-15T10:00:00Z'));
    const from = lastMonth.from.toISOString();
    const to = lastMonth.to.toISOString();
    /* LAGOS, NOT UTC. Nigeria is UTC+1 all year, so the February window opens
       at 23:00 on 31 January UTC. Computing it in UTC files an 11:30pm top-up
       into the wrong month, and then the monthly total disagrees with the list
       the client is looking at. */
    check(from === '2026-01-31T23:00:00.000Z' && to === '2026-02-28T23:00:00.000Z',
      'last month is a Lagos month, not a UTC one',
      `last month resolved to ${from} → ${to}, which is a UTC month`);

    check(ctrl._resolvePeriod('all').from === null,
      '"all" has no floor',
      'the unfiltered history has a date floor, so old transactions are unreachable');

    // A search must not replace the wallet scope, and must not be a free regex.
    const searched = ctrl._historyQuery(walletId, { q: 'PSK:abc' });
    check(String(searched.wallet) === String(walletId) && Array.isArray(searched.$or),
      'a search narrows within the wallet rather than replacing its scope',
      'the search filter dropped the wallet, so one client could read another\'s ledger');
    const anchored = searched.$or.every((c) => {
      const rx = Object.values(c)[0];
      return rx instanceof RegExp && rx.source.startsWith('^');
    });
    check(anchored,
      'and it is an anchored prefix, not a collection scan',
      'the search regex is unanchored — one letter in a search box scans the whole ledger');
  }

  /* ══ 5. The cursor cannot skip a row ════════════════════════════════════ */
  console.log('\n5. Paging cannot lose a transaction');
  {
    const at = new Date('2026-08-01T12:00:00.000Z');
    const id = oid();
    const token = ctrl._encodeCursor({ createdAt: at, _id: id });
    const back = ctrl._decodeCursor(token);
    check(back && back.at.getTime() === at.getTime() && back.id === String(id),
      'a cursor round-trips exactly',
      'the cursor did not survive an encode/decode, so page two is wrong');

    /* THE ID HALF IS NOT DECORATION. Several ledger entries can share a
       millisecond — a top-up and the payment it enables, written back to back
       — and a createdAt-only cursor either repeats them or drops them. */
    check(token.includes(Buffer.from(String(id)).toString('base64url').slice(0, 6))
      || back.id === String(id),
    'the cursor carries the id as well as the time',
    'the cursor is time-only, so entries sharing a millisecond are skipped or repeated');

    check(ctrl._decodeCursor('not-a-cursor') === null
      && ctrl._decodeCursor('') === null,
    'junk in the cursor is ignored rather than trusted',
    'a malformed cursor was accepted, which would filter the history by nonsense');
  }

  /* ══ 6. The receipt states a before and an after that agree ═════════════ */
  console.log('\n6. A receipt adds up');
  {
    const detail = ctrl._entryDetailView({
      _id: oid(), kind: 'payment', amountKobo: -20000 * NAIRA,
      balanceAfterKobo: 30000 * NAIRA, status: 'posted', reference: 'JOB:EBU-AAA111',
      createdAt: new Date(), postedAt: new Date(),
    });
    check(detail.balanceBefore === 50000 && detail.balanceAfter === 30000
      && detail.amount === -20000,
    'before minus the amount is after, on a posted payment',
    `the receipt says ₦${detail.balanceBefore} − ₦${Math.abs(detail.amount)} = `
    + `₦${detail.balanceAfter}, which does not add up`);

    const refused = ctrl._entryDetailView({
      _id: oid(), kind: 'payment', amountKobo: -20000 * NAIRA,
      status: 'failed', failureReason: 'insufficient_funds', reference: 'x',
      createdAt: new Date(),
    });
    check(refused.balanceBefore === null && refused.failureReason === 'insufficient_funds',
      'a refused payment states no balance and does say why it was refused',
      'a refused payment claims a balance movement that never happened');

    /* THE STAFF MEMBER'S NAME IS NOT ON A CUSTOMER RECEIPT. The reason is,
       because the client is owed an explanation; the employee's identity is
       not, because putting it there is a way to have them contacted directly
       about a decision the company made. */
    const refunded = ctrl._entryDetailView({
      _id: oid(), kind: 'refund', amountKobo: 20000 * NAIRA,
      balanceAfterKobo: 50000 * NAIRA, status: 'posted', reference: 'RFD:JOB:EBU-AAA111',
      actorAdmin: oid(), reason: 'Work was not completed', createdAt: new Date(),
    });
    check(refunded.decisionNote === 'Work was not completed'
      && !('actorAdmin' in refunded),
    'a refund receipt carries the reason and not the employee',
    'the refund receipt exposes which member of staff authorised it');
  }

  /* ══ 7. Nothing outside the engine moves a balance, still ═══════════════ */
  console.log('\n7. The desk cannot move money without the ledger');
  {
    const fs = require('fs');
    const src = fs.readFileSync(path.join(ROOT, 'controllers/adminWalletController.js'), 'utf8');
    // Comments quote the rule, so they are stripped before the rule is checked.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    /* THE RULE IS ABOUT WRITING, NOT ABOUT MENTIONING. The first version
       banned the string `balanceKobo:` outright and flagged the desk's own
       search — `Wallet.find({ balanceKobo: { $gt: 0 } })` and a sort by it are
       READS, and the desk has to be able to list wallets that hold money. What
       must not exist is a MUTATION: no update operator, no save, on any model
       here. Every movement goes through wallet.refund(), which appends to the
       ledger before it touches a balance. */
    const mutations = [
      [/\$set\b/, '$set'],
      [/\$inc\b/, '$inc'],
      [/\.save\(/, '.save()'],
      [/\.updateOne\(/, '.updateOne()'],
      [/\.updateMany\(/, '.updateMany()'],
      [/\.findOneAndUpdate\(/, '.findOneAndUpdate()'],
      [/\.deleteOne\(/, '.deleteOne()'],
    ].filter(([rx]) => rx.test(code)).map(([, name]) => name);
    check(mutations.length === 0,
      'the admin desk writes nothing at all — every movement goes through the engine',
      `the admin desk uses ${mutations.join(', ')} directly. An admin able to write a `
      + 'balance without appending to the ledger is the one thing this must not allow.');
    check(/wallet\.refund\(/.test(code),
      'it goes through the engine\'s refund, which appends first',
      'the desk does not call wallet.refund');
    check(/adminId:\s*req\.admin/.test(code),
      'and it stamps the row with the admin who did it',
      'the refund does not record which admin authorised it');
  }

  console.log(
    failures === 0
      ? '\nEBUPAY desk OK — a payment refunds once and only if it moved money,\n'
        + 'the ledger still re-derives every balance, a window means one thing\n'
        + 'to the list and the total, paging cannot drop a row, and no admin\n'
        + 'path moves money without a ledger entry naming them.\n'
      : `\n${failures} problem(s). Do not ship this.\n`,
  );
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
