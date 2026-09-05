// verify-worker-setup.js — does check-worker-setup.js catch anything?
//
// The bug it was written for is a TIMING one: the route awaited the mail send.
// A check that asserts on timing is the easiest kind to write wrong — measure
// the wrong thing, or measure it with too generous a ceiling, and it passes
// whatever the route does. So the first fault below is the original bug,
// restored exactly.
//
// Run: node scripts/verify-worker-setup.js

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const F = {
  ctrl: 'controllers/workerAuthController.js',
  routes: 'routes/workerRoutes.js',
  creds: 'utils/workerCredentials.js',
};

/* [name, file, find, replace] — `find` must appear exactly once. */
const FAULTS = [
  /* THE ORIGINAL. Await the mail send and the route is as slow as the mail
     provider — which on the SMTP path is two connection timeouts back to back.
     The worker sees an error, retries, and every retry kills the last link. */
  ['the route awaiting the mail send again',
    'ctrl',
    `      sendWorkerLoginSetupEmail({
        name: worker.fullName, email: worker.email, workerNumber: worker.workerNumber, setupUrl,
      }).catch((e) => logger.error(`,
    `      await sendWorkerLoginSetupEmail({
        name: worker.fullName, email: worker.email, workerNumber: worker.workerNumber, setupUrl,
      }).catch((e) => logger.error(`],

  /* One bucket for three different acts, which is what left a worker who had
     fumbled their PIN unable to ask for the link that fixes it. */
  ['sign-in and the setup link sharing one budget',
    'routes',
    "router.post('/auth/request-setup', workerSetupRequestLimiter, authController.requestSetup);",
    "router.post('/auth/request-setup', workerAuthLimiter, authController.requestSetup);"],

  /* Keyed by address, so on a carrier NAT one worker's attempts lock out
     everybody else behind the same address. */
  ['the limiter keyed by address again',
    'routes',
    `const byWorker = (req) => {
  const n = String((req.body && req.body.workerNumber) || '').trim().toUpperCase();
  return /^EBW-[A-Z0-9]{8}$/.test(n) ? \`w:\${n}\` : \`ip:\${req.ip}\`;
};`,
    "const byWorker = () => 'one-bucket-for-everybody';"],

  /* A Worker Number made of characters nobody can read off a screen. The
     login route only accepts EBW- plus eight, so a longer one can never sign
     in at all. */
  ['a Worker Number alphabet with lookalike characters',
    'creds',
    "const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no O, I, L, 0, 1",
    "const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';"],

  /* The setup token surviving its own use, so the emailed link stays live for
     anyone who later reads that inbox. */
  ['the setup link staying live after it is used',
    'ctrl',
    '    worker.setupTokenHash = undefined;',
    '    worker.setupTokenHash = worker.setupTokenHash;'],

  /* Rule 7: an unknown Worker Number answering differently turns this into an
     oracle for testing whether somebody works for EBUTECH. */
  ['an unknown Worker Number answering differently',
    'ctrl',
    '    if (!worker) return res.status(200).json(generic);',
    "    if (!worker) return res.status(404).json({ status: 'fail', message: 'No such worker.' });"],

  /* And the other half of the same rule: a malformed number answering
     differently from an unknown one tells an attacker their guess at least had
     the right shape, which is most of the work. */
  ['a malformed Worker Number answering differently from an unknown one',
    'ctrl',
    "    if (!/^EBW-[A-Z0-9]{8}$/.test(workerNumber)) return res.status(200).json(generic);",
    "    if (!/^EBW-[A-Z0-9]{8}$/.test(workerNumber)) return res.status(400).json({ status: 'fail', message: 'That is not a Worker Number.' });"],
];

const original = {};
for (const [k, rel] of Object.entries(F)) {
  original[k] = fs.readFileSync(path.join(ROOT, rel), 'utf8');
}
const restore = () => {
  for (const [k, rel] of Object.entries(F)) {
    fs.writeFileSync(path.join(ROOT, rel), original[k]);
  }
};

function checkPasses() {
  try {
    execFileSync('node', [path.join(__dirname, 'check-worker-setup.js')], { stdio: 'pipe' });
    return true;
  } catch { return false; }
}

let missed = 0;
try {
  if (!checkPasses()) {
    console.log('  FAIL  check-worker-setup.js does not pass on the real files — fix that first\n');
    process.exit(1);
  }
  console.log('  ok    check-worker-setup.js passes on the real files\n');

  for (const [name, key, find, replace] of FAULTS) {
    const body = original[key];
    const hits = body.split(find).length - 1;
    if (hits !== 1) {
      console.log(`  FAIL  "${name}": the anchor appears ${hits} times in ${F[key]}, expected 1`);
      missed += 1;
      continue;
    }
    fs.writeFileSync(path.join(ROOT, F[key]), body.replace(find, replace));
    const caught = !checkPasses();
    restore();
    console.log(caught ? `  ok    caught: ${name}` : `  FAIL  MISSED: ${name}`);
    if (!caught) missed += 1;
  }
} finally {
  restore();
}

console.log(
  missed === 0
    ? `\nAll ${FAULTS.length} faults caught. The check is doing its job.\n`
    : `\n${missed} fault(s) went unnoticed — the check is weaker than it reads.\n`,
);
process.exit(missed === 0 ? 0 : 1);
