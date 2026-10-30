// Break the profession-shaped application form on purpose, one way at a time,
// and require check-apply-shape.js to notice.
//
// check-apply-shape passed on its first run, which is exactly when a check is
// worth distrusting: a script that asserts nothing passes beautifully. Each
// fault below is a one-line edit somebody could plausibly make — relax a
// default, drop a hook, delete a line that looks redundant — and each one puts
// the form back to turning people away or the endpoint back to accepting an
// application with no identity in it.
//
// Nothing is left behind: the tree is restored in a finally, and the script
// re-runs the check afterwards to prove it came back clean.
//
// Run: node scripts/verify-apply-shape.js   (takes a few minutes)

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const p = (rel) => path.join(root, rel);

function checkPasses() {
  try {
    execFileSync(process.execPath, [p('scripts/check-apply-shape.js')], {
      cwd: root, stdio: 'ignore', timeout: 300000,
    });
    return true;
  } catch (e) {
    return false;
  }
}

const FAULTS = [
  {
    what: 'the CV required of everybody again',
    rel: 'models/Profession.js',
    from: "  cv: 'optional',\n  certificate: 'optional',",
    to: "  cv: 'required',\n  certificate: 'optional',",
  },
  {
    what: 'the site questions put back in front of a remote developer',
    rel: 'views/pages/apply.ejs',
    from: '<div class="form-field jw-span-2" data-need="site"><label>Areas you can work in',
    to: '<div class="form-field jw-span-2"><label>Areas you can work in',
  },
  /* AN EARLY RETURN WHEN HIDING, which is the plausible version of this
     mistake: "if it is not shown there is nothing to do". There is — the
     `required` attribute has to come off with it, and the town list and the
     travel question are both authored `required`, so a remote developer ends
     up unable to pass step 2 with nothing on screen to fix. */
  {
    what: 'a hidden field left required, so Next cannot be reached',
    rel: 'public/apply.js',
    from: "    el.classList.toggle('jw-hidden', !shown);\n    var explicit",
    to: "    el.classList.toggle('jw-hidden', !shown);\n    if (!shown) return;\n    var explicit",
  },
  {
    what: 'an abandoned file still attached under the new profession',
    rel: 'public/apply.js',
    from: "      if (!shown && input.type === 'file') input.value = '';",
    to: '',
  },
  {
    what: 'the star left saying "required" over a field nothing checks',
    rel: 'public/apply.js',
    from: "    el.querySelectorAll('.req-star').forEach(function (s) {\n      s.classList.toggle('jw-hidden', !anyRequired);\n    });",
    to: '',
  },
  /* THE LOAD-BEARING CALL is the one in fillProfessions, not the one in
     restoreDraft. On a real load the draft is restored before the professions
     arrive over the network, so the saved profession is still sitting in
     `pendingProfession` and fillProfessions is what ends up applying the
     shape. Deleting the restoreDraft copy therefore changes nothing anybody
     can observe — it went unnoticed here for exactly that reason — and a fault
     the check cannot see is a lie about coverage, so this targets the call
     that does the work instead. Without it, a returning developer gets the
     generic form back on their second attempt, which is the attempt somebody
     actually abandons. */
  {
    what: 'the shape never re-applied when the profession list lands',
    rel: 'public/apply.js',
    from: "    // The shape belongs to a profession, so it can only be settled once the\n    // list has arrived and any restored draft has been put back.\n    applyShape();",
    to: '',
  },
  {
    what: 'the submit endpoint back to checking no documents at all',
    rel: 'controllers/professionalApplicationController.js',
    from: '    const shortfall = missingRequirements(documents, requirements, b);\n    if (shortfall) return next(new AppError(shortfall, 422));',
    to: '',
  },
  {
    what: 'the photograph dropped from what every applicant must send',
    rel: 'controllers/professionalApplicationController.js',
    from: "  ['selfie', 'a photograph of yourself'],",
    to: '',
  },
  {
    what: "the driver's licence pointed at the wrong stored category",
    rel: 'controllers/professionalApplicationController.js',
    from: "  ['driversLicence', 'driversLicence', \"a driver's licence\"],",
    to: "  ['driversLicence', 'certificate', \"a driver's licence\"],",
  },
  {
    what: 'the upload field multer was never told about',
    rel: 'middleware/applicationUpload.js',
    from: "  { name: 'driversLicence', maxCount: 1 },",
    to: '',
  },
];

console.log('\nverify-apply-shape — the check has to see each of these\n');

if (!checkPasses()) {
  console.log('  check-apply-shape.js FAILS on the clean tree. Fix that first: this '
    + 'script can only tell you a fault was caught if the baseline is green.\n');
  process.exit(1);
}
console.log('  baseline: check-apply-shape.js passes on the clean tree\n');

const originals = new Map();
let missed = 0;

try {
  for (const f of FAULTS) {
    const file = p(f.rel);
    if (!originals.has(file)) originals.set(file, fs.readFileSync(file, 'utf8'));
    const src = originals.get(file);
    const at = src.indexOf(f.from);
    if (at === -1 || src.indexOf(f.from, at + 1) !== -1) {
      missed += 1;
      console.log(`  SETUP  ${f.what}\n         anchor is ${at === -1 ? 'missing' : 'not unique'} `
        + `in ${f.rel}. The fault was never injected, so a pass below means nothing.`);
      continue;
    }
    fs.writeFileSync(file, src.slice(0, at) + f.to + src.slice(at + f.from.length));
    const caught = !checkPasses();
    fs.writeFileSync(file, src);
    console.log(`  ${caught ? 'caught ' : 'MISSED '} ${f.what}`);
    if (!caught) missed += 1;
  }
} finally {
  for (const [file, src] of originals) fs.writeFileSync(file, src);
}

if (!checkPasses()) {
  console.log('\n  The tree did not come back clean. Run `git diff` on the files above.\n');
  process.exit(1);
}

if (missed) {
  console.log(`\n${missed} of ${FAULTS.length} faults went unnoticed. Each one is a way `
    + 'the form turns people away, or the endpoint accepts an application with no '
    + 'identity in it, with a green check beside it.\n');
  process.exit(1);
}

console.log(`\nAll ${FAULTS.length} faults caught, and the tree restored.\n`);
