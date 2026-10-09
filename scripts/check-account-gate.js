// The web app must not render to somebody who is not signed in.
//
// THE BUG. `/account` is the signed-in web app, and it was served to anybody.
// The HTML rendered, the shell painted, and `account-page.js` then called
// `/api/client/auth/me` and redirected to /login when that failed. So a
// stranger who opened the link SAW THE INSIDE OF THE APP — the shell, the tabs,
// the empty EBUPAY card, the booking screens — for as long as that round trip
// took. On a slow connection that is a second of somebody else's account
// furniture; on a throttled one it never redirected at all.
//
// No client-side check can fix that, because the content it is trying to hide
// has already been sent. The gate has to refuse BEFORE res.render.
//
// What this holds:
//
//   · an unauthenticated GET /account is a redirect carrying NO markup
//   · a forged or expired cookie is refused the same way — "has a cjwt header"
//     is not authentication
//   · a WORKER token cannot open the client's account (token separation)
//   · a real client still gets in, or the gate has locked out the customers
//   · sign-in, sign-up and password recovery stay OPEN, because somebody who
//     cannot get in has to be able to reach them
//
// Boots app.js and talks real HTTP, because the thing being tested is what
// comes back over the wire.
//
// Run: node scripts/check-account-gate.js

'use strict';

const path = require('path');
const http = require('http');
const jwt = require('jsonwebtoken');

const ROOT = path.join(__dirname, '..');
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'a-test-secret-at-least-32-characters-long';

const errs = [];
const ok = (cond, m) => { if (!cond) errs.push(m); };

/** One request, with an optional cookie. Returns status, location and body. */
function get(base, urlPath, cookie) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlPath, base);
    const req = http.get({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      headers: cookie ? { Cookie: cookie } : {},
    }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({
        status: res.statusCode,
        location: res.headers.location || '',
        body,
      }));
    });
    req.on('error', reject);
  });
}

const clientToken = (over = {}) => jwt.sign(
  { id: '64b7f1000000000000000001', kind: 'client', ...over },
  process.env.JWT_SECRET,
  { expiresIn: '7d' },
);

(async () => {
  /* eslint-disable global-require, import/no-dynamic-require */
  const app = require(path.join(ROOT, 'app.js'));
  const { LINKS } = require(path.join(ROOT, 'utils', 'siteConfig'));
  /* eslint-enable global-require, import/no-dynamic-require */
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    /* ── No cookie at all. ──────────────────────────────────────────────── */
    const anon = await get(base, '/account');
    ok(anon.status === 302,
      `GET /account WITHOUT SIGNING IN ANSWERED ${anon.status}, NOT A REDIRECT. The whole web `
      + 'app is being served to strangers — the shell, the tabs, the EBUPAY card, the booking '
      + 'screens — and a client-side redirect afterwards cannot unsend it.');
    ok(anon.location.startsWith(LINKS.login),
      `the redirect goes to "${anon.location}", expected sign-in. Rule 1: that path comes from `
      + 'siteConfig.');
    ok(anon.location.includes('next='),
      'the redirect carries no `next`, so a tapped link or a bookmark dumps somebody on the '
      + 'account root having lost where they were going');

    /* AND NO MARKUP CAME WITH IT. This is the assertion that actually matters:
       a 302 whose body still contained the page would leak exactly as much. */
    ok(!/account-page\.js|data-portal|ebupay/i.test(anon.body),
      `the redirect response still CONTAINS THE PAGE (${anon.body.length} bytes). The point is `
      + 'that an unauthenticated request receives no markup at all.');

    /* ── A cookie that is merely PRESENT. ──────────────────────────────── */
    const forged = await get(base, '/account', 'cjwt=not-a-real-token');
    ok(forged.status === 302,
      'A FORGED COOKIE OPENED THE WEB APP. A cookie is attacker-controlled; "has a cjwt header" '
      + 'is not authentication, and the gate has to verify the signature.');

    const expired = await get(base, '/account',
      `cjwt=${jwt.sign({ id: 'x', kind: 'client' }, process.env.JWT_SECRET, { expiresIn: -10 })}`);
    ok(expired.status === 302, 'an EXPIRED session opened the web app');

    const wrongSecret = await get(base, '/account',
      `cjwt=${jwt.sign({ id: 'x', kind: 'client' }, 'some-other-secret-at-least-32-chars-xx')}`);
    ok(wrongSecret.status === 302,
      'a token signed with the WRONG SECRET opened the web app, so anybody can mint one');

    /* ── A WORKER token must not open a CLIENT page. ───────────────────── */
    const workerTok = jwt.sign({ id: 'w1', kind: 'worker' }, process.env.JWT_SECRET, { expiresIn: '7d' });
    const asWorker = await get(base, '/account', `cjwt=${workerTok}`);
    ok(asWorker.status === 302,
      "A WORKER'S TOKEN OPENED THE CLIENT ACCOUNT. The `kind` claim is the whole of the "
      + 'separation between the two portals — see check-token-separation.js.');

    /* ── A real client gets in, or this gate has locked out the customers. ─ */
    const real = await get(base, '/account', `cjwt=${clientToken()}`);
    ok(real.status === 200,
      `A SIGNED-IN CLIENT GOT ${real.status} INSTEAD OF THE ACCOUNT. The gate is refusing real `
      + 'customers, which is a worse outage than the leak it was added to fix.');
    ok(/account-page\.js/.test(real.body),
      'the account rendered without its own script, so the gate is serving a blank shell');

    /* ── The way back IN stays open. ───────────────────────────────────── */
    for (const open of [LINKS.login, LINKS.createAccount, '/forgot-password', '/verify-email']) {
      // eslint-disable-next-line no-await-in-loop
      const r = await get(base, open);
      ok(r.status === 200,
        `${open} answered ${r.status} while signed out. Somebody who cannot get in has to be `
        + 'able to reach it — gating password recovery behind sign-in is a locked door with the '
        + 'key inside.');
    }

    /* ── The guest booking form stays open. It is the whole point of it. ── */
    const guest = await get(base, LINKS.book);
    ok(guest.status === 200,
      `${LINKS.book} answered ${guest.status} while signed out. Guest booking with no account is `
      + "EBUTECH's easiest path to a first booking.");

    /* ── …and on that page the banner offers the web app instead. ───────── */
    ok(guest.body.includes(LINKS.accountBook),
      `the guest booking page's scroll banner does not link to the web app (${LINKS.accountBook}). `
      + 'A visitor already looking at the guest form does not need a link to it; what they can '
      + 'usefully be given is the better version.');
    const bannerElsewhere = await get(base, '/home');
    ok(bannerElsewhere.body.includes(`href="${LINKS.book}" class="scroll-banner-cta"`),
      'the banner no longer offers the guest form on other pages, which is the shortest path to '
      + 'a booking and should stay the default everywhere except the form itself');
  } finally {
    server.close();
  }

  if (errs.length) {
    console.error(`\nFAIL — ${errs.length} problem${errs.length === 1 ? '' : 's'}:\n`);
    errs.forEach((e, i) => console.error(`  ${i + 1}. ${e}\n`));
    process.exit(1);
  }
  console.log('PASS — the web app renders only for somebody signed in, and the way back in stays open.');
})().catch((e) => { console.error(e); process.exit(1); });
