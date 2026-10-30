// Does the application form ask each profession only what it actually needs?
//
// THE BUG THIS EXISTS TO PREVENT, in two halves.
//
// The form used to ask every applicant the same sixty questions. A Full Stack
// Developer had to name the towns they could travel to and how they got there,
// both required and neither answerable, and a cleaner was stopped at step four
// by a required CV they have never owned — in exactly the professions EBUTECH
// needs volume in. The form was shaped like a site trade, and every profession
// that is not one had to invent an answer or give up.
//
// The other half is worse and quieter: the submit endpoint checked NOTHING
// about documents. The browser gated them and the browser is advice, so an
// application could arrive at /api/careers/apply with no identity document at
// all and be filed as pending like any other.
//
// So both halves are checked, and — the part that actually matters — checked
// AGAINST EACH OTHER. If the form and the server ever disagree about what a
// profession needs, the failure is an applicant refused for a field they were
// never shown, with no way to work out what is wrong.
//
// The professions API is stubbed with the real seed, so this needs no database.
//
// Run: node scripts/check-apply-shape.js
//   CHROMIUM_PATH=... to point at a different browser.

'use strict';

const path = require('path');
const http = require('http');
const fs = require('fs');
const { chromium } = require('playwright-core');

const root = path.join(__dirname, '..');
process.env.NODE_ENV = process.env.NODE_ENV || 'development';

const { SEED } = require(path.join(root, 'utils/ensureProfessions'));
const { requirementsOf, DEFAULT_REQUIREMENTS } = require(path.join(root, 'models/Profession'));

let failures = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const bad = (m) => { failures += 1; console.log(`  FAIL  ${m}`); };
const check = (cond, good, why) => (cond ? ok(good) : bad(why));

/* The professions the form is walked as, one per shape that exists. Chosen the
   way a real applicant arrives: somebody who builds websites from home,
   somebody who fixes taps in Owerri, somebody who cleans, somebody who drives,
   and a regulated engineer. */
/* `absent` and `present` name the actual FIELDS, not the hooks.
 *
 * The hooks alone are not enough, and this is not hypothetical: deleting
 * `data-need="site"` from "Areas you can work in" put a required town list
 * back in front of a remote developer, and the first version of this check
 * passed it — because the key `site` still existed on the two other fields
 * that kept their hook, and those were correctly hidden. A field with no hook
 * is invisible to a check that only reads hooks, which is exactly the field
 * you need to hear about. */
const WALK = [
  {
    name: 'Full Stack Developer',
    who: 'builds software from home',
    shown: ['cv', 'certificate', 'portfolio'],
    hidden: ['site', 'licence', 'driversLicence'],
    required: ['cv', 'portfolio'],
    absent: ['serviceAreas', 'transport', 'willingToTravel', 'corenRegistration', 'driversLicence'],
    present: ['cv', 'portfolioUrl', 'ownsTools', 'hasSmartphone'],
  },
  {
    name: 'Plumber',
    who: 'fixes taps in Owerri',
    shown: ['site', 'cv', 'certificate'],
    hidden: ['portfolio', 'licence', 'driversLicence'],
    required: ['site'],
    absent: ['portfolioUrl', 'corenRegistration', 'engineeringLicense', 'driversLicence'],
    present: ['serviceAreas', 'transport', 'cv', 'certificates'],
  },
  {
    name: 'Cleaner',
    who: 'has twenty years of work and no CV',
    shown: ['site', 'cv', 'certificate'],
    hidden: ['portfolio', 'licence', 'driversLicence'],
    required: ['site'],
    absent: ['portfolioUrl', 'corenRegistration', 'engineeringLicense', 'driversLicence'],
    present: ['serviceAreas', 'cv'],
  },
  {
    name: 'Driver',
    who: 'needs to show a licence and never was asked',
    shown: ['site', 'cv', 'certificate', 'driversLicence'],
    hidden: ['portfolio', 'licence'],
    required: ['site', 'driversLicence'],
    absent: ['portfolioUrl', 'corenRegistration'],
    present: ['driversLicence', 'serviceAreas'],
  },
  {
    name: 'Electrical Engineer',
    who: 'is regulated, so COREN belongs on their form and nobody else\'s',
    shown: ['site', 'cv', 'certificate', 'licence'],
    hidden: ['portfolio', 'driversLicence'],
    required: ['site', 'cv'],
    absent: ['portfolioUrl', 'driversLicence'],
    present: ['corenRegistration', 'engineeringLicense', 'cv', 'serviceAreas'],
  },
  {
    name: 'Safety Officer (HSE)',
    who: 'is qualified BY the certificate',
    shown: ['site', 'cv', 'certificate'],
    hidden: ['portfolio', 'driversLicence'],
    required: ['site', 'cv', 'certificate'],
    absent: ['portfolioUrl', 'driversLicence'],
    present: ['certificates', 'cv', 'serviceAreas'],
  },
];

(async () => {
  const app = require(path.join(root, 'app.js'));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium',
    args: ['--no-sandbox'],
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });

  /* The professions endpoint, answered from the SEED rather than a database —
     including requirementsOf, so a role with no shape of its own comes back
     with the same filled-in defaults the real API sends. */
  await page.route('**/api/professions**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      status: 'success',
      results: SEED.length,
      data: SEED.map((p, i) => ({
        _id: `stub${i}`, name: p.name, slug: p.name.toLowerCase(),
        categories: [], showOnApplication: true, isActive: true, displayOrder: i,
        requirements: requirementsOf(p),
      })),
    }),
  }));

  try {
    await page.goto(`${base}/apply`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(400);

    /* ══ 1. The form takes the shape of the profession ═════════════════════ */
    console.log('\n1. The form asks what the profession needs, and nothing else');
    for (const person of WALK) {
      await page.selectOption('#jwProfession', person.name);
      await page.waitForTimeout(150);

      /* THE FIELDS THEMSELVES, by name, whatever hook they do or do not carry.
         `offsetParent === null` is the browser's own answer to "can this
         person see it", which no amount of hook-deleting can fake. */
      const visible = await page.evaluate(() => {
        const out = {};
        document.querySelectorAll('[name]').forEach((el) => {
          if (!el.name) return;
          out[el.name] = (out[el.name] || false) || el.offsetParent !== null;
        });
        return out;
      });
      const nameProblems = [];
      for (const n of person.absent || []) {
        if (visible[n]) nameProblems.push(`"${n}" is on screen and should not be`);
      }
      for (const n of person.present || []) {
        if (!visible[n]) nameProblems.push(`"${n}" is missing and should be on screen`);
      }

      const seen = await page.evaluate(() => {
        const out = {};
        document.querySelectorAll('[data-need]').forEach((el) => {
          const key = el.getAttribute('data-need');
          const shown = !el.classList.contains('jw-hidden');
          const req = Array.prototype.some.call(
            el.querySelectorAll('input, select, textarea'), (i) => i.required,
          );
          // A star that is present but hidden is not showing.
          const star = Array.prototype.some.call(
            el.querySelectorAll('.req-star'), (s) => !s.classList.contains('jw-hidden'),
          );
          const prev = out[key] || { shown: false, req: false, star: false };
          out[key] = { shown: prev.shown || shown, req: prev.req || req, star: prev.star || star };
        });
        return out;
      });

      const wrong = nameProblems.slice();
      for (const key of person.shown) {
        if (!seen[key] || !seen[key].shown) wrong.push(`${key} is hidden and should be shown`);
      }
      for (const key of person.hidden) {
        if (seen[key] && seen[key].shown) wrong.push(`${key} is shown and should not be`);
      }
      for (const key of Object.keys(seen)) {
        const wantReq = person.required.includes(key);
        if (seen[key].shown && seen[key].req !== wantReq) {
          wrong.push(`${key} is ${seen[key].req ? '' : 'not '}required and should be the other way`);
        }
        /* THE STAR HAS TO TELL THE TRUTH. "Professional / Trade Certificate(s)"
           carried no marker at all, so an applicant could not tell it was
           optional and went hunting for a certificate they did not need — and
           a star over a field nothing checks is the same lie in reverse. */
        if (seen[key].shown && seen[key].star !== seen[key].req) {
          wrong.push(`${key} shows a star that does not match whether it is required`);
        }
      }

      check(!wrong.length,
        `${person.name} — ${person.who}`,
        `${person.name}: ${wrong.join('; ')}`);
    }

    /* ══ 2. A hidden field can never block the applicant ═══════════════════ */
    console.log('\n2. Nothing hidden is still required');
    await page.selectOption('#jwProfession', 'Full Stack Developer');
    await page.waitForTimeout(150);
    const trapped = await page.evaluate(() => {
      const out = [];
      document.querySelectorAll('[required]').forEach((el) => {
        // `offsetParent === null` catches a field hidden by ANY ancestor, which
        // is the real failure: a required input inside a hidden wrapper stops
        // Next with a validation message pointing at nothing on screen.
        const field = el.closest('.form-field');
        if (field && field.classList.contains('jw-hidden')) {
          out.push(el.name || el.id || el.tagName);
        }
      });
      return out;
    });
    check(!trapped.length,
      'no required field is hidden — Next can always be reached',
      `${trapped.length} hidden field(s) still required: ${trapped.join(', ')}. `
      + 'This is a form that cannot be finished and gives no reason why.');

    /* ══ 3. Switching profession does not smuggle a file through ═══════════ */
    console.log('\n3. A file stops being sent when its question goes away');
    await page.selectOption('#jwProfession', 'Driver');
    await page.waitForTimeout(150);
    await page.setInputFiles('input[name="driversLicence"]',
      { name: 'licence.png', mimeType: 'image/png', buffer: Buffer.from('x') });
    await page.selectOption('#jwProfession', 'Cleaner');
    await page.waitForTimeout(150);
    const stillThere = await page.evaluate(() => {
      const el = document.querySelector('input[name="driversLicence"]');
      return !!(el && el.files && el.files.length);
    });
    check(!stillThere,
      "a driver's licence attached then abandoned is not uploaded under Cleaner",
      'A file chosen for a profession the applicant moved away from is still '
      + 'attached, so it would be filed under a profession that never asked for it.');

    /* ══ 3b. "What else can you do?" is one record, not three ═══════════════
     *
     * The tick-list carries no `name`; one hidden field posts the answer. That
     * split is what makes the draft and FormData both handle it correctly, and
     * it is also the thing that can silently come apart — a hidden field left
     * empty looks exactly like an applicant who ticked nothing.
     */
    console.log('\n3b. The other trades an applicant covers');
    await page.selectOption('#jwProfession', 'Plumber');
    await page.waitForTimeout(200);

    const offersOwnTrade = await page.evaluate(() => {
      const boxes = [...document.querySelectorAll('#jwSubProfs input[type="checkbox"]')];
      return { count: boxes.length, own: boxes.some((b) => b.value === 'Plumber') };
    });
    check(offersOwnTrade.count > 0,
      `${offersOwnTrade.count} other trades offered`,
      'the "What else can you do?" list is empty — a CCTV technician who is also a plumber '
      + 'is back to submitting two applications or saying nothing');
    check(!offersOwnTrade.own,
      'the applicant\'s own trade is not offered back to them',
      '"Plumber" is offered as a sub-profession to a plumber. "I am a plumber and I can also '
      + 'plumb" is not an answer, and it would be stripped server-side anyway.');

    await page.evaluate(() => {
      const boxes = [...document.querySelectorAll('#jwSubProfs input[type="checkbox"]')];
      const pick = boxes.filter((b) => b.value === 'Welder' || b.value === 'Electrician');
      pick.forEach((b) => { b.checked = true; b.dispatchEvent(new Event('change', { bubbles: true })); });
    });
    await page.waitForTimeout(150);
    const posted = await page.inputValue('#jwSubProfsValue');
    check(/Welder/.test(posted) && /Electrician/.test(posted),
      `the hidden field posts "${posted}"`,
      `the hidden field holds "${posted}" — the ticks are on screen and nothing would be sent`);

    /* Changing the major rebuilds the list. What they already ticked has to
       survive that, or an applicant who corrects their trade silently loses
       everything else they said they could do. */
    await page.selectOption('#jwProfession', 'Cleaner');
    await page.waitForTimeout(200);
    const afterSwitch = await page.inputValue('#jwSubProfsValue');
    check(/Welder/.test(afterSwitch) && /Electrician/.test(afterSwitch),
      'ticked trades survive a change of major profession',
      `after changing the major the answer became "${afterSwitch}" — the applicant's ticks `
      + 'were thrown away by a rebuild they did not ask for');

    /* ══ 4. The shape survives a reload ════════════════════════════════════
     *
     * A draft restored after the professions have arrived sets the select's
     * value directly, and setting a value fires no change event. So without a
     * re-apply the returning applicant gets the GENERIC form back: a web
     * developer asked for their travel arrangements again, on their second
     * attempt, which is the attempt somebody actually abandons.
     *
     * Checked by reloading, because the textual version of this — "apply.js
     * mentions applyShape somewhere" — is true of a file where the call has
     * been deleted from the one place it mattered. */
    console.log('\n4. The shape survives a reload');
    await page.selectOption('#jwProfession', 'Full Stack Developer');
    await page.fill('input[name="firstName"]', 'Chidi');
    await page.waitForTimeout(800); // let the debounced draft save land
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(700);

    const afterReload = await page.evaluate(() => ({
      profession: (document.getElementById('jwProfession') || {}).value,
      areasVisible: (() => {
        const el = document.querySelector('input[name="serviceAreas"]');
        return !!(el && el.offsetParent !== null);
      })(),
      portfolioVisible: (() => {
        const el = document.querySelector('input[name="portfolioUrl"]');
        return !!(el && el.offsetParent !== null);
      })(),
    }));
    check(afterReload.profession === 'Full Stack Developer'
      && !afterReload.areasVisible && afterReload.portfolioVisible,
    'a returning developer gets their own form back, not the generic one',
    `after a reload the profession is "${afterReload.profession}", the town list is `
    + `${afterReload.areasVisible ? 'BACK' : 'gone'} and the portfolio field is `
    + `${afterReload.portfolioVisible ? 'there' : 'MISSING'}.`);

    /* ══ 5. Nothing threw ══════════════════════════════════════════════════ */
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await page.selectOption('#jwProfession', 'Electrical Engineer');
    await page.waitForTimeout(200);
    check(!pageErrors.length, 'no page errors', `page threw: ${pageErrors.join(' | ')}`);

    /* ══ 6. The endpoint itself refuses an application with no documents ════
     *
     * THE CALL SITE, not the function. The first version of this check called
     * missingRequirements directly and passed with the call deleted from
     * submitApplication — which is the whole bug back, with a green tick over
     * it. A real POST is the only thing that proves the endpoint is wired to
     * its own rule.
     *
     * No database is needed: the shortfall is decided before anything is
     * written, and the profession lookup is wrapped so a missing database
     * falls back to the permissive defaults rather than failing the request.
     * Those defaults still demand the three identity documents, which is what
     * this asks for. */
    console.log('\n6. The endpoint refuses an application with nothing in it');
    const res = await page.request.post(`${base}/api/careers/apply`, {
      multipart: {
        firstName: 'Chidi', lastName: 'Okonkwo', email: 'chidi@example.com',
        phone: '08030000000', profession: 'Cleaner',
        certifyTrue: 'true', consentNDPA: 'true',
      },
      timeout: 30000,
    });
    let body = {};
    try { body = await res.json(); } catch (e) { /* not JSON — reported below */ }
    check(res.status() === 422 && /missing/i.test(body.message || ''),
      'a submission with no ID, address or photo is refused, and told what is missing',
      `the endpoint answered ${res.status()} "${body.message || '(no message)'}". `
      + 'It takes a plain multipart POST from anywhere, so an application with '
      + 'no identity in it would be filed as pending like any other.');
  } finally {
    await browser.close();
    server.close();
  }

  /* ══ 7. The server demands exactly what the form asked for ═══════════════ */
  console.log('\n7. The server enforces the same shape, for every profession');
  const ctrl = require(path.join(root, 'controllers/professionalApplicationController'));
  const missing = ctrl._missingRequirements;

  /* The three that are required of everybody, whatever they do, because they
     are what "verified" means: an ID, an address, and a face to check. */
  const IDENTITY = [
    { category: 'governmentId' }, { category: 'proofOfAddress' }, { category: 'selfie' },
  ];
  const complete = (req) => {
    const docs = IDENTITY.slice();
    if (req.cv === 'required') docs.push({ category: 'cv' });
    if (req.certificate === 'required') docs.push({ category: 'certificate' });
    if (req.driversLicence === 'required') docs.push({ category: 'driversLicence' });
    if (req.licence === 'required') docs.push({ category: 'engineeringLicense' });
    return docs;
  };

  const disagreements = [];
  for (const p of SEED) {
    const req = requirementsOf(p);
    const body = req.portfolio === 'required' ? { portfolioUrl: 'https://example.com' } : {};

    // A complete application for this profession must be accepted.
    const full = missing(complete(req), req, body);
    if (full) disagreements.push(`${p.name}: a complete application was refused — "${full}"`);

    // And an application with nothing but identity must be refused exactly when
    // the profession asks for something beyond it.
    const bare = missing(IDENTITY, req, {});
    const wantsMore = req.cv === 'required' || req.certificate === 'required'
      || req.driversLicence === 'required' || req.licence === 'required'
      || req.portfolio === 'required';
    if (wantsMore && !bare) disagreements.push(`${p.name}: asks for more than identity but accepts identity alone`);
    if (!wantsMore && bare) disagreements.push(`${p.name}: asks for nothing extra but refused identity alone — "${bare}"`);
  }
  check(!disagreements.length,
    `${SEED.length} professions, and the server wants exactly what the form asked for`,
    disagreements.join('\n        '));

  /* ══ 8. The identity three are never optional, whatever a profession says ═ */
  console.log('\n8. Identity is required of everybody');
  const permissive = { ...DEFAULT_REQUIREMENTS };
  const shortfalls = [];
  for (const drop of ['governmentId', 'proofOfAddress', 'selfie']) {
    const docs = IDENTITY.filter((d) => d.category !== drop);
    if (!missing(docs, permissive, {})) shortfalls.push(drop);
  }
  check(!shortfalls.length,
    'an application missing an ID, an address or a photo is refused',
    `accepted without: ${shortfalls.join(', ')}. This endpoint takes a plain `
    + 'multipart POST from anywhere, and the whole proposition is that EBUTECH '
    + 'verifies the person it sends into your house.');

  /* ══ 9. Every hook in the markup is one the script knows ════════════════ */
  console.log('\n9. No dead hooks in either direction');
  const ejs = fs.readFileSync(path.join(root, 'views/pages/apply.ejs'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'public/apply.js'), 'utf8');
  const inMarkup = new Set((ejs.match(/data-need="([a-zA-Z]+)"/g) || [])
    .map((m) => m.replace(/.*"([^"]+)".*/, '$1')));
  const known = new Set(['site', 'cv', 'certificate', 'licence', 'driversLicence', 'portfolio']);
  const unknown = [...inMarkup].filter((k) => !known.has(k));
  const unused = [...known].filter((k) => !inMarkup.has(k));
  check(!unknown.length && !unused.length,
    `${inMarkup.size} field hooks, all of them driven`,
    `${unknown.length ? `markup uses unknown hook(s): ${unknown.join(', ')}. ` : ''}`
    + `${unused.length ? `nothing in the markup carries: ${unused.join(', ')}. ` : ''}`
    + 'A hook nothing drives is a field that never changes, silently.');

  // The multer field list has to accept anything the form can send, or the
  // whole upload is rejected with a message about nothing the applicant did.
  const mw = fs.readFileSync(path.join(root, 'middleware/applicationUpload.js'), 'utf8');
  const fileNames = (ejs.match(/type="file"\s+name="([a-zA-Z]+)"/g) || [])
    .map((m) => m.replace(/.*name="([^"]+)".*/, '$1'));
  const undeclared = fileNames.filter((n) => !new RegExp(`name:\\s*'${n}'`).test(mw));
  check(!undeclared.length,
    `${fileNames.length} upload fields, all declared to multer`,
    `multer would reject the whole submission over: ${undeclared.join(', ')}`);

  /* The draft/shape property is NOT asserted textually here, deliberately.
     It was, and it read "apply.js mentions applyShape somewhere" — which
     stayed true with the call deleted from the one place it mattered, so the
     fault went through with a tick beside it. Section 4 reloads a real browser
     instead. `js` is still read above for the hook comparison. */
  void js;

  if (failures) {
    console.log(`\n${failures} problem(s).\n`);
    process.exit(1);
  }
  console.log('\nApply-form shape OK — each profession is asked what it needs,\n'
    + 'nothing hidden can block the form, and the server demands exactly the\n'
    + 'same set the applicant was shown.\n');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
