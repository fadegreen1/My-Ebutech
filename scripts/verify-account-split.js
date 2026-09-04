// verify-account-split.js — does check-account-split.js actually catch anything?
//
// A check that has never failed proves nothing: it might be asserting on a
// selector that stopped matching two refactors ago and passing on an empty
// set. This breaks the account eight different ways, one at a time, and
// requires the check to fail on each. Every file is restored afterwards,
// including if this script throws.
//
// THE STUB IS RESTARTED between faults, because two of them are in files the
// stub serves and one is in the stub itself.
//
// Run: node scripts/verify-account-split.js
//   (slow — each fault drives a real browser through five screens)

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const F = {
  js: 'public/account-page.js',
  css: 'public/portal.css',
  ejs: 'views/pages/account.ejs',
};

/* [name, file, find, replace] — `find` must appear exactly once, or the fault
   was never injected and a "caught" result would be meaningless. */
const FAULTS = [
  ['a Home switch that changes nothing',
    'js', '(hp.browse ? homeBrowse() : \'\') +', 'homeBrowse() +'],
  ['the preference never written',
    'js', 'window.localStorage.setItem(HOME_PREF_KEY, JSON.stringify(next));', 'void next;'],
  ['a preference defaulting to off',
    'js', "var out = { owed: true, again: true, browse: true };",
    "var out = { owed: true, again: true, browse: false };"],
  ['a moved row left behind on the account',
    'js', "h += group('Share', [",
    "h += group('Help', [rowBtn('i-chat', 'Chat on WhatsApp', '', 'data-invite')]);\n    h += group('Share', ["],
  ['the old "Terms and legal" wording',
    'js', "group('Terms and legal notices', legalRows)", "group('Terms and legal', legalRows)"],
  ['the tabs in the wrong order',
    'ejs', '<button class="tab" role="tab" data-view="ebupay" aria-selected="false">',
    '<button class="tab" role="tab" data-view="zzz" aria-selected="false">'],
  ['a tab whose view does not exist',
    'js', 'settings: viewSettings, care: viewCare, ebupay: viewEbupay,',
    'settings: viewSettings, care: viewCare,'],
  ['an FAQ answer that cannot be opened',
    'css', '[data-portal] .faq-q {\n  display: flex;',
    '[data-portal] .faq-q {\n  pointer-events: none;\n  display: flex;'],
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

const restart = () => {
  // In a FILE, never inline: stubs.sh matches its own process list, so a
  // compound command carrying a stub's filename kills the caller.
  execFileSync('sh', [path.join(__dirname, 'stubs.sh')], { stdio: 'pipe' });
};

function checkPasses() {
  try {
    execFileSync('node', [path.join(__dirname, 'check-account-split.js')], { stdio: 'pipe' });
    return true;
  } catch { return false; }
}

let missed = 0;
try {
  restart();
  if (!checkPasses()) {
    console.log('  FAIL  the check does not pass on the real files — fix that first\n');
    process.exit(1);
  }
  console.log('  ok    the check passes on the real files\n');

  for (const [name, key, find, replace] of FAULTS) {
    const rel = F[key];
    const body = original[key];
    const hits = body.split(find).length - 1;
    if (hits !== 1) {
      console.log(`  FAIL  "${name}": the anchor appears ${hits} times in ${rel}, expected 1`);
      missed += 1;
      continue;
    }
    fs.writeFileSync(path.join(ROOT, rel), body.replace(find, replace));
    restart();
    const caught = !checkPasses();
    fs.writeFileSync(path.join(ROOT, rel), body);
    console.log(caught ? `  ok    caught: ${name}` : `  FAIL  MISSED: ${name}`);
    if (!caught) missed += 1;
  }
} finally {
  restore();
  try { restart(); } catch { /* the caller can bring them up again */ }
}

console.log(
  missed === 0
    ? `\nAll ${FAULTS.length} faults caught. The check is doing its job.\n`
    : `\n${missed} fault(s) went unnoticed — the check is weaker than it reads.\n`,
);
process.exit(missed === 0 ? 0 : 1);
