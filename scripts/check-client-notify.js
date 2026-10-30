// Round three: is email a policy, or still a pile of direct calls?
//
// `utils/push.js` has always had a table — each type maps to a preference key,
// and a client who switched it off is not interrupted. Email had nothing: a
// controller imported a helper and called it. So a client who had deliberately
// muted job updates still received all seven emails a booking sends, and the
// switch they had used did nothing. That is a trust problem before it is a cost
// problem.
//
// What this guards:
//
//   E-1  ONE gate. No controller imports a client email helper, and an event
//        missing from the table sends nothing rather than sending anyway.
//   E-2  The classification. "On the way" and the rating request are off email;
//        the five that remain are money, the door, or the way back in, and a
//        later tidy-up must not quietly cut one of those.
//   E-3  The preference is read, and security mail is EXEMPT IN THE TABLE
//        rather than by being routed around it.
//   E-4  A ceiling per booking, so a retry loop cannot send twenty.
//
//   plus the two defects: the rating request fired from two controllers, and
//   nothing anywhere consulted notificationPrefs before emailing.
//
// No server, no database: the real gate, with the models and the mailer
// replaced in the require cache.
//
// Run: node scripts/check-client-notify.js

'use strict';

const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const errs = [];
const note = (m) => errs.push(m);
const ok = (cond, m) => { if (!cond) note(m); };

function stub(rel, exports) {
  const file = require.resolve(path.join(ROOT, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports, children: [], paths: [] };
}
function purge(rel) {
  try { delete require.cache[require.resolve(path.join(ROOT, rel))]; } catch (_) { /* not loaded */ }
}

/* ══ A world where every send is observable ═══════════════════════════════ */

function world({ prefs = null, booking = null, capAt = null } = {}) {
  ['models/ContactInquiry', 'models/Client', 'models/Notification', 'utils/logger',
    'utils/email', 'utils/push', 'utils/clientNotify'].forEach(purge);

  const sent = [];       // emails
  const pushes = [];     // pushes
  const logs = [];
  const job = booking || {
    _id: 'job-1', trackingCode: 'EBU-K7M2QP',
    email: 'ada@example.com', phone: '+234 801 234 5678',
    notified: { sent: {}, count: 0 },
  };

  stub('models/ContactInquiry', {
    updateOne: async (filter, update) => {
      /* The gate's claim is one conditional write: "not already sent" and
         "under the ceiling". Honouring both here is what makes the `once` and
         cap assertions below mean anything. */
      const marks = job.notified.sent || {};
      const onceKey = Object.keys(filter).find((k) => k.startsWith('notified.sent.'));
      if (onceKey && marks[onceKey.split('.').pop()]) return { modifiedCount: 0 };
      const cap = capAt == null ? Infinity : capAt;
      if ((job.notified.count || 0) >= cap) return { modifiedCount: 0 };

      Object.keys(update.$set || {}).forEach((k) => {
        if (k.startsWith('notified.sent.')) marks[k.split('.').pop()] = update.$set[k];
      });
      job.notified.sent = marks;
      job.notified.count = (job.notified.count || 0) + 1;
      return { modifiedCount: 1 };
    },
    findById: () => ({ select: () => ({ lean: async () => job, catch: () => null }) }),
  });
  stub('models/Client', {
    findOne: () => ({ select: () => ({ lean: async () => (prefs ? { notificationPrefs: prefs } : null) }) }),
  });
  stub('models/Notification', { create: async () => ({}) });
  stub('utils/logger', {
    info: (m) => logs.push(['info', m]),
    warn: (m) => logs.push(['warn', m]),
    error: (m) => logs.push(['error', m]),
    debug: () => {},
  });

  /* A Proxy, so the stub is complete BY CONSTRUCTION — the lesson
     check-arrival-fraud.js records: a stub with a hole does not fail, it lies.
     Here it would lie in the direction of "the gate refused", which is exactly
     the answer this file is trying to verify. */
  stub('utils/email', new Proxy({ emailEnabled: () => true }, {
    get: (t, name) => t[name]
      || (typeof name === 'string' && name.startsWith('send')
        ? async (args) => { sent.push({ fn: name, args }); }
        : undefined),
  }));
  stub('utils/push', {
    notifyBooking: async (j, m) => { pushes.push({ to: 'booking', ...m }); },
    notifyClient: async (id, m) => { pushes.push({ to: 'account', ...m }); },
    notifyWorker: async () => {},
    isExpoPushToken: () => true,
  });

  /* eslint-disable global-require, import/no-dynamic-require */
  const gate = require(path.join(ROOT, 'utils', 'clientNotify'));
  /* eslint-enable global-require, import/no-dynamic-require */
  return { gate, sent, pushes, logs, job };
}

/* ══════════════════════════════════════════════════════════════════════════
   E-1 · One gate, and no controller goes round it.
   ══════════════════════════════════════════════════════════════════════════ */
function oneGate() {
  const CLIENT_HELPERS = [
    'sendClientAutoReply', 'sendClientAssignmentEmail', 'sendClientWorkerEnRouteEmail',
    'sendClientArrivalCodeEmail', 'sendClientRatingRequest', 'sendClientPaymentRequestEmail',
    'sendClientPaymentReceiptEmail', 'sendClientBookingsList', 'sendClientEmailVerification',
    'sendClientPasswordResetCode', 'sendClientWalletPinResetEmail',
  ];
  const dir = path.join(ROOT, 'controllers');
  fs.readdirSync(dir).filter((f) => f.endsWith('.js')).forEach((f) => {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    CLIENT_HELPERS.forEach((h) => {
      ok(!src.includes(h),
        `controllers/${f} still names ${h}. Every client email goes through the one gate — a `
        + 'controller that calls a helper directly is a controller whose email ignores the '
        + "client's preferences, which is the whole bug E-1 closes.");
    });
  });

  const { gate, sent } = world();
  ok(gate.POLICY && typeof gate.notifyClientEvent === 'function',
    'utils/clientNotify does not export POLICY / notifyClientEvent');
  void sent;
}

async function unknownEventSendsNothing() {
  const { gate, sent, logs } = world();
  const r = await gate.notifyClientEvent('something_nobody_declared', {
    booking: null, clientEmail: 'ada@example.com', mail: { email: 'ada@example.com' },
  });
  ok(!r.emailed && r.reason === 'unknown_event',
    'AN EVENT MISSING FROM THE TABLE WAS SENT ANYWAY. The table is the gate; sending on an '
    + 'unknown name is how it stops being the gate, one commit at a time.');
  ok(sent.length === 0, `an unknown event sent ${sent.length} email(s)`);
  ok(logs.some(([lvl, m]) => lvl === 'error' && /no policy/.test(m)),
    'an unknown event was dropped SILENTLY. It has to be loud, or a mis-typed event name is a '
    + 'notification nobody ever learns was missing.');
}

/* ══════════════════════════════════════════════════════════════════════════
   E-2 · The classification, and the five that must not be cut further.
   ══════════════════════════════════════════════════════════════════════════ */
function classification() {
  const { gate } = world();
  const P = gate.POLICY;

  /* THE FIVE THAT STAY. Each is money, the door, or the way back in — the
     spec says do not cut further without asking, so this is the assertion that
     makes a later "tidy-up" argue with somebody first. */
  const MUST_EMAIL = {
    booking_received: 'carries the tracking code — a signed-out client has no other way back',
    worker_assigned: 'the one the product is about',
    arrival_code: 'needed at the door, and rule 5 means a push can never carry it',
    payment_requested: 'money owed, with the account details on it',
    receipt: 'proof of payment',
  };
  Object.keys(MUST_EMAIL).forEach((event) => {
    ok(P[event], `the policy table has no "${event}" at all`);
    ok(P[event] && P[event].mail,
      `"${event}" NO LONGER SENDS AN EMAIL. ${MUST_EMAIL[event]}. E-2 says do not cut further `
      + 'than the two without asking.');
  });

  /* THE TWO THAT GO. */
  ok(P.worker_en_route && !P.worker_en_route.mail,
    '"on the way" still emails. It is the timeliest event in the product and the least durable — '
    + 'useful for ten minutes, worthless after — and the one that most looks like activity while '
    + 'justifying a credit the least.');
  ok(P.worker_en_route && P.worker_en_route.push,
    '"on the way" lost its push as well as its email, so the client is now told nothing at the '
    + 'one moment they are watching for it');
  ok(P.rating_request && !P.rating_request.mail,
    'the rating request still emails. The app asks at the end of the job, in the ring, and the '
    + 'tracker shows the form as soon as the booking is rateable — an email a day later is a '
    + 'second ask for something already asked.');

  /* Every push type the table names must be one push.js already knows, or the
     app has a row missing and a tapped notification leads nowhere. */
  const pushSrc = fs.readFileSync(path.join(ROOT, 'utils', 'push.js'), 'utf8');
  Object.keys(P).forEach((event) => {
    const type = P[event].push;
    if (!type) return;
    ok(new RegExp(`${type}:\\s*'`).test(pushSrc),
      `the policy table sends "${event}" as push type "${type}", which utils/push.js does not map `
      + 'to a preference — an unmapped type is unconditional, and it is also a type the app may '
      + 'have no row for');
  });

  // Every entry explains itself, because the next reader is the point.
  Object.keys(P).forEach((event) => {
    ok(P[event].why && P[event].why.length > 20,
      `"${event}" has no \`why\`. A classification nobody can read the reasoning for is one the `
      + 'next person re-litigates from scratch.');
  });
}

/* ══════════════════════════════════════════════════════════════════════════
   E-3 · The preference is read, and the exemption is IN the table.
   ══════════════════════════════════════════════════════════════════════════ */
async function preferencesAreRead() {
  /* The defect: nothing consulted notificationPrefs before emailing. */
  {
    const { gate, sent } = world({ prefs: { jobUpdates: false, payments: true } });
    const r = await gate.notifyClientEvent('booking_received', {
      booking: { _id: 'job-1', trackingCode: 'EBU-K7M2QP', email: 'ada@example.com', phone: '08012345678', notified: { sent: {}, count: 0 } },
      mail: { name: 'Ada', email: 'ada@example.com' },
    });
    ok(!r.emailed && r.reason === 'muted',
      'A CLIENT WHO MUTED JOB UPDATES STILL GOT THE EMAIL. Push has respected this setting all '
      + 'along; email ignored it. The switch was there, they used it, and it did nothing — that '
      + 'is a trust problem before it is a cost problem.');
    ok(sent.length === 0, `${sent.length} email(s) sent to a client who had muted them`);
  }

  /* …but only the category it governs. */
  {
    const { gate } = world({ prefs: { jobUpdates: false, payments: true } });
    const r = await gate.notifyClientEvent('payment_requested', {
      booking: { _id: 'job-2', trackingCode: 'EBU-AAAAAA', email: 'ada@example.com', phone: '08012345678', notified: { sent: {}, count: 0 } },
      mail: { name: 'Ada', email: 'ada@example.com', amount: 50000 },
    });
    ok(r.emailed,
      'muting job updates also silenced a PAYMENT email. They are separate switches for a reason: '
      + 'somebody who stopped progress pings has not agreed to stop being told what they owe.');
  }

  /* No account at all means SEND. Most EBUTECH clients have no account. */
  {
    const { gate } = world({ prefs: null });
    const r = await gate.notifyClientEvent('booking_received', {
      booking: { _id: 'job-3', trackingCode: 'EBU-BBBBBB', email: 'nobody@example.com', phone: '08011111111', notified: { sent: {}, count: 0 } },
      mail: { name: 'Nobody', email: 'nobody@example.com' },
    });
    ok(r.emailed,
      'a client with NO ACCOUNT got nothing. Booking needs no account, so a missing preference '
      + 'object has to mean "send" — anything else silences most of the customer base.');
  }

  /* ── A MUTED EMAIL MUST NOT SPEND THE BOOKING'S BUDGET, OR ITS `once` ────
     The order inside the gate matters. Claiming the `once` mark and the
     ceiling slot BEFORE reading the preference meant a muted client's
     suppressed email was recorded as sent — so somebody who muted job updates,
     missed their booking confirmation, then switched the setting back on would
     never receive it. The mark said it had already gone. */
  {
    const booking = {
      _id: 'job-9', trackingCode: 'EBU-DDDDDD', email: 'ada@example.com',
      phone: '08012345678', notified: { sent: {}, count: 0 },
    };
    const muted = world({ prefs: { jobUpdates: false }, booking });
    await muted.gate.notifyClientEvent('booking_received', {
      booking, mail: { name: 'Ada', email: 'ada@example.com' },
    });
    ok((booking.notified.count || 0) === 0,
      `a suppressed email still spent ${booking.notified.count} of the booking's ceiling. The `
      + 'preference has to be read BEFORE the claim.');
    ok(!(booking.notified.sent || {}).booking_received,
      'A SUPPRESSED EMAIL WAS RECORDED AS SENT. The client muted job updates, missed their '
      + 'booking confirmation, and if they switch the setting back on they will never get it — '
      + 'the mark says it already went.');

    // …and switching the setting back on does deliver it.
    const now = world({ prefs: { jobUpdates: true }, booking });
    const r = await now.gate.notifyClientEvent('booking_received', {
      booking, mail: { name: 'Ada', email: 'ada@example.com' },
    });
    ok(r.emailed,
      'after un-muting, the once-only email still did not arrive — so the suppressed attempt '
      + 'consumed it permanently');
  }

  /* SECURITY MAIL IS EXEMPT, and marked so in the table rather than bypassing. */
  {
    const { gate } = world({ prefs: { jobUpdates: false, payments: false } });
    for (const event of ['email_verification', 'password_reset', 'wallet_pin_reset', 'bookings_list']) {
      // eslint-disable-next-line no-await-in-loop
      const r = await gate.notifyClientEvent(event, {
        clientEmail: 'ada@example.com',
        mail: { name: 'Ada', email: 'ada@example.com', code: '123456' },
      });
      ok(r.emailed,
        `"${event}" was suppressed by a preference. Two of these are how somebody recovers an `
        + 'account they cannot get into, and all of them are often the only channel.');
    }

    const P = gate.POLICY;
    ['email_verification', 'password_reset', 'wallet_pin_reset', 'bookings_list'].forEach((e) => {
      ok(P[e] && P[e].exempt === true,
        `"${e}" is not marked exempt IN THE TABLE. E-3 is specific about this: the exemption has `
        + 'to be visible to the next reader, not an absence they have to notice.');
    });
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   Defect 1 · The rating request was sent twice. `once` is why it cannot be.
   ══════════════════════════════════════════════════════════════════════════ */
async function onceIsOnce() {
  /* The two controllers it fired from no longer send it at all. */
  ['paymentController.js', 'workerJobController.js'].forEach((f) => {
    const src = fs.readFileSync(path.join(ROOT, 'controllers', f), 'utf8');
    ok(!/notifyClientEvent\w*\(\s*'rating_request'/.test(src),
      `controllers/${f} still asks for a rating request. It fired from BOTH controllers, so a `
      + 'client who completed and then paid was asked twice — and the fix is not "ask once by '
      + 'email", because the ring already asks.');
  });

  /* And the receipt, which Paystack can genuinely deliver twice. */
  const { gate, sent } = world();
  const booking = {
    _id: 'job-1', trackingCode: 'EBU-K7M2QP', email: 'ada@example.com',
    phone: '08012345678', notified: { sent: {}, count: 0 },
  };
  const send = () => gate.notifyClientEvent('receipt', {
    booking, mail: { name: 'Ada', email: 'ada@example.com', amount: 50000 },
  });

  const first = await send();
  const second = await send();
  ok(first.emailed, `the first receipt did not send: ${first.reason}`);
  ok(!second.emailed && second.reason === 'already_sent',
    'A SECOND RECEIPT WENT OUT FOR ONE PAYMENT. Paystack redelivers webhooks — that is not a '
    + `hypothetical race, it is documented behaviour. Got ${JSON.stringify(second)}.`);
  ok(sent.filter((e) => e.fn === 'sendClientPaymentReceiptEmail').length === 1,
    `${sent.length} receipt emails were sent for one payment`);

  /* A re-issuable event is NOT capped to one. */
  const { gate: g2 } = world();
  const b2 = {
    _id: 'job-2', trackingCode: 'EBU-CCCCCC', email: 'ada@example.com',
    phone: '08012345678', notified: { sent: {}, count: 0 },
  };
  const a = await g2.notifyClientEvent('arrival_code', { booking: b2, mail: { code: '111111' } });
  const b = await g2.notifyClientEvent('arrival_code', { booking: b2, mail: { code: '222222' } });
  ok(a.emailed && b.emailed,
    'an arrival code could not be RE-ISSUED. A code gets re-sent in real life, and a client '
    + `standing at their own door with a stale code has no way forward. Got ${JSON.stringify(b)}.`);
}

/* ══════════════════════════════════════════════════════════════════════════
   E-4 · The ceiling, and it says so when it bites.
   ══════════════════════════════════════════════════════════════════════════ */
async function theCeiling() {
  const { gate } = world();
  ok(typeof gate.MAX_EMAILS_PER_BOOKING === 'number' && gate.MAX_EMAILS_PER_BOOKING > 5,
    `the ceiling is ${gate.MAX_EMAILS_PER_BOOKING}. A correctly classified booking sends five, `
    + 'and a cap that fires on normal operations is a cap somebody raises without reading it.');
  ok(gate.MAX_EMAILS_PER_BOOKING < 15,
    `the ceiling is ${gate.MAX_EMAILS_PER_BOOKING}, which is not a backstop against anything`);

  const cap = gate.MAX_EMAILS_PER_BOOKING;
  const { gate: g, sent, logs } = world({ capAt: cap });
  const booking = {
    _id: 'job-1', trackingCode: 'EBU-K7M2QP', email: 'ada@example.com',
    phone: '08012345678', notified: { sent: {}, count: 0 },
  };
  // A retry loop on a re-issuable event: the only shape that can run away.
  let last = null;
  for (let i = 0; i < cap + 4; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    last = await g.notifyClientEvent('arrival_code', { booking, mail: { code: '111111' } });
  }
  ok(sent.length === cap,
    `a runaway loop sent ${sent.length} emails against a ceiling of ${cap}`);
  ok(last && last.reason === 'cap_reached',
    `the ceiling reported "${last && last.reason}" rather than cap_reached, so a caller cannot `
    + 'tell "already sent" from "something upstream is retrying"');
  ok(logs.some(([lvl, m]) => lvl === 'warn' && /CEILING/.test(m)),
    'the ceiling bit SILENTLY. It is a backstop against a bug, so hitting it has to be loud '
    + 'enough that the bug gets found rather than absorbed.');
}

/* ══════════════════════════════════════════════════════════════════════════
   The gate never throws into a lifecycle transition (rule 6).
   ══════════════════════════════════════════════════════════════════════════ */
async function neverThrows() {
  purge('utils/clientNotify');
  purge('utils/email');
  purge('models/ContactInquiry');
  purge('models/Client');
  purge('utils/logger');
  stub('utils/logger', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
  stub('models/ContactInquiry', { updateOne: async () => { throw new Error('connection reset'); } });
  stub('models/Client', { findOne: () => { throw new Error('connection reset'); } });
  stub('utils/email', {
    emailEnabled: () => true,
    sendClientPaymentReceiptEmail: async () => { throw new Error('mail provider down'); },
  });
  stub('utils/push', {
    notifyBooking: async () => { throw new Error('expo down'); },
    notifyClient: async () => {}, notifyWorker: async () => {}, isExpoPushToken: () => true,
  });
  /* eslint-disable global-require, import/no-dynamic-require */
  const gate = require(path.join(ROOT, 'utils', 'clientNotify'));
  /* eslint-enable global-require, import/no-dynamic-require */

  let threw = null;
  try {
    await gate.notifyClientEvent('receipt', {
      booking: { _id: 'job-1', trackingCode: 'EBU-K7M2QP', email: 'a@b.c', phone: '08012345678' },
      mail: { amount: 1 },
      push: { title: 'x', body: 'y', data: {} },
    });
  } catch (e) { threw = e; }
  ok(!threw,
    `the gate THREW when everything underneath it failed: ${threw && threw.message}. Rule 6 — a `
    + 'notification that did not go out must never roll back the payment it was about.');
}

/* ══ Run ══════════════════════════════════════════════════════════════════ */

async function main() {
  oneGate();
  await unknownEventSendsNothing();
  classification();
  await preferencesAreRead();
  await onceIsOnce();
  await theCeiling();
  await neverThrows();

  if (errs.length) {
    console.error(`\nFAIL — ${errs.length} problem${errs.length === 1 ? '' : 's'}:\n`);
    errs.forEach((e, i) => console.error(`  ${i + 1}. ${e}\n`));
    process.exit(1);
  }
  console.log('PASS — email is a policy, and the policy is the only way out.');
}

main().catch((e) => { console.error(e); process.exit(1); });
