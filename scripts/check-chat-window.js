#!/usr/bin/env node
/**
 * check-chat-window.js — the four-hour rule, and the ways it fails silently.
 *
 * WHY THIS EXISTS
 * ---------------
 * A job thread shuts four hours after the work is marked complete, so that a
 * client and a professional who met through EBUTECH do not keep a private line
 * open afterwards — the line the next job gets arranged on, and the line a
 * payment gets asked for directly on (CLAUDE.md rule 3).
 *
 * Every way this breaks is SILENT. A `.select()` that forgets `stageTimes`
 * leaves `completedAt` undefined, `threadOpen()` cheerfully returns true, and
 * the rule stops existing without one error being logged. A `canSend` that
 * disagrees with its own `closesAt` shows a live composer under a countdown
 * that has already hit zero. A missing guard on the POST means the composer is
 * cosmetic and a shut thread still accepts messages. None of those throw.
 *
 * So this asserts the properties, not the code:
 *
 *   1. THE RULE IS THE RULE. Not completed → open. Completed and inside four
 *      hours → open. Past four hours → shut. Closed or cancelled → shut
 *      whatever the clock says.
 *   2. IT FAILS OPEN, NEVER SHUT. A missing or unreadable `completedAt` leaves
 *      the thread OPEN. Cutting a client off from someone standing in their
 *      house because a date did not parse is far worse than four extra hours.
 *   3. EVERY QUERY FEEDING THE RULE SELECTS `stageTimes`. The one regression
 *      that would delete the feature without breaking anything.
 *   4. `canSend` AND `closesAt` CANNOT DISAGREE. A past deadline with a live
 *      composer, or a future one on a shut thread, is a screen that lies.
 *   5. BOTH POST GUARDS REFUSE, and say which of the two reasons it was.
 *   6. THE THREE SCREENS RENDER, in a real browser, on both portals: the
 *      countdown above a live composer, the closed-by-stage sentence, and the
 *      four-hours-ran-out sentence — which is a DIFFERENT sentence.
 *   7. THE APP SAYS THE SAME WORDS. Someone who reads "closes at 14:20" on
 *      their phone and opens the account on a laptop must not be told
 *      something subtly different about their own thread.
 *
 * Run: sh scripts/stubs.sh && node scripts/check-chat-window.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const ctl = require('../controllers/jobMessageController');
const { threadOpen, OPEN_AFTER_COMPLETION_MS } = ctl;

const ACCOUNT = process.env.ACCOUNT_BASE || 'http://localhost:4601/account';
const WORKER = process.env.WORKER_BASE || 'http://localhost:4602/worker/dashboard';
const EXEC = process.env.CHROMIUM || process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium';
const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, '..', 'ebutech-app');

const problems = [];
const bad = (m) => problems.push(m);
const read = (p) => fs.readFileSync(p, 'utf8');

const HOUR = 3600000;
/** A booking, as the four-hour rule sees one. */
const booking = (stage, completedMinsAgo) => ({
  stage,
  stageTimes: completedMinsAgo == null
    ? {}
    : { completedAt: new Date(Date.now() - completedMinsAgo * 60000) },
});

/* ── 1. The rule ────────────────────────────────────────────────────────── */
console.log('\n1. The rule');

if (OPEN_AFTER_COMPLETION_MS !== 4 * HOUR) {
  bad(`the window is ${OPEN_AFTER_COMPLETION_MS / HOUR} hours, and the rule is four`);
}

const CASES = [
  // booking,                          open?, why this case is here
  [booking('assigned', null), true, 'assigned, nothing finished — a live job'],
  [booking('in_progress', null), true, 'somebody is doing the work right now'],
  [booking('completed', 1), true, 'finished a minute ago'],
  [booking('completed', 239), true, 'one minute inside the window'],
  [booking('completed', 241), false, 'one minute past the window'],
  [booking('awaiting_payment', 300), false, 'five hours on, money still owed — see the note in the controller'],
  [booking('completed', 60 * 24 * 30), false, 'a month later'],
  [booking('closed', null), false, 'closed, and the clock never started'],
  [booking('closed', 1), false, 'closed a minute after finishing — the stage wins'],
  [booking('cancelled', null), false, 'cancelled'],
  [booking('cancelled', 1), false, 'cancelled, and the stage wins over the clock here too'],
];

CASES.forEach(([b, want, why]) => {
  const got = threadOpen(b);
  if (got !== want) {
    bad(`threadOpen(${b.stage}) = ${got}, expected ${want} — ${why}`);
  }
});
console.log(`   ${CASES.length} states, window = ${OPEN_AFTER_COMPLETION_MS / HOUR}h`);

/* The boundary itself, to the millisecond. `<` not `<=` is arbitrary at the
   exact instant, but it must be one of them consistently and not drift. */
const exact = { stage: 'completed', stageTimes: { completedAt: new Date(Date.now() - 4 * HOUR) } };
if (threadOpen(exact)) bad('a thread exactly four hours old is still open — the boundary has drifted');

/* ── 2. It fails open ───────────────────────────────────────────────────── */
console.log('\n2. It fails open, never shut');

/* A LIVE JOB fails open. Cutting a client off from somebody standing in their
   house because a date did not parse is far worse than four extra hours. */
const DEGRADED = [
  [{ stage: 'assigned', stageTimes: {} }, 'assigned, no stamps'],
  [{ stage: 'in_progress' }, 'no stageTimes on the document at all'],
  [{ stage: 'en_route', stageTimes: { completedAt: 'not a date' } }, 'an unreadable stamp'],
  [{ stage: 'arrived', stageTimes: { completedAt: new Date('nope') } }, 'an Invalid Date'],
];
DEGRADED.forEach(([b, why]) => {
  if (!threadOpen(b)) bad(`threadOpen shut a LIVE thread because ${why} — it must fail OPEN`);
});

/* A FINISHED JOB DOES NOT. This is the other half of the same rule and it was
   missing, which made it a hole rather than a policy.

   `threadOpen` answered "is it finished" by looking for a DATE, so a job with
   no readable `stageTimes.completedAt` fell through to "not finished: still a
   live job" — however plainly its own stage said otherwise. Two ways that
   happens for real:

     · A job completed before `stageTimes` existed carries only the legacy
       top-level `completedAt`, which the function never read. Every one of
       those threads was open FOR EVER: not four extra hours, indefinitely,
       which is exactly the private line this rule exists to close.
     · A projection that forgets the field (§3 guards the two known queries,
       but only those two).

   A job at `paid` is not in progress. The absence of a stamp there is missing
   data, and the answer is the next-best stamp, not "still running". */
const FINISHED_WITHOUT_A_STAMP = [
  [{ stage: 'completed', completedAt: new Date(Date.now() - 9 * HOUR) },
    'the LEGACY top-level completedAt, nine hours ago'],
  [{ stage: 'awaiting_payment', completedAt: new Date(Date.now() - 9 * HOUR) },
    'legacy stamp, awaiting payment'],
  [{ stage: 'paid', stageTimes: {}, updatedAt: new Date(Date.now() - 9 * HOUR) },
    'no stamp of either kind, but paid nine hours ago'],
  [{ stage: 'completed', stageTimes: { completedAt: 'not a date' }, updatedAt: new Date(Date.now() - 9 * HOUR) },
    'an unreadable stamp on a finished job'],
];
FINISHED_WITHOUT_A_STAMP.forEach(([b, why]) => {
  if (threadOpen(b)) {
    bad(`threadOpen left a FINISHED thread open with ${why} — the four-hour rule `
      + 'does not apply to it at all, which is the hole, not the policy');
  }
});

/* And the legacy stamp inside the window is still open, so the fallback is a
   fallback and not a blanket shutdown. */
if (!threadOpen({ stage: 'completed', completedAt: new Date(Date.now() - 60000) })) {
  bad('a job completed a minute ago with only the legacy stamp is shut — the '
    + 'fallback is meant to READ the legacy field, not to ignore the clock');
}

// And the one thing that must still shut: nothing at all.
if (threadOpen(null) || threadOpen(undefined)) bad('threadOpen(null) is open — no booking is not a thread');
console.log(`   ${DEGRADED.length} live degraded inputs still open, `
  + `${FINISHED_WITHOUT_A_STAMP.length} finished ones shut`);

/* ── 3. Every query feeding the rule selects stageTimes ─────────────────── */
console.log('\n3. stageTimes is selected everywhere the rule is used');

const ctlSrc = read(path.join(ROOT, 'controllers/jobMessageController.js'));
/* `.select('…')` calls in the file that feeds `buildInbox`. Both conversation
   lists project a field list, and a list without `stageTimes` is the silent
   regression this whole check exists for: `completedAt` comes back undefined,
   `threadOpen` fails open by design, and every closed thread reopens. */
const selects = ctlSrc.match(/\.select\('([^']+)'\)/g) || [];
const inboxSelects = selects.filter((s) => /trackingCode/.test(s));
if (inboxSelects.length !== 2) {
  bad(`expected 2 conversation-list .select() calls in jobMessageController, found ${inboxSelects.length}`);
}
inboxSelects.forEach((s) => {
  if (!/\bstageTimes\b/.test(s)) {
    bad(`a conversation-list .select() omits stageTimes — every closed thread silently reopens: ${s}`);
  }
  if (!/\bstage\b/.test(s)) bad(`a conversation-list .select() omits stage: ${s}`);
  /* The LEGACY top-level stamp, which finishedAt() falls back to for jobs
     completed before stageTimes existed. Omitting it puts those threads back
     in the "no stamp" branch, where only `updatedAt` and the stage save them —
     and it is `updatedAt` that then decides the window, which is a different
     and wronger date. */
  if (!/\bcompletedAt\b/.test(s)) {
    bad(`a conversation-list .select() omits the legacy completedAt — a job from `
      + `before stageTimes existed loses its real finish time: ${s}`);
  }
  if (!/\bupdatedAt\b/.test(s)) {
    bad(`a conversation-list .select() omits updatedAt, which is finishedAt()'s `
      + `last resort for a finished job with no readable stamp: ${s}`);
  }
});

/* The two single-thread loaders use findById / findOne with NO projection, so
   they carry the whole document. If either ever grows a .select(), it has to
   grow stageTimes with it — assert the shape rather than trusting it. */
['ContactInquiry.findById(req.params.id)', 'ContactInquiry.findOne({ trackingCode: code })'].forEach((call) => {
  const i = ctlSrc.indexOf(call);
  if (i === -1) { bad(`could not find "${call}" — the thread loaders have moved, re-check this rule by hand`); return; }
  const tail = ctlSrc.slice(i, i + 240);
  if (/\.select\(/.test(tail.split('\n')[0])) {
    bad(`${call} grew a projection — it must include stageTimes and stage or threadOpen goes blind`);
  }
});
console.log(`   ${inboxSelects.length} inbox projections + 2 unprojected loaders`);

/* ── 4. canSend and closesAt cannot disagree ────────────────────────────── */
console.log('\n4. canSend and closesAt agree, on every surface');

/** Every response shape that carries the pair, straight off the stubs. */
async function payloads() {
  const get = async (u) => {
    const res = await fetch(u);
    const j = await res.json();
    return j.data;
  };
  return [
    ['client thread (open)', await get('http://localhost:4601/api/client/bookings/EBU-REMOTE/messages')],
    ['client thread (closed by stage)', await get('http://localhost:4601/api/client/bookings/EBU-ONSITE/messages')],
    ['client thread (window ran out)', await get('http://localhost:4601/api/client/bookings/EBU-TIMEUP/messages')],
    ['worker thread (open)', await get('http://localhost:4602/api/worker/jobs/j-remote/messages')],
    ['worker thread (closed by stage)', await get('http://localhost:4602/api/worker/jobs/j-onsite/messages')],
    ['worker thread (window ran out)', await get('http://localhost:4602/api/worker/jobs/j-timeup/messages')],
  ];
}

/* ── 5-7 need a browser and the stubs ───────────────────────────────────── */
(async () => {
  for (const [what, d] of await payloads()) {
    if (d.canSend === undefined) { bad(`${what}: no canSend on the response`); continue; }
    if (d.stage === undefined) bad(`${what}: no stage — a shut thread cannot say WHY it shut`);
    const at = d.closesAt ? new Date(d.closesAt).getTime() : null;
    if (d.canSend && at !== null && at <= Date.now()) {
      bad(`${what}: canSend is true but closesAt is in the past — a live composer under a dead countdown`);
    }
    if (!d.canSend && at !== null && at > Date.now()) {
      bad(`${what}: the composer is gone but closesAt is still in the future`);
    }
    if (d.canSend && d.messages === undefined) bad(`${what}: no messages array`);
  }

  /* ── 5. The POST guards ──
     Asserted against the controller source rather than a live Mongo, because
     there is no Mongo here. Both sends must go through threadOpen(), and both
     must distinguish the two reasons — "this job is closed" and "the four
     hours ran out" are different things to be told. */
  console.log('\n5. Both POST guards refuse, and say which reason');
  ['workerSend', 'clientSend'].forEach((fn) => {
    const i = ctlSrc.indexOf(`exports.${fn} =`);
    if (i === -1) { bad(`${fn} is gone`); return; }
    const body = ctlSrc.slice(i, i + 1400);
    if (!/if\s*\(!threadOpen\(/.test(body)) {
      bad(`${fn} does not refuse on !threadOpen() — the composer is cosmetic and a shut thread still accepts messages`);
    }
    if (!/CLOSED_STAGES\.includes/.test(body)) {
      bad(`${fn} gives one message for both reasons — a cancelled booking and a spent window read the same`);
    }
    if (!/409/.test(body)) bad(`${fn} does not answer 409 on a shut thread`);
  });

  /* ── 6. The three screens ── */
  console.log('\n6. The three screens, in a browser');
  const browser = await chromium.launch({ executablePath: EXEC });
  const PHONE = { viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

  /* Open a conversation by ROW INDEX and read the three things that matter.
     Indexed, not `:nth-child` — the search box is the list's first child, so
     `.chat-row:nth-child(1)` matches nothing at all and `:nth-child(2)` is the
     first row. Both are silent: the first times out, the second opens the
     wrong conversation and asserts against it. */
  async function inspect(pg, i) {
    const rows = await pg.$$('.chat-row[data-chat]');
    if (!rows[i]) {
      bad(`no conversation at row ${i + 1} — ${rows.length} rows on screen, the fixtures have changed`);
      return { composer: false, closing: '', closed: '' };
    }
    await rows[i].click();
    await pg.waitForTimeout(700);
    // Measured, not merely present: a composer with no height is a composer
    // nobody can type in, and this whole check is about what a person sees.
    const out = await pg.evaluate(() => {
      const vis = (el) => !!(el && el.offsetHeight > 0);
      const t = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
      return {
        composer: vis(document.querySelector('.chat-composer'))
          && vis(document.querySelector('.chat-input'))
          && vis(document.querySelector('.chat-send')),
        closing: t(document.querySelector('.chat-closing')),
        closed: t(document.querySelector('.chat-closed-bar')),
      };
    });
    await pg.click('.chat-back');
    await pg.waitForTimeout(500);
    return out;
  }

  const FOUR_HOUR_LINE = 'This conversation closed four hours after the job was completed.';
  const CLOSED_LINE = 'This job is closed. The conversation is kept as a record.';

  /* BOTH portals now reach EBUCHAT from a tab of its own. The worker's used to
     be Jobs → a conversations entry on that screen, which is why it had two
     steps here; EBUCHAT took the bar slot that Account gave up. */
  const ROUTES = [
    ['account', ACCOUNT, ['[data-view="chats"]'], false],
    ['worker portal', WORKER, ['[data-view="chats"]'], true],
  ];

  for (const [label, url, steps, signedIn] of ROUTES) {
    const ctx = await browser.newContext(PHONE);
    // The worker portal is behind a session; without a token it renders the
    // sign-in screen, where nothing this check looks for exists.
    if (signedIn) {
      await ctx.addInitScript(() => localStorage.setItem('ebutech_worker_token', 'stub-token'));
    }
    const pg = await ctx.newPage();
    const errs = [];
    pg.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message));
    // The broken photo URL is a fixture — it is how the initials fallback gets
    // tested — so its 404 is expected and is not a page error.
    pg.on('console', (m) => {
      if (m.type() !== 'error') return;
      if (/no-such-photo|favicon|logo36|404/.test(m.text())) return;
      errs.push(m.text());
    });
    await pg.goto(url, { waitUntil: 'networkidle' });
    await pg.waitForTimeout(600);
    for (const s of steps) {
      await pg.click(s).catch(() => bad(`${label}: could not reach EBUCHAT — "${s}" is not on screen`));
      await pg.waitForTimeout(700);
    }

    const rows = await pg.$$eval('.chat-row[data-chat]', (els) => els.length);
    if (rows !== 3) { bad(`${label}: inbox has ${rows} rows, expected the 3 fixtures`); }

    // Row 1 — live, on the clock: composer present AND a countdown above it.
    const live = await inspect(pg, 0);
    if (!live.composer) bad(`${label}: the open conversation has no composer`);
    if (!/closes in \d+ minutes?\./.test(live.closing)) {
      bad(`${label}: an open thread 40 minutes from closing shows no countdown (saw "${live.closing}")`);
    }

    // Row 2 — closed by stage.
    const closed = await inspect(pg, 1);
    if (closed.composer) bad(`${label}: a closed job still shows a composer`);
    if (closed.closed !== CLOSED_LINE) {
      bad(`${label}: closed-by-stage reads "${closed.closed}", expected "${CLOSED_LINE}"`);
    }

    // Row 3 — the window ran out. A DIFFERENT sentence, and the whole point:
    // "this job is closed" would be wrong, the job is not closed.
    const spent = await inspect(pg, 2);
    if (spent.composer) bad(`${label}: a thread past its window still shows a composer`);
    if (!spent.closed.startsWith(FOUR_HOUR_LINE)) {
      bad(`${label}: a spent window reads "${spent.closed}", expected it to start "${FOUR_HOUR_LINE}"`);
    }
    if (spent.closed === closed.closed) {
      bad(`${label}: a closed job and a spent window say the same thing — one of them is wrong`);
    }

    if (errs.length) bad(`${label}: page errors — ${errs.slice(0, 3).join(' | ')}`);
    await ctx.close();
  }
  await browser.close();

  /* ── 7. The app says the same words ── */
  console.log('\n7. The app and the website agree, word for word');
  const chromeSrc = read(path.join(ROOT, 'public/portal-chrome.js'));
  const appChat = path.join(APP, 'src/components/ChatScreen.tsx');
  if (!fs.existsSync(appChat)) {
    console.log('   (app repo not checked out here — skipped)');
  } else {
    const appSrc = read(appChat);
    // The sentences, not the code: two implementations in two languages that
    // must put identical words in front of the same person.
    const SENTENCES = [
      'This booking was cancelled. The conversation is kept as a record.',
      'This job is closed. The conversation is kept as a record.',
      'This conversation closed four hours after the job was completed. ',
      'It is kept as a record. Contact EBUTECH if you still need something.',
      'This conversation closes in ',
      'This conversation closes ',
    ];
    SENTENCES.forEach((s) => {
      if (!chromeSrc.includes(s)) bad(`the website no longer says "${s.trim()}"`);
      if (!appSrc.includes(s)) bad(`the app no longer says "${s.trim()}" — the two surfaces have drifted`);
    });
    // The countdown's shape, which is where they would drift first.
    if (!/minute\$\{mins === 1 \? '' : 's'\}/.test(appSrc)) {
      bad('the app lost the singular/plural on the countdown minute');
    }
    if (!appSrc.includes("'tomorrow at'")) bad('the app lost the tomorrow case on the countdown');
    console.log(`   ${SENTENCES.length} sentences, identical on both`);
  }

  /* ── Verdict ── */
  console.log('\n' + '─'.repeat(72));
  if (problems.length) {
    console.log(`✗ ${problems.length} problem${problems.length === 1 ? '' : 's'}\n`);
    problems.forEach((p, i) => console.log(`  ${i + 1}. ${p}`));
    console.log('');
    process.exit(1);
  }
  console.log('✓ the four-hour rule holds: server, both portals, and the app say the same thing\n');
})().catch((e) => {
  console.error('\n✗ check-chat-window crashed:', e.message);
  process.exit(1);
});
