// Rule 5: a push notification renders on a locked screen, in public.
//
// CLAUDE.md states it plainly — push titles and bodies carry no client name,
// phone or address, and no worker name. Just a generic line, plus the
// identifier in `data`, which only the app can read.
//
// This adds one more thing to that list, because the audit found it on a
// worker's lock screen: NO TRACKING CODE. `GET /api/contact/track/:code` is
// public and rate-limited, and it returns the client's service and state
// together with the assigned worker's name, phone and verification code. The
// code is therefore a bearer credential. `Client paid for EBU-A1B2C3` on a
// notification shade is a working key to somebody's booking, readable by
// anyone standing behind that worker in a queue.
//
// Static, deliberately. A rendered check would only catch the pushes a test
// run happens to trigger, and the dangerous one is always the branch nobody
// exercised.
//
// Run: node scripts/check-push-privacy.js      (no server, no database)

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FILES = ['controllers', 'utils'];

const errs = [];
const note = (m) => errs.push(m);

/**
 * Interpolations that must never appear in a title or body, and why.
 * Matched against the SOURCE of the template literal, so `${job.trackingCode}`
 * is caught before it ever becomes a string.
 */
const FORBIDDEN = [
  [/\$\{[^}]*\btrackingCode\b[^}]*\}/, 'a TRACKING CODE — a bearer credential that opens '
    + 'GET /api/contact/track/:code and reveals the worker\'s name, phone and verification code'],
  [/\$\{[^}]*\.(phone|email)\b[^}]*\}/, 'a PHONE or EMAIL address'],
  [/\$\{[^}]*\baddress\b[^}]*\}/, 'a street ADDRESS'],
  // PERSON names only. The first version matched any `.name` and fired on
  // `specificService.name` — "Fan repairs" is a service, not a person, and
  // telling a worker what the job is is the entire point of the notification.
  // A check that cries wolf on correct code gets ignored, and then it protects
  // nothing.
  [/\$\{[^}]*\b(client|worker|assignedWorker|customer|inquiry|job|booking)\.(name|fullName)\b[^}]*\}/,
    'somebody\'s NAME'],
  [/\$\{[^}]*\bfullName\b[^}]*\}/, 'somebody\'s FULL NAME'],
  [/\$\{[^}]*\barrival[^}]*\}/i, 'an ARRIVAL or START CODE — the one thing the anti-fraud '
    + 'mechanism exists to keep off a screen the worker can see'],
  [/\$\{[^}]*\bcode\b[^}]*\}/, 'something called `code` — if it is the arrival code this is '
    + 'the fraud the mechanism exists to prevent; if it is the tracking code it is a bearer token'],
];

/** Titles and bodies, wherever a notification is built. */
const FIELD = /\b(title|body)\s*:\s*(`[^`]*`|'[^']*'|"[^"]*")/g;

function scan(file) {
  const raw = fs.readFileSync(file, 'utf8');
  // Comments explain these rules and quote the very strings they forbid, so a
  // scan that cannot tell code from its own documentation fails forever on a
  // correct file — and a check nobody believes is worse than no check.
  const src = raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  let m;
  while ((m = FIELD.exec(src)) !== null) {
    const field = m[1];
    const literal = m[2];
    // A plain quoted string has no interpolation and cannot leak anything.
    if (literal[0] !== '`') continue;

    for (const [pattern, why] of FORBIDDEN) {
      if (pattern.test(literal)) {
        const line = src.slice(0, m.index).split('\n').length;
        note(`${path.relative(ROOT, file)}:~${line} — push ${field} contains ${why}\n`
           + `        ${literal.replace(/\s+/g, ' ').slice(0, 100)}`);
        break;                                  // one reason per site is enough
      }
    }
  }
}

for (const dir of FILES) {
  const d = path.join(ROOT, dir);
  if (!fs.existsSync(d)) continue;
  for (const f of fs.readdirSync(d)) {
    if (f.endsWith('.js')) scan(path.join(d, f));
  }
}

/* ── The identifier still has to reach the app, in `data` ────────────────────
   Stripping a body is only correct if the app can still tell WHICH job the
   notification is about. Every notify* call must carry a data payload. */
// CONTROLLERS ONLY, and only calls that actually pass a payload object.
// utils/push.js DEFINES notifyBooking and notifyWorker, so scanning it counted
// the definitions as call sites with no data and reported a file that is by
// definition correct.
{
  const d = path.join(ROOT, 'controllers');
  for (const f of fs.readdirSync(d)) {
    if (!f.endsWith('.js')) continue;
    const src = fs.readFileSync(path.join(d, f), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    // A call whose second argument opens an object literal — the shape every
    // real notification uses.
    const calls = src.match(/\bnotify(Booking|Worker)\s*\([^;]*?\{/g) || [];
    const datas = src.match(/\bdata:\s*\{\s*type:/g) || [];
    if (calls.length && datas.length < calls.length) {
      note(`${f} — ${calls.length} notify* calls but only ${datas.length} carry a `
         + '`data: { type: … }` payload. A push with a generic body and no data is '
         + 'a notification the app cannot act on when tapped.');
    }
  }
}

console.log(errs.length
  ? '\nISSUES:\n - ' + errs.join('\n - ') + '\n'
  : '\nNO ISSUES — no push title or body carries a name, a phone, an address, or a code\n');
process.exit(errs.length ? 1 : 0);
