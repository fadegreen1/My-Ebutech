# EBUTECH Global Hub Innovation – Backend API

Node.js + Express + MongoDB backend powering **everything EBUTECH**: the public
website, the admin dashboard, the worker portal, and the **mobile app** (a
separate repo, `fadegreen1/ebutech-app`, which is a pure client on top of this
API).

EBUTECH is a Nigerian verified-workforce services marketplace — "Bolt, but for
skilled services". A client books, a verified professional is assigned, the
professional drives a job lifecycle to the client's door, the client pays
EBUTECH, and the professional is paid out afterwards.

**The booking section is made of Home's parts** (NEW-66): the Bookings list
and the booking page use the liquid bead, the live card's chip and thread, and
a glass segmented control, on the app and the website alike. Past bookings are
a month-by-month history like My orders.

**No em dashes in anything a person reads** (NEW-65): pages, admin, worker
portal, emails, SMS, push and API messages. `scripts/check-no-em-dash.js`
fails on one; comments are exempt.

**Who owns a booking is one rule** (`utils/bookingScope.js`, NEW-64): the
booking's `clientAccount`, or the account's verified email or verified phone,
never an unverified one. The arrival code and cancel take the owning session or
the booking's email, never the phone the worker can see. A password or PIN
change ends every other session. `scripts/check-security-audit.js` holds all of
it, and `verify-security-audit.js` proves the check catches each hole reopened.

**The client now picks their own professional.** An unassigned booking is
matched by `utils/candidateMatcher.js` — major profession first, sub-profession
only when the major pass finds nobody, never a worker mid-journey to another
address — and `GET /api/contact/track/:code` carries the two people it found.
The app draws them on a ring; `POST /api/contact/track/:code/choose` assigns the
one the client drags into the middle. Staff assignment from the admin dashboard
is unchanged and is still the fallback whenever the search finds nobody. The
whole contract is in `docs/BACKEND-REQUESTS.md` under "the radial becomes the
matcher", and `scripts/check-radial-matcher.js` enforces it.

**The web account draws the same ring.** `/account#/booking/:code` opens on the
radial while a booking is `requested`, `assigned`, `en_route` or `in_progress`,
exactly as the app does: the same search lines at the same seconds, the beam,
the services on chips, the two faces held and slid into the middle (pointer
events, so a mouse and a thumb are one code path; Enter on a face opens a
confirm sheet), and cancel from the ring. It steps aside at `arrived`, where the
client's arrival code is. While searching the detail refreshes every 5s, not
20s, or the shortlist never arrives. The module is the "THE RADIAL, ON THE WEB"
block in `public/account-page.js` and `public/portal.css`;
`scripts/check-web-radial.js` drives it in Chromium against
`scripts/account-stub.js` and `scripts/verify-web-radial.js` proves the check
notices its four worst regressions.

**The web booking is the app's booking.** Past the ring, `/account#/booking/:code`
draws the app's masthead (category, service, stage, the code to copy), the
same three tabs (**Job**: price change, arrival code, status, professional,
chat, rating. **Payment**: estimate, requests, breakdown, ways to pay.
**Help**: reports and customer care) and the same sticky bar (Pay, Book them
again, View receipt, Cancel). Payment opens first when money is owed and
carries the one gold dot. `bookingTab` in `public/account-page.js` holds the
choice per booking.

**No long horizontal lines, on either portal.** The owner asked for this more
than once. `.rule` is space now, as the app's `<Rule />` is, and every border
or 1px stripe that ran across a screen is gone. `scripts/check-no-lines.js`
measures every painted element (and its `::before`/`::after`) on 39 screens
at phone and desktop width and fails on a long edge, stripe or `<hr>`;
`scripts/verify-no-lines.js` puts four of them back and requires it to
notice.

**Back always leads out, never round.** On the web account the in-app
depth rides in `history.state`, so it survives a refresh, and a parent
reached with nothing behind it replaces the screen rather than being pushed
on top (that push is what looped order → My orders → order). A guest's way
back ends in the store. `scripts/check-back-loop.js`. The admin dashboard is
one scope again: the Prices tab and the payment-request, report and refund
desks had been left outside it and threw on use;
`scripts/check-admin-tabs.js` opens every tab and presses those buttons.

**Booking is a flow on the web, as on the app**: services are chosen on a
category screen or in search (Change on the form goes back there, ticks
intact), then Describe (photos under Upload), Where (saved addresses, Add
address as its own page); NEW-59. The category screen is just the list,
no icon or "Choose up to" line (NEW-60). Home's Browse is liquid glass
beads with animated, code-drawn glyphs, as on the app (NEW-62). Home's live
card shows one thing and one button per stage, from Finding your professional
to Pay now, with a liquid thread for progress (NEW-63). Each step
is its own address (`#/book`, `#/book/where` …), so Back walks them; the state is read
off the address by `public/place-state.js`; who books is the account
(docs/BACKEND-REQUESTS.md NEW-58).

**The admin Support desk is a full page**: no dashboard sidebar or top bar
while it shows, a menu button in its own bar for the rest of the dashboard
(docs/BACKEND-REQUESTS.md NEW-57).

**Admins can turn on two-step verification** (Settings -> Two-step
verification; Google Authenticator or any TOTP app, plus ten one-use backup
codes). With it on, a password alone opens nothing: sign-in and the
password-reset link both stop at the code step. The main admin can reset a
team member's with `POST /api/admin/team/:id/2fa/reset`. `utils/totp.js`,
`scripts/check-admin-2fa.js` and `check-admin-2fa-web.js`; contract in
docs/BACKEND-REQUESTS.md NEW-56.

**Node is pinned to a patched release** (`.node-version` 22.23.4, and
`engines` `>=22.23.4 <23` in package.json). Render's October 2026 advisory:
eMudhra intermediate certificates were compromised and Node 22.23.4 / 24.22.1
patch them along with TLS hostname-check and Brotli flaws; this server makes
HTTPS calls to Paystack, Brevo, Termii, Cloudinary, Expo and Google. Raise
the pin, never lower it. Keep `npm audit --omit=dev` at zero (nodemailer 10
and body-parser 1.20.9 cleared the last two).

**The store is indexed** (utils/storeSeo.js): each product has its own
address, `/store/<slug>`, with schema.org Product data (price, stock,
delivery, brand) for rich results, a canonical and a `<noscript>` copy; the
sitemap lists every product. A signed-in copy stays noindex. Never claim a
rating or review in that data that EBUTECH has not collected.
`scripts/check-store-seo.js`.

**The tab icon is the EBUTECH mark** (the gold E in its ring), as a set:
`public/favicon.ico` (16, 32, 48, what browsers and search engines ask for
first) and `public/icons/` (16, 32, 48, the 180 Apple icon, 192 and 512
install icons, a 512 maskable one). The tab and install icons are ROUND (a
disc, transparent corners), the Apple icon included: iPhone browsers show it
beside address-bar suggestions, and on a home screen its corners turn black,
the mark's own ground. Only the maskable icon stays square (Android shapes
it). Heads also link the 192 PNG, which Google prefers for search results. Every head links the same four tags and
the manifest lists the install sizes. The names are new, so browsers holding
the old logo55.png for a week fetch these instead; the service worker's cache
is v2. `scripts/check-favicon.js`. To change the mark, regenerate all of
them from one square source; never point a tab icon at a page logo again.

**Never commit while a `verify-*.js` is running.** Each one plants a fault
and puts it back; killed mid-run, it leaves the fault in the tree, and one
was committed that way. `scripts/check-no-planted-faults.js` finds any of
them and belongs in every pre-commit run.

**Two themes on the web, the app's.** Both signed-in portals offer Light,
Dark and **Match my phone** (the default) under Settings → Appearance, the
same control and the same words as the app, stored under the app's key
`ebutech_theme_v1` and applied by each shell before first paint. `portal.css`
carries the app's light palette value for value; gold is two tokens there as
in the app (`--gold` is the ink, a deep gold on light; `--gold-fill` is the
ground of a button or a tag), and every wash over the page is a `--fill-*`
token. `scripts/check-web-theme.js` fails if a colour token has no light
value, a raw white wash or an ink-gold fill comes back, a shell forces dark,
or a key text pair drops under WCAG on either palette.

> **Working on the app?** Read `docs/PRODUCT-SPEC.md` (how the whole system
> works) and `docs/BACKEND-REQUESTS.md` (live API contracts + the handoff
> channel between the two repos). Then read the rule immediately below.

---

## ⚠️ THE ONE RULE: never hardcode a URL

**Anything that links somewhere must come from `GET /api/app-config`.**

This is not a style preference. An early app build hardcoded a link to
`<render-subdomain>/careers`. Both the domain and that page are long gone, but
the app kept sending people there — and only an app-store release could have
fixed it. Meanwhile the website, the emails and the app each kept their own
copy of "our URLs", and they drifted apart silently.

So there is now exactly one definition of every URL, in **`utils/siteConfig.js`**:

| Consumer | How it gets URLs |
|---|---|
| Mobile app | `GET /api/app-config` at launch (cache it; fall back to the cache offline) |
| Emails | `baseUrl(req)` → `siteConfig.canonicalOrigin()` |
| Website / SEO / sitemap | `SITE_ORIGIN` → the same function |

Change a path in `utils/siteConfig.js` and **every client is correct on its next
launch, with no app release**.

**`GET /api/app-config`** returns:

```jsonc
{
  "configVersion": 1,
  "origin": "https://www.ebutechglobal.com",
  "apiBaseUrl": "https://www.ebutechglobal.com",
  "links":   { "joinWorkforce": "…/join-workforce", "track": "…/track", … },  // 20 keys
  "legal":   [ { "key": "terms", "title": "…", "url": "…" }, … ],
  "support": { "email", "phone", "whatsapp", "address", "companyName" },
  "features":{ "clientAccounts", "push", "payments", "sms",
               "workerEmailGate", "liveTracking" },
  "app":     { "minSupportedVersion", "latestVersion", "storeUrls" }
}
```

- **Read links by KEY** (`links.joinWorkforce`), never by copying the string.
- `features.*` are server-side switches — a feature can be turned off for every
  client without a release.
- `app.minSupportedVersion` is the version below which the app should force an
  update.

**Legacy URLs still 301** (`/careers`, `/jobs`, `/become-a-professional`,
`/support`, `/book`, the old `*.html` portal paths…) so links already loose in
the world never dead-end. Don't remove those redirects.

### The canonical domain

`utils/siteConfig.js` resolves the origin as: `APP_BASE_URL` → else the
production default (`https://www.ebutechglobal.com`) → else the request host
(development only).

It deliberately does **not** mirror the incoming `Host` header in production.
That looked automatic but simply echoed whichever URL you happened to type — so
signing in through the old Render subdomain produced emails full of Render
links. Now an admin password-reset or worker set-PIN email always carries the
real domain, whatever host the request arrived on.

> Set `APP_BASE_URL` on Render to pin it explicitly. Without it, production
> still resolves to `www.ebutechglobal.com`.

---

## Current state (what actually exists)

**Public site** — home, services (interactive catalogue), book-a-service,
residential / commercial / institutions, our-professionals, about, contact,
business + partnerships, join-workforce, apply, **track** (booking tracker),
**receipt**, and the legal suite (terms, privacy, refund-policy,
community-standards, payment-safety).

**Portals** — clean URLs, no `.html`:

| | |
|---|---|
| `/admin` | admin sign-in |
| `/admin/dashboard` | admin dashboard — Services tab owns the catalogue **and** professions |
| `/admin/reset-password` | password reset |
| `/worker` | worker sign-in (Worker Number + PIN) |
| `/worker/dashboard` | worker portal — Home, Jobs, Earnings, EBUCHAT in the bar; the profile, the EBUTECH ID and settings behind the portrait |

Both signed-in areas — the worker portal and the customer account — are
dependency-free SPAs sharing one design system, **`public/portal.css`**.
Bottom tabs on phones, a left rail from 900px up.

| Area | Files | Theme |
|---|---|---|
| Worker portal | `public/worker-{login,dashboard}.{html,js}` | **dark only, no toggle** |
| Customer account | `views/pages/account.ejs` + `public/account-page.js` | **dark only, no toggle** |

**Both are dark, full stop**, and both are the **same design as the mobile
app** — the Swiss system in the app's `src/components/swiss.tsx`, ported line
for line into the layer at the foot of `portal.css`, scoped to
`[data-portal]`.

`data-portal` is an **opt-in, not a name**: a page that sets it — to
`"account"` or to `"worker"` — is on this design, and the value only exists so
a rule can address one portal on the rare occasion it has to.

Four rules carry it, and breaking any one stops it being this design:

1. **A soft square, on a six-step scale.** `--radius-*` in the `[data-portal]`
   block hold the only six curves the portals use, and they are the same six
   numbers as `radius` in the app's `src/theme.ts`:

   | token | value | for |
   |---|---|---|
   | `xs` | 4px | a mark, a tick, a checkbox: under ~12px |
   | `sm` | 10px | controls under the thumb: inputs, icon tiles, small buttons |
   | `md` | 14px | the workhorse: cards, tiles, buttons, bubbles, tabs |
   | `lg` | 20px | blocks that own a screen: a sheet, the arrival code |
   | `xl` | 24px | one step above `lg`; used by the marketing site's sheets, unused in the portals so far |
   | `pill` | 999px | genuinely pill-shaped: a count badge, a switch, a dot |

   **The curve rises with the box** — a 20px radius on a 24px badge is a
   circle. **Never write a literal**: a hand-written `border-radius: 7px` is
   the drift nobody catches in review and everybody feels on the screen, and
   `check-swiss.js` fails on one.

   **What stays square:** a full-bleed band — a row touching both edges of the
   screen, a 2px rule, a progress rail. It has no corner of its own, so the
   curve lands inside the device's edge and reads as a notch cut out of it. A
   sheet anchored to the bottom gets its **top two corners only**; a
   full-screen dimmer gets none.

   **One shape carries meaning:** the client's own profile photo is a circle.
   Everything else is a container — a tag, a tile, a button. A face is not a
   container.
2. **No shadows, no card fills.** Separation is a 1px hairline, a 2px rule, or
   air. Where something has to be the loudest thing on a screen — an arrival
   code, the current row of the status record — the construction is a faint
   gold ground **between two gold rules**. It marks without enclosing.
3. **Weight does the hierarchy**, not size or colour: 800 names a thing, 600
   labels it, 400 is prose.
4. **The accent is rare.** Gold marks what is **live** and what is **owed**,
   and nothing else — not headings, not icons, not the tab you are on.

This replaced the **account gloss**: gradient edges, gradient numerals, glossy
buttons and two ambient washes behind the page. That was a faithful port of the
app's OLD language (`gloss.tsx`, since deleted). The app moved; this followed,
because someone who books on the phone and pays on a laptop should not feel
they have moved between two products.

`data-theme="dark"` and `data-portal` are set before first paint —
in `views/partials/account-shell-head.ejs` and
`views/partials/auth-shell-head.ejs` for the client, and inline in
`public/worker-dashboard.html` and `public/worker-login.html` for the worker —
so navigating never flashes white.

### The worker portal navigates from a portrait, not a fifth tab

The bar is **Home · Jobs · Earnings · EBUCHAT**. Account used to hold that
fourth slot and it was the screen a worker opened least: a bar spends its
quarters on the places you WORK, and who you are is a thing you check. It lives
behind the worker's own photo at the top left of every screen now, which freed
the slot for EBUCHAT — messages were a screen reached from inside Jobs, so a
client waiting on a reply was two clicks away and borrowed the Jobs badge to
say so. The badge moved to the tab that answers it.

The drawer **covers the tab bar and the desktop rail**, deliberately: one that
leaves the navigation showing reads as a panel that failed to open. Three ways
out — the scrim, Escape, and picking anything inside it.

The account split three ways: the **drawer** is the hub, **`#/profile`** is the
record EBUTECH holds, and **`#/settings`** is the part that changes things.
`#/account` still resolves to the profile, because links to it are loose in the
world.

**The drawer is two rows**, and that is on purpose. It had eight, and six of
them existed somewhere else already: the payout account, notifications, EBUCHAT,
chat with EBUTECH, the worker agreement and sign out. A drawer that repeats the
bar is not a shortcut, it is a second place to keep the same answers up to date,
and it makes a worker read eight lines to find the two that are only here. What
is left is **My EBUTECH ID** (the one thing on the list a worker opens while
somebody is watching them do it) and **Settings**. `check-worker-panel.js`
asserts the count exactly, so a duplicate coming back is a failure rather than a
diff nobody reads.

### A list has two edges

Jobs used to render every job in full, so the first fix was to make a row a
summary and put the job on `#/job/<id>`. That was right and it was not enough:
the row was still one column hanging off the left edge, and its top line ran
the category, the stage pill and the unread badge together in that order. So
the pill started wherever the category happened to end — 147px on the web job,
166px on the electrical one, 90px on plumbing. Three rows, three positions,
nothing lining up down the screen. That is what "the text is scattered"
describes, and no amount of spacing fixes it, because the problem is that there
is only one edge to read against.

The row is arranged against **both** edges now. What the job IS reads down the
left (category, service, client and place); what STATE it is in and what it is
WORTH sit against the right — the stage pill on the first line, the amount on
the third, both flush. Three lines, none of them wrapping, every row the same
height. Measured at 360 and 390 with long real-world content (a 25-character
category, a full Owerri address, ₦185,000): the pill's right edge lands on the
same pixel on every row, and nothing overflows.

Three rules make it hold rather than look right on the fixture:

- `.jrow-b` is `align-items: stretch`, not `flex-start`. With `flex-start`
  every line shrinks to its own content, which is what let the pill wander.
- `.jrow-top` is `nowrap`. Wrapping dropped the pill onto its own line under a
  left-aligned category as soon as a name got long, and a pill hanging under an
  eyebrow is the scattering at its worst. The category truncates instead.
- The unread badge sits **inside** the pill's left, so the pill's right edge is
  the hard edge whether or not there are messages.

The category eyebrow is **grey, not gold**. It is on every row, so a gold one
marked the finished plumbing job as loudly as the two a client is waiting on —
one accent per row, and it is the pill. Same change in the app
(`app/(worker)/(tabs)/jobs.tsx`), which already had the two-column shape.

The line under the title is about the **jobs**, not the worker. It read
"1 live now · Software Developer · Imo · EBW-0012" — a trade, a state and a
worker number, on the one screen where none of them is the question. It reads
"2 need an answer · 3 jobs" now; waiting outranks live, because a client is
sitting there un-answered, and only one of the two gets the dot. The worker
number lives behind the portrait, on the ID card and on Settings.

### Weight is the design, so 800 is too much of it

Both families are VARIABLE — Archivo `100 900`, IBM Plex `100 700` — so weight
is a continuum here rather than four steps, and everything large on both
portals was set at 800. That is a display weight built for a poster; at 30px on
a black ground it reads as shouting, and on a screen made almost entirely of
type the weight IS the design.

Display sizes are **720 to 740** now, with tracking that tightens as the size
grows (-.034em at 34px, none at all under 14px where negative tracking closes
counters and costs legibility on a phone in sunlight). Nothing under 14px is
touched: the small uppercase eyebrows, the pills and the badges need their
weight to hold a shape, and nobody reads a badge as "heavy".

Icons went **1.7 → 1.5** in the same pass, in the sprites rather than in CSS. At
18-20px a 1.7 stroke is heavier than the 600-weight text beside it, so the
furniture was outweighing the words. The marketing pages keep 1.7; they are a
different surface with a different job.

Two scopes, because the two portals are allowed to differ in the last five per
cent: `[data-portal="worker"]` and `[data-portal="account"]`. Note the second
value — the customer account sets `account`, not `client`, whatever the rest of
the codebase calls that person.

### One move, on arrival

A screen fades up 6px over 240ms when it is rendered, and that is the whole of
the motion on these portals. The restraint is the point: this is a tool
somebody opens forty times a day at a client's door, and an animation you
notice on the fortieth open is too long.

`#view` is replaced wholesale on every render, including every background poll,
so an animation on it would twitch the screen every few seconds while somebody
reads it. `data-anim` is set by `go()` on a real navigation and cleared by
`render()` as soon as it has played. `transform` and `opacity` only, so nothing
reflows; `prefers-reduced-motion` turns it off. The press feedback on rows
stays either way, because it is a colour change rather than motion and removing
it would leave a control with no response at all.

### An error says what went wrong, never what number it was

`middleware/errorHandler.js` must not clone the error. It used to:

```js
let error = Object.assign(Object.create(Object.getPrototypeOf(err)), err);
```

`Object.assign` copies own ENUMERABLE properties and `Error.message` is own but
NOT enumerable, so every operational error in production answered
`message: ""` — right status, right shape, `isOperational` true, and silent.
Both clients fell through the empty string to a placeholder with the number in
it, so a worker who mistyped a client's arrival code was shown "error 403"
where the server had written "That code does not match." It was invisible in
development, because `sendErrorDev` sends the original.

Three rules follow from it, and `scripts/check-error-messages.js` holds all
three:

- **The handler does not clone**, and never sends a blank message.
- **No client renders a status code.** Both portals share `P.failureMessage` /
  `P.statusMessage` (`portal-chrome.js`), worded identically to the app's
  `messageForStatus`; the check EXECUTES both and compares them across 13
  statuses. `err.status` still carries the number for support.
- **A JavaScript fault is not an error message.** "undefined is not an object"
  never reaches a screen.

`scripts/verify-error-messages.js` breaks each of them, the `Object.assign`
line included.

### A notification lands on the thing it is about

`P.notifRoute` in `public/portal-chrome.js` is the one table both portals use,
and it matches the app's `src/pushRoutes.ts` type for type. **The type decides,
and the id says which side** — `job_message` and `payment_confirmed` are sent to
both audiences with a different id each way.

This is written down because both portals had it wrong and neither threw. The
worker's `openNotification` was two branches with one destination (`go('jobs')`
either way), so a message, a cancelled job and a payout all landed on the job
list. The client's sent everything to its booking, so a message missed the
conversation and a wallet top-up missed the wallet. Full table and the
mark-as-read endpoint that goes with it: `docs/BACKEND-REQUESTS.md` NEW-33.

**In the worker portal the accent is INK, not furniture.** Gold is type, a dot,
or the fill behind a tag; never a 2px rule bracketing a block. That
construction is right on the client side, where it appears once per screen, and
it had reached six places here — at which point it marked nothing. The faint
gold GROUND stays where a block genuinely is the only thing on the screen; the
bars came off, as a `[data-portal="worker"]` override, because the rule that
draws them lives in the shared layer above. `scripts/check-worker-panel.js`
measures it as a computed style on all 13 worker screens.

**13, not 11: `#/job/<id>` was not on that list.** The job screen is the newest
in the panel and the only one carrying the status ledger, whose current step is
a faint gold ground between two 2px gold rules — the exact construction the
rebuild took off five screens. It had been sitting there since the day the
screen was born, with a green check beside it, because nothing walked the
screen. Both job hashes are in `HASHES` now, the ledger's lit row is ink on
this side (`.tl-row.is-now` keeps its gold mark and its heavier label and loses
the furniture), and `verify-worker-panel.js` renames the override to prove the
check would see it come back. The check waits 1750ms on a `#/job/` hash rather
than 550, because that screen holds a deliberate one-second loader and the
shorter wait measures the spinner.

**The worker portal's theme toggle is gone**, and that is the one deliberate
loss in bringing it across. The argument for keeping it was that a worker is
outdoors at night, which is an argument FOR this ground rather than for a
switch: half the design's vocabulary does not survive a light one (a faint gold
wash between two gold rules is a smudge on white), and a toggle that quietly
downgrades the design is worse than not having one. A stale
`ebutech_worker_theme` left in somebody's browser cannot put them back on a
light ground — `scripts/check-worker-unregressed.js` asserts exactly that.

Type in the account is **Archivo alone**, not Archivo over Plex. A Swiss system
is one grotesque at three weights, and pairing a display face with a text face
is what made every screen read as two designs stacked. It is also load-bearing:
Plex's variable face stops at **700**, so half the weight scale would silently
round down and the hierarchy would flatten. Archivo runs 100–900. Both portals
are on it; the marketing site keeps the pairing.

Both are self-hosted from `public/fonts/`, three ranges per family — `latin`,
`latin-ext`, `vietnamese` — with Google's own `unicode-range` values. All three
are needed: ₦ (U+20A6) is in latin-ext, and the dot-below vowels Igbo and
Yoruba names are written with (ọ ụ ẹ ị) are filed under vietnamese.
`scripts/check-money-glyphs.js` measures that every one of them comes from our
fonts rather than a device fallback.

**The four auth pages moved too.** `/login`, `/create-account`,
`/forgot-password` and `/verify-email` were a white, rounded, shadowed card on
the marketing site's light grey, and they opened straight into this. So the
product changed identity at exactly the moment somebody committed to it — the
one screen a new client sees before they have any reason to trust us, looking
like a different company from the one behind the password. They now use
`views/partials/auth-shell-{head,foot}.ejs`: the account's ground, the account's
type, a wordmark linking back to `/home`, and no marketing chrome. The app made
the same move for the same reason.

The customer account has **Home** (a feed led by whatever is live), **Bookings**
(+ a real detail view with the status record, the professional's photo/ID,
payment and receipt), **EBUCHAT**, and an **Account** hub covering profile
photo, personal details, saved addresses, notification switches, sign-in and
security, and account deletion. Views are addressable (`#/bookings`,
`#/booking/EBU-XXXXXX`) so back and refresh work.

### Home is a feed, not a map

**The map is gone.** Home used to open on a stylised city with a sheet pinned
over it, because that is what Bolt does — and Bolt's question is "where are you
going". Ours is "what do you need done", and the answer is not a place. Worse,
the map could never plot anybody: no coordinate is on the wire in either
direction, so every road on it was decoration pretending to be information, on
the one screen whose whole job is to say truthfully where somebody is. A route
strip still appears while a professional is genuinely travelling, carrying the
real measured distance from `utils/travelEstimate.js` —
`scripts/check-eta.js` fails the build if a coordinate ever reaches a screen.

**The horizontal rail is gone with it.** Live jobs used to swipe sideways
behind a gesture nothing announced, and a rail hides its own length. Now: the
most urgent job in full, the next few as rows, and a link to Bookings for the
rest. Everything is reachable and nothing is behind a swipe.

Home is the app's Home, screen for screen:

| Block | What it is |
|---|---|
| masthead | greeting + first name at 40px, then the section rule everything hangs from |
| verify email | a block, not a modal — a dialog on every visit is something people learn to dismiss without reading |
| happening now | the hero: route strip while travelling, the ETA at 44px, the professional with call and message, the journey ticks, one CTA. At the door it becomes a headline and the **arrival-code cue** |
| live rows | the next three, then "See all N in Bookings" |
| payment due | above browse, because a bill is not a suggestion |
| book | a search field and the primary button — **always** here, whatever else is on the screen. The old Home only offered booking when nothing was running, so a client watching an electrician arrive had nowhere to mention the leaking tap |
| book again | somebody who knows whose work they liked is further along than somebody starting from a category |
| browse | the live catalogue as a grid, **no counts on the tiles** — a number next to "Electrical" tells a client how many rows are in our database, which is our business and not theirs |

A client can have an electrician on the road, a cleaner already working and a
remote developer mid-build at the same time, and all three are already on the
wire. Anything reading `active[0]` is the bug that made two of them invisible.

**Bookings answers a different question and looks like it:** Home is "what is
happening right now", Bookings is "show me my jobs" — the same masthead, a gold
segmented control, one row shape for live and finished, and date group headers
on the past.

### Browsing is a flow, not a shortcut to the form

Every way into booking used to end in the same place immediately. A category
tile went to `#/book` with the category preset; "More" went to `#/book`; the
search field on Home went to `#/book`; and the top bar's **Book a service** was
a hard `<a href="/book-a-service">` that left the account entirely for the
public marketing form — losing the SPA, the signed-in context and the back
stack, and then asking for the name, phone and address the account already
knows. So "browse" meant "open the form", "search" meant "open the form", and
there was no way to SEE what EBUTECH does before committing to a request.

Three screens, matching the app's:

| From | Goes to | What it is |
|---|---|---|
| a category tile | `#/category/<id>` | the services in that category |
| **More** | `#/categories` | every category we offer |
| the search field | `#/search` | type, or browse the whole list |

and every one of them ends at the request form with the category **and** the
service already chosen. Setting only the category — which is all the old tiles
did — left somebody on a form still asking the question they had just answered.

**Search redraws its results, not its box.** `render()` replaces `#view`
wholesale, which would destroy the `<input>` on every keystroke: focus lost,
caret to the end, and on a phone the keyboard closing. The results are patched
in place instead. A leading match outranks a mid-word one, so "ac" surfaces
"AC Repair" above "Generator Servicing".

**Every category has its own icon.** `catIcon()` was seven rules over 23 live
categories, so seven of them fell through to the same wrench — a column of
identical icons tells a client nothing — and the rules were ordered broad-first,
so **"Appliance Repair" matched `/app/` and rendered a globe**. Both are
invisible in review and only show up if you run every real category name
through the function, which `scripts/check-cat-icons.js` does: it fails on a
repeat, a wrong glyph, a glyph the sprite does not define, or the fallback
doing more than one category's work.

**A tile carries the shortest true name, and the category screen the full one.**
Home's grid is fixed-width tiles, so "CCTV and Security Systems" wrapped to
three lines in room for two, and on the app's narrower four-up grid the final
"l" of "Electrical" dropped to a line of its own. `tileLabel()` shortens: CCTV,
AC, Interior, Furniture, Web. Nothing is hidden — the full name is at the top of
the screen one tap away — and a client scanning eight tiles reads eight words
rather than eight phrases. Unrecognised names fall through to `shortCat`, so a
category the admin adds tomorrow still gets a sensible tile.

**And the order is EBUTECH's, not the database's.** `homeOrder()` puts
Electrical, Web, Solar, CCTV, AC, Interior and Furniture first, then More. It is
a PREFERENCE applied to the live catalogue rather than a hardcoded list: a
preferred category the server does not have simply is not there, and one nobody
listed still appears after the ones that are.

**No count under a category's title.** "8 services" told a client how many rows
are in our database, which is our business rather than theirs, and it was the
first thing under the heading on every category screen.

### Tapping who you are talking to opens a screen

`#/pro/<code>`, reached from the EBUCHAT header. The photo large at the top,
the name, the profession they were assigned for, their rating, how many jobs
they have finished, and the three things you can do about it — message, call,
or open the booking.

**A screen, not a panel.** The first version expanded in place under the
header, which sounded considerate (the thread stays where it was) and read as
an accordion bolted onto a conversation. Every chat app people already use does
the other thing: tap who you are talking to in WhatsApp or Messenger and you
get contact info, a real screen. That is the gesture everybody has.

Back goes to the **conversation**, not the inbox — this screen is only ever
reached from a thread somebody is in the middle of.

`rating` and `jobsCompleted` come from the thread endpoint and are **live**,
read off the worker record rather than frozen onto the booking, so a
professional who finishes another job shows it here without anybody refreshing
a list. `jobsCompleted` is not new data: the field has been on the Worker model
and incremented in `workerJobController.complete()` all along — it simply never
left the server. Rating is **absent until somebody has actually given one**:
"Not yet rated", never a zero or an empty row of stars, both of which read as a
bad score rather than as no score.

**And the other way round, for a worker.** The worker's thread header opens
`#/jobclient/<id>` (the app's `client/[id].tsx`): the client's photo large,
"On EBUTECH since", Jobs done and With you. They ride on the first page of
`GET /api/worker/jobs/:id/messages` (`jobMessageController.clientProfile`), are
counted from paid and closed bookings by the client's email, and carry no
address or email beyond what the job already gives the worker.

**EBUCHAT reads like WhatsApp.** Two-line inbox rows (All and Unread, no
headings), round bubbles with the tail on the first of a run, the time inside
the last line (`.msg-stamp-room`), the day as a pill, and copy in a few words.

The screen shares the account masthead's gold wash. One construction for the
two screens that are about a person — you, and them — rather than two separate
exceptions to rule 2; `scripts/check-swiss.js` names it that way.

### Photos arrive at the size they are painted

Uploads are reduced on the way in, but that cap is 1600px — right for a
document photo an admin opens full-screen, and about 300KB. An **avatar is
painted at 38–76px**. So a chat header, a bookings list and a booking card were
each pulling ~300KB to fill a 42px square, on a Nigerian mobile connection,
before anything appeared. Twelve rows of that is several megabytes for a screen
that shows one, and that is the whole of "the photos are slow".

`utils/cloudinary.js → avatarUrl(url, size)` puts a Cloudinary delivery
transform in the URL — no re-upload, no migration, the stored original
untouched and still there for the admin record. **~300KB → ~5KB.** The app gets
it for free, because it reads the same endpoints.

`scripts/check-photo-size.js` asserts the transform is correct, **idempotent**
(a second pass would upscale), clamped, harmless on a URL that is not a
Cloudinary delivery URL — a worker record can carry one an admin pasted, and a
broken avatar is worse than a slow one — and that no controller sends a face
around it.

### The status record is a ledger, not a dot rail

The booking detail's progress used to be dots joined by a line. That is the
single most generic component in mobile design — the same one ships in every
delivery, courier and ride app on the phone — and on a screen whose whole job
is to make EBUTECH look like a company you would trust with your house, "looks
like everything else" is the failure.

It reads as a **record** now: a hairline between entries, timestamps
right-aligned. Closer to a bill of lading than to a progress bar, which is
honest, because a booking *is* a record of what was agreed and what has
happened since. The current entry is the only lit row and uses the system's own
construction for that (rule 2). It is also the only row that carries a **note
saying what is now yours to do**: "Work complete" tells somebody where the job
got to, not that the ball is in their court, and that gap is where a booking
sits untouched for three days.

**The left column is a spine, not an index.** It was "01 02 03 04" in tabular
figures, which tells a reader the position of a step in a list they are not
counting. A client opening Status wants one thing: how far along is my job. So
the column draws that instead — a 2px rail with a square mark per step, filled
behind where the job has got to and hollow in front of it, gold on the current
mark only while something is live. The whole shape reads before a single word
does. The stems bleed through the row padding with a negative margin, or the
rail breaks into dashes at every row boundary.

**Opening Status shows a loader for 1.5 seconds.** A deliberate pause, and it
earns it: the booking is REFETCHED while the loader is up, because tapping
Status is the moment somebody most wants the truth and the truth is on the
server. The floor and the fetch run together, so the wait is whichever is
slower rather than the sum; below about a second a loader flashes, which reads
as a glitch rather than as work.

**Times appear on the first entry and nowhere else.** Only the booking's own
`createdAt` is a real timestamp; every other step would need a `stageTimes`
payload the tracker does not send, and inventing "Today, 09:40" for an
assignment nobody recorded is the kind of detail that reads as precision and is
a guess.

### One card mentions EBUPAY, and mostly none does

Home shows at most **one** prompt about the wallet, and the rules are mostly
rules about staying quiet — a prompt on every visit is an advert, and an advert
inside a product people paid for is a reason to stop opening it.

Five states, read from the wallet the server already sends. No new endpoint:

| state | when | says |
|---|---|---|
| `stranded` | money in, no PIN | Set your payment PIN |
| `short` | a bill is due and the balance will not cover it | Top up and pay in one tap |
| `never-funded` | never had money in it | Pay for jobs in one tap |
| `empty` | funded before, empty now | Your EBUPAY is empty |
| — | money and a PIN, or a wallet on hold | nothing |

`stranded` outranks everything: money that arrived and cannot be spent is the
most urgent thing on the screen, and nothing said so before.

Nothing before the client's first booking. Closing it snoozes it a fortnight
and the third close retires it for good. Each one disappears on its own when
its state stops being true. The exception is `short`, which names a bill
waiting right now and is exempt from both: that is the screen doing its job.

It is a **row in the feed between two hairlines**, not a dialog — a modal over
Home would be the loudest thing in the product used for the least urgent thing
in it. Its close is its own target beside the row that navigates, because a
close inside a clickable row fires the row half the time. Dismissals live in
`localStorage` and are cleared on sign-out, so one person's "stop asking me"
does not silence the wallet for the next person on the browser.

**The same decision runs in the app** (`src/ebupayPrompt.ts` there, and
`scripts/check-prompt.js` proves it with twelve injected faults). One contract,
in `docs/BACKEND-REQUESTS.md`, that both surfaces read.

### EBUCHAT has its own tab

The tab bar is **five labelled tabs** — **Home · Chat · Bookings · EBUPAY ·
Account** — in that order, identical to the app's. Chat sits second because a
reply waiting for you is the most time-sensitive thing in the product:
somebody is standing in your kitchen asking a question. Bookings is third
because it is where you go on purpose rather than because you were pinged, and
money and identity end the row, which is where every app people already use
puts them.

Labels came back with the fifth tab. They were removed once, in the pattern X
uses, on the argument that four 10px words add nothing four clear icons do not
already say. That argument does not survive a fifth: a wallet and a briefcase
are not self-evident beside each other, and EBUPAY is a name nobody can guess
from a glyph. The label reads **Chat**, not EBUCHAT — the screen still titles
itself EBUCHAT, but five letters of brand in ten-point caps cost more than they
carry.

Messaging was a row inside Bookings, which meant a waiting reply took two taps
and a badge on somebody else's tab to find. Each tab now badges its own thing:
**EBUCHAT** counts unread messages, **Bookings** counts jobs that need the
client to act (read out an arrival code, pay, rate).

EBUCHAT itself is one surface across four clients (website account, website
worker portal, and both sides of the app), sharing the `/messages` and
`/conversations` endpoints.

**It is drawn as a messenger** (the 2026 redesign, the same on all four):
round faces, a search pill, **All / Unread / Open** chips with their counts,
Today and Earlier, your own messages in gold bubbles. The **EBUTECH Assistant
is pinned at the top with a gold tick** and opens the same support thread as
the Help Center's "Chat with EBUTECH". The gold tick (`EbuPortal.tick`) marks
EBUTECH and nothing else. **Photos**: the + in the composer; shrunk to 1280px
JPEG in the browser or on the phone, stored on Cloudinary (never MongoDB), no
video (NEW-46). The website's inbox, composer and photo viewer live once in
`public/portal-chrome.js` and both portals call them.

The inbox **searches** as you type — name, profession, service, category or
booking code — over the conversations already loaded, so it is instant and works
offline. It filters threads that exist; it is not a directory, and never lets
anyone look up a professional they have not booked (rules 3 and 7).

A thread **closes four hours after the job is completed**
(`threadOpen()` in `controllers/jobMessageController.js` — one rule, one place).
The responses carry `canSend`, `closesAt` and `stage`, so both clients show a
countdown above the composer before it happens and say *why* afterwards:
cancelled, closed, and "the four hours ran out" are three different sentences,
identical word for word in `public/portal-chrome.js` and the app's
`ChatScreen.tsx`. Any query feeding the rule must select `stage stageTimes` —
a projection that forgets it makes the rule fail open and silently stop
existing. Verify with `node scripts/check-chat-window.js`.

**Management reads conversations from the database, not the admin portal.**
`node scripts/create-conversation-view.js` creates a read-only MongoDB view
called `conversations` — one row per conversation, newest activity first, the
whole thread inline, plus the client, the worker and their worker number. A
view cannot be written to, so reading can never become editing. Re-run it if
the four-hour window ever changes: Mongo stores the pipeline as it was created.
Verify with `node scripts/check-conversation-view.js`.

**`docs/DATABASE-ACCESS.md` is the runbook** — how to create the view from a
laptop (Render's free tier has no shell), how to grant somebody the view and
nothing else, the Atlas trap where a project invitation silently overrides the
database role you just built, and why payout edits must go through the admin
dashboard rather than Compass.

On a **phone** a conversation takes the whole screen: the top bar and tab bar
go while you are in one. On a **desktop** the list and the conversation sit side
by side, and EBUCHAT is the one view that escapes the 620px reading column.
Both panes are always in the markup — CSS decides which are on screen, so a
resize across the breakpoint cannot render the wrong layout.

The website's shared pieces:

| | |
|---|---|
| `public/portal.css` | the look — `.chat-list`, `.chat-pane`, `.msg`, `.chat-composer` |
| `public/portal-chrome.js` | the behaviour — collapsing rail, visual-viewport plumbing, composer, avatars, date helpers |

`portal-chrome.js` knows nothing about clients, workers, jobs or bookings;
anything that reads an API response stays in the page that owns it.

**The keyboard rule.** A conversation is sized against `window.visualViewport`
(`--vv-h`, `--vv-top`), never `100dvh` or `position: fixed; bottom: 0`. On iOS
the layout viewport does not shrink when the keyboard opens, so anything
positioned against it ends up under the keys. Do not "simplify" this back.

`docs/BACKEND-REQUESTS.md` carries the rest of the behaviours the app matches
(inbox loaded up front for the unread badge, 12s polling paused while the
composer holds text, the composer cleared only after a message is stored, the
tab badge counting unread messages rather than live bookings).

A change to `portal.css` lands on both areas, and that is now the point rather
than the risk: one design, two portals, no way for either to drift. The layer
used to be scoped to `[data-portal="account"]` precisely so it could NOT reach
the worker — that separation was right while only one side had been redesigned,
and removing it is what finished the job. Widening the scope rather than
copying the layer is the whole reason the two cannot come apart again.

It is asserted rather than assumed:

- **`node scripts/check-worker-unregressed.js`** loads every worker screen and
  fails if `data-portal` is ever missing, if the ground is ever light (it seeds
  a stale `ebutech_worker_theme`, which is the realistic way somebody ends up
  there), if a `#themeBtn` comes back, if the duty switch loses a readable
  state, or if the sign-in page shows more than one of its three forms at once.
  It seeds a worker token first — without one every screen is the same sign-in
  page, and a run that compares six identical pages will report that nothing
  changed.
- **`node scripts/check-swiss.js`** walks every rendered element on 21 account
  screens, 4 auth pages, 9 worker screens and the worker sign-in page, asking
  the browser what it actually painted, and fails on any radius that is not one
  of the six scale values, and on any shadow or gradient outside a documented
  exception. It reads computed styles rather than
  CSS text on purpose: a rule in the shared layer inherited into the Swiss
  scope is invisible to grep, and that is exactly the case that matters.
- **`node scripts/check-worker-panel.js`** renders the worker portal and
  measures its own four rules: the tabs, the badge on EBUCHAT, that the drawer
  actually covers the tab bar (a hit test, not a class name), and that no block
  is bracketed in gold. `verify-worker-panel.js` breaks each of the twelve ways
  it can come apart and requires the check to notice.
- **`node scripts/shots-account-sizes.js worker`** renders the worker portal at
  five real device widths (the same pass the account gets — pass no argument
  for that one).

Anything genuinely specific to one portal belongs behind the value:
`[data-portal="worker"]` or `[data-portal="account"]`. In practice almost
nothing needs it — the worker block at the foot of `portal.css` is scoped to
`[data-portal]` like the rest, because a duty switch and an earnings hero are
shapes the account simply does not have rather than a second design.

### The price a client pays, and where each part of it comes from

A completed booking carries a `pricing` breakdown as well as its total:

| | |
|---|---|
| Service fee | the professional's labour and travel — **typed by the worker** |
| Materials | small parts (hinges, bolts) and their names — **typed by the worker**, 0 if none |
| Equipment | big items (a solar panel, a tank) and their names — **typed by the worker**, 0 if none |
| Platform | EBUTECH's fee — **computed, never submitted** |
| Total | the sum — **computed, never submitted** |

**`utils/platformFee.js` is the only place the fee rule exists: 1% of service
fee + materials + equipment, never more than ₦1,000** (the owner's, November
2026; it replaced stepped bands on the service fee alone). Integer kobo inside,
rounded half up to the naira. See NEW-69 in `docs/BACKEND-REQUESTS.md`.

The rule is served on `GET /api/app-config` as `pricing.platformFee` (with a
flat `pricing.platformRates` band kept for older builds), so the worker portal
and the app both show the total adding up as a worker types.
**That preview is never the charge**: the server recomputes from the two
submitted figures and stores its own answer, so a client on a stale config
previews wrong and still bills right.

`POST /api/worker/jobs/:id/complete` takes `{ serviceFee, materials,
materialItems, equipment, equipmentItems }` (and the older `{ serviceFee,
materials, materialsNote }`). It still accepts the old `{ amount }` — a build already on a
phone sends that, and refusing it would leave a worker standing in a client's
house unable to bill until they found a store update.

**This is not the payout engine.** `utils/payoutEngine.js` stays confidential;
this file is public by design, because a fee somebody is charged and cannot see
is what makes a marketplace feel like it is taking something.

Verify with `node scripts/check-price-breakdown.js`.

### Nothing on a booking outlives its stage

`isActive()` in `account-page.js` answers "is this booking still open
**business**?" — which is true at `awaiting_payment`, because money is owed.
`working()` answers a different question: "is a **professional** still
involved?" — which is false there, and false at `completed`.

Anything about the PERSON (their face, their EBUTECH ID, their phone, a way to
message them) belongs to `working()`. Anything about the job as BUSINESS
(price, payment, rating, rebook) belongs to `isActive()`. Conflating them left
a finished job offering an ID to check at a door nobody was coming to, and a
Call button at `awaiting_payment` — the one stage where a client most wants to
ring about the bill and the one where they must not (rule 3).

The chat row is the exception that cannot be derived from a stage at all: it
shuts four hours after completion, so the tracker sends `chat.canSend` and the
screen renders that. `GET /api/contact/track/:code` carries `chat` and
`startCodeSent` for exactly this. Verify with
`node scripts/check-stale-ui.js` — it walks one booking through all ten stages
and asserts both directions, because hiding a block everywhere passes a
staleness check without fixing anything.

### Running the checks

    sh scripts/stubs.sh        # account 4601, worker 4602, admin 4603
    sh scripts/run-checks.sh   # every check, one PASS/FAIL line each

There is no test runner on purpose: each check drives a real browser against
the stubs and asserts a property a user would notice. `scripts/shots-account.js`
and `scripts/shots.js` take screenshots when the question is "does this look
right" rather than "does this hold".

**`scripts/shots-account-sizes.js`** is the one that covers the claim "it works
on desktop, phone and tablet", for either portal (`node
scripts/shots-account-sizes.js worker`), because that is a claim about three
different LAYOUTS rather than three widths of one: below 900px the navigation is a bar
across the bottom, above it the same element is a rail down the left, and the
two break independently. It walks six screens across five real devices (360
Android, 390 iPhone, 834 iPad portrait, 1024 iPad landscape, 1440 laptop) and
fails on a page that scrolls sideways — invisible in a screenshot, because the
overflowing element is off the right edge of the very image you are looking
at — on a caret input under the 16px floor, and on any page error.

**`scripts/check-dead-css.js`** walks every rule scoped to `[data-portal]`
across **both portals** and reports selectors that match nothing on any
screen. It is what catches CSS written against markup you were holding in your
head: the Swiss port shipped a `.money-row` block, a `.pro-*` block and a
`.field input` selector that between them styled precisely nothing, because
this page's input carries `class="field"` **itself** and has no `type`
attribute at all. Two fixture knobs exist for it — `/__stage/:stage` retypes
the first live booking so Home's hero can be seen at the door, and
`/__unverified/1` is what every new client sees until they click the link in
their inbox. Both are sticky server-side; a check that sets one must put it
back.

### The account can finish a job without leaving

A signed-in client can now read out their **arrival code**, **pay**, **rate**
and open a **receipt** from inside `/account`. Each of those used to be a link
to the public tracker, so someone whose professional was standing at their gate
had to leave their account, find `/track`, type their booking code and then type
their email — at the worst possible moment to be doing any of it.

No backend change was needed. The account already loads the same tracker payload
(`GET /api/contact/track/:code`), and the four endpoints already existed. What
it lacked was the UI and the realisation that **it already knows who the client
is**: the arrival-code endpoint demands the booking's own email or phone, and
bookings only reach a client's list by matching their VERIFIED PHONE, so the
account supplies that rather than making anybody type it.

Rule 4 is unchanged and unweakened. The code is still off the tracker payload,
the endpoint still demands identity, and a worker still has no client session
and no booking of their own to match. A signed-in client clears that bar and
then some.

The arrival code renders as **separate digit boxes**, not the block the worker's
EBUTECH ID uses — both sit on that screen at once and they are opposite things:
one you check against the person in front of you, one you give them.

Verify with `node scripts/check-booking-actions.js`.

### The account is three screens, split by what a row IS

`/account` carried fourteen rows in one column — personal details, addresses,
history, notifications, security, invites, WhatsApp, email, safety, and however
many legal documents `/api/app-config` returns. Everything in the product was
reachable from it and nothing was findable in it: there was no shape to scan,
so you scrolled past what you wanted twice before recognising it.

| Screen | Holds | The test |
|---|---|---|
| **Account** (`#/account`) | **Me**: personal details · saved addresses · booking history · notifications. **App**: Settings · Customer care · invite. Then sign out. | a fact about the PERSON |
| **Settings** (`#/settings`) | five rows and nothing else: sign-in and security · notification settings · homepage settings · payment settings · terms and legal notices | a LEVER — changing it changes what the product does |
| **Customer care** (`#/care`) | WhatsApp · email support · safety · a **19-question FAQ** | a LIFELINE — something is wrong |

That is the line every app people already use draws, and it is why somebody can
find a setting in one they have never opened before. It mirrors the app screen
for screen (`app/(client)/settings.tsx`, `app/(client)/customer-care.tsx`), and
"Notifications" on the account is the **feed** in both — choosing what we tell
you about is a lever, so it lives in Settings.

#### Settings is a LIST OF DOORS

It shipped once holding the doors *and* their contents: three Home switches, a
paragraph about payment, a second about Home, and every legal document — all
open at once, stacked down one scroll. Nothing was findable because everything
was already there, which is the same failure the account itself had, one level
down. Three screens came out of it:

- `#/home-settings` — the switches, each above a **preview of the Home section
  it turns on**;
- `#/payment-settings` — the EBUPAY row;
- `#/legal` — the documents.

**The previews are structure, not data**: the real labels that appear on Home
plus bars where the content goes, inset and framed so a thumbnail reads as a
picture *of* the section. Full-bleed, the "Payment due" one was a gold band
with a gold eyebrow on it — which is exactly what a real unpaid booking looks
like on Home three taps away. There is no ₦ figure, no name and no photograph
anywhere in them, and `check-account-split.js` asserts that.

#### Rows in a group are joined

The hairline between settings rows was removed once, on the argument that the
gap between them is the separator and a rule under every row "turns six
settings into a table". That holds for a list of filled cards. It does not hold
here: these rows have no fill, no border and no shadow, so without the rule the
only marks on screen were a column of grey icon squares floating in black at
74px intervals — six islands, not one list, and it was reported as "scattered".
Rows are ~62px now, joined by a full-bleed hairline, with the last row in a
group left open so the space before the next group's title still separates
them.

Two smaller things in the same pass: the back arrow on a detail screen is a
bare glyph rather than a boxed button, and the Settings row is drawn with
`i-gear` — `i-cog` in this sprite is a circle with eight straight rays, which
is a sun, and is also the glyph for the Mechanical & Hydraulics category, so
its shape was spoken for.

**What Home shows is the client's.** Three switches on `#/home-settings` —
payment due, book again, browse — held in `localStorage` under
`ebutech_home_prefs_v1`, the
same key and shape the app uses (`src/homePrefs.ts`). All default ON: a
preferences screen full of things already switched off has hidden features from
somebody who never asked it to. Stored values are merged over the defaults on
read, so a switch added in a later build does not arrive off for people who
already have the old set. A live job and the way to book one are deliberately
not switchable — hiding a professional who is on their way to your house is not
a preference anybody means to express.

It is **per device, not per account**, and that is a decision rather than an
omission: it changes nothing the server does and nothing anybody would miss if
a browser cleared it. The moment it needs to follow somebody from their phone
to this page it becomes an account field and one endpoint — written up in
`docs/BACKEND-REQUESTS.md` rather than guessed at.

**The FAQ answers the product's real behaviour**, not reassurance: the
four-hour chat window, why the arrival code is given to the client and never to
the worker (rule 4), that the platform fee is 1% of the bill and never more than
₦1,000, that EBUTECH collects every payment and pays the professional
afterwards (rule 3). The same nineteen answers are in the app. **If one of
those rules changes on the server, two files are wrong** — say so in
`docs/BACKEND-REQUESTS.md` when you move one.

The questions are native `<details>`: keyboard-operable for free, reachable by
the browser's own Find-in-page even while closed, and no JavaScript on a page
that re-renders wholesale on every poll. `captureInputs()` now carries an open
`<details>` across a re-render the same way it carries a half-typed form —
without that, an answer somebody is halfway through reading snaps shut when the
bookings poll comes back.

**EBUPAY is a real wallet now.** A client funds a balance by transfer and pays
for any job from it. The screen is the balance first and enormous, two actions
under the thumb, then the ledger — the order the crypto wallets get right, in
this system's own flat square gold-on-black rather than their glass.

The money subsystem is `models/Wallet.js`, `models/WalletEntry.js` (append-only,
kobo, uniquely-indexed `reference`) and **`utils/wallet.js`, which is the only
file in this repo allowed to move a balance**. Its header carries the four
failsafes; the short version is that a debit is one atomic conditional update
with `balanceKobo: { $gte: amount }` in the FILTER, so a ₦2,000 balance cannot
pay for a ₦5,000 job even with twenty payments racing, and every movement claims
a uniquely-indexed reference before it touches money, so replays and double taps
collapse to one.

`paymentController.settleJobAsPaid()` is now the ONE way a job becomes paid —
card, transfer and EBUPAY all end there, so the receipt, the worker's job count
and the notifications are identical however the client paid.

**A client can audit their own balance, and a person can answer them about it.**
`GET /wallet/entries` used to take one parameter — a limit, capped at 100 —
which is a "recent activity" strip rather than a history: "how much did I spend
in August", "where did that ₦20,000 go" and "find PSK-…" were all unanswerable,
and a client with two years of use could not reach their own eleventh page. It
now takes a window, a kind, a status and a prefix search, and pages by CURSOR
rather than offset (`skip` on a ledger still being written to skips rows, and a
transaction that appears on no page is money that went missing as far as the
reader is concerned). Windows are LAGOS windows — computing them in UTC files an
11:30pm top-up on the 31st into the following month, and then the total
disagrees with the list under it. `/wallet/summary` computes the totals in the
database over the same window; `/wallet/entries/:id` is the receipt, with
`balanceBefore` derived rather than stored.

**And there is an admin desk**, which there was not: EBUPAY held real client
money with no admin surface at all, so "I paid ₦40,000 and it never arrived"
could not be looked into and a refund could not be issued short of a database
shell. `GET /api/admin/wallets` searches, the detail screen shows the ledger and
prints the cache against the re-derived balance in red when they disagree, and
`POST /api/admin/wallets/:clientId/refund` is main-admin only.

**A REFUND IS NEVER AUTOMATIC, and that is the point.** `reverse()` is
mechanical — a debit posted, the job failed to settle, the money goes back
because it bought nothing. `refund()` is a JUDGEMENT by a member of staff, and
nothing anywhere in the system issues one on its own; if a stage change or a
rating could, "the client says the work was bad" would be a way to have a job
done and keep the money. It refuses without an `adminId`, refuses a payment
that never posted, refuses more than the original, and `RFD:<reference>` makes
it once-for-all-time, so two admins on one complaint collapse to one credit.
`check-wallet-desk.js` proves each of those, and that no admin path contains an
update operator at all.

Verify with `node scripts/check-wallet.js` (ten scenarios, including twenty
concurrent payments against a balance covering three) and
`node scripts/verify-wallet.js`, which rewrites the engine seven ways —
starting with the read-then-write everybody writes first — and requires the
check to fail on each. The layer above it has two of its own:
**`check-wallet-desk.js`** (a refund happens once and only against money that
moved, the ledger still re-derives every balance afterwards, a window means one
thing to the list and the total, a cursor cannot drop a row) and
**`check-wallet-admin-ui.js`**, which drives the desk in a browser and asserts
that Refund is offered on exactly the rows where one can actually happen — a
button that always fails is a screen that teaches people to ignore it, and the
one time it matters they will. Full contracts in `docs/BACKEND-REQUESTS.md`
(NEW-30 and NEW-35).

**Putting money in has two rails, and it needs both.** The dedicated virtual
account is a Paystack feature that is an APPROVAL rather than a switch — and
`POST /wallet/funding-account` treated it as guaranteed, so on a business
without it the route threw and Add money answered *"Something went wrong. Please
try again later."* for a feature that could never work. It answers 200 with
`transfer: { available, reason }` now, and **`POST /wallet/topup { amount }`** is
the rail that always works: a hosted checkout carrying an `EBUW-…` reference the
webhook matches before anything else, so a top-up can never be confused with a
job payment.

**Spending it starts on the booking.** "Pay a job" opens `#/pay` — only the
bookings at `awaiting_payment`, with the balance above them — and a row opens
the booking, where the price breakdown is. There, EBUPAY leads the payment block
when the balance covers the bill and shows the shortfall when it does not; the
PIN is a full-screen keypad (`#/payment-pin`), and the request carries **only
the code and the PIN** — never an amount.

**A wrong PIN is a 403.** It was a 401, and `api()` signs a client out on any
401, so mistyping four digits threw them to the login page and lost the booking
they were paying for. Both halves are fixed: the server answers 403, and the
client refuses to sign out on a 401 carrying a `PIN_*` code.

**One gold button on a payment screen.** EBUPAY and the gateway were both
full-width gold, which is two equally loud answers to "how do I pay" — and gold
here means LIVE or OWED, not "a button". The gateway goes quiet while EBUPAY
leads and takes the gold back when it is the only way to pay. The check
measures what actually paints, so a `.btn-quiet` that stops being quiet in the
stylesheet fails too.

**An `EBUW-` top-up that cannot find its wallet stops.** It used to fall
through into the job matching below it, whose second step matches on customer
code plus amount — loose enough to settle a bill with somebody's top-up. It
logs loudly instead and stays replayable by hand. `verify-wallet.js` patches
the webhook as well as the engine now, because the engine behaves perfectly
throughout that bug.

**A refused payment can be retried after topping up.** It could not: a failed
attempt kept the `JOB:<code>` reference that makes payment idempotent, so a
client who was ₦500 short could add money, tap Pay, and be refused for ever —
"you need ₦0 more in EBUPAY" — with that job unpayable from the balance
permanently. A refusal restamps its row with a reference of its own and hands
the job's key back; an attempt still *in flight* keeps it, because a second tap
must lose that race.

**The wallet's rate limiters key on the ACCOUNT, not the address.** Nigerian
mobile carriers put thousands of subscribers behind a handful of NAT addresses,
so an IP-keyed limiter on this surface refuses the twentieth person to open Add
money that hour because nineteen strangers went first. They run *after*
`protectClient` — before it there is no `req.client` and every account silently
shares one bucket. `node scripts/check-wallet-limits.js` drives the real router
with two accounts from one address; `verify-wallet-limits.js` breaks it five
ways.

### The top bar gives way on three screens

The top bar — the EBUTECH wordmark, "Book a service", the bell — is one element
shared by every screen, so a screen that needs less of it says so through
`document.body.dataset.view` and a `body[data-view]` rule in `portal.css`,
rather than rendering its own.

- **EBUCHAT** drops the wordmark and keeps the controls. EBUCHAT is the title
  directly below it and carries the brand in its own name, so the bar was
  saying "EBU" twice in a row, in two sizes, three lines apart.
- **EBUPAY and the account** lose the bar entirely. Both are screens somebody
  arrived at on purpose — one is a placeholder that has to be read in a glance,
  the other opens with a face and a name. The bell costs nothing on the
  account: Notifications is a row on that screen now.

The element survives so its `env(safe-area-inset-top)` padding still holds
content out of a notch; only its contents, height and border go.

### One CSS bug worth remembering: `em` on `font-size`

EBUCHAT's title was reported from a real phone as "barely visible", and it was:
about **10px**, in an `<h1>`, above a screen of conversations. The rule said
`font-size: .74em` on `.mast-title.is-caps`, written to mean "74% of the 40px
this element is already set to". That is not what `em` means — in `font-size`
it resolves against the **parent**, which here is a plain wrapper inheriting
the 14px body size. The comment above it argued at length for an optical
correction the browser never applied.

It is `calc(var(--fs-display) * .95)` now, and `check-account-split.js`
**measures** the rendered size against another screen's title rather than
asserting about the stylesheet — the only kind of check that could have caught
it.

Verify with `node scripts/check-account-split.js` (which drives all three new
screens, flips a Home switch and watches Home change, and measures both
titles), `node scripts/check-dead-css.js` (which sweeps the new routes and
opens an FAQ answer, so the rules that style the open state are proven rather
than assumed) and `node scripts/check-navigation.js`.

### The bottom tabs get out of the way

Scroll down and the tab bar slides away; scroll up and it comes straight back —
the pattern people know from X. On a 667px phone the bar is 56px of permanent
chrome, nearly a tenth of the screen, spent on navigation you are not using
while you read. `autoHideTabs()` in `portal-chrome.js`, one call from each
portal.

Four rules, each of which makes the bar feel *broken* rather than clever if you
drop it:

- **A threshold before it moves** (12px accumulated in one direction, reset on
  reversal). React to every pixel and a thumb resting on the glass — or iOS
  momentum wobbling by two — flickers it in and out.
- **Always visible at the top.** That is where you arrive and where you decide
  where to go next.
- **Always visible at the bottom.** You have run out of page; hiding navigation
  from someone who reached the end leaves them at a dead end.
- **Never on desktop.** Past 900px the same element is a persistent left rail.

It moves by `transform`, never `height` or `bottom`: a transform composites on
the GPU and moves nothing else, so the text being read cannot reflow or jump.
The bottom padding on `.wrap` stays reserved either way — the alternative is
content sliding under a bar that is about to come back. `prefers-reduced-motion`
still gets the space back, it just arrives instead of sliding.

Verify with `node scripts/check-tab-autohide.js`. It also asserts the **gap**:
scroll each screen to the end and there must be ≥12px between the last element
and the top of the bar. The reserved gap is a number in CSS and the bar's real
height is whatever the design makes it — those drift apart silently. The
account's bar was changed to float 12px off the bottom while the reserved gap
still matched the flush 56px bar it replaced, and the last line of the safety
notice ended 2px above it: nothing clipped, nothing overlapped, and no
screenshot review would have called it.

### The surface system

**Six levels, and nothing outside them.** `:root[data-portal]` in portal.css
carries them, matching `src/surfaces.ts` in the app number for number — the
same arrangement `--radius-*` and `--motion-*` already have.

| level | what it is for |
| --- | --- |
| `ground` | the page behind everything. No border |
| `--s-sunken` | a well: an input, a track, a segmented groove. **Darker** than the ground, because a thing you type into should read as cut into the page |
| `--s-base` | ordinary content: a row, a block of facts |
| `--s-raised` | a card that is its own object: a booking, a job, a wallet entry |
| `--s-floating` | chrome content slides **under**: the top bar, the tab bar |
| `--s-overlay` | a sheet or drawer, over a scrim |

Each is a little lighter than the one below, because on a near-black ground
light falls from above. The steps are small — 3% to 9% white — on purpose: the
goal is a surface you can tell from its neighbour, not a grey box. Borders are
1px and quiet; a border heavier than the tonal step it sits on reads as a
table.

**What this replaced.** `--bg`, `--bg-elevated` and `--surface` were three
names for `#0A0B0F`, exactly as `colors.bg` and `colors.bgElevated` were the
same six hex digits in the app. Every surface on both portals was one tone, so
nothing had depth to read and the eye got no help telling content from control
from chrome. And one rule finished the job:

```css
[data-portal] .card { background: none; border: 0; box-shadow: none; border-radius: 0; }
```

Every container on both portals, flattened into an edge-to-edge block with a
hairline between. A screenshot of the bookings list was four lines of text on
one tone with rules between them — a table, not an interface. That single rule
is the change that fixed the most.

**Blur is for two levels only**, and that is a performance decision as much as
a design one: `backdrop-filter` makes the browser composite everything behind
the element on every frame, which on a scrolling list is exactly where it
hurts. Chrome that content passes under earns it, because the blur is what
keeps text legible through it. A card does not.

`--s-floating` is `0.88`, not `0.72`. At `0.72` a screenshot of Home showed
"Website build" and "Work in progress" legible **through** the tab bar behind
the five labels. That is a window, not a surface, and it fails the one thing
the level exists for.

`scripts/check-motion-web.js` reads `src/surfaces.ts` out of the app repo and
fails if the two scales drift, plus one assertion that fails if two levels ever
become the same colour — because a one-tone scale is the state this replaced
and would otherwise pass everything.

### Motion has a hierarchy

**`:root` in portal.css holds the scale, and it matches the app's
`src/motion.ts` number for number** — the same arrangement `--radius-*`
already has.

| step | ms | what it is for |
| --- | --- | --- |
| `--motion-tap` | 90 | an icon, a press state, a dot |
| `--motion-control` | 180 | ONE control changing what it is: a chip selecting, a switch throwing, a chevron turning |
| `--motion-surface` | 260 | something with an EDGE moving: the tab bar leaving, a sheet, a drawer, a banner |
| `--motion-screen` | 320 | a whole view replacing another |

A step up is visibly slower than the one below it, which is what makes the
hierarchy legible: a sheet cannot be mistaken for a toggle. `-out` variants are
the same steps at about 0.75, because what is going away has already been read.
`--ease` is the decelerating curve almost everything uses.

This replaced nine durations chosen one at a time — `.08 .1 .12 .15 .16 .17
.18 .2 .26` — which was exactly the state the app was in before its own scale.
No single one was wrong; the whole was chaotic, and two things the same size
moved differently.

Reduced motion is **not** handled in the scale: it stays in the
`prefers-reduced-motion` blocks beside each rule, because what that setting
asks us to drop is large positional movement rather than the fact that
something changed.

### A button says how it went

`EbuPortal.btnState(btn, phase, labels)` drives the same two sequences the
app's `<Button>` has:

```
idle → working → done      Save → Saving → Saved
idle → working → failed    Save → Saving → Try again
```

Before it, **every** button on both portals went `disabled = true` and handed
the answer to a toast in the corner — so the control you pressed went back to
looking exactly as it did before you pressed it, and whether anything happened
was a question you answered by looking at a message that had already started
fading.

Two rules inside it are load-bearing:

- **`failed` takes the label with it.** Leaving "Pay" on a control that just
  refused a payment invites the identical press with no reason to expect
  anything different.
- **`failed` stays PRESSABLE.** It is the way to try again; only `working`
  disables. A dimmed dead control is the exact dead end the state exists to
  remove.

The original markup is stored on the element and restored on `idle`, so a
button carrying an icon gets its icon back rather than being flattened to text
by the first state change. `aria-live` makes the sequence audible: a screen
reader announces a button's label at the moment of the press and never again.

**Both portals.** Client: the profile form and the address form. Worker: wired
into `run()`, which is the single funnel every lifecycle action passes through
(accept, on my way, arrived), using the same words the app uses so a worker
moving between the phone and the browser does not learn the product twice.

Held by `scripts/check-motion-web.js`, which **reads `src/motion.ts` out of the
app repo and fails if the two scales drift** — that is the failure mode that
matters for a design living in two runtimes.
`scripts/verify-motion-web.js` breaks it eight ways. Two needed the check
tightened before they were caught: `.btn.is-done` matched a rename to
`.btn.is-done-x`, and "does `P.btnState` appear at all" passed a portal with
one of its two wired forms reverted to the old behaviour.

### The shell follows the task, not the depth

Both portals now ask ONE table what to show. `CHROME` in `portal-chrome.js`
holds every screen on both sides, and `P.chrome(portal, view)` is called from
`render()` in `account-page.js` and `worker-dashboard.js` — the only place
either page says anything about the shell.

**Three states, and every screen is one of them:**

| state | what is on screen | what it is for |
| --- | --- | --- |
| `full` | the top bar and the tabs | a PLACE you navigate from |
| `chrome-min` | the tabs, top bar collapsed to its safe-area inset | a root screen a brand and a bell add nothing to |
| `chrome-off` | neither | a TASK you complete and leave |

**THE APP DECIDES WHICH IS WHICH, not this table.** In the mobile app a screen
is either inside `app/(client)/(tabs)/` — a tab destination, which keeps the
bottom bar — or it is pushed over the whole tab navigator, which takes both
bars away. There is no third case and no judgement involved.

That was not always so, and the correction is the point. The rule used to be
"a PLACE you navigate from keeps the bar, a TASK you complete and leave sheds
it", which sounded right and put Browse, a category, search, a professional, a
booking and the wallet history in the `full` column. **The app pushes every one
of them.** So the same person doing the same thing met two different products:
tapping Electrical in the app gave a full screen of services, and tapping it in
the browser left a wordmark, a Book a service button, a bell and five tabs
wrapped around a list they had gone there to read. It was reported from a
phone, with a screenshot, after shipping — a comment arguing for a decision is
very good at hiding one.

`scripts/check-app-parity.js` reads the app's route folders directly and fails
if the table and that structure disagree, so the argument cannot come back. Its
one weak point is named in its header: a handful of screens are called
different things on the two surfaces, and that name map is the only part a
check cannot derive.

This replaced three one-off answers that did not agree with each other:
`body[data-view="ebupay"]` stripping the top bar by stylesheet selector,
`body.bare` stripping everything at EVERY width (so a 1280px desktop lost its
rail for no reason), and `body.chat-open` stripping everything on phones only.
The last of those states the right rule, so it won: **a focused screen sheds
the shell on a phone and keeps the rail on a desktop**, where nothing is
competing for the space and losing the navigation costs more than the focus
gains.

**Two things a screen marked `off` MUST have, and both are invisible when they
are missing:**

- **its own way back.** The top bar was providing it. A screen with no bar and
  no back control is a trap that looks completely normal in a screenshot.
- **its own `env(safe-area-inset-top)` padding.** The top bar was providing
  that too, so a focused header without it puts its back button under the
  camera on an iPhone and nowhere else.

**The bar leaves, it does not blink out.** `chrome-off` slides `.tabs` down by
`transform` and then sets `visibility: hidden` — the transform is the motion,
and the visibility is what takes the controls off it out of the tab order. A
transform alone leaves every control on the bar focusable underneath a
full-screen keypad, which is what the client's `payment-pin` did.

Verify with `node scripts/check-context-chrome.js`, which drives all 26 client
screens and all 11 worker ones and asserts, for each: the state matches the
table, a focused screen carries a back control, nothing it hid is still
reachable by keyboard, the bar has a transition on `transform`, scrolling a
root screen still gets the bar out of the way, coming back from a focused
screen brings it with you, and a desktop keeps its rail.
`node scripts/verify-context-chrome.js` breaks ten things on purpose and
requires the check to see every one.

One of those ten had to be replaced, which is worth recording. It originally
deleted the `tabs-hidden` reset inside `chrome()`, and the check MISSED it —
correctly. **That reset has three siblings**: `autoHideTabs` resets on
hashchange, `measure()` shows the bar inside the top zone, and a reversal of
scroll direction shows it too. Every view change trips at least one, so
removing any single line — or the first two together — leaves the body class
byte-for-byte identical. That was measured both ways rather than argued about.
A property that survives every single-line deletion cannot be verified by
deleting a single line, and a fault nothing can observe says nothing about the
check, so it is gone rather than left sitting as a permanent MISSED. Its slot
now holds a plausible tuning edit — raise the 12px threshold until the bar
never hides at all — which section 3 does catch, and which matters because
"the bar came back" is trivially true of a bar that never moved.

Section 3 was rewritten at the same time. It navigated with `page.goto`, which
reloads the document and throws every body class away, so the stale-class
scenario it existed for could never happen and it passed no matter what was
deleted. It navigates by hash now, the way the portals really do, and it
asserts the bar actually hid before asserting it came back.

**Type weight is a token scale**, deliberately one notch lighter than a typical
bold scale (the same move the app made in `src/theme.ts`): `--fw-display`,
`--fw-heading`, `--fw-label`, `--fw-medium`, `--fw-caps`, `--fw-figure` on
`:root`. At these sizes 700/800 everywhere reads as shouting — when every line
is bold, none of them is. Tune the tokens, not the call sites; a check script
asserts nothing renders heavier than the scale allows.

### Making the portals bigger or smaller — one place

**`:root` in `portal.css` is the dial.** `--fs-display` … `--fs-badge` for type,
`--sp-wrap-*` / `--sp-card` / `--sp-row-*` for the boxes. Change a token, the
whole portal moves. **Never write a `px` font-size at a call site**, and never in
a JS template string — `scripts/check-type-floors.js` fails the build if you do.

**A design layer can also be wrong by matching nothing.** Run
`node scripts/check-dead-css.js`: it walks every selector scoped to
`[data-portal]` across every screen in both portals and reports any that never
matches an element. Two ways that happened here, both invisible in a
screenshot review because what you see is a plausible screen — a rule written
for a class the markup does not have (`.screen-sub`), and a rule narrower than
the markup (`.pill-stage[data-stage]`, where the account's `stagePill()` sets
the colour property but not the attribute, so the whole lifecycle rendered in
one grey). Rules that are legitimately state-dependent — hover, a pseudo-
element, a class set at runtime — go in that script's `EXPECTED_UNMATCHED` with
the reason, so an unexplained miss still stands out.

That rule is not decoration. This used to be 87 literal sizes across 23 magic
numbers, and it got asked to shrink twice: each pass caught some call sites and
missed the rest, so the result was uneven rather than smaller. One inline
`font-size:27px` in `worker-dashboard.js` stayed the largest thing in either
portal through a shrink that moved everything else, because a size in a JS
string is invisible to anything reading the stylesheet.

**Three floors, and the check enforces all three:**

| Floor | Why |
|---|---|
| `--fs-input: 16px` | Anything smaller and **iOS zooms the page** the instant an input takes focus. The layout lurches mid-typing and the user has to pinch back out. Invisible on desktop, infuriating on a phone. |
| `--tap: 40px` | The height of anything you touch — a separate axis from type. Text can shrink; thumbs cannot. Below this, taps start missing, which reads as *broken* rather than *dense*. |
| `--fs-badge: 9.5px` | The floor for a cheap Android LCD in Nigerian daylight, which is the device this actually runs on. |

Run `node scripts/check-type-floors.js` after any size change (needs the stubs
on 4601/4602). It reports the scale as measured, so "is it smaller?" gets an
answer in numbers. `node scripts/measure-type.js` dumps every class with its
rendered size, and `node scripts/shots.js <tag>` takes before/after screenshots.

Because `/worker/dashboard` sits one level deep, **every asset reference in
those files must be root-relative** (`/portal.css`, not `portal.css`) or it
resolves to `/worker/…` and 404s.

**Job lifecycle** (`stage` on `ContactInquiry`):
`requested → assigned → en_route → arrived → in_progress → completed →
awaiting_payment → paid → closed` (plus `cancelled`).

**Built and live:**
- Worker auth (secret Worker Number + bcrypt PIN, set via an emailed one-time link)
- Worker email-verification gate for the app's worker section
- Accept / decline, on-my-way, arrived, arrival-code validation, complete
- Arrival validation: one-time 6-digit code (SMS + email + in-app) with a scannable QR
- Payments via Paystack — always to EBUTECH, never to a worker
- Confidential payout engine (workers see USD only)
- Ratings + smart ranking, fraud flags
- Push notifications (Expo), SMS (Termii), transactional email
- Client accounts identified by **email + password** (or Google — browser-mediated
  so it works in Expo Go; see BACKEND-REQUESTS NEW-10 & NEW-11), with **email
  verification** (code + magic link) gating booking (NEW-12). Phone is a
  per-booking contact detail, not a login. Saved addresses, account deletion.
- Receipts, booking recovery by email
- Legal suite + `/api/legal` + `/api/app-config`
- **Live ETA, phase A** — the worker's position is captured once at "On my way",
  and the client is told *"About 18 min away · set off 09:12"* on the tracker,
  in their account, in the app and in the en-route email. Re-measured by
  `PATCH /api/worker/jobs/:id/position` when the worker foregrounds the job.

  Three rules, in `utils/travelEstimate.js` and `utils/geo.js`:
  **(1)** a straight-line distance is never turned into a time — a minutes
  figure appears only when a routing provider measured real roads;
  **(2)** no coordinate leaves the server, in either direction — the client
  cannot watch the worker, the worker cannot locate the client's home from a
  tracking code; **(3)** a client's coordinate is stored only when they ticked
  *"I'm at this address now"*, because a phone's fix is not the job's address.

  Set **`GOOGLE_MAPS_API_KEY`** on Render to turn *"about 6 km away"* into
  *"~18 min away"*. Without it the feature still ships and just says less.
  Verify the arithmetic with `node scripts/check-eta.js` and the screens with
  `node scripts/check-eta-ui.js`.

#### Getting the routing key

The server calls the **Directions API** with `departure_time=now`, so the ETA
reflects the road at this hour rather than an empty one. Getting the key is six
steps at <https://console.cloud.google.com>:

1. **Pick or create a project** (top bar). One project for EBUTECH is fine —
   the same one holding `GOOGLE_CLIENT_ID` if you already made it.
2. **Enable billing** — Billing → link a billing account (a real card). Google
   Maps Platform refuses to serve without one *even inside the free
   allowance*; an unbilled project answers `OVER_QUERY_LIMIT` and silently
   drops the traffic-aware duration. This is the step people get stuck on.
3. **Enable the API** — APIs & Services → Library → search **Directions API**
   → Enable. (If the console offers you only **Routes API**, see the note
   below — the code needs a small change for that one.)
4. **Create the key** — APIs & Services → Credentials → Create credentials →
   API key. Copy it; it begins `AIza`.
5. **Restrict it, correctly.** This is where a working key gets broken:
   - **Application restrictions: None**, or **IP addresses** if your Render
     plan gives static outbound IPs. Do **not** pick "HTTP referrers" or
     "Android/iOS apps" — those are for keys used from a browser or a phone,
     and this key is used from the server. A referrer-restricted key returns
     `REQUEST_DENIED` from Render, every time.
   - **API restrictions: Restrict key → Directions API** only. A key that can
     call everything is a key worth stealing.
6. **Cap the spend.** Billing → Budgets & alerts → a budget with an email
   alert, and APIs & Services → Directions API → Quotas → a daily cap. Google
   gives a monthly free allowance, and EBUTECH's volume is one call per
   worker-foreground while `en_route` — small. The cap is not for normal use;
   it is so a leaked key cannot run up a bill overnight.

**Test the key before it goes anywhere near Render:**

```bash
GOOGLE_MAPS_API_KEY=AIza... node scripts/check-routing.js
```

It calls the same endpoint `utils/routing.js` calls, with two real Owerri
points, and prints Google's verbatim status plus what to do about it. It never
prints the key. Then, only once it says ALL GOOD: **Render dashboard → the
service → Environment → Add Environment Variable →** `GOOGLE_MAPS_API_KEY` →
Save. Render redeploys, and the next worker who taps "On my way" produces
minutes instead of kilometres.

> **If your console only offers Routes API.** Google has been steering new
> projects from the classic Directions API to `routes.googleapis.com`. If
> Directions API cannot be enabled on your project, the fix is a small one and
> it belongs in `utils/routing.js` — deliberately the only file that knows
> which provider is in use, which is what that note at the top of it is for.
> Nothing else changes: `driveMinutes()` keeps its signature and its contract
> of returning `null` rather than throwing.

**Not built:** live GPS map (phase B — a moving pin needs the worker's explicit
per-job consent, since it is exactly what rule 2 above refuses).

### SEO

Meta and structured data live in **`views/partials/head-nav.ejs`** (shared
`<head>` for every marketing page) and the per-page `title`/`desc` in the
`PAGES` map in `app.js`. `robots.txt` + `sitemap.xml` are generated in `app.js`
from `SEO_PAGES` with the live origin.

- **Titles lead with search intent, not the brand** — "Hire a Verified
  Electrician, Plumber or Technician in Nigeria | EBUTECH", not "EBUTECH | …".
  Google gives ~60 chars; spend them on what people search.
- **Structured data** is one linked `@graph` (Organization + ProfessionalService
  + WebSite + BreadcrumbList) plus a **FAQPage** on the home page. The home FAQ
  is generated from one `_faqs` array rendered as BOTH the visible accordion and
  the JSON-LD, so they can never drift (Google requires the schema to match
  visible content). Questions are phrased as real queries ("where can I hire an
  electrician in Nigeria").
- **Brand disambiguation** (the "EBUTECH vs Edutech" search problem): the
  Organization node carries `alternateName`, `knowsAbout`, a
  `disambiguatingDescription` (states it's a skilled-trades company, not edtech),
  a `makesOffer` service catalogue, and **`sameAs`** — now wired in
  `SOCIAL_PROFILES` (`utils/siteConfig.js`) to the Google Business Profile.
  Add more real, EBUTECH-owned profiles (LinkedIn, Facebook, Instagram) there as
  they go live; a wrong URL hurts, so only add profiles that genuinely exist.
- **Company definition** — the sentence Google's AI quotes for "what is EBUTECH"
  is the about-teaser on `home.ejs` plus the schema `description`. It is now
  "a Nigerian services company where homes and businesses book and hire verified
  workers" — NOT the old "engineering, facility management and verified-workforce
  company" framing. If you change positioning, change it in **both** places (and
  the `disambiguatingDescription`) or Google will quote the stale one. Facility
  management still exists as a real bookable **service** in the catalogue
  (`serviceCatalogueData.js`); that is deliberate and separate from the company
  definition.

### One list, everywhere

Two things an admin edits are read by every other surface, so neither is ever
hardcoded in a client:

| Edited in admin | Read by |
|---|---|
| **Service catalogue** (`ServiceCategory` → `Service`) | the booking form on the site, inside the account, and in the app — filtered by `segments` so a new category appears on residential/commercial/institutions without a release |
| **Professions** (`Profession`) | the worker application form, the admin assign picker, and the label a client is shown for the worker on their job |

A profession carries the **categories it covers**, and that is what makes the
client-facing label follow the job: a worker who holds Electrician and Solar
Engineer is shown as a Solar Engineer on a solar job.
`utils/professionForJob.js` resolves it once at assignment and stamps
`assignedWorker.profession`, so everything downstream — app, tracker, emails,
portal, admin — reads one field.

**The limit is load-bearing and must not be "improved".** The label is only ever
drawn from what the worker actually holds. An electrician sent to a solar job is
shown as an electrician. Deriving it from the category would read better and
would present anyone as qualified in whatever was booked. The upgrade path is in
the data: give them the profession when they earn it.

### Responsive

`scripts/check-responsive.js` measures every surface at 360 / 390 / 768 / 1024 /
1280 / 1600. The admin panel's drawer breakpoint is **1024, not 768** — between
those two the sidebar used to stay a permanent 240px and the tables ran off the
right edge, which is a tablet in landscape. Tables scroll inside their own box
(`.table-scroll`, applied by `wrapTables()`), never by pushing the page.

### The worker application (`/apply`)

Seven steps, up to thirteen documents, and the single most important form on
the site — it is where the workforce comes from. Five things about it are
deliberate and easy to break by accident:

**The form takes the shape of the PROFESSION, and the server enforces the same
shape.** It used to ask every applicant the same sixty questions, and walking it
as six real people showed what that cost. A CV was required of everybody — a
cleaner, gardener, security guard or driver with twenty years of work very often
has no CV, no computer and no way to make one, so that was a hard wall at step
four in exactly the professions EBUTECH needs volume in. A remote developer was
asked which towns they could reach and how they travelled there, both required
and neither answerable. COREN, which regulates ENGINEERS, was in front of
cleaners and web developers, where it reads as a bar they do not clear. Nobody
was ever asked for a driving licence, including the Drivers. And a software
applicant had nowhere to put a link to their work, which is the most useful
thing about them.

`Profession.requirements` is where a role says what it needs (`workMode`, `cv`,
`certificate`, `licence`, `driversLicence`, `portfolio`) — on the admin-managed
collection, not in code, for the same reason the profession LIST is not in code:
hardcoding meant a deploy to hire for something new. The defaults are the
permissive ones, so a role an admin adds tomorrow is a form somebody can finish.

`professionalApplicationController` re-reads the same document and refuses a
submission that is genuinely short — which it did not do at all before: the
endpoint checked NO documents, and `/api/careers/apply` takes a plain multipart
POST from anywhere, so an application with no identity in it could be filed as
pending like any other. Three are required of everyone whatever they do (a
government ID, a proof of address, a photograph); the rest is the profession's
own shape, so the two halves cannot drift. `check-apply-shape.js` holds them
against each other across all 40 seeded professions, and `verify-apply-shape.js`
breaks ten things on purpose and requires the check to see each one.

**Answers are saved to the applicant's device as they type.** Seven steps is
fifteen minutes; a phone ringing, a tab reclaimed by Android or a flaky
reload used to wipe every answer, and nobody retypes fifteen minutes of forms
— they just stop applying, silently. Files are not saved (they cannot be
serialised) and **neither is the identity number** — a NIN in `localStorage`
on a shared or borrowed phone is a real exposure for very little convenience.
The draft clears on submit. Every storage call is wrapped: it throws outright
in Safari private mode, and a form that dies because it could not save a
draft is worse than one that never saved.

**It runs in focus mode.** The route passes `bodyClass: 'focus-mode'`, and
`body.focus-mode` in `style.css` hides the nav, the hero and the footer. The
`.apply-bar` at the top — logo, step count, progress, and a way out — is the
whole interface around the form. Marketing chrome around an eleven-step form
competes for attention and pushes the first field below the fold on a phone.

**The photo step must never be camera-only.** It was, once, and the form was
uncompletable for anyone in an in-app browser (WhatsApp, Facebook, Instagram —
most of this form's traffic), on a desktop without a webcam, or who had ever
tapped Deny. There is an upload fallback and an up-front message; `#jwSelfieFile`
and `acceptSelfie()` are load-bearing.

**Images are reduced twice — and PDFs never are.** The browser re-encodes each
image before upload (`shrinkFileInput`), and Cloudinary applies an *incoming*
transformation on top (`utils/cloudinary.js`), so what is stored is the reduced
file. That gate is an explicit raster allow-list, not `mimetype.startsWith('image/')`:
Cloudinary files PDFs under `resource_type: image`, so a width transformation
applied to a CV **rasterises it** — three pages become one JPEG and the original
is gone.

    node scripts/check-apply.js        # properties of the files
    node scripts/check-apply-draft.js  # a real browser: 7 steps, reload, typo guard

assert all of that, plus that no submit path can leave the button spinning,
and that the identity number never reaches `localStorage`.

**It was eleven steps.** Length is the biggest cause of abandonment on a form
like this, and several steps held three fields on one topic. Grouped now the
way an applicant thinks about themselves: about you · your work · your
experience · your documents · identity · people who vouch for you ·
declarations. Four 2,000-character essays became two — "describe a difficult
project" and "what makes you different" are interview questions, worth asking
a person out loud once they are worth an interview. Both fields stay on the
model so older applications still render in full.

**Guarantor and emergency contact are required**, and were entirely optional
before — on a form for people sent into strangers' homes. Three questions were
added that used to be discovered in an interview or after hiring: which areas
they can work in (EBUTECH dispatches by location and only knew where they
*lived*), how they travel, and whether they have a smartphone — the whole job
lifecycle runs in the app, so "no" ends it, and it should end it on step 2
rather than three weeks in.

**Every application has a reference** — `EBA-XXXXXXX`, generated at submit
(`utils/applicationRef.js`), shown on the success screen, sent in the
applicant's email, printed on the record, and searchable in the admin panel.
It is deliberately **not** the worker number: `Worker.workerNumber` (`EBW-…`)
is half of the worker's portal login, paired with a PIN, so it must never be
printed, emailed, or read aloud. The application reference is safe to say out
loud, which is the whole point of it.

### The application record (admin)

`GET /api/admin/applications/:id/record` renders a filed personnel document —
letterhead, the applicant's photograph, reference, every section, and a
confidentiality footer. `?download=1` saves it. It exists because the admin
modal could do neither job: `window.print()` there printed the sidebar, the
nav and every other tab, and there was no way to take a copy of an application
away from the panel at all.

**The identity number is masked on it by default, for everyone** — a printed
sheet gets left on desks and photographed. A **main** admin can pass
`?reveal=1`; a sub-admin cannot, however they craft the URL, and every reveal
is written to the same `accessLog` that records opening a document. The admin
panel's own detail view masks it too — seeing a NIN should be an act with a
name against it, not a side effect of browsing.

    node scripts/check-application-record.js

drives the real route and fails if any of that stops being true.

### Worker payout accounts

Where an approved worker's money lands. **Never collected on the application
form** — only from a worker who has been approved, has a worker number and can
sign in. Most applicants are not hired; holding their bank details would be a
liability bought for nothing.

Three things make it safe, and none are decoration:

1. **The bank confirms the name, not the worker.** A ten-digit NUBAN with one
   transposed digit is a valid account belonging to a stranger, and the money
   is gone. The account is resolved with Paystack, the worker sees the real
   account holder's name, and only then is anything saved. What is stored as
   `accountName` is the bank's answer — the server re-resolves and ignores any
   name in the request body.
2. **A change costs the PIN**, so a stolen session alone cannot redirect pay.
3. **A change starts a 48-hour hold**, and `runPayouts` honours it — checked
   *before* jobs are claimed, so a held worker's jobs stay unsettled for the
   next run rather than being marked paid against a payout that never moves.
   The worker is told by email **and** SMS, on channels an attacker holding a
   session does not control. That window is the difference between catching it
   and losing the money.

The account number is AES-256-GCM encrypted and `select: false`; Paystack
holds the real details behind `recipientCode`, so a transfer never needs the
plaintext. **No BVN** — Paystack does not need one to pay a NUBAN account, so
collecting it would be a standing liability for no gain. `country` and
`method` exist so a second rail is another method, not a migration.

A name that does not match goes to `pending_review`, not straight through:
paying into a spouse's or parent's account is common and legitimate, and it is
also exactly what a diverted payout looks like. `PATCH
/api/admin/workers/:id/payout` is how a human resolves it.

**If "Check this account" always fails, the account number is the last thing
to suspect.** `GET /bank` (the dropdown) works on any valid Paystack key,
including a test key and an unactivated business. `GET /bank/resolve` needs a
**live key on an ACTIVATED business**. So "the bank list fills in and every
account check fails" is the signature of a test key or unfinished Paystack
compliance — and it must never be reported to the worker as their mistake,
because they will retype a correct number until they give up on being paid.
Failures are classified for exactly that reason: ours answers 503 and logs
loudly, theirs answers 422.

    node scripts/check-payout-account.js       # the security properties
    node scripts/check-payout-paystack.js      # is the integration alive?
    node scripts/check-payout-paystack.js 9119182515 999992   # end to end

### The worker record (admin)

`GET /api/admin/workers/:id/record` — everything EBUTECH holds about one
worker on one printable page, for the day somebody has to answer "tell me
everything about this person". Conduct flags lead it; then identity, standing,
the payout account, **every change ever made to that account with timestamps
and IPs**, payouts (USD only), every job with the client's own words, and the
application they came in on. `?download=1` saves it.

The bank account is masked by default for everyone, main admin included;
`?reveal=1` is main-admin only and is written to the worker's own payout
history, so one table answers both "who changed this" and "who has looked at
it". The PIN hash, the provider token and the confidential NGN payout
internals never appear.

    node scripts/check-worker-record.js

---

## Prices, and money asked for mid-job

Three things landed together, and they depend on each other.

**Price bands.** `models/ServicePrice.js` is a grid of **service × property
type**. "Full building wiring" in a two-bedroom flat is an afternoon; in a
secondary school it is a fortnight — so a price against the service alone is
wrong for nearly everybody who reads it. Managed in the admin panel's **Prices**
tab, which is built around filling a few hundred cells: one band across every
building in a single action, a spreadsheet paste, and a coverage worklist.

**It starts empty, deliberately.** A made-up band quotes a client a number
EBUTECH never agreed to. An unpriced cell never borrows one — the client reads
"we will confirm on site", which is what they were told before any of this
existed. Remote work (web development) prices against `propertyType: null` and
is never asked which building it is in.

**Payment requests.** A worker on site can ask the client for money —
materials (itemised, required), workmanship, extra work, or a balance they did
not collect. **The client pays EBUTECH and nothing is ever taken
automatically.** There is no admin on every request, because the figure was
agreed in person on arrival; an admin stands in the middle only when the amount
is far outside EBUTECH's own band for the job, or the job is already paid and
closed. See the header of `controllers/paymentRequestController.js` for the
full reasoning — it is the load-bearing decision in this part of the product.

**Refunds are manual and will stay manual.** There is no refund API call
anywhere in this codebase. Deciding a refund and sending one are two separate
acts; see `controllers/clientReportController.js`.

Verified by `scripts/check-price-bands.js`, `scripts/check-work-payments.js` and
`scripts/check-pay-flow.js` (a real browser at 360px, driving the worker's
stepped flow end to end). Each was mutation-tested — break one rule, and the
check has to catch it.

### One booking form, and it takes more than one service

`public/basket.js` owns how many services a booking may carry and the rule
that they come from one category. It is a plain `<script>` that hangs one
frozen `window.EBUBasket` off the page, and it is the web's copy of the app's
`src/basket.ts` — same function names, same refusal sentences.

**It exists because the account's booking form was a `<select>`.** A booking
carries up to five pieces of work for one professional and has done since the
server started keeping them, so a client who booked switches, sockets and a
rewire as one job on their phone could book exactly one of them on a laptop.
A `<select>` is right for one choice out of forty — a state, a property type —
and wrong for a handful you are choosing between, and it cannot express more
than one at all.

- The cap comes down on the catalogue as `maxServicesPerBooking` and
  `EBUBasket.cap()` is the only place a fallback (5) is written.
- Everything on a booking comes from ONE category, because the booking is
  assigned to one verified professional and a professional is verified for a
  trade. The electrician who can rewire a flat cannot service the AC on the way
  out.
- A cap of **one** gets its own sentence. "1 service is the most this booking
  can carry" reads as a limit to work around; under Web Development it really
  is two pieces of work for two people.
- Every refusal carries a fix. A row that goes quiet is a row somebody taps
  three times and then decides the site is broken.

The form, a category screen and search all read it, and all three send
`specificServiceIds` plus the first id in `specificServiceId`.
`public/script.js` (the public request form) is a fourth reader that still has
its own `categoryCap()`; the check below holds its default equal to this one's.

Verified three ways, because each catches what the others cannot:
`check-basket-rule.js` **executes** basket.js against a bare `window` and does
the arithmetic (a regex can confirm `cap()` mentions the field; it cannot
confirm Web Development comes back 1); `check-account-booking.js` drives the
real page in Chromium at 390px, ticks two services, is refused a second trade,
and asserts the POST body; `check-client-parity.js` holds the source to the
rule and `verify-client-parity.js` breaks it 17 ways.

### The client's booking is the same booking in both places

Four of those blocks existed only in the app for a while, and
`ebutechglobal.com/account` showed none of them even though the tracker payload
had carried all four the whole time:

| block | reads | where |
|---|---|---|
| the capped price change, which **blocks the job** | `priceAdjustment` | above the job card |
| what EBUTECH expected it to cost | `estimate.sentence` | before the bill, hidden once one exists |
| what the professional asked for mid-job, **itemised** | `paymentRequests[]` | before the payment block |
| something went wrong with this job | `reports[]` + `/report-kinds` | last, collapsed |

One product, two clients: somebody books on a phone and checks on a laptop, and
for a while those were different bookings. `scripts/check-client-parity.js`
holds the website against the app — the four blocks, the fields they read, the
email-not-phone rule on both client decisions, the agreed-before-sent refund
wording, and two failures that are invisible rather than loud: an `icon('i-x')`
with no `i-x` in the sprite draws **nothing at all**, and a class with no rule
draws unstyled.

## The EBUTECH shop

EBUTECH makes products now as well as sending people to fix things. The first
is the **solar tank**, a portable 5-in-1 solar generator. The shop sells them
from the app and from the web account (`/account#/shop`), screen for screen the
same, and is paid to EBUTECH like everything else. The contract is
`docs/BACKEND-REQUESTS.md` NEW-37; the blueprint is `docs/PRODUCT-SPEC.md` §9b.

**The shop is open to guests at `/shop`** (`LINKS.shop`, NEW-43): the same page
in guest mode (shop, product, basket; no tabs, no bell), signing in only to
check out. `/account` stays gated; a guest who opens `/account#/shop` is
forwarded to `/shop` by the sign-in page. The main site carries Shop on its bar
and a **shop card** (`public/shop-popup.js`) that shows the products one after
another, once per visit. `scripts/check-shop-public.js` proves the guest flow.

| piece | file |
|---|---|
| the one place a basket becomes a price (pure) | `utils/shopPricing.js` |
| products, orders, stock holds, settling, admin | `controllers/shopController.js` |
| `/api/shop` (public catalogue + quote, client orders) | `routes/shopRoutes.js` |
| `/api/admin/shop` (products: main admin; orders: staff) | `routes/adminRoutes.js` |
| the EBUS- branch, checked before wallets and jobs | `controllers/paymentController.js` |
| the switched-off, unpriced first draft | `utils/ensureShopSeed.js` |

- **Prices live on the Product row, in whole naira.** A basket is ids and
  quantities; the server prices it, with one delivery per order at the highest
  fee among its products. Nothing a client sends can change what is charged.
- **Stock cannot oversell**: a conditional decrement per line, all or nothing,
  and an unpaid order gives its units back after `SHOP_HOLD_MIN` minutes
  (default 120; a timer in `server.js` and the busy read paths sweep).
- **Two rails, one settlement**: Paystack's hosted checkout (`EBUS-…`) or
  EBUPAY with the PIN (`SHOP:<number>`). A wrong amount is refused and flagged;
  a late payment is honoured; opening an unpaid order asks Paystack directly.
- **To put the solar tank on sale**: admin dashboard → Shop → Edit the draft,
  set the price, add photographs (each opens in a **cropper** first, as on X:
  drag, pinch or scroll to zoom, Square / Wide / Original; what uploads is the
  framed part at up to 1600px, `cropPhoto` in `public/admin-dashboard.js`), fill
  in the description, highlights and specifications, set stock (blank = made
  to order), tick On sale.
- **To start taking orders**: set `PAYSTACK_SECRET_KEY` on Render, register
  `https://www.ebutechglobal.com/api/payments/webhook` in the Paystack
  dashboard, make one real test-mode payment end to end (one paid order, the
  receipt and the office email arrive), then press **Start taking orders**.
  Until then the shop shows "Ordering opens soon" and takes no orders
  (`models/ShopSettings`, off by default).
- Every order move is recorded with who made it; a paid order also emails
  `ADMIN_EMAIL`.

**The bottom bar** on a phone is a floating frosted capsule with a gold lens
that slides to the chosen tab, in both portals (`tabLens` in
`public/portal-chrome.js`), as the app's bar. No line over the chosen tab.

**My orders** (`viewOrders`) is an order history like the app's: newest
first by month, two-line rows with a status word (Payment due, Paid,
Processing, Shipped, Completed, Cancelled).

**An order's page** (`viewOrder` in `public/account-page.js`) opens with the
products, each a link to the product, then **Progress**: the step the order is
at as a card, every step behind it newest first with a check, a tap for its
words. `orderJourney` builds it from the order as the API already returns it
(no API change), word for word the app's `src/orderJourney.ts`; the app repo's
`scripts/check-order-journey.js` executes both and requires them equal. The
account stub's `/__shop/delivered` moves the sample order to delivered.

**Photos are framed on the product.** The store shows each photo cut to its
box around its main subject (Cloudinary `c_fill,g_auto`, so a tank on a
workbench arrives as the tank): a two-column grid of square tiles, and a
7:6 gallery on a product. `shopImg(url, cls, { ratio })` in
`public/account-page.js` builds those URLs; the app's `sizedPhoto` asks for
the same ones. If a framed photo fails, the original is shown whole
(`spImgFail`). Names are set in **Manrope** SemiBold and prices in Manrope
Bold (`public/fonts/manrope-*.woff2`, OFL), the app's store face too; it
replaced Fraunces at the owner's request. Manrope has no ₦, so the sign is
drawn by the page font.
The account stub's `/__shop/many` adds a delivered and a cancelled order,
and `/__catalog/full` gives Electrical eight services (enough for the app's
picker to reach its cap of five); both are off until asked.

`node scripts/check-shop.js` runs the pricing, the lifecycle, the settlement
and the rules with no database. The account stub serves the shop with two
development sample products (placeholders, not real figures).

## EBUTECH Support

One support system for clients and workers, on the app, the web account and
the main site: a searchable Help Center, EBUTECH Assistant answering first,
and a chat with the team behind it. Design: `docs/SUPPORT-PLAN.md`; API:
`docs/BACKEND-REQUESTS.md` NEW-44.

| What | Where |
|---|---|
| models | `SupportConversation`, `SupportMessage`, `SupportNote` (team only, own collection), `SupportAudit` (append-only), `SupportArticle` |
| customer routes | `controllers/supportController.js` (`/api/client/support`, `/api/worker/me/support`, public `/api/support`) |
| the inbox | `controllers/adminSupportController.js`, the admin dashboard's Support tab |
| the assistant | `utils/supportAssistant.js` (FAQ built in; Groq or Claude when a key is set) |
| the rules | `utils/supportKnowledge.js` (search, what must go to a person, hours), `utils/supportRedact.js` (card numbers, PINs) |
| starter answers | `utils/supportArticlesSeed.js`, inserted once by `utils/ensureSupport.js` |
| web account | `#/support` (home: search, "Get help with" your latest order or booking, Chat with EBUTECH, topic tiles), `#/support-topic/<c>`, `#/support-chat/<id>` in `public/account-page.js`; `#/care` redirects |
| worker portal | the same three screens in `public/worker-dashboard.js`, reached from Settings |
| Help Center | `GET /support` (`views/pages/support.ejs`, `siteConfig.LINKS.support`): public, searchable, no sign-in; chat sends you to sign in, guests get WhatsApp |

Money is never touched: support reads bookings, orders and payments to
answer, and writes nothing to them. The `support` admin role reaches the
Support inbox and nothing else. Conversations are kept 24 months.
`node scripts/check-support.js` (with `MONGO_TEST_URI`) proves it.
`scripts/support-stub.js` serves the same API in memory to the account,
worker and admin stubs, so every support screen renders without a database;
`check-dead-css.js` drives the chat (a held send, the typing dots, a card
number removed) so its rules are proven live.

## Link previews

Every page somebody can share shows the same card in WhatsApp, X, Slack and
the rest: the EBUTECH emblem and wordmark, `public/images/og-cover.jpg`
(1200x630). `siteConfig.SHARE_IMAGE` names the picture and
`siteConfig.shareTags()` prints the Open Graph and Twitter tags; the marketing
head, the sign-in and account shells, and the admin and worker portals (the
tags are added as the HTML is served) all use it. To change the picture,
replace the file or change that one path. `node scripts/check-link-preview.js`
starts the real app and fails on any page without exactly one card.
EBUTECH STORE (`/store`) has its own card, `images/og-store.jpg`
(`siteConfig.SHARE_IMAGE_STORE`).

## Keeping the docs true

These three files ARE the memory of this project — sessions start cold and read
them instead of remembering. **Update them in the same commit as the change:**

| File | What belongs in it |
|---|---|
| `README.md` | Current state, the URL rule, setup, API overview |
| `docs/PRODUCT-SPEC.md` | How the system works end to end — the blueprint |
| `docs/BACKEND-REQUESTS.md` | Live API contracts + the app ↔ backend handoff |

A change that isn't written down here didn't happen, as far as the next session
is concerned.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime | Node.js ≥ 18 |
| Framework | Express.js 4 |
| Database | MongoDB + Mongoose |
| Auth | JWT (HTTP-only cookie + Bearer) |
| Email | Nodemailer (SMTP) |
| Validation | express-validator |
| Security | Helmet, CORS, Rate Limiting, HPP, Mongo Sanitize |
| Logging | Winston + Morgan |
| Password hashing | bcryptjs (12 rounds) |

---

## Folder Structure

```
ebutech-backend/
├── config/
│   └── database.js          # MongoDB connection
├── controllers/
│   ├── authController.js    # Admin login / logout / me
│   ├── contactController.js # Service Request Form & inquiry management
│   ├── testimonialController.js
│   └── serviceCatalogController.js  # Service Category/Group/Service CRUD + public tree
├── middleware/
│   ├── auth.js              # JWT protect + role guard
│   ├── errorHandler.js      # Global error handler
│   ├── upload.js            # Multer config for Service Request Form attachments
│   └── validators.js        # Input validation rules
├── models/
│   ├── Admin.js              # Admin user with bcrypt password
│   ├── ContactInquiry.js     # Service Request Form submissions
│   ├── Testimonial.js        # Website testimonials
│   ├── ServiceCategory.js    # Level 1 of the Service Catalogue
│   └── Service.js            # Level 2 (leaf) — belongs to a ServiceCategory
├── routes/
│   ├── adminRoutes.js       # /api/admin/* (incl. service catalogue CRUD)
│   ├── contactRoutes.js     # /api/contact
│   ├── testimonialRoutes.js # /api/testimonials
│   └── serviceRoutes.js     # /api/services/tree (public catalogue)
├── utils/
│   ├── AppError.js          # Custom error class
│   ├── email.js             # Nodemailer email helpers
│   ├── logger.js            # Winston logger
│   ├── seed.js               # Database seed script (admin, testimonials, catalogue)
│   └── serviceCatalogueData.js  # Master Service Catalogue seed data
├── views/                   # Server-rendered EJS pages (the marketing site)
│   ├── partials/
│   │   ├── head-nav.ejs      # Shared <head> + navbar (edit once, applies everywhere)
│   │   └── footer.ejs        # Shared footer + scroll banner
│   └── pages/
│       ├── home.ejs
│       ├── about.ejs
│       ├── workforce.ejs
│       ├── services.ejs
│       ├── industries.ejs
│       ├── why-us.ejs
│       ├── contact.ejs       # Includes the dynamic Service Request Form
│       └── 404.ejs
├── public/                  # Static assets only
│   ├── style.css
│   ├── script.js             # Loads catalogue & submits multipart requests
│   ├── images/
│   ├── admin-dashboard.html  # Services tab: catalogue + professions
│   ├── admin-dashboard.js
│   ├── admin-dashboard.css
│   ├── admin-login.html
│   └── admin-reset-password.html
├── uploads/                 # Service Request Form photo/document attachments (created automatically)
├── logs/                    # Created automatically in production
├── app.js                   # Express app setup
├── server.js                # Entry point
├── .env.example             # Environment variable template
├── .gitignore
└── package.json
```

---

## Quick Start

### 1. Install Node.js and MongoDB

- Node.js ≥ 18: https://nodejs.org
- MongoDB Community: https://www.mongodb.com/try/download/community
  - OR use MongoDB Atlas (free cloud tier): https://www.mongodb.com/atlas

### 2. Clone / place the project

```bash
# If you received this as a zip, extract it, then:
cd ebutech-backend
```

### 3. Install dependencies

```bash
npm install
```

### 4. Configure environment variables

```bash
cp .env.example .env
```

Open `.env` and fill in:

```env
NODE_ENV=development
PORT=5000
MONGO_URI=mongodb://localhost:27017/ebutech

JWT_SECRET=your_super_secret_key_minimum_64_characters_long_change_this
JWT_EXPIRES_IN=7d
JWT_COOKIE_EXPIRES_IN=7

EMAIL_HOST=smtp.gmail.com
EMAIL_PORT=587
EMAIL_USER=your-gmail@gmail.com
EMAIL_PASS=your-16-char-app-password
EMAIL_FROM=EBUTECH Global Hub <no-reply@ebutechhub.com>
ADMIN_EMAIL=ebutechglobalhubinnovation@gmail.com

ALLOWED_ORIGINS=http://localhost:5000,https://www.ebutechhub.com

# Payments (docs/PAYMENTS-RUNBOOK.md). Test keys only, locally.
PAYSTACK_SECRET_KEY=sk_test_...
EBUPAY_ALLOWED_EMAILS=you@example.com   # unset = nobody, * = everyone
PAYSTACK_TRANSFER_ENABLED=false         # true only after Paystack activates Pay with Transfer
PAYMENT_SURPLUS_POLICY=review           # review (default) or wallet
```

> **Gmail App Password**: Go to Google Account → Security → 2-Step Verification → App Passwords. Generate one for "Mail".

### 5. Frontend files are already in place

`style.css`, `script.js`, and `images/` live in `public/`. The pages themselves are the EJS views in `views/pages/` (see [Multi-Page Site (EJS)](#multi-page-site-ejs) below) — nothing to copy in manually.

### 6. Seed the database

```bash
npm run seed
```

This creates:
- **Superadmin**: `admin@ebutechhub.com` / `Ebutech@2024!`
- 3 default testimonials
- The full **Service Catalogue** (22 categories, 35 groups, 217 specific services) from `utils/serviceCatalogueData.js`, so the Service Request Form and Admin Dashboard have real data immediately

Re-running `npm run seed` is always safe — it only inserts items that don't already exist (matched by name), so you can add new entries to `serviceCatalogueData.js` and re-seed without creating duplicates.

> ⚠️ **Change the admin password immediately** after first login!

### 7. Start the server

```bash
# Development (auto-reload)
npm run dev

# Production
npm start
```

Visit: http://localhost:5000

---

## API Reference

### Public Endpoints

| Method | URL | Description |
|---|---|---|
| GET | `/api/health` | Server health check |
| POST | `/api/contact` | Submit the Service Request Form (multipart/form-data) |
| GET | `/api/contact/track/:code` | Booking status. Carries `searching` + up to two `candidates` while unassigned |
| POST | `/api/contact/track/:code/choose` | `{ workerId, email }` — the client picks one of them. **Email required, phone not accepted** |
| GET | `/api/testimonials` | Get published testimonials |
| GET | `/api/services/tree` | Active Service Catalogue tree (Category → Service) |

#### POST `/api/contact`
Sent as `multipart/form-data` (so optional photo/document attachments can ride along). Fields:

```
name, email, phone
serviceCategoryId, serviceGroupId, specificServiceId   ← chosen from GET /api/services/tree
state, address, propertyType (optional), preferredDate (optional)
message
consent                                                 ← must be "true"
attachments[]                                           ← up to 5 files, 8MB each (images/PDF)
```

The category/group/service IDs are re-validated against the live, active catalogue on the
server before the request is saved — disabled or deleted items can never be submitted. The
chosen names are snapshotted onto the saved request so historical job records stay accurate
even if the catalogue later changes.

**Response 201:**
```json
{
  "status": "success",
  "message": "Thank you! We'll be in touch shortly.",
  "data": {
    "id": "...",
    "name": "Chidi Okafor",
    "serviceCategory": { "id": "...", "name": "Electrical Services" },
    "serviceGroup": { "id": "...", "name": "Standard Electrical Works" },
    "specificService": { "id": "...", "name": "House wiring" },
    "status": "pending"
  }
}
```

#### GET `/api/services/tree`
Returns only active categories/groups/services, nested, for populating the Service Request
Form's cascading dropdowns:
```json
{
  "status": "success",
  "data": [
    {
      "_id": "...", "name": "Electrical Services", "icon": "⚡",
      "groups": [
        { "_id": "...", "name": "Minor Electrical Repairs",
          "services": [{ "_id": "...", "name": "Changing switches" }, ...] }
      ]
    }
  ]
}
```

---

### Client Endpoints (`/api/client`)

The signed-in customer's whole surface — the website account at `/account` and
the mobile app both live on it. **This section was missing entirely**, which
made the API Reference read as complete while omitting about thirty routes, the
money among them.

`protectClient` means the `client_jwt` HttpOnly cookie or an
`Authorization: Bearer` token. Rule 7 applies to every route marked ⚖︎: the
answer is identical whether or not the account exists, so none of them can be
used to find out who has one.

#### Getting in

| Method | URL | Description |
|---|---|---|
| POST | `/auth/register` | Create an account |
| POST | `/auth/login` | Email + password |
| POST | `/auth/forgot-password` ⚖︎ | Emails a reset link |
| POST | `/auth/reset-password` | Consume that link |
| POST | `/auth/request-otp` ⚖︎ | Phone OTP |
| POST | `/auth/verify-otp` | Consume the OTP |
| POST | `/auth/google`, `/auth/google/exchange` | Google sign-in |
| GET | `/auth/google/start`, `/auth/google/callback` | The redirect pair, for the website |
| GET | `/auth/me` | The signed-in client |
| POST | `/auth/logout` | Clears the cookie |

#### Who they are

| Method | URL | Description |
|---|---|---|
| PATCH | `/me` | Name, phone, email. A new email clears the verified mark and mails a code to it (NEW-49) |
| POST | `/me/photo` | Avatar (multipart, kept at 640px). The views carry `avatarThumbUrl` / `avatarFullUrl` |
| GET | `/me/summary` | `{ bookings, orders }` as counts, for the profile header |
| PATCH | `/me/notifications` | What they want to be told about |
| DELETE | `/me` | Delete the account — **this path is fixed**, Apple requires it |
| POST | `/auth/verify-email/request` ⚖︎ · `/confirm` · GET `/link` | Email verification. The link is bound to the address it was mailed to |
| POST | `/addresses` · DELETE `/addresses/:id` · PATCH `/addresses/:id/default` | Saved addresses |
| POST | `/devices` · DELETE `/devices` (or `/devices/:token`) | Push tokens. The token goes in the BODY — URLs end up in access logs |

#### Their work

| Method | URL | Description |
|---|---|---|
| GET | `/bookings` ⚖︎ | Every booking on this account |
| GET | `/conversations` | The EBUCHAT inbox, one call |
| GET · POST | `/bookings/:code/messages` | One job's thread |
| GET | `/notifications` · `/notifications/unread` · DELETE `/notifications/:id` | The in-app feed. Listing it marks it read |
| POST | `/notifications/read` | Mark SOME read: `{ ids?, code?, types? }` → `{ unread }`. Tapping a push is reading it, and that never opens the feed |

`/api/worker/notifications*` is the same four routes with `{ ids?, jobId?, types? }`
on the POST, because a worker addresses a booking by job id and a client by
tracking code. Full contract in `docs/BACKEND-REQUESTS.md` NEW-33, including why
an empty body is a 400 rather than "mark everything".

**A worker changes their own PIN in the panel** (`/api/worker/me/pin*`, all
behind the session): `GET /me/pin` says how they can prove it is them
(`{ email: masked, canUseEmail }`); `POST /me/pin/code` emails a 6-digit code
(10 minutes, 5 tries, a minute between codes, 5 an hour); `POST /me/pin` with
`{ method: 'pin'|'email', currentPin | code, newPin, confirmPin }` changes it
(the current PIN shares the sign-in lockout; every other device is signed out
and the answer carries the new session); `POST /me/pin/forgot` opens a Support
conversation already handed to a person (reason `pin_reset`), who checks it is
them and uses **Send login** in the admin. Contract in `docs/BACKEND-REQUESTS.md`.


#### EBUPAY

Full contract, failsafes and error codes: `docs/BACKEND-REQUESTS.md` NEW-30.
Every route below is behind `protectClient`, and the limiters key on the
**account** rather than the address — see the note earlier in this file.

| Method | URL | Description |
|---|---|---|
| GET | `/wallet` | Balance, PIN state, funding account |
| GET | `/wallet/entries?limit=50` | The ledger, signed |
| POST | `/wallet/funding-account` | The dedicated account, if Paystack has issued one. Idempotent, 200 either way |
| POST | `/wallet/topup { amount }` | A checkout. Credits nothing — the webhook does |
| POST | `/wallet/pin { pin, currentPin? }` | 403 on a wrong PIN, never 401 |
| POST | `/wallet/pin/forgot` | Emails a one-time link. Same answer with a PIN and without |
| POST | `/wallet/pin/reset { token, pin }` | Spends the link. 400 `RESET_LINK_DEAD` if it is stale or spent |
| POST | `/wallet/pay { code, pin }` | **No amount** — the server reads it off the job |

**The PIN reset link.** `POST /wallet/pin/forgot` mints a 32-byte token, stores
only its SHA-256, and emails
`<baseUrl>/account#/payment-pin/<token>` — the token is in the **fragment** on
purpose, because browsers never send a fragment to a server, so the one string
that opens a wallet stays out of access logs, proxy logs and `Referer` headers.
It lives 30 minutes, works once, opens only the wallet it was minted for, and
dies the moment the PIN is set by any route. The response is identical whether
or not a PIN exists (rule 7), and the send is **not awaited** (rule 6) so a slow
mail hop cannot make the route look broken. Proven by
`scripts/check-wallet.js` §10, `scripts/check-wallet-pin-reset.js` and
`scripts/check-wallet-limits.js`; `scripts/verify-wallet-pin-reset.js` injects
18 faults and each one turns those red.

### Shop Endpoints (`/api/shop`)

| Method | Route | Who | What |
|---|---|---|---|
| GET | `/api/shop/products` | public | switched-on products |
| GET | `/api/shop/products/:slug` | public | one product |
| GET | `/api/shop/promo` | public | up to three products on offer for Home's card; empty while ordering is off |
| POST | `/api/shop/quote` | public | price a basket `{ items: [{ productId, qty }] }` |
| GET / PUT | `/api/shop/cart` | client | the basket, kept for the account so it follows them between app and website |
| POST | `/api/shop/orders` | client | place an order (holds stock) |
| GET | `/api/shop/orders` | client | my orders |
| GET | `/api/shop/orders/:number` | client | one order, scoped to the account |
| POST | `/api/shop/orders/:number/checkout` | client | a fresh Paystack checkout |
| POST | `/api/shop/orders/:number/cancel` | client | cancel while unpaid |
| POST | `/api/shop/orders/:number/pay-wallet` | client | pay from EBUPAY with the PIN |
| GET/POST | `/api/admin/shop/products` | admin | list / create |
| PATCH | `/api/admin/shop/products/:id` | admin | edit, reorder or remove photos, switch on |
| POST | `/api/admin/shop/products/:id/photos` | admin | upload a photograph (`photo`) |
| GET / PATCH | `/api/admin/shop/settings` | admin (read: sub-admin too) | the ordering switch `{ checkoutOpen }` |
| GET | `/api/admin/shop/orders` | admin, sub-admin | orders, `?status=` |
| PATCH | `/api/admin/shop/orders/:number` | admin, sub-admin | move it on; cancel is admin only |

### In-app transfer (`/api/client/transfers`) and the payments core

| Method | Route | Who | What |
|---|---|---|---|
| POST | `/api/client/transfers` | client on the pilot | a one-off Paystack account for `{ purpose: 'wallet', amount }`, `{ purpose: 'order', order }` or `{ purpose: 'job', code }`; 201 live, 200 the same open account, 202 still being made; 503 `TRANSFER_UNAVAILABLE` when the rail is off or the client is not on the pilot |
| GET | `/api/client/transfers/:ref` | client | where it is (`EBUT-` or `EBUX-`; `?check=1` asks Paystack now); 404 if not yours |
| GET | `/api/admin/payments/health` | admin, sub-admin | transactions, channel, pilot size, held, refunds, webhook failures, last sweep |
| GET | `/api/admin/payments/attempts` | admin, sub-admin | the review queue, `?status=attention` |
| GET | `/api/admin/payments/attempts/:ref` | admin, sub-admin | one payment, with its history |
| POST | `/api/admin/payments/attempts/:ref/credit-wallet` | admin | held money to the client's EBUPAY (`RVW:<ref>`, once) |
| POST | `/api/admin/payments/attempts/:ref/refund` | admin | ask Paystack to refund held money |
| POST | `/api/admin/payments/attempts/:ref/manual-refund` | admin | record a refund made outside Paystack |
| POST | `/api/admin/payments/reconcile` | admin | run one reconciliation sweep now |

**THE PILOT.** EBUPAY and Pay with Transfer are off for everybody but
`EBUPAY_ALLOWED_EMAILS` (Render; unset is nobody, `*` is everyone), and
transfers also need `PAYSTACK_TRANSFER_ENABLED=true` after Paystack activates
the channel. Clients read it as `client.features`. Card payments are untouched.

**ONLY VERIFIED MONEY MOVES, ONCE.** A transfer is verified with Paystack and
applied by `utils/payments/settle.js` under a claim, so the webhook, the page
and the minute sweep can never apply it twice. The webhook stores each event
before answering 200 and retries it with backoff. Money that does not fit (a
different amount, a bill paid another way, a cancelled booking, another
currency, nothing to match, on card as well as transfer) is **held for a
person** with an alert, never guessed and never refunded by code.

Everything about running it, including the Render settings, the Paystack
dashboard, how to decide a held payment and the test plans, is in
**`docs/PAYMENTS-RUNBOOK.md`**. Contract: `docs/BACKEND-REQUESTS.md` NEW-41.
Checks: `scripts/check-payments-core.js` (real replica set),
`scripts/verify-payments-core.js` (ten planted money bugs),
`scripts/check-transfers.js` (no database).

### Paystack off: bank transfers to EBUTECH, confirmed by hand

While Paystack is unverified the main admin can switch it OFF (Admin, Payment
settings). Every bill is then paid by bank transfer to EBUTECH's verified
company account, from an account in the client's own name, and staff confirm
each transfer. Mode: `utils/paymentMode.js`; transfers: `utils/payments/manual.js`.

The client side is a short flow, on the web account and in the app alike: the
bill shows one button; a missing profile name is one question on its own page
(`/account#/pay-name/<booking code or order number>`); the payment page
(`/account#/transfer/<ref>`) is "Send ₦X", one card with the account and the
description, and "I've sent it", then Pending, Processing, Paid and Done. The
server's words are kept short on purpose (`manualWordsFor`), and
`scripts/check-manual-payments.js` holds them to it.

| Method | Route | Who | What |
|---|---|---|---|
| POST | `/api/client/transfers` | client | in manual mode, starts an `EBUM-` payment for `{ purpose: 'job' \| 'order' }` (409 `NAME_REQUIRED` without a full profile name, 409 `PAYSTACK_OFF` for a top-up) |
| POST | `/api/client/transfers/:ref/sent` | client | "I have sent it": Pending to Processing, staff emailed |
| GET | `/api/client/transfers?before=` | client | the payment history, each with Pending, Processing, Paid |
| GET | `/api/admin/payment-settings` | admin, sub-admin | the switch, key kind, the company account, history |
| POST | `/api/admin/payment-settings/account` | admin | check an account (must be EBUTECH's) and email a code to `ADMIN_EMAIL` |
| POST | `/api/admin/payment-settings/account/confirm` | admin | `{ code }` or `{ token }`: saves it (page: `/admin/payment-account/verify`) |
| PATCH | `/api/admin/payment-settings/paystack` | admin | `{ on }` |
| GET | `/api/admin/payments/manual` | admin, sub-admin | sent, waiting, held, confirmed |
| POST | `/api/admin/payments/manual/confirm` · `/hold` | admin | exact amount, payer's name, a bank reference never used before; otherwise hold |
| POST | `/api/admin/payments/manual/:ref/not-received` | admin | not in the bank yet; nothing closes |

Manual: `docs/PAYMENTS-RUNBOOK.md` section 10. Contract: NEW-42. Check:
`scripts/check-manual-payments.js` (real replica set, 45 checks).

### Admin Endpoints (require JWT)

All admin routes need the header: `Authorization: Bearer <token>`
or the `jwt` HttpOnly cookie set by the login endpoint.

#### Auth

| Method | URL | Description |
|---|---|---|
| POST | `/api/admin/auth/login` | Login, returns JWT |
| POST | `/api/admin/auth/logout` | Clears cookie |
| GET | `/api/admin/auth/me` | Current admin info |
| PATCH | `/api/admin/auth/change-password` | Update password |

#### Inquiries

| Method | URL | Description |
|---|---|---|
| GET | `/api/admin/inquiries` | List with filter/pagination |
| GET | `/api/admin/inquiries/stats` | Dashboard stats |
| GET | `/api/admin/inquiries/:id` | Single inquiry |
| PATCH | `/api/admin/inquiries/:id` | Update status/notes |
| DELETE | `/api/admin/inquiries/:id` | Soft-delete (superadmin) |

**Query params for GET /inquiries:**
```
?status=pending&category=<serviceCategoryId>&page=1&limit=20&sort=-createdAt&search=chidi
```

#### Testimonials

| Method | URL | Description |
|---|---|---|
| GET | `/api/admin/testimonials` | All testimonials |
| POST | `/api/admin/testimonials` | Create |
| PATCH | `/api/admin/testimonials/:id` | Update |
| DELETE | `/api/admin/testimonials/:id` | Delete (superadmin) |

#### Service Catalogue (Category → Service)

Two levels — the former middle "Service Group" layer was removed (the booking
form, the API and the admin all present Category → Service directly). Lets
administrators add/edit/delete/enable/disable services without touching any code,
from the **Services** tab in the Admin Dashboard. The public `GET /api/services/tree`
returns each category with a `services` array (plus a single-entry `groups` shim
for older mobile-app builds — see `docs/BACKEND-REQUESTS.md`).

| Method | URL | Description |
|---|---|---|
| GET | `/api/admin/services/tree` | Full catalogue (active + disabled), nested |
| POST | `/api/admin/services/categories` | Create a Service Category |
| PATCH | `/api/admin/services/categories/:id` | Edit / enable / disable a category |
| DELETE | `/api/admin/services/categories/:id` | Delete a category + all its services (main admin) |
| POST | `/api/admin/services` | Create a Service (`category` id required) |
| PATCH | `/api/admin/services/:id` | Edit / enable / disable / re-parent a service |
| DELETE | `/api/admin/services/:id` | Delete a service (main admin) |

Disabling a category also hides its services from the public
`GET /api/services/tree` endpoint, without deleting any data.

---

## Security Features

- **Helmet** – sets secure HTTP headers
- **CORS** – only allows origins listed in `ALLOWED_ORIGINS`
- **Rate limiting** – 100 req/15 min globally; 5 submissions/15 min on the contact form
- **Mongo sanitize** – strips `$` and `.` from inputs to prevent NoSQL injection
- **HPP** – prevents HTTP parameter pollution
- **JWT** – tokens stored in HttpOnly cookies (not accessible to JS)
- **bcrypt** – passwords hashed with 12 rounds
- **Body size limit** – 10KB max request body
- **Input validation** – express-validator on all inputs
- **Soft deletes** – inquiries are never permanently deleted unless superadmin

---

## Deployment (Production Checklist)

> ### ⏳ OUTSTANDING — set `APP_ENCRYPTION_KEY` on Render
>
> **Not yet done on the live deploy.** Applicants' government ID numbers are
> encrypted at rest, but with no `APP_ENCRYPTION_KEY` set the key is *derived
> from `JWT_SECRET`*. That works — but it means **rotating `JWT_SECRET` would
> permanently orphan every encrypted ID number** (they'd become undecryptable).
>
> Generate a dedicated key and add it in the Render dashboard:
> ```
> node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
> ```
> Set it as `APP_ENCRYPTION_KEY` (64 hex characters). Do this **before**
> rotating `JWT_SECRET`, and before a large volume of applications builds up.
> Until it's set, the server logs a warning on every boot.

> ### ⏳ OUTSTANDING — set the Universal / App Link vars on Render
>
> **Not yet done on the live deploy.** Payment emails and SMS no longer carry a
> payment-provider link (see `docs/BACKEND-REQUESTS.md` NEW-17) — they point at
> our own domain instead, so that customers can be told one checkable rule:
> *EBUTECH never sends a payment link; pay in the app.* For that link to open
> the **app** rather than a browser, iOS and Android each fetch an association
> file from this domain and check it names our app. Those two routes exist and
> **404 until these are set**, in which case the link simply opens the website:
>
> ```
> IOS_APP_ID          = <AppleTeamID>.com.ebutech.app   # Apple Developer → Membership
> ANDROID_CERT_SHA256 = <SHA-256 fingerprint>           # Play Console → Release → Setup → App signing
> ANDROID_PACKAGE     = com.ebutech.app                 # optional, this is the default
> ```
>
> Verify afterwards (both must return JSON, with no redirect):
> ```
> https://ebutechglobal.com/.well-known/apple-app-site-association
> https://ebutechglobal.com/.well-known/assetlinks.json
> ```
>
> Note: Universal Links also require a real dev/production build of the app —
> they do not work in Expo Go.

- [ ] **Set `APP_ENCRYPTION_KEY` (64 hex chars) — see the note above**
- [ ] **Set `IOS_APP_ID` + `ANDROID_CERT_SHA256` for Universal / App Links — see the note above**
- [ ] Set `NODE_ENV=production` in your environment
- [ ] Use a strong, unique `JWT_SECRET` (64+ random characters) — the server now
      refuses to boot in production without one (`utils/validateEnv.js`)
- [ ] Set `MONGO_URI` to your MongoDB Atlas connection string
- [ ] Set `ALLOWED_ORIGINS` to your actual domain(s)
- [ ] Use HTTPS (required for `secure` cookie flag)
- [ ] Put Nginx in front for SSL termination and static file serving
- [ ] Create `logs/` directory (auto-created in production by Winston)
- [ ] Change the default admin password

### Recommended Platforms
- **Railway** – `railway up` (zero config, free tier available)
- **Render** – connect GitHub repo, set env vars in dashboard
- **DigitalOcean App Platform** – production-grade, easy scaling
- **VPS (Ubuntu)** – use PM2 for process management: `pm2 start server.js --name ebutech`

---

## Frontend Integration

The `public/script.js` automatically calls `POST /api/contact` when the form is submitted. No changes to your HTML or CSS are needed. The script falls back gracefully if the API is unreachable (e.g., during development without the server running).

The testimonials section is also hydrated from the API (`GET /api/testimonials`) and falls back to the static HTML if the API is unavailable.

---

## Multi-Page Site (EJS)

The site is a set of separate pages rendered server-side with **EJS**, not one long scrolling page and not a single-page app:

| URL | View | Content |
|---|---|---|
| `/` or `/home` | `views/pages/home.ejs` | Hero, teasers, testimonials |
| `/about` | `views/pages/about.ejs` | About, mission/vision, core values |
| `/workforce` | `views/pages/workforce.ejs` | Hire Professionals, How It Works |
| `/services` | `views/pages/services.ejs` | Engineering Solutions, Projects |
| `/industries` | `views/pages/industries.ejs` | Industries We Serve |
| `/why-us` | `views/pages/why-us.ejs` | Why EBUTECH, checklist, testimonials |
| `/contact` | `views/pages/contact.ejs` | Contact form (unchanged) |
| `/login` | `views/pages/login.ejs` | Client sign in (email + password / Google) |
| `/create-account` | `views/pages/create-account.ejs` | Client sign up |
| `/forgot-password` | `views/pages/forgot-password.ejs` | Reset / set a password (emailed code) |
| `/verify-email` | `views/pages/verify-email.ejs` | Confirm email (signed-in) |
| `/account` | `views/pages/account.ejs` | Account dashboard: menu → bookings, profile, saved addresses, security |

Unmatched routes render `views/pages/404.ejs` with a 404 status.

**Client accounts on the website.** `/login`, `/create-account`,
`/forgot-password`, `/verify-email` and `/account` are the same client identity
the mobile app uses — they call the existing `POST /api/client/auth/*` endpoints
over the same-origin `cjwt` httpOnly cookie (no tokens in the browser). The
front-end lives in `public/client-auth.js` (the four auth pages) and
`public/account-page.js` (the account dashboard); markup for the Google button is
shared via `views/partials/google-mark.ejs`. The shared navbar shows **Sign in**
or **Account** based on `res.locals.isClientAuthed` (a cookie-only JWT check, no
DB hit). These pages are `noindex`.

**`/account` is a self-contained dashboard**, not a marketing page: it renders
its own minimal chrome via `views/partials/account-shell-head.ejs` /
`account-shell-foot.ejs` (no site navbar or footer), and a left menu switches
between **Bookings, Profile, Saved addresses and Security** one panel at a time
(deep-linked via the URL hash, e.g. `/account#addresses`). Sidebar on desktop,
sticky pill bar on mobile (which auto-hides on scroll-down) — so there's no long
scroll through every section. Profile edits **name, phone and email**
(`PATCH /api/client/me`, email read-only).

**Signed-in niceties.** The navbar greets a signed-in user by first name (a
readable display-only `cname` cookie set beside `cjwt`, re-sanitised before
render, never trusted for auth). **Book a service** pre-fills name, phone, email
and the default saved address for a signed-in client, and shows a
*"Use a saved address"* picker when they have more than one.

**The navbar and footer only exist in one place**, so you never edit them per-page:

```
views/partials/head-nav.ejs   <- <head>, meta title/description, navbar
views/partials/footer.ejs     <- footer, scroll banner, closing tags
views/pages/<page>.ejs        <- the unique content for one page
app.js                        <- page titles/descriptions + route -> view mapping
```

Every page starts with `<%- include('../partials/head-nav', { title, desc, active }) %>` and ends with `<%- include('../partials/footer') %>`. `app.js` passes `title`, `desc`, and `active` (which nav link to highlight) for each route -- see the `PAGES` object near the top of the route definitions.

There's no build step -- edit a `.ejs` file and refresh the page; Express renders it fresh on every request. `public/` now holds only static assets (`style.css`, `script.js`, `images/`) plus the separate admin pages (`admin-login.html`, `admin-dashboard.html`, `admin-reset-password.html`), which are unaffected by any of this.


## License

Proprietary – EBUTECH Global Hub Innovation © 2024
