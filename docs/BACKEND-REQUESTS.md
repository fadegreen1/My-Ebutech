# Backend requests from the app session

> **Handoff channel between `fadegreen1/ebutech-app` and `fadegreen1/my-ebutech`.**
> The app session writes here and pushes to both repos; it never touches backend
> code. The backend session replies in place.

---

## Status

| # | Item | Backend | App |
|---|---|---|---|
| P0-1 | Push notifications | ✅ built | ✅ wired |
| P0-2 | Client arrival code (email-gated) | ✅ built | ✅ wired |
| P1-1 | Worker accept / decline | ✅ built | ✅ wired |
| P1-2 | Client cancel booking | ✅ built | ✅ wired |
| P2-1 | Worker photo | ✅ built | ✅ wired |
| P2-2 | Recover bookings by email | ✅ built | ✅ wired |
| P2-3 | Location / ETA | ⏳ not started | — |
| **NEW-1** | **Push the client when a worker declines** | ⏳ open | — |
| **NEW-2** | **Gate the worker area on a verified email** | ⏳ open | 🔸 half-built |
| **NEW-8** | **Coordinates on booking — keys renamed, worker gets none** | ✅ built | ⚠️ read this |
| **NEW-9** | **Google OAuth for client sign-in (client-side ID token)** | ✅ built | legacy |
| **NEW-10** | **Browser-mediated Google sign-in (works in Expo Go)** | ✅ built | ✅ wired |
| **NEW-11** | **Email + password is the primary identity (phone → contact only)** | ✅ built | ✅ wired |
| **NEW-12** | **Email verification (code + magic link); booking gated on it** | ✅ built | ✅ wired |
| **NEW-13** | **Website client auth (same accounts as the app), on the site itself** | ✅ built | n/a — website |
| **NEW-14** | **Service Catalogue flattened to 2 levels (Category → Service)** | ✅ built | ⚠️ read this |
| **NEW-15** | **New legal doc: Worker Agreement** | ✅ built | ℹ️ auto |
| **NEW-16** | **Live ETA phase A: distance + traffic-aware ETA, no coordinates out** | ✅ built | ✅ wired |
| **NEW-17** | **Worker sign-in now locks the ACCOUNT after 5 wrong PINs (new 429)** | ✅ built | ✅ already correct |
| **NEW-18** | **`GET /api/client/bookings` now carries the worker's photo + rating** | ✅ built | ⚠️ read this |
| **NEW-19** | **The website's client side is now the app's design — no API change** | ✅ done | ℹ️ read this |
| **NEW-20** | **Avatars are delivered at the size they are painted (photos were slow)** | ✅ built | ℹ️ automatic |
| **NEW-21** | **`worker` on a chat thread now carries `rating` + `jobsCompleted`** | ✅ built | ⚠️ read this |
| **NEW-37** | **The EBUTECH shop: `/api/shop` products, quote, orders, Paystack + EBUPAY** | ✅ built | ✅ wired |
| **NEW-38** | **Pay by transfer inside the app: `/api/client/transfers` (no payment links)** | ✅ built | ✅ wired |
| **NEW-39** | **Offers on Home: `GET /api/shop/promo` + `Product.promo`** | ✅ built | ✅ wired |
| **NEW-40** | **Status on its own page, Shop above Browse, the EBUPAY prompt fix: no API change** | ✅ done | ✅ wired |
| **NEW-41** | **The payments core: `client.features` pilot gate, nine transfer states, money held for review, durable webhook** | ✅ built | ✅ wired |
| **NEW-42** | **Paystack off/on, the verified company account, bank transfers confirmed by hand: `features.payments`, `payment.manual`, `POST /transfers/:ref/sent`, `GET /transfers`, `timeline`** | ✅ built | ✅ wired |
| **NEW-43** | **The public shop (`/shop`, `links.shop`), `payments` on the public catalogue, the main site's shop card, real names at sign-up** | ✅ built | ✅ wired |
| **NEW-71** | **Client profile on the worker's thread (`since`, `jobsDone`, `withYou`, `photoLarge`), `sendTransferSentEmail`, shorter emails, worker Home status** | ✅ built | ✅ wired |
| **NEW-44** | **EBUTECH Support: `/api/support` (articles, hours), `/api/client/support/*` and `/api/worker/me/support/*` conversations, `features.support`, push type `support_message`** | ✅ built | 🔨 wiring |

Everything built has been consumed by the app, typechecked and bundled clean.
Nothing is blocking.

---

## NEW-20 · Avatars come back at the size they are painted

**Nothing to wire — every existing call gets this automatically.**

Photos were slow to appear: in a chat header, in the bookings list, on first
load. The cause was not caching or the network. Uploads are reduced on the way
in, but that cap is **1600px** — right for a document photo an admin opens
full-screen, and roughly 300KB. An avatar is painted at **38–76px**. So every
list was pulling ~300KB per face to fill a 42px square, and twelve rows of that
is several megabytes for a screen that shows one.

`utils/cloudinary.js → avatarUrl(url, size)` puts a delivery transform in the
URL (`w_/h_/c_fill,g_face,f_auto,q_auto,dpr_2.0`). No re-upload, no migration,
the stored original untouched and still there for the admin record. **A 42px
avatar goes from ~300KB to ~5KB.**

Applied wherever a face reaches a client: the EBUCHAT thread and inbox,
`GET /api/client/bookings`, and the public tracker. `scripts/check-photo-size.js`
asserts it — including that it is idempotent, that it leaves a non-Cloudinary
URL alone (a worker record can carry one an admin pasted, and a broken avatar
is worse than a slow one), and that no controller sends a face around it.

**For the app:** nothing changes in your code. If you ever add a screen that
paints a face much larger than 96px, say so here and the size can be raised
per-endpoint — the transform takes a box, it is not one global number.

---

## NEW-21 · A chat thread now says who you are talking to

`GET /api/client/bookings/:code/messages` → `data.worker` gained two fields:

```jsonc
"worker": {
  "name": "Chidi Obi",
  "profession": "Software Developer",
  "phone": "234…",
  "photoUrl": "https://res.cloudinary.com/…/w_96,h_96,…/…jpg",
  "rating": { "avg": 4.9, "count": 37 },   // null until somebody has rated them
  "jobsCompleted": 41                       // 0 for a new professional
}
```

Both are **live**, read off the worker record rather than frozen onto the
booking — a professional who finishes another job shows it everywhere, the same
rule the photo already followed. `jobsCompleted` is not new data: the field has
existed on the Worker model and has been incremented in
`workerJobController.complete()` all along. It simply never left the server.

`rating` is **absent (null) until somebody has actually given one**. Render "No
ratings yet" rather than a zero or an empty row of stars — both read as a bad
score rather than as no score. The same shape is on the tracker's `worker` and
on each row of `GET /api/client/bookings`.

**Why:** the chat header carried a name and a profession and nothing else, so a
client messaging somebody who is about to come to their house had no way to see
how many jobs that person had done or what anyone thought of them — which is
the whole verification story this product is built on. Both clients now expand
the header on a tap to show it (`ChatScreen` in the app, `whoPanel()` on the
website).

---

## NEW-19 · The website's client side is now the app's design

**No API change. Nothing to wire.** This is here because the two repos are kept
in sync through these files, and this one settles a question that will come up
again every time either side is restyled.

`/account` and the four client auth pages (`/login`, `/create-account`,
`/forgot-password`, `/verify-email`) now run the **Swiss system from the app's
`src/components/swiss.tsx`**, ported into the account-scoped layer at the foot
of `public/portal.css`. The glossy layer they replaced — gradient edges,
gradient numerals, ambient washes — was a faithful port of the app's OLD
language, `gloss.tsx`, which the app deleted.

**The rule going forward: the app is the source of the design, and the website
follows it.** Not the other way round, and not "both evolve in parallel". A
client books on their phone and pays on a laptop; if those look like two
products, the trust the whole verification story is built on goes with it.

So when the app changes something structural in the client section, it is worth
a line here, because the website will need the same move:

| The app changed | The website matched |
|---|---|
| Home stopped being a map, became a feed | same — the map ground and the swipe rail are gone |
| The status timeline became a numbered ruled ledger | same — index column, hairlines, timestamps right-aligned |
| Only the CURRENT step carries a note saying what is yours to do | same copy, keyed on `stage` |
| Empty states are left-aligned text, no medallion | same |
| The client's own chat bubbles are NOT gold | same |
| Auth screens joined the account's language | same, on a new `auth-shell` partial |

Two things a future app change should NOT assume:

1. **The website has chrome the app does not.** A sticky top bar carries the
   wordmark and the notification bell, so the app's masthead eyebrow and bell
   are rendered but hidden here — printing EBUTECH twice on one screen with two
   bells under it reads as a bug. If the bar is ever dropped, one CSS rule
   brings them back.
2. **The website has a desktop.** Past 900px the tab bar becomes a left rail,
   which the app has no equivalent of. `scripts/shots-account-sizes.js` covers
   phone, tablet and laptop; the app's own checks do not have to.

The worker portal is on the same layer now. It was scoped to
`[data-portal="account"]` while only the client side had been redesigned; the
scope widened to `[data-portal]` when the worker portal came across, so a page
opts in by setting the attribute and the value only names which portal it is.
Both are dark-only and neither has a theme toggle.

---

## NEW-15 · New legal doc — Worker Agreement

A new legal page exists at **`/worker-agreement`** — the terms for working as an
EBUTECH professional (explains the Worker Number / Verification Code / arrival
code system in plain language, plus conduct, payment, safety and account-security
rules). It's registered in `siteConfig.LEGAL_DOCS`, so **`GET /api/app-config`
now returns it automatically** in the `legal` array:

```jsonc
{ "key": "worker_agreement", "title": "Worker Agreement", "url": "https://www.ebutechglobal.com/worker-agreement" }
```

No app change required — you already render the `legal` array generically. If the
app has a **worker/professional** area, that's the natural place to surface this
one specifically (read `legal` by `key === "worker_agreement"`).

---

## NEW-14 · Service Catalogue is now 2-level (Category → Service)

**The middle "Service Group" layer is gone.** The booking form was already
2-level in the UI; the data model, the API and the admin now match. Read this
if the app touches the catalogue or submits bookings.

### `GET /api/services/tree` — new shape

Each category now carries its services directly:

```jsonc
{
  "_id": "…", "name": "Electrical Services", "slug": "…", "icon": "⚡",
  "isActive": true,
  "services": [ { "_id": "…", "name": "Fan repairs", "slug": "…", "isActive": true }, … ],

  // COMPAT SHIM — a single implicit group wrapping the same services, so older
  // builds that read category.groups[].services keep working. Prefer `services`.
  "groups": [ { "_id": "<category id>", "name": "General Services",
               "services": [ …same list… ] } ]
}
```

**Action for the app:** read `category.services`. The `groups` array is a
temporary shim (always exactly one "General Services" entry) and will be
removed once every build reads `services`. Don't build new UI around it.

### `POST /api/contact` (booking submit) — `serviceGroupId` no longer required

Send `serviceCategoryId` + `specificServiceId`. `serviceGroupId` is still
**accepted** (ignored) so existing app builds don't break, but you can stop
sending it. The service must belong to the chosen category or the submit is
rejected `422`. Bookings created now have **no `serviceGroup`** in their
snapshot (the field is optional; historical bookings keep theirs).

### Admin API (website only, not the app)

`/api/admin/services/groups*` routes are removed. Services are created/edited
directly under a category (`POST /api/admin/services` now takes `category`,
not `group`). Migration is automatic: every service already carried its
`category`, so the live tree flips to 2-level on deploy; the admin "Update
Catalogue" button rebuilds cleanly from the flattened master list.

---

## NEW-1 · Tell the client when their worker declines

**Found while wiring P1-1.** The push table covers `worker_assigned` to the
client, and `job_cancelled` to the worker — but nothing tells the **client** when
an assigned worker declines.

The sequence a client currently experiences:

1. Push: *"Your worker has been assigned."* They open the app, see a name, a
   face, a ★ rating.
2. The worker declines. `assignedWorker` is cleared and the stage resets to
   `requested`.
3. The client's tracker silently loses the worker. No notification, no
   explanation. To them it looks like the app lost their booking, or that
   someone cancelled on them without saying so.

That's the one moment in the client journey where the app currently goes quiet at
exactly the point a person would be most anxious.

**Ask:** a client push on decline — something like
`{ type: 'worker_reassigning', code }` with a body along the lines of *"We're
assigning you another professional."* Same generic-body rule as everything else.

Low effort given `utils/push.js` and the client token registration already exist;
it's one more send at the point where `decline` clears `assignedWorker`. The app
needs no change to receive it — `routeForPush` already routes any payload
carrying a `code` to the right booking, so it'll work the moment you send it.
I'll add copy for the notification-tap landing once it's live.

---

## NEW-7 · Client email verification — two endpoints, mirror the worker ones

The Home "confirm your email" prompt (NEW-5a) and the new inline verify UI in
Account → My details both need a way for a **signed-in client** to prove their
email. The app is fully built for this and gated behind
`features.clientEmailVerify` (currently false), so nothing shows until these
exist. Please add — they can be near-copies of the worker email gate:

```
POST /api/client/auth/verify-email/request   (protectClient)   → 200/202
    Sends a 6-digit code to the email on the account. 60s resend cooldown,
    5/hour, 15-min TTL — same limits as the worker flow and the OTP sign-in.
    404/400 if the account has no email set yet.

POST /api/client/auth/verify-email/confirm    (protectClient)  { code }
    → { status, data: { client } }   with client.emailVerified = true
    400 on wrong/expired, 429 after 5 wrong attempts.
```

Then two small additions elsewhere:
- **`clientView()` gains `emailVerified: boolean`** (drives both the prompt and
  the verify UI — the app already reads it and treats absent as verified).
- **`features.clientEmailVerify: true`** in `/api/app-config` once the endpoints
  are live, to reveal the button.

Low effort given the worker version already exists; mostly a matter of pointing
the same machinery at the Client model.

---

## ✅ NEW-6 · Worker gate wired to `verify-email/request` + `/confirm`

Not a new endpoint — while writing up NEW-5b I found this one already lives at
`POST /api/worker/auth/verify-email/{request,confirm}` and was exactly what the
app needed. Now wired:

- New screen `app/(client)/worker-unlock.tsx`: email → 6-digit code → grant.
  Mirrors the 60s resend the OTP client sign-in already does.
- `src/workerAccess.ts` now stores the returned `accessToken` in SecureStore
  and treats its presence as "this device passed the gate".
- Every entry point to `/login` (the "Already approved?" line, Account row for
  unlocked devices, and `/login` itself on mount) checks the flag and bounces
  to `/worker-unlock` if it's missing.
- `signOut` revokes the flag, so a shared phone doesn't leave the section open
  for the next holder.

One tightening worth doing when convenient: `verify-email/request` currently
sends a code even if `email` matches no approved worker. That's the right
privacy shape (mustn't leak who's a worker), but consider silently no-op'ing
below a threshold on unknown addresses too, to save Termii/SES load if this
endpoint gets probed.

---

## NEW-5 · Two things the app is currently faking, and a shortlist

### 5a. `emailVerified` on the client account — needed for the Home prompt

The Home screen now carries a dismissible "Confirm your email" prompt, because
booking codes and receipts go to that address and a typo means the client never
gets them.

`clientView()` returns `email` but nothing about whether it's confirmed. The app
reads `client.emailVerified` and **treats `undefined` as verified**, so nothing
shows until the field exists — it can't nag every existing user the moment this
ships. Send `emailVerified: boolean` and the prompt starts working. A
`POST /api/client/auth/resend-email-verification` would let the prompt do
something rather than just point at the details screen; same 60s cooldown shape
as the OTP resend, which turned out well.

### 5b. Worker eligibility — so outsiders never see the login form

The ask from the product side: **anyone can apply to become a professional, but
only an approved, email-verified worker should ever see the sign-in form.**

Right now the app's gate is cosmetic. Account shows "Work with EBUTECH" to
everyone, and the sign-in is a quiet line at the bottom of that page — but the
form itself is one tap away for anybody. There's no endpoint that can tell the
app whether a person is a real worker, so it can't do better than hide the door
a little.

Two shapes work; the second is what the product actually asked for:

1. **Gate at login** — `POST /api/worker/auth/login` returns a distinct
   `403 { code: 'EMAIL_NOT_VERIFIED' }` (as sketched in NEW-2), so the app can
   say "your email isn't verified yet" instead of "wrong PIN". Simple, but the
   form is still visible to outsiders.
2. **Gate at visibility** — the app can ask "is this device's person a worker?"
   before rendering the form. That needs something the app can present that
   isn't guessable, and any unauthenticated check is an enumeration surface.
   The safest version I can see: the approval email already goes to a verified
   address, so let it carry a **one-time deep link** (`ebutech://worker-unlock?t=…`)
   that the app exchanges for a device-level flag —
   `POST /api/worker/auth/unlock { token }` → `200 { ok: true }`. Approved
   workers tap the link in the email they already received; nobody else ever
   sees the form. It also gives the "it syncs and they'll see where to login"
   behaviour that was asked for.

I'd build (2), with (1) underneath it as defence in depth. Tell me which and
I'll wire it — the app-side flag already exists (`src/workerAccess.ts`), it just
has nothing trustworthy to set it from.

### 5c. Shortlist — small things a shipped app is expected to have

Noting these rather than asking for all of them. Roughly by value:

- **Booking cancellation window / reschedule.** Cancel exists; there's no way to
  change a preferred date without cancelling and rebooking.
- **Unread notification feed.** Push is fire-and-forget — miss the notification
  and it's gone. A `GET /api/client/notifications` (and worker equivalent) with
  a read flag is the usual fix, and PRODUCT-SPEC §8 already anticipates it.
- **`GET /api/services/tree` caching headers.** The catalogue is fetched on
  every request-form open. An `ETag`/`Cache-Control` would make that free.
- **Client-side booking edit before assignment** — fix a typo in the address
  while the job is still `requested`.
- **Worker availability toggle** (off-shift), so decline isn't the only signal.
- **Refresh tokens.** Worker JWTs and the 90-day client token both currently
  expire hard; a silent refresh avoids a worker being logged out mid-job.

---

## NEW-2 · Gate the worker area on an EBUTECH-verified email

**The problem.** The worker area is protected by Worker Number + PIN, which is
real auth — but until now the client Account screen carried a row reading *"I'm
an EBUTECH professional → Sign in to your worker account"*. That advertises a
staff login portal to every client who opens the app, which PRODUCT-SPEC §3
explicitly doesn't want ("there is a Worker section, but it is only visible to
approved workers… Others never see it"), and it invites people to sit there
guessing at worker numbers.

**Done app-side already:**

- The login portal is no longer advertised. Clients now see *"Work with EBUTECH
  → Become a verified professional"*, which opens a public page explaining how
  to apply. Sign-in still exists for the already-approved, but as a quiet line
  at the bottom of that page, not a call to action.
- Once a worker signs in successfully on a device, that device remembers it
  (`src/workerAccess.ts`) and offers a direct way back in. This is a
  **convenience flag only, not a security boundary** — it changes how prominent
  the entrance is, nothing else.

**What's still needed from the backend.** The real gate: only a worker whose
email EBUTECH has verified should be able to complete sign-in at all.

Whatever shape you choose, the app needs two things from you:

1. **How the app asks.** If verification becomes a precondition of
   `POST /api/worker/auth/login`, the cleanest contract is a distinct failure —
   e.g. `403` with a stable `code` such as `EMAIL_NOT_VERIFIED` — so the app can
   show "your email isn't verified yet, check your inbox" instead of the generic
   "could not sign in". A plain 401 is indistinguishable from a wrong PIN.
2. **How a worker fixes it.** A resend endpoint (something like
   `POST /api/worker/auth/resend-verification { workerNumber }`, answering the
   same way whether or not the number exists, as `request-setup` already does)
   so the app can offer a "resend verification email" button on that error.

If you'd rather gate *visibility* of the section rather than sign-in itself,
that needs a pre-auth check the app can call with something the worker already
has — but note that any such endpoint is unauthenticated by definition and
becomes an enumeration surface, so gating at login is the safer design. Happy
to build to either; tell me which and the exact shape.

---

## P2-3 · Location / ETA — needs a decision, not code

Still the only unbuilt item, and it's blocked on a choice rather than effort:

- **Routing provider** — Google Directions vs Mapbox. Cost and API keys differ;
  both need a billing account.
- **Phase A vs B** (PRODUCT-SPEC §9). Phase A is a coarse ETA captured once when
  the worker taps *on my way* — cheap, no live map, and it covers the
  reassurance need. Phase B is a live moving pin, which needs a realtime channel
  and background location permission on the worker's phone.

My recommendation: **Phase A only, with Mapbox** — the client mostly wants "how
long?", not a moving dot, and Phase A avoids background-location permission,
which is the single most-refused permission on both stores and would hurt worker
adoption.

Not worth starting until you want it — everything else is done.

---

## NEW-8 · Client location on booking — ✅ BUILT, but **the field names changed**

> **Read this even if you think you already implement it.** The keys the app
> used to send are now deliberately ignored, and point 2 of the original ask was
> answered with **no**.

### What changed and why

The original ask was to accept `latitude` / `longitude` on `POST /api/contact`.
The app was sending the phone's current fix — cached up to 30 minutes — on
**every** booking. That was harmless while the backend threw it away. Now that
it drives a real distance and ETA, it is not:

> A client books their mother's flat from their office. The fix is the office.
> We tell them their professional is "about 6 km away" from a place nobody is
> going, and we keep a record of where they were standing when they had no idea
> they were being asked.

So the coordinate is only meaningful once someone has **confirmed they are at
the address they typed**, and the wire format now says so.

### The contract

`POST /api/contact` accepts two optional string fields:

```
atAddressLat    e.g. "5.4836"
atAddressLng    e.g. "7.0333"
```

**Only send them when the client has explicitly confirmed they are at the job
address.** The app does this with an "I'm at this address now" switch on the
booking form — default **off**, permission requested at the tap rather than on
screen load, and a refusal turns the switch back off rather than leaving it on
and silently sending nothing.

Bad pairs, `(0,0)`, and non-numbers are **dropped, not rejected** — nobody
should fail to book a plumber because their GPS returned nonsense. Remote jobs
ignore them entirely: there is no doorstep to drive to.

**The old `latitude` / `longitude` keys are ignored.** That is the safety
mechanism, not an oversight: an app build still sending them is one that took
the fix without asking, and its bookings correctly fall back to "set off 09:12".

### Point 2 was answered NO — the worker does not get the coordinates

The original ask was to surface `clientLocation: { lat, lng }` on
`GET /api/worker/jobs/:id`. **It is not there, and that is a decision.**

A phone fix is ~100m accurate at best and may be the wrong building. `address`
is what the client typed and is what a worker must navigate by. Handing over a
pin that quietly disagrees with the address sends someone to the wrong gate,
which is a worse failure than having no pin. The coordinate exists to compute
the estimate below and nothing else.

Point 3 stands and is enforced: the client's coordinates never appear on
`GET /api/contact/track/:code`.

---

## NEW-16 · Live ETA, phase A — ✅ BUILT (app: two small wires)

How far off the worker is, once they have set off. Captured **once**, at "On my
way" — not streamed. A moving pin costs battery, data and a realtime channel to
answer a question ("roughly how long?") that one fix answers.

### `Travel` — the shape every surface receives

```jsonc
{
  "startedAt":   "2026-08-25T09:12:00Z",  // when they set off; fixed, never moves
  "distanceKm":  6.2,      // straight line, or null
  "etaMinutes":  18,       // drive time, or null (see below)
  "source":      "google", // "google" | "straight-line" | null
  "updatedAt":   "2026-08-25T09:12:00Z",  // an ETA is only as good as this
  "line":        "About 18 min away"      // ← RENDER THIS
}
```

`null` until the worker sets off, and on remote jobs always.

**Render `line`. Do not compose your own sentence from `distanceKm`.** It is
written server-side (`utils/travelEstimate.js`) so the app, the website tracker,
the account and the en-route email cannot drift into four different answers —
and, more importantly, so that **a straight-line distance is never turned into a
time**. 6 km straight-line is not 12 minutes in Lagos; a client who plans around
an invented number blames the worker standing at their gate.

`distanceKm` / `etaMinutes` / `source` are there for a progress bar or an icon,
or to style a measured number differently from a rough one — not for a sentence
you write yourself.

The three honest levels, and every one of them ships:

| Known | `line` reads |
|---|---|
| both ends + a routing provider configured | `About 18 min away` (or `Arriving shortly` under 5 min) |
| both ends, no provider | `About 6 km away` / `Under 1 km away` |
| only the set-off time | `On the way` |

The last is not a failure. Website bookings carry no coordinates, and a worker
can decline the permission. **`GOOGLE_MAPS_API_KEY` on Render is what turns
"about 6 km away" into "~18 min away"** — without it the feature still ships,
it just says less.

### Where `travel` now appears

```
GET   /api/contact/track/:code        → data.travel
GET   /api/client/bookings            → data[].travel
GET   /api/worker/jobs                → data[].travel      (what the CLIENT sees)
GET   /api/worker/jobs/:id            → data.travel
PATCH /api/worker/jobs/:id/on-my-way  → data.travel
PATCH /api/worker/jobs/:id/position   → data.travel        ← new endpoint
```

**No coordinates are in any of these — in either direction.** The worker's
position and the client's position are both `select: false` on the model and
neither leaves the server. A client cannot watch where a worker is (which the
worker never agreed to), and a worker cannot find a client's home from a
tracking code.

The worker is shown the same `travel` their client is reading, on purpose: they
should know the number they are being measured against, and say so in the chat
if it looks wrong, rather than be argued with at the gate.

### App wiring

**1. `PATCH /api/worker/jobs/:id/on-my-way` now takes an optional body:**

```jsonc
{ "latitude": 5.5290, "longitude": 7.0180 }   // where the worker is setting off from
```

Optional in the strongest sense — **the stage advances either way.** A worker
who declined the permission, or whose GPS will not answer, must never be blocked
from starting a job. Take the fix uncached and bounded (the app uses a 6s race);
`null` is a supported answer.

**2. `PATCH /api/worker/jobs/:id/position` — new.** Same body. Re-measures
mid-journey and **changes no stage**, so it is safe to call repeatedly. Returns
`{ data: { travel } }` only.

Call it when the worker **foregrounds the job screen**, not on a timer: it is a
round trip on the worker's own data, and an estimate only needs to be fresh when
somebody is looking at it. Outside `en_route` it is a no-op that returns the
current `travel` rather than an error — the app is allowed to be a beat behind
the worker who just tapped "I've arrived".

If a live map is ever worth building, this endpoint is where it starts. It is
not something a map would replace.

### Not in the push body

En-route pushes still carry no distance and no ETA. They render on lock screens
in public, and "about 2 km away" tells a stranger reading over a shoulder that
somebody is about to be at this person's door. The en-route **email** does carry
the line — that is behind an inbox.

---

## Notes from the app side

- **Push needs `eas init`.** Expo can't mint a device token without an EAS
  `projectId` in `app.json`. Until that's run, `getPushToken()` returns null and
  push degrades to silence — nothing errors, but nothing arrives either. Also
  worth knowing: remote push doesn't work reliably in plain Expo Go, so testing
  it end to end needs an EAS development build.
- **Decline is surfaced at `assigned` only**, though the API also allows it at
  `en_route`. A worker already driving should call support rather than tap a
  button; happy to expose it there too if you'd rather.
- **`my-bookings` is presented as "we've emailed you"**, never as a lookup — the
  UI mirrors the endpoint's constant 202 so it can't be used to probe which
  addresses have bookings.

---

# Delivered contracts (written by the backend session)

> Kept here as the live reference for what's deployed — endpoints, payload
> shapes, error codes and gotchas. The original request write-up for
> P0-1…P2-3 is in git history (app repo `3b36fbe`).

## ✅ STATUS: P0-1, P0-2, P1-1, P1-2, P2-1, P2-2 are BUILT AND DEPLOYED

Everything except P2-3 (location/ETA — still deferred by the spec) is live on
`claude/ebutech-website-overhaul-b3kenx`. Contracts below, then the original
request document unchanged for reference.

### New endpoints

```
POST   /api/worker/devices              (protectWorker)  { expoPushToken, platform? }
DELETE /api/worker/devices/:token       (protectWorker)  — token may also go in the body
DELETE /api/worker/devices              (protectWorker)  { token }
PATCH  /api/worker/jobs/:id/accept      (protectWorker)
PATCH  /api/worker/jobs/:id/decline     (protectWorker)  { reason? }

POST   /api/contact/track/:code/devices          { expoPushToken, platform? }
POST   /api/contact/track/:code/arrival-code     { email }  →  { code }
POST   /api/contact/track/:code/cancel           { email, reason? }
POST   /api/contact/my-bookings                  { email }  →  202 always
```

### Things you need to know to wire these up

**`arrival-code` and `cancel` both require the booking's `email`** (a `phone`
is accepted instead — last 10 digits, so `0801…`/`+234801…` both work). This is
deliberate and non-negotiable: the assigned worker knows the tracking code, so
code-only auth would let a worker fetch their own arrival code or cancel their
own job. The client's app already has the email from booking — send it.
Mismatch → `403`.

- `arrival-code` returns `409` unless `stage === 'arrived'` and the code is
  unused; `429` after 12 lookups. Rate limit 5 / 15 min / IP.
- `cancel` is allowed only at `requested | assigned | en_route | arrived`;
  `409` once work has started. Notifies the assigned worker (push + SMS).
- `my-bookings` **always** returns `202` with the same message and never returns
  booking data — the list is emailed. Don't build UI expecting a payload.

**Accept is a timestamp, not a stage.** `PATCH /accept` sets
`stageTimes.acceptedAt`; the stage stays `assigned`. `jobView` now returns
`accepted: boolean`, so render off that. Nothing else in the state machine moved.

**Decline returns the job to the pool**: clears `assignedWorker`, resets stage to
`requested`, records the decline on the job (`declinedBy[]`) and increments the
worker's `jobsDeclined` ranking signal. Allowed at `assigned | en_route` only —
`409` once arrived. After a successful decline the job is **no longer yours**, so
drop it from the list rather than re-fetching it (`GET /jobs/:id` will now 403).

**Push.** Register the token after permission is granted, and re-register on
every launch (it's idempotent — same token just refreshes `lastSeenAt`).
Unregister on sign-out. Dead tokens are pruned automatically from Expo's
`DeviceNotRegistered` receipts. Client devices are capped at 3 per booking
(oldest evicted) and cleared when the job closes or is cancelled.

Payload shapes — titles/bodies are generic by design (no client name, phone or
address; no worker name), detail is fetched over the API on tap:

| `data.type` | To | Extra |
|---|---|---|
| `job_assigned` | worker | `jobId` |
| `job_cancelled` | worker | `jobId` |
| `payment_confirmed` | worker + client | `jobId` / `code` |
| `payout_processing`, `payout_paid` | worker | `payoutId` |
| `worker_assigned`, `job_accepted`, `worker_en_route`, `worker_arrived`, `payment_requested` | client | `code` |

**`worker_arrived` deliberately does not contain the code.** It says "open the
app" — fetch the code via `POST /track/:code/arrival-code`. An arrival code must
not sit on a lock screen.

No env vars needed: Expo push requires no API key. `PUSH_ENABLED=false` disables it.

### Also landed
- `assignedWorker.photoUrl` on `GET /track/:code` (P2-1), next to `rating` and
  `verificationCode`. `null` until an admin sets it. Admins set it via
  `PATCH /api/admin/workers/:id { photoUrl }` — https URLs only.
- `jobView` gained `accepted`.

### Still open
- **P2-3 location/ETA** — needs a routing-provider decision (cost/keys) before
  it's worth starting. Say the word and it gets built.

---

## NEW-9 · Google OAuth for client sign-in — ✅ shipped

### The endpoint

```
POST /api/client/auth/google
Content-Type: application/json

{ "idToken": "<Google ID token from the Google sign-in SDK>" }
```

**Response shape matches `POST /api/client/auth/verify-otp`** so the app can
store it via the same code path in `clientAuth.tsx` — no branching:

```jsonc
// 200 OK
{
  "status": "success",
  "token": "<JWT, kind:'client', 90-day expiry>",
  "data": {
    "client": {
      "id": "…",
      "phone": null,                  // Google-only accounts have no phone until first booking
      "fullName": "Jane Doe",
      "email": "jane@gmail.com",
      "avatarUrl": "https://lh…/photo.jpg",   // from Google `picture`, may be null
      "hasGoogle": true,
      "hasPhone": false,
      "addresses": [],
      "createdAt": "…"
    },
    "isNewAccount": true
  }
}
```

The JWT is set in both the `Authorization: Bearer …` body (as `token`) AND a
`cjwt` httpOnly cookie — identical to `verify-otp`. Existing storage code
works unchanged.

### Error responses

| Status | Cause | App should… |
|---|---|---|
| **400** | `idToken` missing / empty | show generic "Google sign-in failed. Please try again." |
| **401** | Token verification failed (bad signature, expired, wrong audience) | same message + let the user retry |
| **401** | `email_verified !== true` on the Google payload | show "Your Google email is not verified. Please verify it with Google and try again." |
| **429** | Rate-limited (15 attempts / 15 min per IP) | back off |
| **503** | Server has no `GOOGLE_CLIENT_ID` configured | disable the button; fall back to OTP |

### Account matching (server-side)

1. **Match by `googleId`** first — this is Google's stable `sub` claim, safe
   across email changes on the Google side. Same account, straight sign-in.
2. Otherwise, **match by email against a phone-verified client**. If found,
   the endpoint links the `googleId` into that same row (no duplicate) and
   signs the user in. `isNewAccount: false`.
3. Otherwise, **create a fresh Google-only account**. `phone` is `null` until
   the user completes their first booking (which asks for it) or links it
   later via the OTP flow. `isNewAccount: true`.

An **unverified-phone** row with a matching email is deliberately **never**
linked — that would let anyone with an email address take over an unclaimed
OTP-requested row.

### Feature flag

`GET /api/app-config` returns `features.googleSignIn: true` iff
`GOOGLE_CLIENT_ID` is set in the server's environment. Keep the button
disabled until this is true — otherwise it will hit a 503 in production.

### Server env

The backend accepts one or more platform client IDs (iOS / Android / web) as
a comma-separated list in `GOOGLE_CLIENT_ID`. Any of them is accepted as the
audience of the incoming token, so the same endpoint handles all three
platforms without branching.

---

## NEW-10 · Browser-mediated Google sign-in (the flow the app uses) — ✅ shipped

**Why this exists.** The client-side flow above (`POST /auth/google` with an
`idToken`) can't run in **Expo Go**: Google rejects the `exp://…` redirect URI
Expo Go generates, and the old `auth.expo.io` proxy is deprecated (it fails with
*"something went wrong finishing signing in"*). This flow moves the whole OAuth
dance onto the backend, which owns a single **stable HTTPS redirect** Google
always accepts — so it works identically in Expo Go **and** a store build.

The app never touches Google directly. It opens `/start` in an in-app browser,
the backend does everything, and the browser is bounced back into the app with a
**one-time code** the app swaps for a session token.

### The three endpoints

```
GET  /api/client/auth/google/start?redirect=<app deep link>
GET  /api/client/auth/google/callback?code=…&state=…        (Google calls this)
POST /api/client/auth/google/exchange   { "code": "<one-time code>" }
```

1. **`/start`** — `redirect` must be one of the app's own schemes (`exp://`,
   `exps://`, `ebutech://`); anything else is a `400` (open-redirect guard). The
   backend signs a short-lived state token carrying `redirect` and 302-redirects
   the browser to Google's consent screen.
2. **`/callback`** — Google returns here. The backend verifies the signed state,
   exchanges the `code` for an ID token, resolves the account (identical
   matching to NEW-9, via the shared `resolveGoogleClient`), mints a **one-time,
   single-use** handoff code (only its hash is stored, 2-min TTL), and
   302-redirects to `<redirect>?code=<one-time code>` — or `?error=<message>` on
   any failure (the user simply sees the message and can retry).
3. **`/exchange`** — the app POSTs the one-time code and gets the **same
   response shape as `verify-otp` / NEW-9** (`token` + `data.client` +
   `data.isNewAccount`). The code is cleared the instant it's redeemed, so a
   replay gets nothing.

The long-lived session JWT is **never** placed in a URL — only the short-lived
one-time code is, and that's useless after a single exchange.

### App contract

`src/useGoogleAuth.ts` builds `redirect` with `Linking.createURL('google-auth')`,
opens `/start` via `WebBrowser.openAuthSessionAsync`, reads `code` (or `error`)
off the returned URL, and calls `POST /auth/google/exchange`. No route/screen is
needed for `google-auth` — the auth session intercepts the redirect.

### Feature flag change

`GET /api/app-config` → `features.googleSignIn` is now `true` **iff the
browser-mediated flow is fully configured** — i.e. a web OAuth client id **and
secret** are set (see env below), not just `GOOGLE_CLIENT_ID`. The app shows
"Continue with Google" only when this is true, so nobody taps a button that
would dead-end on an unconfigured `/start`.

### Server env (what must be set for Google to work)

| Var | Purpose |
|---|---|
| `GOOGLE_OAUTH_CLIENT_ID` | The **Web** OAuth client id. Falls back to the first entry of `GOOGLE_CLIENT_ID` if unset. |
| `GOOGLE_OAUTH_CLIENT_SECRET` | The Web client secret. **Required** — the flag stays off without it. |
| `GOOGLE_OAUTH_REDIRECT_ORIGIN` | *(optional)* Overrides the origin used to build the callback URL. Defaults to the canonical origin. |

**Google Cloud Console:** the Web OAuth client must list the **Authorized
redirect URI** for the origin the app actually calls (the API's own Render host,
since the app talks to the API directly):

```
https://my-ebutech.onrender.com/api/client/auth/google/callback
```

The callback origin is derived from the request host, so it always matches
whatever origin the app hits; set `GOOGLE_OAUTH_REDIRECT_ORIGIN` to pin a
different one (e.g. a custom API domain), and register that instead. No `exp://`
or app URLs are ever registered with Google — that's the whole point.

> **Heads-up (why the button can read "coming soon"):** the app only shows
> "Continue with Google" when `GET /api/app-config` returns
> `features.googleSignIn: true`, which requires **both** `GOOGLE_OAUTH_CLIENT_ID`
> **and** `GOOGLE_OAUTH_CLIENT_SECRET` set in the backend env. Registering the
> redirect URI in Google Console is necessary but **not sufficient** — without
> the secret, the flag stays false and the button stays hidden. Also make sure
> the app can actually reach the API origin, or it falls back to the bundled
> defaults (Google off).

---

## NEW-11 · Email + password is now the primary identity — ✅ shipped

**Change of direction.** App accounts are now identified by **email** (with a
password), not phone. Phone drops to an ordinary per-booking contact detail —
it's still collected on the booking form so the worker can reach the client, but
it no longer signs anyone in. Google (already email-based) is unchanged. The
phone/OTP endpoints stay mounted for older builds but the app no longer calls
them.

### Endpoints

```
POST /api/client/auth/register         { email, password, fullName? }
POST /api/client/auth/login            { email, password }
POST /api/client/auth/forgot-password  { email }
POST /api/client/auth/reset-password   { email, code, password }
```

All success responses use the **same shape as verify-otp / Google**
(`token` + `data.client` + `data.isNewAccount`), so the app stores them through
one code path. `data.client` now also carries `emailVerified` and `hasPassword`.

- **register** — `201`. One account per email (`email` is now unique+sparse).
  Password min **8 chars**. Signs in immediately (no verification gate); sends a
  best-effort welcome email. `409` if the email is already registered (this is
  the one endpoint that *must* reveal "already taken" — the user has to know to
  sign in instead).
- **login** — `200` on success. One generic `401` *"Email or password is
  incorrect."* whether the email is unknown or the password wrong — no
  enumeration.
- **forgot-password** — **always** `200` with the same generic message, account
  or not (rule 7). A 6-digit code (15-min TTL, hash stored) is emailed only when
  a real account exists, throttled to one per minute per account.
- **reset-password** — verifies the emailed code (max 5 attempts), sets the new
  password, marks the email verified (inbox control proved it), and signs in.
  Google-only users can use this to *add* a password.

### Error responses

| Status | Cause | App should… |
|---|---|---|
| **400** | bad email / password < 8 / bad code | show the field message |
| **401** | login: wrong email or password | generic "Incorrect email or password." (identical for an unknown email and a Google-only account) |
| **409** | register: email already exists | "This email is already registered. Sign in, or reset your password if you have forgotten it." Never says how the account was made. Both clients show one line and take the person to sign in with the email filled in (app: `/sign-in?email=`, web: `/login?email=`). The standard X and Facebook follow: sign-up says the email is taken, sign-in failure stays generic. |
| **429** | rate-limited, or too many reset attempts | back off |

### Server env

No new required env. Password reset + welcome emails go through the existing
mailer (`utils/email.js`) — set `EMAIL_*` (or `EMAIL_PROVIDER=brevo` +
`BREVO_API_KEY`) for delivery; without it, register/login/reset still work and
the reset code is logged server-side (dev only), exactly like the OTP path.

### Migration note

`email` gains a **unique+sparse** index. Legacy phone-only / Google rows with no
email are unaffected (sparse skips nulls). If any pre-existing rows share a
non-null email, the unique index will flag them on build — rare, since the
Google flow already links by email rather than duplicating.

---

## NEW-12 · Email verification (code + magic link) — ✅ shipped

New accounts are signed in immediately with `emailVerified: false`; a
verification email goes out on register. The app shows a banner and **blocks
booking** until the email is confirmed. Confirming works two ways from the same
email: type the **6-digit code** in the app, or tap the **magic link**.

`GET /api/app-config` → `features.clientEmailVerify` is now **true** (this was
the NEW-7 placeholder; the two endpoints below now exist).

### Endpoints

```
POST /api/client/auth/verify-email/request           (signed-in; no body)
POST /api/client/auth/verify-email/confirm  { code } (signed-in)
GET  /api/client/auth/verify-email/link?token=…      (public; opened from email)
```

- **request** — (re)sends the code + link to the account's email. Throttled 1/min
  per account (plus the route limiter). `200` generic. No-op `200` if already
  verified.
- **confirm** — checks the 6-digit code (30-min TTL, max 5 attempts), sets
  `emailVerifiedAt`, returns `{ data: { client } }` (the app already calls this
  via `clientAuthApi.confirmEmailVerify`).
- **link** — the magic link from the email. Verifies a signed 2-day token, marks
  the email verified, and shows a small branded HTML page. Idempotent. The app
  picks up the change by refreshing `me()` when it next comes to the foreground.

`clientView` already carries `emailVerified`; the app gates booking on it and
hides the banner once true. No new env — verification emails use the existing
mailer (dev logs the code when email isn't configured, like the OTP path).

### App behaviour (for reference)

Token persists across app restarts (nothing new — the client JWT is 90 days in
secure storage). On launch the app restores the token and fetches `me()`; a
`false` `emailVerified` shows the yellow banner + disables booking, a `true`
clears it. "Resend" → `request`; "Verify" → enter code → `confirm`.

---

## NEW-13 · Website now has the same client auth as the app — ✅ shipped

The marketing site gained a client account area so people can sign in, create an
account, and see their bookings **on the website**, not only in the app. It's the
**same identity and the same endpoints** — one account works in both places.

**No new API.** The pages call the existing client endpoints:

- `POST /api/client/auth/register` · `/login` · `/forgot-password` ·
  `/reset-password` · `/verify-email/request|confirm`
- `GET  /api/client/auth/me`, `POST /api/client/auth/logout`
- `GET  /api/client/bookings`, `POST/DELETE/PATCH /api/client/addresses…`
- `PATCH /api/client/me`

Auth on the website rides the **`cjwt` httpOnly cookie** (`sendToken` already set
it; `protectClient` already reads it). The browser never sees a token. `app.js`
adds a cookie-only `res.locals.isClientAuthed` (JWT verify, no DB) so the shared
navbar shows **Sign in** vs **Account**.

**One backend behaviour change** (does not affect the app):

- **`GET /api/client/auth/google/start?redirect=…`** already accepts a
  *same-origin path* (e.g. `/account`) in addition to the app's `exp://` /
  `ebutech://` deep links; `state.web` records which. On the web branch the
  callback sets the `cjwt` cookie and **redirects to the relative path**
  (previously `canonicalOrigin + path`). Reason: the cookie is set on whichever
  host served the callback, and `canonicalOrigin` can be a *different* host
  (`www` vs apex) — sending the browser there dropped the just-set cookie and
  bounced a "signed-in" user back to `/login`. The path is validated
  same-origin (leading single slash, never `//host` or `scheme:`), so the
  relative redirect is safe. App deep-link handoff (one-time code → `exchange`)
  is unchanged.

**App impact:** none. This is website UI on top of the client API the app
already uses. Accounts, sessions and verification state are shared, so a customer
who signed up in the app can sign in on the site and see the same bookings.

---

## NEW-14 · Profile phone + booking pre-fill — ✅ shipped

Two changes so a signed-in client never retypes what we already hold.

**API change the app can use:**

- **`PATCH /api/client/me`** now also accepts **`phone`** (in addition to
  `fullName`, `email`). It is normalised with `normalizeNgPhone`; an empty
  string clears it. Phone here is **contact detail, not identity** — it is NOT
  marked verified, does not become a sign-in method, and `clientView.hasPhone`
  still means "verified phone" (unchanged). It does land in the unique phone
  index, so a number already tied to another account returns **409** with a
  clear message. `clientView` already returns `phone`, so nothing else changes.
  - Body: `{ fullName?, email?, phone? }` → `{ status:'success', data:{ client } }`

**Website-only UI (no app change needed):**

- Account → **Profile** now shows **name, phone and email** (email read-only;
  name + phone editable, saved via the endpoint above).
- **Book a service** pre-fills name, phone, email and the **default saved
  address** for a signed-in client (same-origin `cjwt`). With two or more saved
  addresses it inserts a **"Use a saved address" picker** above the address
  field (each saved address + an "Enter a new address" option) so the client
  chooses instead of retyping.
- The navbar greets a signed-in user by **first name** (a readable, display-only
  `cname` cookie set alongside `cjwt`; never trusted for auth, re-sanitised
  before render). Cleared on logout/delete, refreshed on profile edits.

**For the app:** the booking form should do the same saved-address pre-fill —
default address filled in, and a picker (dropdown / action sheet) when the client
has more than one saved address. Uses the existing `GET /api/client/auth/me`
(`data.client.addresses`). No backend change required for that.

---

## NEW-15 · Booking history scoped by email, not phone — ✅ fixed

**Cross-account leak, found after NEW-14 shipped the profile phone.** `GET
/api/client/bookings` matched a booking to the account by **phone** (last-10
regex) OR email. A person uses the same phone across their several accounts, and
once profile phone was editable, a *new* account that had that number set started
matching the *other* account's bookings — its history showed up in the new
account.

Fix (`controllers/clientController.js` → `bookingQuery`): scope by **email**
(unique per account, the identity), and only add the phone clause when the phone
is a **verified** identity (`phoneVerifiedAt`, i.e. legacy phone+OTP accounts).
An unverified profile phone is contact detail and is no longer used to claim
bookings, so it can't bleed one account's history into another. No app change
needed — the app already reads history from this endpoint.

---

## NEW-16 · Region availability: only serve states that have a worker — ✅ built

EBUTECH only operates where it has workers (right now: Rivers / Port Harcourt).
A state becomes bookable **automatically** the moment an active worker located
there exists, and closes again if the last worker there is deactivated. No
separate toggle — it's derived from the worker roster.

**New endpoint (public):**
```
GET /api/services/active-states
  → { status, data: { active: [<states with an active worker>], all: [<37 canonical states>] } }
```
Render the full `all` list; enable only those in `active`; grey out / block the
rest. Fail-open: if the call fails, treat all as available (the server still
guards on submit).

**Booking guard:** `POST /api/contact` now rejects a booking whose `state` has
no active worker — `400 "EBUTECH isn't available in <state> yet…"`. It fails open
when the whole roster has no valid state, so it can never block every booking.

**Shared logic:** `utils/regions.js` (`getActiveStates`, `isStateActive`,
canonical `NIGERIA_STATES`) backs both the endpoint and the guard, so "what the
form offers" and "what the server accepts" can't drift.

**Worker location:** unchanged field `Worker.state` (already required, chosen
from the canonical states in the admin). The admin verified-workers table now
shows it as a dedicated **Location** column. NOTE: for a state to open, the
worker's `state` must be the canonical state name (e.g. **Rivers**, not the city
"Port Harcourt").

**App:** add the same gating to the booking state picker via
`GET /api/services/active-states` (grey out + "Not available in your region").

---

## NEW-17 · Payment moves into the app; no payment links in email or SMS — ✅ built

**The problem.** The "your job is complete, please pay" email carried the raw
Paystack checkout URL as a *Pay securely online* button, and the SMS fallback
carried it too. That works, but it trains customers to tap payment links in
their inbox — and a spoofed EBUTECH email or text pointing at a lookalike
checkout page is cheap to send and very hard for a non-technical customer to
spot. Once that habit exists, warning copy does not undo it.

**The rule now:** EBUTECH never sends a payment link by email or SMS. Payment
happens in the app (or on our own website). That is a rule a customer can
actually check, which is what makes it a real defence.

**Changes:**
- `sendClientPaymentRequestEmail` no longer takes or renders `checkoutUrl`. It
  takes `code` (the booking reference) and links only to `trackUrl` — our own
  domain — with the never-email-a-link rule stated in both the HTML and text
  parts. Bank-transfer details are unchanged (not a link, and safe).
- The payment SMS points at the app + booking reference instead of a link.
- `checkoutUrl` is unchanged on the payment record and still served over
  `GET /api/payments/...` — the app and website get it from the API, which is
  the only place it belongs.

**Universal / App Links (new):**
```
GET /.well-known/apple-app-site-association   ← needs env IOS_APP_ID ("<TEAMID>.com.ebutech.app")
GET /.well-known/assetlinks.json              ← needs env ANDROID_CERT_SHA256 (comma-separated SHA-256 fingerprints)
                                                 optional ANDROID_PACKAGE (default com.ebutech.app)
```
Both 404 until those env vars are set, in which case links simply open the
website — nothing breaks. Once set, `https://ebutechglobal.com/track?code=…`
opens the app directly on that booking.

**New probe endpoint:** `POST /api/health` → `{ status, method, ok }`. The app's
in-app diagnostics needed to prove a POST reaches the API; it used to probe
`/api/client/auth/register`, which spent the real sign-up rate limit and could
lock a user out of registering after a few runs.

**App side (already wired):** `src/deepLinks.ts` resolves
`ebutech://booking/<code>`, `ebutech://pay/<code>`, `/track?code=` and
`/booking/<code>` to the booking screen, validating the reference shape and
deliberately ignoring the Google OAuth callback. Payment itself opens in an
in-app browser sheet (SFSafariViewController / Chrome Custom Tabs), so the
customer never leaves the app.

---

## NEW-18 · Worker profile photo + richer `auth/me` — ✅ built

For the app's rebuilt worker section (profile picture, proper account area).

**New endpoint**
```
POST /api/worker/me/photo   (protectWorker, multipart/form-data, field "photo")
  → { status, data: { worker } }
  JPG / PNG / WEBP only, 5MB max. 400 on a bad type or oversize file.
```
The image is public by design — the client sees it on the tracker before opening
their door, which is the biggest trust signal in the journey — so it uses the
same public delivery as booking attachments, not the signed-URL path identity
documents use. SVG is rejected (it can carry script). On the disk fallback the
extension comes from the mime map, never from the uploaded filename. Replacing a
photo deletes the previous asset (Cloudinary id kept in a `select:false` field).

**`GET /api/worker/auth/me` now returns more** — same `worker` shape as above:
```jsonc
{ id, fullName, workerNumber, profession, state,
  email, phone,            // new
  verificationCode,
  photoUrl,                // new (null until they upload one)
  rating, jobsCompleted,
  emailVerified,           // new
  createdAt }              // new
```
Additive only; nothing was removed, so older builds keep working.

**Already existed, confirmed working:** the client push on payment request
(`{ type: 'payment_requested', code }`, generic body) fires from
`requestPayment`. The app validates that payload and routes it to the booking
screen, where the in-app Pay sheet lives — so a customer taps the notification
and pays without ever touching a link in an email or SMS.

---

## NEW-19 · Client profile photo — ✅ built

The app's client account gained a profile picture, so it needs the same upload
path the worker already had.

**New endpoint**
```
POST /api/client/me/photo   (protectClient, multipart/form-data, field "photo")
  → { status, data: { client } }
  JPG / PNG / WEBP only, 5MB max. 400 on a bad type or oversize file.
```
Same parser as the worker's (`middleware/avatarUpload.js` now exports both
`uploadWorkerAvatar` and `uploadClientAvatar`; only the Cloudinary folder
differs). SVG stays rejected, and on the disk fallback the extension comes from
the mime map rather than the uploaded filename.

`avatarUrl` was already on the client and already returned by `clientView` — it
is set from Google's `picture` at sign-in. This endpoint lets a client set one
themselves, and an uploaded photo now replaces a Google one.

**Field note:** `avatarPublicId` (new, `select:false`) holds the Cloudinary id so
replacing a photo can clean up the previous asset. It is never sent to a client.

**Bug fixed at the same time (worker side):** `photoPublicId` / `avatarPublicId`
are `select:false` and neither `protectWorker` nor `protectClient` asks for
them, so reading the id straight off the in-memory document always returned
`undefined` and the "delete the replaced image" cleanup silently never ran —
every replaced avatar was orphaned in Cloudinary. Both controllers now fetch the
previous id explicitly before overwriting it.

---

## Every uploaded image is now reduced server-side — ✅ built

Anything that reaches Cloudinary through `attachUploads()` — worker photos,
client photos, service-request attachments, application documents — is resized
and re-compressed **on the way in**, and the reduced file is what gets stored.
There is no derived URL to build: `url` / `avatarUrl` / `photoUrl` point at the
smaller asset exactly as before.

```
raster images   longest edge ≤ 1600px, quality auto:good   (c_limit — never upscales)
avatars         longest edge ≤ 800px                       (shown at 96px)
HEIC / HEIF     re-encoded to JPEG                          (iPhone default; most browsers can't render it)
PDF, SVG        untouched
```

**What the app should change:** nothing is required. Two notes worth having:

1. A photo the app uploads comes back **smaller than it sent** — typically 85–95%
   smaller for a phone camera file. If the app caches or compares byte sizes,
   the number it gets back from the API will not match what it uploaded.
2. The 5MB cap on `POST /api/worker/me/photo` and `POST /api/client/me/photo` is
   unchanged and still enforced before the resize, so the app should keep its
   own client-side check. Shrinking on the device before upload is still worth
   doing — it saves the user's data, which the server-side resize cannot.

`file.storedBytes` / `file.storedFormat` are recorded alongside the original
`size` where a model keeps them, so it is possible to see what a resize saved.

---

## Worker applications: references, record, search — ✅ built

**New field: `applicationRef`** (`EBA-XXXXXXX`). Generated at submit and
returned to the applicant:

```
POST /api/careers/apply
  → { status, message, data: { id, status, reference: "EBA-7K3M9QP" } }   // reference is new
```

It also goes in the applicant's confirmation email. **It is not the worker
number.** `Worker.workerNumber` (`EBW-…`) is half of the worker portal login,
paired with a PIN — never print, email or display it. `EBA-…` is the safe,
quotable handle for an application.

**Also new on the application:** `stateOfOrigin` (distinct from
`stateOfResidence`, both now on the record) and `priorApplications` (how many
applications this email had already submitted — admin-facing only, never
returned to an applicant).

**Age is enforced server-side:** an applicant under 18 gets a 422. The browser
also blocks it on step 1, but the endpoint takes a plain multipart POST from
anywhere, so the control has to live on the server.

**Admin search got smarter** on both `GET /api/admin/applications` and
`GET /api/admin/workers`: a multi-word term is now ANDed across name fields, so
searching a person's FULL name works — it previously returned nothing, because
the name is stored in two fields and neither contains the whole string.
Applications also match on `applicationRef` (exactly, when the term is a
reference); workers now match on `workerNumber`.

**New endpoint — the printable record:**

```
GET /api/admin/applications/:id/record        (protect)
  ?download=1   save as a self-contained file
  ?reveal=1     show the identity number in full — MAIN ADMIN ONLY, audited
  → text/html   (a complete A4-ready document; Cache-Control: no-store)
```

**Identity data is now masked by default everywhere it is displayed**, main
admin included — `GET /api/admin/applications/:id` returns
`identity.idNumber` masked with `identity.idNumberMasked: true` and
`identity.canReveal`. It used to return the plaintext to a full admin. Nothing
is lost: a main admin gets the number from the record with `?reveal=1`, which
writes to `accessLog` with `category: 'idNumberReveal'`.

**Nothing here affects the app** — worker applications are a website flow. It
is documented because the app's admin-facing surfaces read the same fields, and
because the `EBA-…` / `EBW-…` distinction matters anywhere either is displayed.

---

## Worker payout accounts — ✅ built · ⚠️ THE APP NEEDS THIS SCREEN

Approved workers now tell EBUTECH where their money goes. The website portal
has the screen; **the app does not yet, and a worker who only uses the app
currently has no way to get paid.** This is the contract to build against.

**Bank details are never collected on the application form** — only after
approval, from a worker who has a worker number and can sign in. Most
applicants are not hired, and holding the bank details of people we have no
relationship with is a liability bought for nothing.

### The endpoints

```
GET  /api/worker/payout          (protectWorker)
  → { data: { payout, paystackReady } }

GET  /api/worker/payout/banks    (protectWorker)
  → { data: [ { name, code, slug } ] }        // the worker PICKS; never types

POST /api/worker/payout/resolve  (protectWorker, 20 / 15 min)
  { bankCode, accountNumber }
  → { data: { accountName, matchesYou } }      // saves NOTHING
  422  the number is not 10 digits, or the bank cannot find that account
       — the WORKER's to fix, so it is right to point at their input
  429  we are being rate-limited; tell them to wait a minute
  503  OUR problem (Paystack key rejected, business not activated, provider
       down). NEVER tell the worker to check their account number on a 503 —
       they will retype a correct one until they give up on being paid.

POST /api/worker/payout          (protectWorker, 20 / 15 min)
  { bankCode, accountNumber, pin }
  → { message, data: { payout } }
  401 wrong PIN · 422 bad account · 502 provider failure
```

`payout` is:

```jsonc
{
  "status": "not_started|pending_review|verified|on_hold|rejected",
  "country": "NG", "method": "bank_transfer_ng",
  "bankName": "Zenith Bank",
  "accountLast4": "6789",
  "accountName": "OKONKWO CHIDI EMEKA",  // what the BANK said, not what they typed
  "holdUntil": "2026-09-02T10:00:00Z",   // null unless a hold is running
  "verifiedAt": "…", "updatedAt": "…",
  "isSetUp": true
}
```

The full account number and the provider token are **never** returned.

### Three things the app must not skip

1. **Resolve before save, and show the name.** A ten-digit NUBAN with one
   transposed digit is a valid account belonging to a stranger, and a transfer
   to it is gone. The worker has to SEE the account holder's name and confirm
   it. Do not build a form that saves straight from the number.
2. **Editing the number after a name comes back invalidates that name.** Clear
   `accountName` on any edit and make them check again, or the screen shows a
   name they agreed to for an account they no longer typed.
3. **A save costs the PIN**, and the server re-resolves regardless of what the
   client sends — a name in the request body is ignored.
4. **Show the server's `message`, and never a generic.** Every failure here
   carries one, and the difference between "check your account number" and
   "this is our problem, not yours" is the difference between a worker fixing
   it in ten seconds and a worker giving up. If a response ever arrives with no
   `message`, show the HTTP status rather than swallowing it.

### Behaviour to render

- A save always starts a **48-hour hold**: payout runs skip the worker, and
  they get an email and an SMS. Show `holdUntil` and say why — being paid late
  without knowing the reason is worse than the delay.
- `pending_review` means the account name did not look like theirs. Not
  rejected (family accounts are legitimate) — a human is checking. Say so.
- **No amounts anywhere on this screen.** It is about where money goes, never
  how much (standing rule 3). Earnings stay on their own screen, in USD.

### Admin side

```
PATCH /api/admin/workers/:id/payout   { action: 'approve'|'reject'|'release', note }
  release is MAIN ADMIN only — it lifts the 48-hour hold early.
GET   /api/admin/workers/:id/record   ?download=1  ?reveal=1 (main admin, audited)
```

`GET /api/admin/workers` now returns `payout` on each row, and matches
`workerNumber` in `search`.

---

## Worker portal (website) rebuilt to match the app — ✅ built

`/worker` and `/worker/dashboard` were a dark-only, single-page job list. They
are now a small SPA that mirrors the app's worker section screen for screen:
Home (what to do right now), Jobs, Earnings, Account, and the EBUTECH ID card.

**No new API surface** — it is a pure client of endpoints that already existed
(`/api/worker/auth/me`, `/jobs`, `/jobs/:id/*`, `/earnings`, `/me/photo`) plus
`/api/app-config` for support and legal links, so no URL is hardcoded.

**Files:** `public/portal.css` (design tokens + components, light and
dark), `public/worker-dashboard.{html,js}`, `public/worker-login.html`.

**Behaviour worth knowing:**
- Light theme matches the app; a dark theme is available and the portal follows
  the device by default. An explicit choice is stamped on `<html data-theme>`,
  persisted in `localStorage.ebutech_worker_theme`, and applied before first
  paint so there is no flash.
- Responsive: bottom tab bar on phones, left rail from 900px up.
- Money shown to a worker stays USD only. `workerEarnings` also returns
  `totalValueGeneratedNaira*`; those are payout-engine internals and the portal
  deliberately never renders them.
- The zero-amount completion bug that was fixed in the app was still live here:
  the old check was `amount >= 0`, so an empty box (`Number('') === 0`)
  completed the job at ₦0. It now requires a positive amount and confirms the
  figure before sending.

---

## NEW-20 · Notification preferences — ✅ built

Both sides can now choose what they are notified about, and the choice is
enforced **at send time in `utils/push.js`**, not merely remembered in the app.

```
PATCH /api/client/me/notifications   { jobUpdates?, payments?, offers? }
PATCH /api/worker/me/notifications   { newJobs?, payouts? }
  → { status, data: { client | worker } }
```
Only the keys sent are changed, so one toggle cannot clobber another device's
change. `notificationPrefs` is now returned by `auth/me` on both sides, with
defaults spelled out — an account created before the field existed reads as
"everything on", never as "everything off".

**What each switch covers** (by push `data.type`):
| Switch | Types |
|---|---|
| client `jobUpdates` | `worker_assigned`, `job_accepted`, `worker_en_route`, `worker_arrived` |
| client `payments` | `payment_requested`, `payment_confirmed` |
| client `offers` | `offer` (nothing sends this yet; **off by default**) |
| worker `newJobs` | `job_assigned` |
| worker `payouts` | `payout_processing`, `payout_paid` |

**Deliberately not suppressible:** `job_cancelled`. A worker may already be
travelling to an address that no longer wants them. A preference must not be
able to swallow that.

**Subtlety worth keeping:** a client's phone usually holds *two* registrations
for the same booking — the account-wide one and the booking-scoped one. Turning
a category off drops both for that device, or the duplicate still arrives and
the switch looks broken. Booking tokens that do **not** belong to the account
still receive it: those are signed-out devices someone shared the booking with,
and they have no preference to express.

---

## NEW-21 · "Send me the same professional as last time" — ✅ built

The highest-value client feature in this sector, built as a **request, not a
booking**. EBUTECH assigns every job by hand (there is no auto-assign), and the
requested person may be busy, off-duty or in another state — so this records
who the client asked for and surfaces it to whoever assigns.

**How it works, end to end**
1. On a *finished* booking the app shows "Book <name> again" instead of "Call".
2. That opens the booking form with `?repeatFrom=<that booking's code>`, and a
   banner that promises only "we'll try to send them".
3. The form posts `repeatFromCode` alongside the normal fields.
4. The server resolves it (`resolvePreferredWorker`) and stores
   `preferredWorker { id, name, fromCode, requestedAt, honoured }`.
5. The admin dashboard shows **"Client requested: <name> — assign them if they
   are free"** on the inquiry, so a human can honour it.
6. `assignWorker` sets `honoured` true/false, which is what makes "how often do
   we actually manage it" answerable later.

**Why it takes a booking code and not a worker id** — this is the part to keep
if the feature is ever rewritten:
- No worker id is ever exposed to a client, so none can be guessed at.
- Ownership is inherent: the code must belong to a booking made with the same
  phone (last 10 digits) or email, so nobody can request a professional they
  have never worked with, and it cannot be used to probe which workers exist.
- It is impossible to express "assign me worker X" for an arbitrary X, which is
  what would turn this into a targeting tool.

Anything that fails a check returns null **silently** and the booking proceeds
normally — the response must not become an oracle, and a bad preference must
never cost someone their booking. Workers who have left (`isActive: false`) or
been deleted cannot be requested.

---

## Worker-section audit — fixes

**The profile photo was invisible on the website (root cause: CSP).** The photo
uploaded from the app was stored correctly, returned correctly by
`/api/worker/auth/me`, and rendered correctly by the portal — and the browser
refused to paint it, because `imgSrc` in the Helmet CSP did not include
Cloudinary. The mobile app has no CSP, which is why it looked like an app/web
inconsistency rather than a header problem. `imgSrc` now allows
`https://res.cloudinary.com` (all uploads) and `https://lh3.googleusercontent.com`
(Google avatars). Nothing else in the policy was loosened — `script-src`,
`connect-src 'self'`, `frame-ancestors 'none'` and `object-src 'none'` are
unchanged, and that is asserted in the check script.

**If image hosting ever moves, this list has to move with it**, or photos go
blank again with no error anywhere in the logs.

**Portal notification switches** now exist on the Account view, matching the
app, calling `PATCH /api/worker/me/notifications`. A failed save puts the
switch back rather than lying about the state.

**Other portal fixes:** a background refresh no longer wipes a half-typed
arrival code or amount (it preserves values, caret and focus across the
re-render — the code is typed at a client's door, often after switching apps to
read it); a failed earnings load says so and offers a retry instead of sitting
on a loading skeleton forever; a double-tap can no longer stack two
confirmation sheets and leave the page scroll-locked; and the view no longer
scroll-jumps to the top on every background refresh.

---

## Customer account (website) rebuilt — ✅ built

`/account` was four plain panels (bookings, profile, addresses, security) on the
marketing stylesheet. It is now a small SPA on the **shared** `public/portal.css`
— the same design system as the worker portal — so both signed-in areas of the
site match the app.

**No new API surface.** It is a pure client of endpoints that already existed:
`/api/client/auth/me`, `/api/client/bookings`, `/api/client/me` (+ `/photo`,
`/notifications`), `/api/client/addresses/*`, `/api/contact/track/:code`, and
`/api/app-config` for support/legal so no URL is hardcoded.

**What it gained over the old page:** a Home view leading with the live booking;
a real booking detail (journey timeline, the professional's photo, rating and
EBUTECH ID, payment state and receipt); profile photo upload; notification
switches; account deletion behind a type-DELETE confirmation; "Book <name>
again"; invite; dark/light theme; and addressable views so back and refresh land
where the customer was.

**`?repeatFrom=` now works on the website too.** The account's "Book X again"
link carries a previous booking code into `/book-a-service`, and `script.js`
validates it and forwards it as `repeatFromCode`. Without that the button would
have been a dead end on the web while working in the app.

**Note for the next session:** `worker-portal.css` was renamed to `portal.css`
and is now shared. If you add a component used by both areas, put it there; if
it is specific to one, keep it out.

---

## Service catalogue: audience scoping is now DATA, and services can be remote

Two changes to the catalogue, both driven by the same problem: things that
should have been admin-editable were baked into code, so adding a category in
the admin panel did not do what an admin reasonably expects.

### What was broken

A category added in the admin panel appeared on **no** audience page. Which
categories showed on `/residential`, `/commercial` and `/institutions` came from
a hardcoded list of category **names** in `utils/segmentRules.js`, rendered into
the page as a `data-allowed` attribute. A new category was in none of the three
lists, so it was filtered out of all three forms. "Web Development" was added
and simply never appeared.

The rule also existed twice: `utils/serviceFilter.js` on the server, and a
hand-copy of it in `public/script.js` (the browser cannot `require` a Node
module). Two copies of one rule is two things to keep in step.

### What it is now

`ServiceCategory.segments: string[]` — any of `residential`, `commercial`,
`institutions`. **An empty array means every audience**, and that default is the
fix: a new category is visible by default rather than invisible by default.

```
GET /api/services/tree                      → everything (unchanged)
GET /api/services/tree?segment=residential  → scoped to that audience
```

The server now applies **both** filters — the admin's category scoping and the
service-name keyword rules — and drops categories left empty. `public/script.js`
no longer contains a copy of anything. An unknown or missing `segment` returns
the full tree: a form showing too much is a bad form, a form showing nothing is
a broken one.

A boot migration (`utils/ensureCatalogueSegments.js`) copies the old hardcoded
lists onto the existing categories so nothing moves on the live site, and only
writes to categories that have never been scoped — it cannot overrule an admin
later. `utils/segmentRules.js` is kept **only** as the migration's input; it is
no longer consulted at request time.

### Onsite vs remote

```
ServiceCategory.deliveryMode   'onsite' | 'remote'              default 'onsite'
Service.deliveryMode           'inherit' | 'onsite' | 'remote'  default 'inherit'
```

A service resolves to its own mode if it sets one, otherwise its category's.
So an admin marks *Web Development* remote and every service under it follows,
and a single service can break ranks in either direction without needing a
category of its own. One helper owns the rule: `utils/deliveryMode.js`.

**The catalogue tree now carries the resolved answer**, so no client re-derives
it:

```jsonc
{
  "_id": "...", "name": "Web Development",
  "segments": [],                 // [] = every audience
  "deliveryMode": "remote",
  "isRemote": true,
  "services": [
    { "_id": "...", "name": "Website build",
      "deliveryMode": "inherit",  // raw setting, for the admin panel
      "isRemote": true }          // resolved answer, for everyone else
  ]
}
```

## Remote jobs: what the app must do differently

`POST /api/contact` stamps **`isRemote`** onto the booking at creation and it is
**never recomputed**. An admin re-classifying a category next month must not
rewrite the rules of a job already in flight — a worker halfway through an
on-site job must not find the arrival step gone, and a client expecting someone
at their door must not suddenly be told nobody is coming.

Both sides are told which kind of job they are looking at:

- `GET /api/worker/jobs` / `jobView` → `isRemote`, `startCodeSent`
- `GET /api/contact/track/:code`     → `isRemote`

### The lifecycle

```
on site   assigned → en_route → arrived → in_progress → completed → …
remote    assigned →                      in_progress → completed → …
```

| Endpoint | On a remote job |
|---|---|
| `PATCH /api/worker/jobs/:id/accept` | **Also issues the client's start code** and sends it by SMS + email + push. Idempotent: accepting twice does not invalidate a code the client is already holding. |
| `PATCH /api/worker/jobs/:id/on-my-way` | **409** — "there is nowhere to travel to". |
| `PATCH /api/worker/jobs/:id/arrived` | **409** — "ask the client for their start code instead". |
| `POST /api/worker/jobs/:id/validate` | Allowed from stage `assigned` once the code has been issued (rather than from `arrived`). Same 6-digit body, same 5-attempt cap, same clearing of the plaintext on success. |
| `POST /api/contact/track/:code/arrival-code` | Available once the worker **accepts** rather than once they arrive. Identity check (email/phone on the booking) is unchanged. |

So the worker's flow is exactly what you'd expect on a job with no journey:
**Accept → enter the client's code → Job done.**

### Security note — unchanged, and load-bearing

The start code is the arrival code doing the job it was always really doing:
proving the **client** agreed work could begin. The worker holds the tracking
code but never the client's code, so they cannot start (and so cannot bill for)
a job the client has not started. `CLAUDE.md` rule 4 applies verbatim — the code
must never appear on `GET /api/contact/track/:code`.

Push copy for remote jobs carries no code, no client detail and no worker name,
same as everywhere else (rule 5). Verified by the check script.

### Calling the worker

No new endpoint needed: `GET /api/contact/track/:code` already returns
`assignedWorker.phone` alongside name, profession, rating and photo. Remote
clients need it surfaced prominently rather than fetched differently.

---

## The job thread (client ↔ assigned professional)

Async messaging attached to one booking. Built for remote jobs — a web build is
mostly conversation — but available on every job, because "what does the gate
code look like" is worth having a record of on any of them.

**Why async REST and not a live messenger.** Plain documents, polled. A two-week
web build is asynchronous by nature; nobody is waiting on a typing indicator.
This way one set of endpoints serves the app and the website with no websocket
infrastructure to run on Render. Real-time can be layered in front later without
changing the data.

**Why it exists at all, commercially.** Give remote work only a phone number and
the relationship moves to WhatsApp on day one. EBUTECH then has no record of
what was agreed when a client disputes it, and does not see the next job.

### Endpoints

```
worker  GET  /api/worker/jobs/:id/messages?after=<messageId>
        POST /api/worker/jobs/:id/messages          { body }

client  GET  /api/client/bookings/:code/messages?after=<messageId>
        POST /api/client/bookings/:code/messages    { body }
```

`after` takes the last message id you hold, for cheap polling. Reading a thread
marks the other side's messages read. Bodies are trimmed, required, and capped
at 2000 characters.

The client `GET` also returns what the UI needs around the thread:

```jsonc
{ "data": {
    "messages": [ { "id": "...", "from": "worker", "body": "...",
                    "authorName": "Chidi O.", "createdAt": "..." } ],
    "canSend": true,                       // false before assignment / once closed
    "worker": { "name": "...", "profession": "...", "phone": "..." }
} }
```

### Authorisation — the part that matters

- **worker**: worker session AND the job is assigned to them.
- **client**: client session AND the booking matches their account by the same
  rule `GET /api/client/bookings` uses (account email, or a *verified* phone).

Deliberately **not** the booking's tracking code. The assigned worker is given
that code, so a thread gated on it is a thread the worker can write both sides
of — which is not evidence of anything. A booking that is not on your account
returns **404, not 403**, so this cannot be used to discover real booking codes.

**Guests have no thread.** Someone who booked without an account still gets the
worker's phone number on the tracker, and the UI invites them to create an
account. Same line Bolt and Uber draw, for the same reason: there is nobody to
attribute an anonymous message to.

Threads are read-only once a job is `closed` or `cancelled` — a finished job is
a record, not a channel. The history stays readable.

### Notifications

New type `job_message`, mapped to a new **`messages`** preference on both sides:

```
client.notificationPrefs  { jobUpdates, payments, messages, offers }
worker.notificationPrefs  { newJobs, payouts, messages }
```

Its own switch rather than folded into `jobUpdates`/`newJobs`: someone who muted
progress pings still wants to know the person doing their job asked a question,
and turning down *new work* is not the same as ignoring the client you are
already working for. Both default to true and are enforced at send time in
`utils/push.js`, so the app needs a toggle for them.

Push copy carries no message text, no client name and no worker name — only
`{ type: 'job_message', code | jobId }`, per rule 5. Verified by the check script.

### Unread badges

Both list endpoints now carry a count, computed in one aggregate rather than a
query per row, and degrading to no badge rather than failing the list:

```
GET /api/worker/jobs      → each job has `unreadMessages`
GET /api/client/bookings  → each booking has `unreadMessages` and `isRemote`
```

### POST /api/contact — address and property type are now conditional

A remote job has no address for anyone to attend and no property to have a
type, so demanding them would be asking a client to describe a house nobody is
going to visit.

The service is now resolved **before** the rest of the form is validated, and:

| Field | On-site | Remote |
|---|---|---|
| `address` | required, 5–300 chars | optional, omitted if blank |
| `propertyType` | required, from the allowed list | optional |
| `state` | required + region-gated | required, **not** region-gated |

The region gate is skipped for remote work because "do we have someone in Yobe"
is the wrong question to refuse a website build over. Format validation in
`middleware/validators.js` is unchanged for values that ARE sent; presence is
enforced in the controller, which is the only place that knows what was booked.

`ContactInquiry.address` / `.propertyType` are `required` functions keyed on
`isRemote` to match. Anything rendering a booking should expect them absent on
remote jobs — the admin dashboard and the new-request email show
"Remote — delivered online" rather than a blank.

### Website UI for remote jobs and the thread

**Client account** (`public/account-page.js`): the progress tracker drops the
two travel steps on a remote booking (five steps, not seven) and says why; the
worker's ID box drops the "ask to see this before you let anyone in" warning,
which is nonsense when nobody is coming; and every booking gained a message
thread under the professional's card, polled every 20s while the booking is
open and never over a message being typed.

**Worker portal** (`public/worker-dashboard.js`): a remote job shows
**Accept → 6-digit start code → Job done**, with no travel buttons and no QR
scan (a QR exists so a worker can scan rather than type at a client's gate).
The address rows become "Remote — delivered online · client in <state>". Each
job card carries a collapsed Messages button with the unread count.

Thread styling lives in `public/portal.css` (`.thread`, `.msg`) and is shared
by both, so the two people reading one conversation are reading the same thing.

**Two bugs found while building this, both worth knowing about:**

1. `account-page.js` boot set `state.view`/`state.param` and rendered directly
   instead of going through `go()`, so a booking opened from a link, a bookmark
   or a refresh skipped everything `go()` loads on arrival. Arrival work now
   lives in `enterView()`, which both paths call.
2. The worker portal's `placeLine` fix: a remote job rendered a bare ", Imo" on
   the home screen, because the address line concatenated around a comma
   instead of joining what exists.

---

## Professions: admin-managed, and they adapt to the job booked

### What was broken

Professions were hardcoded in **four** places, in three different vocabularies:

| Where | Vocabulary | Example |
|---|---|---|
| `models/Worker.js` | plural | "Plumbers" |
| `models/ProfessionalApplication.js` | singular | "Plumber" |
| `public/admin-dashboard.js` (workers filter) | plural | "Plumbers" |
| `public/admin-dashboard.js` (applications filter) | singular | "Plumber" |

An applicant chose "Plumber", was approved, and had to be written into a worker
record whose enum only accepted "Plumbers" — two lists that could never
validate the same string. And none of them had anything for software work,
which is why adding Web Development to the catalogue left applicants with no
profession to apply under.

### What it is now

One `Profession` collection, each linked to the service categories it covers.

```
GET /api/professions                    active roles
GET /api/professions?forApplication=1   roles currently open to new applicants
GET /api/professions?category=<id>      roles covering that category
```

```jsonc
{ "_id": "...", "name": "Frontend Developer",
  "categories": ["<serviceCategoryId>"],   // what it covers
  "showOnApplication": true,               // offered to new applicants
  "isActive": true }
```

Seeded on boot from all three old lists, with the plurals recorded as aliases
so existing worker records still resolve. **The enums are gone** — a list
compiled at deploy time would reject a role an admin added this morning.

`showOnApplication` is separate from `isActive` on purpose: "we have enough
drivers" closes the role to new applicants without orphaning the drivers
already on the books. Deleting a profession any worker still holds is refused
for the same reason.

### Workers hold more than one

```
Worker.profession    string   the primary  (unchanged)
Worker.professions   string[] every other trade they cover  (NEW)
```

`GET /api/worker/auth/me` now returns `professions` too.

### The client sees the profession that fits the job

At assignment, `utils/professionForJob.js` picks the profession the worker
holds that covers the booking's category, and stamps it on
`assignedWorker.profession`. **The app needs no change for this** — it already
reads that field. An electrician who also does solar, assigned to a solar job,
reaches the client as a Solar Engineer.

**The limit is deliberate and load-bearing.** The label is only ever drawn from
what the worker actually holds — never derived from the category. Deriving it
would read better and would present anyone as qualified in whatever was booked,
on a platform whose promise is verified workers doing electrical work in
people's homes. An electrician sent to a solar job is shown to the client as an
electrician. The upgrade path is in the data: give them the Solar Engineer
profession when they earn it and the label follows.

Stamping (rather than resolving on read) also keeps history honest: it records
how someone was presented on *that* job, even if their professions change later.

---

## EBUCHAT: conversation list endpoints

An inbox needs one call, not one call per booking.

```
GET /api/client/conversations
GET /api/worker/conversations
```

```jsonc
{ "data": [{
    "id": "EBU-AAA111",        // client: booking code. worker: job id.
    "code": "EBU-AAA111",
    "jobId": "…",
    "service": "Website build",
    "category": "Web Development",
    "stage": "in_progress",
    "isRemote": true,
    "counterpart": { "name": "Chidi Obi", "profession": "Frontend Developer", "phone": "…" },
    "lastMessage": { "body": "…", "from": "worker", "createdAt": "…" },
    "unread": 1,
    "canSend": true,           // false once closed/cancelled, or 4h after completion
    "closesAt": "…",           // when the 4h window shuts; null if no clock is running
    "updatedAt": "…"           // sort key
}] }
```

`id` is deliberately whichever key that side's thread endpoints already take —
the client addresses a thread by booking code, the worker by job id — so a row
can be opened without a second lookup.

Two aggregates total (last message, unread counts), not a query per row.
Bookings with no assigned worker are excluded: there is nobody on the other end,
so it would be a row you cannot open. Closed jobs — and jobs whose four-hour
window has run out (NEW-22) — stay listed but come back `canSend: false`, so the
UI can say so before someone types.

Scoped by the same rule as the bookings list. An account with no email and no
*verified* phone matches nothing rather than everything.

---

## Payment system audit

Traced complete → invoice → Paystack → webhook → paid. The flow is sound; one
gap found and closed.

**What was already right.** The webhook verifies an HMAC-SHA512 signature over
the raw body with a timing-safe compare, and the raw body is preserved for it
(`app.js` skips the JSON parser for that path only). It is idempotent — a job
already `paid` returns immediately, so a replay cannot move the timestamp or
reissue the receipt number. The charged amount comes from `job.quotedAmount`,
set by the worker on completion and never from anything a client sends.
Completion requires a positive amount under ₦100,000,000, and the stage guard
prevents completing twice. A gateway failure does not roll back a job that
really was done — the worker is told an admin will follow up.

**The gap.** The webhook matched a job by reference and marked it paid without
comparing the amount that actually arrived to the amount invoiced. The
virtual-account path already matches on exact amount, and Paystack fixes the
total on a checkout link — but "should never happen" is not a control, and this
is the one place in the product where being wrong loses EBUTECH money directly.
A shortfall is now refused and logged at error level for an admin to reconcile;
an overpayment still settles the job, so a client who paid too much is not left
stuck. An unmatched reference now logs the amount and customer code, so an
unreconcilable payment leaves a trace instead of a bare warning.

Verified by `scripts/check-payments.js` — 20 checks covering forged and
unsigned webhooks, replays, irrelevant event types, under/exact/overpayment,
invalid amounts at completion, double completion, gateway failure, and that no
worker identity reaches the payment request (rule 3: money goes to EBUTECH).

---

## EBUCHAT is now the same surface on all four clients

One conversation, four places it can be read: the app's client side, the app's
worker side, the website account, and the website worker portal. All four now
call the same two endpoints (`/messages` for a thread, `/conversations` for the
inbox) and, on the website, are laid out by the same `portal.css` rules —
`.chat-list` / `.chat-row` for the inbox, `.chat-screen` / `.chat-body` /
`.msg` / `.chat-composer` for a conversation.

**What changed in the worker portal.** It was the last surface still using the
older thread collapsed inside each job card. That thread worked, but it lost the
argument for space: a job card is what a worker opens between jobs to hit the
stage buttons, and a long conversation pushed those buttons off the bottom of
the phone. The card now carries a link — *Message Ada*, with an unread badge —
and the conversation itself is a full-height view reached from it or from
**Account → EBUCHAT**.

Behaviours worth knowing, because the app should match them:

- **The inbox loads with the dashboard**, not when EBUCHAT is opened, so the
  Account row can say "3 unread messages" before anyone taps in. It is one
  request either way.
- **The counterpart is the client**, and the client's name and phone are not on
  the thread endpoint — they come from the inbox row, falling back to the job.
  So a conversation opened straight from a job card fetches the inbox too.
- **Polling is 12s, and only while the conversation is on screen.** It is
  skipped outright while the composer holds text: re-rendering underneath
  someone mid-sentence would lose what they wrote. The background dashboard
  refresh preserves the composer for the same reason (`KEEP_INPUTS`).
- **The composer clears only after the message is stored.** On failure the text
  is put back and focus returns to it. A chat that eats a message on a bad
  connection is worse than one that fails loudly.
- **A closed job keeps its conversation** as a record and says so, rather than
  hiding it — `canSend: false` from the inbox drives that.
- **Views that hang off a tab keep that tab lit.** EBUCHAT and the ID card are
  both reached from Account, so Account stays selected inside them.

Verified in a browser at 420px against a worker stub: the unread count on the
Account row without opening EBUCHAT, inbox ordering and badges, the closed
marker, the header showing the client (not the worker), client messages not
rendered as the worker's own, the call button, the composer clearing the bottom
tab bar, send appending and clearing, and the old collapsed-thread markup being
gone from job cards. No horizontal overflow.

---

## EBUCHAT round two: what a chat actually has to do

The first build worked and looked like a form with bubbles drawn on it. This
round fixes what was wrong and adds what was missing.

### The send button had no icon

`.chat-send` had no `svg` size rule, so the arrow — an inline `<svg>` with a
viewBox and no dimensions, which has no intrinsic size and collapses to nothing
as a flex item — rendered as an empty gold circle. Every other icon on the site
is sized by its own component rule and this one was simply missing.

Worth stating because the browser check *passed*: it asserted the button
existed. Existence is not the property that matters for an icon. The chat checks
now measure rendered geometry.

### Photos on both sides

`counterpart.photoUrl` on both conversation lists, and on both threads
(`worker.photoUrl` for the client, a new `client` object for the worker). One
key name whichever side you are on — the server normalises `Worker.photoUrl`
and `Client.avatarUrl` into it, so no client has to know which side it is
drawing. Batched (one query per inbox) and best-effort: a face is a nicety and
nobody should lose their messages because a photo query failed.

A booking placed by someone with no account has no photo, which is correct —
initials, because there is no profile behind it.

**The photo sits over the initials rather than replacing them**, on all four
clients, so a broken or slow image degrades to initials instead of an empty
circle.

### The worker thread is now self-sufficient

`GET /api/worker/jobs/:id/messages` returns `canSend` and a `client`
object alongside the messages, mirroring what the client side already returned.
It used to be read out of the inbox, so a conversation opened straight from a
job card had a header with no name in it until a second request happened to
land. The app's `workerApi.messages` type changed with it (`WorkerThread`).

### A conversation takes the whole screen

On a phone the top bar and the tab bar go while a conversation is open. It is a
place you are *in*, not a page you are reading, and every app that does this
well gets out of the way. The back button in the chat header is the way out.

### The keyboard

**This is the one worth copying carefully.** On iOS the layout viewport does not
shrink when the keyboard opens — the visual viewport scrolls underneath it. So
`100dvh`, or `position: fixed; bottom: 0`, describes an area that is no longer
visible, and the composer ends up under the keys.

The conversation is now fixed to the **visual** viewport: JS writes
`--vv-h` (height) and `--vv-top` (offsetTop) from `window.visualViewport` and
the stylesheet sizes against those. `--vv-top` matters as much as `--vv-h` —
without it the chat stays pinned to the top of the document while the visible
area has scrolled down it. A `kb-open` class drops the home-indicator padding
the keys are already covering.

The app had the same bug in a different shape: `keyboardVerticalOffset={88}`, a
hardcoded guess at one phone's notch plus header. On a taller notch the composer
sits under the keys; on an older phone it floats above them. The
`KeyboardAvoidingView` is now the outermost element of the screen, where the
offset is genuinely zero on every device.

### Desktop is two panes

The list and the conversation side by side, and EBUCHAT is the one view that
escapes the portal's 620px reading column — two panes inside it wrapped messages
after three words. Both panes are always in the markup and **CSS decides which
are on screen**: asking JS which layout it is in means a resize across the
breakpoint renders the wrong thing until something happens to re-render, and a
phone turned to landscape is exactly that resize.

### EBUCHAT moved to Bookings/Jobs

A conversation is about a booking, so that tab stays lit inside EBUCHAT rather
than Account, on all four clients. Account keeps a row too — people look in both
places, and a dead end in one is worse than a duplicate row.

**The tab badge now counts unread messages, not live bookings.** A badge should
mean "something needs you"; a count of bookings you already know about is
ambient, and a permanent "1" trains people to ignore the badge.

### Smaller things

- The composer grows with the message and sends on Enter where there is a real
  keyboard (Shift+Enter for a newline). Never on a touch keyboard — there,
  Enter is how people write a second line.
- The thread scrolls to the newest message across two animation frames. Called
  straight after a render the element is written but not laid out, so
  `scrollHeight` is stale and the newest message — the one you opened the
  conversation to read — sits half-hidden behind the composer.
- `role="log" aria-live="polite"` on the message list, and the `aria-live` that
  wrapped the *entire page* is gone: it re-announced everything on every
  background refresh.
- The desktop rail collapses to icons and remembers the choice, per portal.

### Where the shared code lives

`public/portal-chrome.js` is the JavaScript half of what `portal.css` already
did — the rail, the viewport plumbing, the composer, and the pieces a
conversation is drawn from, shared by both portals. It deliberately knows
nothing about clients, workers, jobs or bookings; anything that reads an API
response stays in the page that owns it.

Verified by `scripts/check-chat-account.js` and `scripts/check-chat-worker.js`
against the two stubs — phone and desktop, both portals.

---

## Professions: the admin screen that was missing, and what was already there

### What already worked

Worth stating plainly, because it is easy to assume none of this existed:

- **One profession list.** `models/Profession.js` replaced three disagreeing
  hardcoded lists. `GET /api/professions` is what the worker application form
  reads, so adding one puts it on that form with no deploy.
- **The contextual label.** `utils/professionForJob.js` runs once at assignment
  and stamps `assignedWorker.profession`. A worker holding four professions who
  is assigned a solar job reaches the client as a Solar Engineer, not as
  whatever is first on their record.
- **The deliberate limit.** The label is only ever drawn from what the worker
  actually holds. An electrician sent to a solar job is shown as an
  electrician. Deriving the label from the category would read better and would
  present anyone as qualified in whatever was booked — on a platform whose
  promise is verified workers doing electrical and gas work in people's homes.
  The upgrade path is in the data: give them the profession when they earn it.

### What was actually missing

**A screen.** `POST/PATCH/DELETE /api/admin/professions` existed with no UI
behind them. A profession could only be created as a *side effect* of typing a
new name into a worker's or a category's tag box — nothing could be renamed,
retired, or re-pointed at a different set of categories, and there was nowhere
to see the list at all.

It now lives on the **Services tab**, under the catalogue. Deliberately the same
screen: a profession is defined by the categories it covers, so adding "Web
Development" and then adding "Frontend Developer" to cover it is one job.

The screen offers name, the categories it covers, whether it is offered on the
worker application form, and active/inactive. Deleting warns that workers who
hold it keep it, and points at the off switch as the softer option.

Verified end to end by `scripts/check-professions-chain.js`: a profession added
through the real UI reaches `GET /api/professions?forApplication=1` and the
per-category filter, hiding it removes it from the application form, and the
four-profession contextual cases resolve correctly — including that an
electrician is never relabelled a solar engineer, and that workers stored under
the old plural labels ("Plumbers") still match.

---

## Responsive: what the measurements found

`scripts/check-responsive.js` walks the public site, both portals and the admin
panel at 360 / 390 / 768 / 1024 / 1280 / 1600, checking horizontal overflow,
elements escaping the viewport, tap-target size at touch widths, and input font
size. It replaces "it looks fine on my screen", which is not a claim anyone can
make about a product used on a cheap Android phone, a shop tablet and an office
laptop.

**The admin panel was broken between 769 and 1024** — a tablet in landscape.
The sidebar stayed a permanent 240px and the worker table ran 130px off the
right edge, taking "Add Worker" with it. The drawer breakpoint moved from 768 to
1024, and tables now scroll inside their own box rather than pushing the page
sideways (`wrapTables()`, applied by a MutationObserver so a table added later
cannot be forgotten). Admin inputs were 13.5px, which makes iOS zoom the page on
focus and leaves the toolbar off-screen; they are 16px below 1024.

**A 4px sliver in the tab bar on every phone.** The desktop rail toggle added
last round had no `display` rule at small widths, so it became a flex item
wedged to the left of Home. `.rail-toggle { display: none }` by default, shown
only in the desktop media query.

**Tap targets** under 40px: the segmented control (34px), the icon buttons
(38px) and the topbar brand link (26px) are all 40px+ now.

**The admin panel fetched its icons from unpkg.com at runtime** — one request
per icon, to a US CDN, on a panel used over Nigerian mobile data, showing
broken-image glyphs when it is slow and permanently when it is blocked. They are
inline SVG now and `https://unpkg.com` is gone from the CSP's `imgSrc`.
`scripts/admin-boot-check.js` gained a static check that every `icon('name')`
has a drawing behind it, because a missing name now renders as *nothing* rather
than a broken image — which is harder to notice, and already happened once.

**No favicon** on the worker portal, the admin dashboard or the admin login, so
those tabs showed the browser's blank default. The marketing pages and the
customer account already had one; those three now use the same asset.

---

## The chat header: a role is not a job

**The bug.** The conversation header has one subtitle slot, and the two sides
were putting different kinds of thing in it. The client's side puts the worker's
**profession** there — a role, which belongs under a name. The worker's side put
the **service booked** in the same slot, so under the client's name it read
"Backend developer", as if that were the client's job title.

They are different kinds of fact and now render differently:

| Side | Under the name | Shape |
|---|---|---|
| Client | the worker's profession | plain text, `.chat-head-role` |
| Worker | the service + booking code | briefcase icon + faint text, `.chat-head-job` |

The icon and the code are what make the worker's line read as *what this
conversation is about* rather than *who you are talking to*.

The app had the opposite of the same problem: its worker side passed no subtitle
at all, because `counterpart.profession` is undefined for a client — so the
header carried no job context. `ChatScreen` now takes a separate `job` prop
(distinct from `subtitle`, which stays a role), rendered with a briefcase.
`app/(worker)/chat/index.tsx` passes `service · code` through.

---

## Type scale: down a notch, everywhere

It read as a product designed for someone holding the phone at arm's length.
The website portals (`portal.css`) and the app (`src/theme.ts`) moved together,
because they are meant to feel like one product:

| | was | now |
|---|---|---|
| display / screen title | 29 | 25 |
| h1 | 24 | 21 |
| h2, empty title, tile value | 19 | 17 |
| body | 15 | 14.5 |
| row label | 15 | 14.5 |
| message body | 14.5 | 14 |

**Figures came down less than headings** — an ID code 38→33, an earnings total
36→31, a payment amount 30→26, an arrival code 26→23. They are what someone
squints at across a room or reads out over a phone, so they keep their presence.

**Two floors did not move, and must not:**

- **Form inputs and the chat composer stay at 16px.** Below that iOS zooms the
  page the moment the field takes focus, which leaves the form half off-screen.
- **Interactive things stay 40px tall.** That is a separate axis from type —
  shrinking the text inside a button must not shrink the button.

`scripts/check-responsive.js` enforces both, and is clean at every width after
the change.

---

## NEW: worker availability

**`PATCH /api/worker/me/availability`** `{ isAvailable: boolean }` → `{ worker }`

`GET /api/worker/auth/me` now also returns:

```jsonc
{ "isAvailable": true, "availabilityChangedAt": "2026-08-25T09:14:00Z" }
```

**This is not `isActive`.** `isActive` is EBUTECH's roster flag — "is this person
employed" — and only an admin sets it. `isAvailable` is the worker's own answer
to "can you take a job today", and only the worker sets it. Both exist on
purpose.

**It informs assignment, it does not block it.** An off-duty worker is still in
the admin's picker, sorted down and marked `OFF DUTY 3h`. EBUTECH assigns by
hand and sometimes needs to ring someone who is off and ask; a picker that hid
them would send the admin to WhatsApp.

**There is no auto-reset**, deliberately. A worker who forgets to come back on
would be silently unassignable, so instead the admin sees how long it has been
off and can act on it. That is why `availabilityChangedAt` only moves when the
value actually changes — otherwise it would measure when they last opened the
app.

**Spell the default out as `!== false`.** A worker created before the field
existed has no value stored, and `undefined` must never read as "off duty".
`utils/ensureWorkerAvailability.js` backfills at boot for the same reason: the
picker sorts available first, and Mongo ranks a missing field *below* false —
without the backfill the whole existing roster would sort underneath the people
who had gone off duty.

**In the app:** a toggle at the top of the worker's home screen. Not buried in
settings — it is the first thing they change when they finish for the day.

---

## NEW: the notification feed

Push was the only way anyone found out a job had moved, and a push that is
missed is gone — phone off, notification swiped, app reinstalled, battery dead
on the way to the job. There was no record, so "nobody told me the worker was
coming" had no answer.

```
GET    /api/worker/notifications          list + mark read   → { data, unread }
GET    /api/worker/notifications/unread   the badge only     → { data: { unread } }
DELETE /api/worker/notifications/:id
GET    /api/client/notifications          (same three)
GET    /api/client/notifications/unread
DELETE /api/client/notifications/:id
```

```jsonc
{ "data": [{
    "id": "…",
    "type": "job_message",          // matches the push payload's type
    "title": "New message",
    "body": "Your professional sent you a message.",
    "data": { "type": "job_message", "code": "EBU-AAA111" },
    "code": "EBU-AAA111",           // client side
    "jobId": "…",                   // worker side
    "read": false,
    "createdAt": "…"
  }],
  "unread": 2 }
```

### Four things to carry into the app

1. **Listing marks read; `/unread` does not.** Opening the feed *is* reading it,
   and the alternative is a badge that survives the one action that should clear
   it. `unread` on the list response is counted *before* the write, so the screen
   can still say "2 new" on the load that clears them. Use `/unread` for the
   badge — checking a badge must never be what clears it.

2. **A record exists even when the push did not go out.** Push disabled, no
   device registered, the category switched off — the row is still written,
   because a preference is about whether to *interrupt* someone, not about
   whether they may know. Turning off notifications costs you the buzz, not the
   information.

3. **`data` is the push payload.** Tapping a feed row should land exactly where
   tapping the notification would have: `code` → the booking, `jobId` → the job.

4. **The client feed is addressed like their bookings** — email, or a phone that
   has actually been *verified*. Not the phone on the booking. Loosening that
   would hand someone else's notifications to whoever claimed the number.

Written by `utils/push.js` at the moment a notification is sent, so the feed
cannot drift from what was actually sent and nobody adding a new event has to
remember a second call. Rows expire after 180 days — a feed is what you were
told recently; the booking is the archive.

**Naming, because it bit once already:** the customer account already had a view
called `notifications` — the *preferences* screen. The feed is `alerts`
(`#/alerts`). Two keys of the same name in one router object means the second
silently wins and the settings screen disappears.

Verified by `scripts/check-notifications.js` (18 checks, server) and
`scripts/check-duty-and-feed.js` (browser, both portals and the admin).

---

## Navigation: when may a tab light up?

**The rule, and it is the one every app with a tab bar follows:** a tab lights
only when the screen is INSIDE that tab's stack. A detail screen keeps its
parent lit, because that is where it lives. A screen reached from the **top
bar** is inside no tab, so it lights **none**.

The notification feed broke both halves of that at once. It was reached from the
bell but claimed the Account tab, and its back button went to Account no matter
where you had come from. Someone who opened it from Bookings was told they were
in Account, and then put there.

### What changed

| | |
|---|---|
| `TAB_FOR` / `navView` | a view missing from the map lights **nothing**. No `\|\| 'home'` fallback — undefined is a real answer. |
| Back | means back. `history.back()`, with a per-screen fallback used only when there is nowhere back to go. |
| The feed | carries its own back button, because there is no lit tab to leave by. |

`goBack()` counts its own `depth` rather than reading `history.length`: that
counts the page the person arrived from and everything before it, so on a cold
open at `#/alerts` a `history.back()` would leave the site entirely. A back
button inside a screen must never do that.

Two entry points into one screen is fine, and EBUCHAT keeps both (Bookings and
Account). The lit tab says *which section this screen belongs to*; back says
*how you got here*. Those are different facts and both are true.

### The worker portal had no history at all

Every view was in memory only, which meant three things people notice:

- **Android's back button left the site** instead of going up a screen. On a
  phone that is the most-used control there is, and a worker could be mid-job.
- **A refresh dumped them on Home.**
- **Nothing could be linked to** — not a conversation, not a job.

It has the same hash routing the customer account already had, including the
`enterView()` split: boot does not call `go()`, so without that a conversation
opened from a link renders its shell and never loads. The account page learned
that one the hard way.

### In the app

`alerts` is a sibling of `(tabs)` in the root Stack, so it is pushed **over** the
tab bar rather than inside a tab — there is no tab bar on screen to light
wrongly. It takes an `onBack` that uses `goBackOr(router, fallback)`, the same
helper EBUCHAT already used. Keep it that way: a feed screen that lives inside a
tab would have the same problem the website had.

Verified by `scripts/check-navigation.js` — every owned screen lights its parent,
the feed lights nothing, back from the feed returns to Bookings or Account
depending on which door you came through, a cold-opened feed does not leave the
site, and browser back in the worker portal goes up a screen instead of out.

---

## NEW-17 — Worker sign-in locks the account after 5 wrong PINs ✅ BUILT

`POST /api/worker/auth/login` can now answer **429** for a reason it never did
before: the *account* is locked, not the IP.

### Why it changed

A worker signs in with a Worker Number and a PIN. The Worker Number is 8
characters of `crypto.randomInt` from a 31-letter alphabet — about 8.5e11, not
guessable. The PIN is `[A-Za-z0-9]{4,12}`, and because it is called a PIN a
worker picks four digits: **ten thousand possibilities**.

The only thing in front of that was the route's per-IP limiter, 15 tries per 15
minutes — 1,440 a day from one address, so the whole space fell in under a day
from ten. Tightening the IP limit is the wrong lever: Nigerian carriers put many
real workers behind one NAT address, so a lower cap locks out workers before it
inconveniences anyone with a proxy list.

It needs a Worker Number to begin, which is a secret — but one a worker types
every shift and receives by email. Behind it sit their assigned jobs, each with
a client's **name, phone number and home address**, and the ability to mark
oneself on the way to that address.

### What the app must do

| Status | Body | App should… |
|---|---|---|
| **401** | `Incorrect Worker Number or PIN.` | as today |
| **429** | `Too many sign-in attempts. Please try again in N minutes.` | **show the message as given** — it names the wait — and do not auto-retry |

The 429 was previously only ever the per-IP limiter, which the app could treat
as "back off quietly". It now also means *this account is locked*, and the
worker needs to see why. **Show the server's message rather than a generic
one**, or a worker sits there re-entering a PIN that cannot work.

**The app already does this** — checked, not assumed. `AppError` is operational,
so `middleware/errorHandler.js` passes `message` through verbatim; `src/api.ts`
prefers `data.message` over its own `Request failed (429).`; `app/login.tsx`
renders `e.message`; and nothing in the client retries automatically. No app
change was needed. Keep it that way: a generic "please try again" here would
leave a locked-out worker retyping a PIN that cannot work for an hour.

The lockout grows with each further failure: 5 wrong → 1 min, 6 → 5 min,
7 → 15 min, 8+ → 1 hour. A **successful sign-in clears it**, so a worker who
mistypes twice in a week never accumulates their way to a lock. Setting a new
PIN through the emailed link clears it too — otherwise an attacker's guessing
would lock the real worker out of their own recovery.

### One thing that is deliberately NOT different

A Worker Number that does not exist answers **identically** to one that does —
same status, same words, and in the same time (the server spends a matching
bcrypt round on a dummy hash rather than returning early). That includes the
lockout: hammering a made-up Worker Number gets the same 429. Do not build any
app behaviour that tries to distinguish "no such worker" from "wrong PIN" — the
server will not tell you, on purpose. See rule 7 in `CLAUDE.md`.

Held by `scripts/check-worker-auth.js`, verified by re-introducing each hole.

---

## NEW-18 — the bookings list now carries the professional's face ✅ BUILT

`GET /api/client/bookings` gained two fields on each booking's `worker`:

```jsonc
"worker": {
  "name": "Chidi Obi",
  "profession": "Electrician",
  "phone": "2348019999999",
  "photoUrl": "https://res.cloudinary.com/…",   // NEW — null if they have none
  "rating": { "avg": 4.9, "count": 37 }          // NEW — null until somebody rates them
}
```

### Why

`assignedWorker` on the booking freezes name, profession and phone at
assignment time and carries neither of these. So the client's own booking list
showed **initials in a grey circle**, while the tracker one tap away showed a
photograph — the app and the site both. A client deciding whether to open their
front door wants the face on the screen they are already looking at.

Both fields are already public on `GET /api/contact/track/:code`, so this
widens no boundary. They are fetched live rather than frozen, in **one** query
for the whole page (not one per booking), and the lookup is best-effort: if it
fails the list still returns and the UI falls back to initials, exactly like the
unread-message counts beside it.

`rating` is `null` — not `{avg: 0}` — until somebody has actually rated the
worker, so a new professional shows no stars rather than a damning zero.

### What the app can do with it

Nothing is required; the fields are additive and the app renders fine without
reading them. But the website's account section now leads with them, and the app
should match: put the professional's face on the booking card, and the ETA
(already in `travel.line`) where a client can see it without opening the
booking. That number existed and was on the wire for months while being rendered
in exactly one place, two taps deep — which is the bug this pass fixed on the
site. `scripts/check-eta-ui.js` now holds it there.

---

## NEW-19 — the customer account is dark, and it shows every live job ✅ BUILT (website)

**No API change. Nothing to build on the backend.** This entry exists because
the app is a client on the same data and repeats two of the mistakes this pass
fixed on the website, and the app session cannot see that conversation.

### 1. "The" active booking does not exist — there are usually several

The website's Home rendered `liveCard(bookings.filter(isActive)[0])`. One card,
the first match. A client can easily have **an electrician on the road, a
cleaner already working in the house, and a remote developer mid-build**, all
at once — `GET /api/client/bookings` has always returned all three. Two of them
were invisible.

The fix on the website is `liveDeck()`: a horizontal snap rail, **one full live
card per active booking**, with dots and an "n of m" so a client knows to
swipe; past 760px the rail becomes a grid. One active job renders exactly as
before — no rail, no dots, no chrome for a deck of one.

**The app should check the same assumption.** Anything that reads
`active[0]`, `bookings.find(isActive)` or "the current job" is the same bug. A
`FlatList` with `horizontal` + `pagingEnabled` is the React Native equivalent
of the snap rail.

### 2. Home and Bookings must not be the same screen twice

Both website screens led with the identical hero card, and the repetition was
the first thing called out. The split now is:

| Screen | Question it answers | What it renders |
|---|---|---|
| Home | what is happening **right now** | the live deck — full cards |
| Bookings → Active | show me **my jobs** | a list; each active one is a compact card with face, stage, ETA and a progress rail |
| Bookings → Past | look one up | the same card, quiet: face, service, who, what it cost |

### 3. Two rendering bugs worth checking for in the app

Both were invisible in review and neither failed anything:

- **The Naira sign.** The self-hosted fonts shipped Google's `latin` subset,
  which does not contain **U+20A6 ₦**. Every price drew its currency symbol
  from a device fallback — a different typeface, weight and width from the
  digits beside it. The dot-below vowels Igbo and Yoruba names are written with
  (**ọ ụ ẹ ị**) are worse: they are filed under Google's `vietnamese` subset,
  so a professional called Ụchenna had one letter of their name in another
  font. The website now ships `latin` + `latin-ext` + `vietnamese` per family.
  **If the app bundles subset fonts, it has the same bug.** Check with a real
  ₦ and a real Igbo name, not by reading the CSS.
- **Stage colour that never applied.** The stage pill was styled
  `.pill-stage[data-stage]`, and the account's own `stagePill()` set the colour
  custom property but never the attribute — so the entire lifecycle rendered in
  one grey. En route, at your door and paid were visually identical.

### THE PRICE, ITEMISED — ✅ BUILT

The app asked for this (its own `docs/BACKEND-REQUESTS.md`, "The price,
itemised"), and it is live. `pricing` is on the booking and on every surface
that already carried `payment`:

- `GET /api/contact/track/:code` — the public tracker
- `GET /api/client/bookings` — the signed-in client's list
- `GET /api/worker/jobs` and `/jobs/:id` — the worker's own record of what
  they billed

```js
pricing: {
  serviceFee:    Number,   // the professional's labour and travel
  materials:     Number,   // parts they supplied. 0 on a job that needed none
  materialsNote: String,   // what those parts were, in their own words
  platformFee:   Number,   // EBUTECH's fee — SERVER-SET
  total:         Number,   // the only figure anyone is asked to pay
  currency:      'NGN',
}
```

`null` on a booking completed before this existed and on one not completed at
all — never a half-populated object, which both clients would render as three
empty money rows. The single `payment.amount` remains correct either way, so
nothing had to be released in step.

**`quotedAmount` is unchanged and is still the total.** Payments, the admin
record, the receipt and the payout engine all read it; `pricing` was added
alongside rather than replacing it, which is why none of them needed touching.

#### What the worker submits

`POST /api/worker/jobs/:id/complete` now takes **two** figures:

```js
{ serviceFee: 48000, materials: 5000, materialsNote: 'Tap and washers' }
```

`{ amount: 53000 }` is **still accepted** and is read as a service fee with no
materials. That is not indecision: a build already on a phone sends the old
shape, and refusing it would strand a worker mid-job — standing in a client's
house, unable to bill — until they found a store update.

`platformFee` and `total` are **never read from the body**, whatever is sent. A
worker who can set the platform fee can set it to zero; a total that arrives
pre-added is a total nobody has checked against its parts, and it is the figure
a client is charged.

#### The platform fee

> **Superseded by NEW-69:** the fee is now 1% of service fee + materials +
> equipment, capped at ₦1,000. The bands below are history.

Banded on the **service fee alone**, never on materials — charging a percentage
on parts would mean EBUTECH earning more the more expensive a tap somebody
needed, which is not a service being provided.

| Service fee | Rate | Example |
|---|---|---|
| under ₦100,000 | 1% | ₦50,000 → ₦500 |
| ₦100,000 – ₦499,999 | 2% | ₦350,000 → ₦7,000 |
| ₦500,000 and up | 1.2% | ₦750,000 → ₦9,000 |

The top band is a **volume discount** and the steps are **cliffs**, both
deliberately: ₦499,999 pays ₦10,000 and ₦500,000 pays ₦6,000. Nobody's total
falls as their job grows — the service fee rises far faster than the step — but
EBUTECH's cut of a large contract is proportionally smaller. Recorded here and
in `utils/platformFee.js` so it reads as the decision it is.

**One place: `utils/platformFee.js`.** It is served to both clients on
`GET /api/app-config` as `pricing.platformRates`, so a worker watches the total
add up as they type. That preview is never the charge — the server recomputes
from the two submitted figures and stores its own answer, so a client running a
stale config previews wrong and still bills right.

**This is not the payout engine.** `utils/payoutEngine.js` stays confidential
(CLAUDE.md rule 3); this file is public by design, because a fee somebody is
charged and cannot see is what makes a marketplace feel like it is taking
something. Nothing here goes near the payout formula's weights or its signals,
and workers still see USD totals on their own earnings screens.

Verified by `node scripts/check-price-breakdown.js`: the bands including both
worked examples, that a submitted fee or total is ignored, that materials do
not move the rate, that nothing bills at ₦0, that the website's live preview
matches the server to the naira across eight cases typed into the real form,
and that the legacy `{ amount }` path still bills.

---

### 4. Both portals are dark-only

`/account` and `/worker/dashboard` each force `data-theme="dark"` and a
`data-portal` value before first paint, and neither has a theme toggle. They
are single designed surfaces and half the vocabulary — a faint gold ground
between two gold rules, above all — does not survive a light ground.

*(This entry originally said the worker portal kept its toggle, on the grounds
that a worker is outdoors at night. That is an argument for this ground rather
than for a switch, and the toggle is gone. The Swiss layer is scoped to
`[data-portal]` now, not to `[data-portal="account"]`.)*

Both sides of the app should follow the website here — and by the time you read
this, both do.

---

## NEW-20 — Home became a map screen; EBUCHAT became a tab ✅ BUILT (website)

**Still no API change.** This continues NEW-19 and exists for the same reason:
the app is a client on the same data and should not have to rediscover any of
this. Two structural decisions and one constraint the app inherits.

### 1. Home is a map ground with a bottom sheet

The website's Home is no longer a scrolling column of cards. It is a stylised
city ground, the client's chrome floating over it as pills, and a sheet that
rises from the bottom edge. The sheet is **three different screens** chosen by
how many bookings are active:

| Live jobs | Sheet |
|---|---|
| several | a horizontal snap rail, one full card per job, dots and a count |
| one | the ETA as a 40px headline, the professional with call + message, the journey ticks, one CTA |
| none | "What do you need done today?", a search field, category tiles built from `GET /api/services/tree`, the default saved address, and a rebook shortcut |

The idle sheet's tiles come from the live catalogue, not a hardcoded list, so a
category added in the admin panel appears without a release. The glyph is
chosen from the category NAME, so a new one gets a sensible icon immediately.

### 2. THE MAP DOES NOT PLOT ANYBODY, and it must not start

This is the constraint, and it is the one thing here that could go wrong
quietly in the app.

`utils/travelEstimate.js` emits derived numbers only — `distanceKm`,
`etaMinutes`, `startedAt`, a ready-made `line` — and **no coordinates reach any
client, in either direction**. `scripts/check-eta.js` fails the build if one
ever appears in what the client or the worker receives. That is deliberate: it
is the client's home address and the worker's live position.

So the map is a background. There is no worker pin, no route, no "they are
here" geometry. Every fact is in the sheet, where it is real. **If the app
builds a map Home, it has the same constraint** — a marker placed from an
invented position is a lie told confidently, on the screen a client opens to
find out where somebody is. Live positions are Phase B of tracking
(`docs/PRODUCT-SPEC.md` §9), and they need a real decision about what the
worker's device sends and how often, not a client-side guess.

### 3. EBUCHAT is its own tab, and each tab badges its own thing

The website's tab bar is now **four icon-only tabs** — Home, Bookings, EBUCHAT,
Account — with no labels under the icons on a phone (the X pattern; labels stay
in the markup for screen readers and return on the desktop rail).

Messaging used to be a row inside Bookings. That meant a waiting reply took two
taps to reach and borrowed Bookings' badge to announce itself. Now:

- **EBUCHAT badge** = unread messages (`conversations[].unread` summed)
- **Bookings badge** = bookings that need the client to ACT — stage `arrived`
  (read out the arrival code), stage `awaiting_payment`, or stage `completed`
  and not yet `rated`

Both are computed from data the app already has. A badge that counts live
bookings is ambient — you find that out by opening the tab, and a permanent "1"
trains people to ignore the badge.

### 4. One thing the app should copy verbatim

A booking row carries the stage colour in three places — the left stripe, the
ring on the professional's face, and the chip — on a LIVE row, and nowhere on a
finished one. That is what makes one live job findable in a list of twelve
without it shouting. The stage colours themselves are unchanged
(`--stage-*` in `portal.css`); a warm ramp was tried and reverted, because
three simultaneous jobs then became three shades of the same gold.

---

## NEW-22 — EBUCHAT: search, the four-hour window, and a `conversations` view ✅ BUILT

Three things, all shipped on both portals and both halves of the app.

### 1. Search your own conversations

The inbox filters as you type — the professional's name, their profession, the
service, the category, or the booking code. Client and worker both, website and
app both.

Filtered on what is **already loaded**, not round-tripped: the whole inbox
arrives in one call, so typing is instant and it works with no signal. No new
endpoint, no contract change — the app's `ChatInbox.tsx` and the website's
`chatHaystack()`/`paintChatList()` do the same thing over the same array.

**Deliberately NOT a worker directory.** This searches threads that already
exist; it does not let a client look up professionals they have never booked.
That would be an oracle for who works for EBUTECH (**rule 7**), and it would
open a channel for arranging the next job — and its payment — off the platform,
which is what **rule 3** and the whole arrival-code mechanism exist to prevent.
A conversation in EBUCHAT is always *about a job*.

### 2. A thread closes four hours after the job is completed

A job thread exists to get one job done. Left open it becomes a private line
between a client and a professional who met through EBUTECH.

One rule, one place: `threadOpen(booking)` in `controllers/jobMessageController.js`.

```
open  ⟺  stage ∉ { closed, cancelled }
         ∧ (no stageTimes.completedAt  ∨  now − completedAt < 4h)
```

**It fails OPEN.** A missing, null or unparseable `completedAt` leaves the
thread open. Cutting a client off from somebody standing in their house because
a date did not parse is much worse than four extra hours of thread.

**Two new fields on the wire.** Both thread endpoints and both conversation
lists now carry them:

```jsonc
{
  "canSend": true,
  "closesAt": "2026-09-02T14:20:00.000Z",  // null when no clock is running
  "stage": "completed"                     // thread endpoints only — see below
}
```

- `closesAt` — when the window shuts, while it is still open. Both clients show
  a countdown above the composer (`This conversation closes in 40 minutes.` /
  `…closes at 14:20.`). A composer that quietly vanishes is the product taking
  something away without saying so.
- `stage` on the **thread** endpoints (it was already on the inbox rows) so a
  shut thread can say *why*. Three different sentences, identical word for word
  in `public/portal-chrome.js` and the app's `ChatScreen.tsx`:

  | reason | copy |
  |---|---|
  | `cancelled` | This booking was cancelled. The conversation is kept as a record. |
  | `closed` | This job is closed. The conversation is kept as a record. |
  | window spent | This conversation closed four hours after the job was completed. It is kept as a record — contact EBUTECH if you still need something. |

Both POST guards refuse with **409** and name which of the two reasons it was.

**Every query feeding the rule must `.select('… stage stageTimes …')`.** A
projection that forgets `stageTimes` makes `completedAt` undefined, the rule
fails open by design, and the feature silently stops existing with nothing
logged. `scripts/check-chat-window.js` asserts this.

**Known hole, stated rather than discovered later.** The clock is anchored on
`completedAt`, which is also the moment the client is first shown the itemised
bill (`completed → awaiting_payment → paid → closed`). A client who finishes at
six, goes back to their evening and pays at eleven loses the thread at ten —
with materials on a bill and nobody to ask about them. If that bites, the fix
is one line in `threadOpen()`: hold the window open while
`stage === 'awaiting_payment'` and start the four hours from `stageTimes.paidAt`.
Everything else follows from that function.

### 3. `conversations` — a read-only view, in the database

`node scripts/create-conversation-view.js` creates a MongoDB **view** named
`conversations`: one document per EBUCHAT conversation, denormalised, newest
activity first, with the whole thread inline in order.

```
db.conversations.find({ code: 'EBU-AB12CD' })
db.conversations.find({ 'worker.number': 'EBU-W-014' }).limit(20)
db.conversations.find({ threadOpen: true }).limit(20)
```

Each row: the booking (code, service, category, stage, remote), the client
(name, phone, email), the worker (id, **worker number**, name, profession,
phone), the shape of the conversation (`messageCount`, `fromClient`,
`fromWorker`, `unread`, `startedAt`, `lastMessageAt`, `lastMessageFrom`,
`lastActivityAt`), whether it is still a channel (`completedAt`, `closesAt`,
`threadOpen` — the *same* four-hour rule, imported, not restated), and
`messages[]` — `{ at, from, author, body, readByOtherSide }`.

**Why a view and not a collection.** A view cannot be written to: Mongo refuses
inserts, updates and deletes on one by construction, not by permission. It also
holds no data, so it can never drift from the messages it shows.

**Why not a screen in the admin portal.** A list of everyone's private messages
behind a tab in a dashboard that stays logged in becomes something people read
casually. Monitoring should be possible without being ambient.

**Two gaps this does not close, and both are real:**

1. **Database access is all-or-nothing.** Whoever can open Atlas to read this
   can also edit a payout or drop a collection. The fix is a database user
   granted `find` on this view and nothing else — the exact role is printed by
   the script (`READ_ONLY_ROLE`).
2. **Nobody is logged.** A Compass query leaves no record of who read whose
   messages. Under the NDPA these are personal data.

**Re-run the script when the four-hour window changes** — Mongo stores the
pipeline as it was at creation, so an old view keeps saying four hours after
the API has moved on. Nothing can detect that without a database to look at.

### Checks

- `scripts/check-chat-window.js` — the rule over 11 states, 5 degraded inputs
  that must all stay open, the `.select()` projections, `canSend`/`closesAt`
  agreement on all six thread responses, both POST guards, the three screens
  rendered in a real browser on both portals, and the app's copy compared word
  for word against the website's. All 8 faults it claims to catch verified by
  re-introducing each one.
- `scripts/check-conversation-view.js` — the pipeline as a document, since
  there is no Mongo in the dev environment: collection names read off the
  models, every field path resolved against a schema, the view's aggregation
  expression for `threadOpen`/`closesAt` **evaluated** and compared against the
  API's JavaScript over 13 states, nothing confidential projected (rules 3
  and 4), no `$out`/`$merge`, and the sort. 10 faults verified.
- `scripts/create-conversation-view.js` verifies itself against the real
  database when run: reads the view back, asserts the ordering, and proves a
  write is refused.

---

## NEW-23 — Nothing on a booking outlives its stage ✅ BUILT

A booking screen accumulates. Every block on it was the right thing to show at
the moment it was written, and then stayed for the rest of the booking's life.
You only see it by sitting with one booking from `requested` to `closed`, which
no manual pass and no screenshot ever does.

### The cause: one helper answering two questions

`isActive()` in `account-page.js` was being used for both of these, and they are
not the same question:

| | |
|---|---|
| `isActive(b)` | is this booking still open **business**? At `awaiting_payment`, **yes** — money is owed. |
| `working(b)` | is a **professional** still involved? At `awaiting_payment`, **no**. At `completed`, no. They finished and left. |

**The rule, now stated once next to `working()`:** anything about the PERSON —
face, EBUTECH ID, phone, a way to message them — belongs to the second
question. Anything about the job as BUSINESS — price, payment, rating, rebook —
belongs to the first. A block added to that screen has to say which it is.

`WORKING_STAGES = ['assigned', 'en_route', 'arrived', 'in_progress']`
`CHECKABLE_STAGES = ['assigned', 'en_route', 'arrived']`

### What that fixed

- **"Your professional"** now ends when the work does. It was showing on a paid,
  closed job.
- **The EBUTECH ID** ends one step earlier, at `checkable()`. It is a door
  check — "ask to see this before you let anyone in" — so it is spent the
  moment work starts, and leaving it up turns an instruction into decoration.
- **The Call button** was on `isActive()`, which includes `awaiting_payment` —
  the one stage where a client most wants to ring about the bill and the one
  where they must not. Money goes to EBUTECH (**rule 3**); a phone call between
  a client and a professional about an invoice is the conversation the payment
  flow exists to prevent.
- **The Home hero's professional strip** had the same face, phone and message
  button, and Home counts `awaiting_payment` as live — correctly, for the
  booking; wrongly, for the person.
- **"Message …"** now renders on `chat.canSend` (below), not on a stage guess.

### New on `GET /api/contact/track/:code`

```jsonc
{
  "startCodeSent": true,          // has the client been given a start code
  "chat": {
    "canSend": true,              // threadOpen() — the SAME rule the POST refuses on
    "closesAt": "2026-09-03T14:20:00.000Z"
  }
}
```

- **`chat`** — EBUCHAT shuts four hours after completion (NEW-22) and no stage
  says so on its own: `completed` is both the hour after the work and the week
  after it. The account was offering "Message Chidi" into a thread the API had
  already closed, so the send failed *after* the message was typed. Computed by
  the same `threadOpen()`/`threadClosesAt()` the messaging endpoints use —
  `contactController` requires them from `jobMessageController` rather than
  restating the rule.
- **`startCodeSent`** — a boolean, **never the code** (rule 4 is untouched; the
  code itself still needs proof of the booking's email or phone). It was
  missing entirely, so the account's remote "Ready to start" panel — which
  reads `d.startCodeSent` — **never rendered on a real booking**. Nothing
  caught it because `scripts/account-stub.js` supplied the field and the server
  did not: *the stub was more generous than the API*.

### More of the same family

**A cancelled booking still asked for money.** A job priced and then cancelled
kept its itemised breakdown *and* its outstanding payment request — so "Nothing
further will happen on it" was followed by a total and a Make payment button.
Both are now barred at `cancelled`; a payment already *taken* stays visible,
because that one is the receipt.

**The booking detail never refreshed.** `enterView` fetched only when the cache
was empty (`if (!state.detail[param])`), so a booking opened a second time was
served from a copy taken the first time, and the screen whose entire job is to
say where the professional has got to froze at whatever it said on first open.
`visibilitychange` reloaded the client, the bookings list and the unread badge —
but not the detail screen actually on show, so a client who put their phone down
while somebody was on the way came back to the stage they left. Now: always
re-fetch on entry (what is cached still paints instantly, so nothing flashes),
`visibilitychange` includes the open booking, and `startDetailPoll()` keeps a
booking in `WORKING_STAGES` current every 20s — same self-cancelling shape as
`startThreadPoll`. Nothing polls past `in_progress`: those transitions happen
because somebody does something, and come back through `visibilitychange`.

**"Invalid Date" and "₦NaN" could reach the screen.** `fmtDate`,
`fmtMonthYearShort` and `fmtMonthYear` were wrapped in try/catch, which never
fired: `new Date('nonsense')` does not throw, it returns an Invalid Date whose
`.toLocaleDateString()` is the literal string `"Invalid Date"`. `fmtWhen`
already tested `isNaN`; the other three did not. One `asDate()` helper now.
`naira()` renders nothing rather than `₦NaN` — two letters where an amount
should be is worse than a gap somebody can ask about.

### Two more bugs the audit turned up

**Going back from the form lost the category.** `readHash()` upper-cased EVERY
parameter, from when a booking code was the only one this app took. A category
is addressed by its Mongo ObjectId — lowercase hex — so back produced an id
matching nothing and the screen said "That category is gone". It only bit on
the way *back*: `go()` sets the param directly and never round-trips it. Now
only `booking` and `chat` params are upper-cased, and codes stay
case-insensitive.

**A rating followed the client to the next job.** `state.rateStars` is one
number for the whole app, cleared only after a successful submit. Pick four
stars, leave without submitting, open another rateable booking: four stars lit,
Submit enabled, one tap from rating a professional nobody meant to rate at a
score nobody chose — and that score decides who EBUTECH sends next time. Now
read through `state.rateStarsFor`, the idiom `rateBusy` and `arrivalErrorFor`
already used.

### Copy: "Pay by card" → "Make payment"

On both the account and the public tracker, with a line under it: *Card,
transfer, USSD or bank — choose on the next screen.* The Paystack page behind
that button takes all four, and in Nigeria the card is the least of them.
Naming one method told a client without a working card that the button was not
for them, and sent them looking for a route already on the other side of it.

### Checks

- **`scripts/check-stale-ui.js`** (new) — drives ONE booking through all ten
  stages and asserts, per block, the window it may appear in. **Both
  directions**: a block outside its window is a finding, and so is one missing
  inside it, because "hide it everywhere" passes a staleness check without
  fixing anything. Plus the chat row against `chat.canSend` on four bookings
  (including `EBU-TIMEUP` — completed, four hours spent, so the stage still
  looks live), the Home hero, the star leak, and the payment copy on both
  surfaces. All 10 faults verified by re-introducing each one.
- **`scripts/check-navigation.js`** — gained a round-trip section: browse → a
  category → a service → the form → **back**, then a refresh on the same URL,
  then a lower-case booking code in the address bar. Written as the journey
  rather than as a unit test of `readHash`, because that is how it was found.
- **`scripts/account-stub.js`** — `/__stage/:s` now retypes the DETAIL screen as
  well as the list (it could only retype the list, so nothing could drive the
  detail through the lifecycle from a browser); `cancelled` added to it;
  `chat` served per fixture; `EBU-TIMEUP` and a second rateable `EBU-RATE02`
  added.

---

## NEW-24 — Three measurements the account got wrong ✅ BUILT

All three were reported from a real screen and every existing check walked past
them, because each is a **measurement** and the checks were asking about
presence.

### 1. The search bar sat 24px left of everything else

`.isearch` is drawn full-bleed with a negative side margin. **`width: 100%`
does not stretch into a negative margin — it keeps the padded column's width
and SLIDES.** So the bar was flush with the category tiles on the left and 48px
short of them on the right.

`.lv-cue` (the gold arrival cue) had the identical fault, and an earlier
`width: auto` "fix" on it never worked: **a `<button>` is a form control and
Chrome sizes one to its content whatever `display: flex` says.** That left the
cue 260px wide in a 760px column — still live until now.

Both now state the width as what it is — `calc(100% + var(--sp-wrap-x) * 2)` —
with the margin beside it in the same rule. The inline `style="margin:…"` came
out of `account-page.js`: half a measurement in a template and half in a
stylesheet is how they drifted.

### 2. An empty grid cell painted a grey block

The browse grid drew its hairlines the cheap way: a container painted `--hair`
showing through `gap: 1px`. Invisible while the last row is full; a solid
rectangle when it is not. Home shows seven categories plus a **More** tile —
eight tiles, which leaves one cell empty in a three-column grid, on every
screen wide enough for three columns.

Each tile now carries its own top and left rule and the container is just
background, so an incomplete row paints nothing **at any tile count and any
number of columns**. That is the property that matters: the next category an
admin adds must not be able to bring it back.

**The stub could not reproduce it.** Five categories drew six tiles, which
divides evenly into both two and three columns — so the fixture rendered a
nicer grid than the product. It now carries seven, like production.

### 3. "Progress" → "Status", and it folds once the work is done

Ten ruled entries is the right amount of room while somebody is on their way —
it is the screen, and watching it is the point. It is the wrong amount the
moment the work is finished, because what the client wants then is directly
underneath it: the price breakdown and the button that pays it. They had to
scroll past the whole record to reach what they came back for.

- **Folds automatically** from `completed` onward (`FINISHED_STAGES`), open
  before that — including `requested`, where there is no bill competing for the
  space and folding would hide the only content on the screen.
- **Reopens on a tap**, remembered per booking in `state.statusOpen[code]`.
- **The header carries the current stage either way**, so folding hides the
  history and never the answer: *"Status · Work complete"* is the whole
  question most people open the screen to ask.
- **"Status", not "Progress".** A progress bar is a thing that fills up; a
  status is a thing you check. This is the second.

Measured: the price block moves from **1166px to 398px** on an 800px screen.

### A third predicate, and why there are three

`account-page.js` now distinguishes three questions that were being answered by
one helper:

| | true when |
|---|---|
| `isActive(b)` | the booking is still open **business** — includes `awaiting_payment` |
| `working(b)` | a **professional** is still involved — `assigned`…`in_progress` |
| `FINISHED_STAGES` | the **work is over** — `completed` onward |

The Status fold is the third, not the second: `working()` starts at `assigned`
and would fold a booking that had only just been placed.

### Checks

- **`scripts/check-account-layout.js`** (new) — measures, rather than asking
  what exists: full-bleed blocks share both edges with the grid at three
  widths; an empty grid cell's painted colour equals the page ground (asserted
  as the property, plus a guard that the fixture actually *produces* an empty
  cell, or the check proves nothing); and the price block's scroll position
  folded vs open. 8 faults verified by re-introducing each.
- **`scripts/check-stale-ui.js`** — its block table now separates the Status
  **header** (every non-cancelled stage) from the **ledger** (open stages
  only), and it resets the stub first: rating is one-way, so any earlier check
  that pressed Submit left it with no rating form.
- **`scripts/account-stub.js`** — seven categories, and `/__reset` answers GET
  as well as POST (a browser-driven check navigates to it; a 404 there resets
  nothing while looking like it worked).

---

## NEW-25 — `chat` on the worker's job payload, and one less duplicated stage ✅ BUILT

### `GET /api/worker/jobs` now carries `chat`

```jsonc
{ "chat": { "canSend": true, "closesAt": "2026-09-03T14:20:00.000Z" } }
```

Same shape and the same `threadOpen()` the client's tracker carries (NEW-23).
The worker app's Message button had no way to know EBUCHAT shuts four hours
after completion, so it offered a button whose send the API would refuse — the
mirror image of the fault fixed on the client side. A worker and their client
now read the same field and cannot disagree about whether there is a
conversation to open.

`scripts/worker-stub.js` derives it per request rather than writing it onto
each fixture: the stub mutates stages as a check drives a job through its
lifecycle, so a static `canSend: true` would go on saying yes after a check
completed the job — precisely the case the field exists to catch.

### The stage is no longer printed twice on a booking

The Status header carried the current stage, and so does the pill in the job
header a few hundred pixels above it. One screen saying "Payment due" twice
reads as two different facts until you work out that it is one. The header
keeps the label and the chevron; the pill keeps the stage.

Folding the ledger is still safe for the same reason it always was — the answer
is on the screen, in the place that owns it. `check-account-layout.js` asserts
exactly that now: the pill is present and says the stage, and the Status header
does **not** repeat it.

---

## NEW-26 — A job counts when it is PAID, and a booking-detail pass ✅ BUILT

### `jobsCompleted` was counting work nobody had paid for

`Worker.jobsCompleted` was incremented the moment the **worker** marked a job
complete. That is the worker's own claim that they finished — the client had
not yet agreed to it with money. So a professional who finished two jobs that
were still awaiting payment advertised **"2 jobs completed"** on their public
profile, and that number is what a client reads when deciding whether to let
somebody into their house.

The increment moved to `paymentController`, where the stage becomes `paid`.
Three properties make it safe there and are asserted:

- **One site only.** Two increment paths would double-count a single job.
- **After the "already paid" early return.** Paystack retries webhooks; the
  handler is idempotent because a job already `paid` returns before this, and
  the counter is only safe downstream of that.
- **After `job.save()`.** A failed write must not leave a worker credited for a
  payment the booking does not record.

**Counts recorded before this are still wrong**, in the flattering direction.
`node scripts/recount-jobs-completed.js` reports them; `--apply` writes the
fix. It is a **dry run by default** — it rewrites a number on every
professional's public profile, so it should be read before it is run.

What counts as a paid job:

```
payment.status === 'paid'   OR   stage is 'paid' or 'closed'      (never 'cancelled')
```

Both arms, not just the first: a job can be closed as settled by an admin with
no Paystack record behind it — cash reconciled off-platform, or work from
before payments were wired. Counting only `payment.status` would erase work
those professionals really did and really were paid for, which is the same
unfairness as the bug pointing the other way.

Every surface that shows the number — the chat header, the client's "view
professional" screen, the public tracker, the admin record, the worker's own
profile — reads the stored field, so all of them follow at once.

Verified by `scripts/check-jobs-completed.js` (no browser, no database): the
one increment site and its position relative to both the replay guard and the
save; the recount's rule over nine bookings including the reported case; and
that no surface derives its own count. All 7 faults verified by
re-introducing each.

### Booking detail, phone and tablet

- **The nav bar is a nav bar.** The arrow sits on the left edge and "Bookings"
  is centred on the *screen* — it used to sit beside the arrow, which centres
  it on whatever is left over. Measured at 390/760/1280: title centre and page
  centre agree exactly.
- **The booking code is copyable.** It is the thing support asks for, the
  tracker takes and a bank reference wants, and it could only be read off the
  screen and retyped — which is how an O becomes a 0. One tap, through the same
  `data-copy` handler the virtual account number already uses. It moved out of
  the nav bar onto the job card, because it belongs to the booking rather than
  to the screen.
- **The Status block is shorter** — but the row keeps the 40px tap floor.
  Shrinking the row to 36px was the obvious way to do it and
  `check-type-floors.js` caught it; the height came out of the card's padding
  instead (`.card-status`), which is where most of it was.
- **"Materials" → "Material used"**, on the client's bill *and* on the worker's
  price form. One figure with two names is how a query starts.
- **The service fee's sub-line is gone.** "Your professional's labour and
  travel" is what a service fee *is*, so it read as filler under a figure
  people are checking — and it pushed the line that carries real information,
  the note saying what the materials were, further down.

---

## NEW-27 — The account splits into three, and gets a fifth tab ✅ BUILT (website + app)

**No API change. Nothing to wire.** This is here because two things below WILL
need the server later, and because one of them makes this file the record of a
promise the FAQ now makes to clients in writing.

### What changed on both surfaces

`/account` (and `app/(client)/(tabs)/account.tsx`) carried fourteen rows in one
column on the website and nineteen in the app. Everything in the product was
reachable from them and nothing was findable in them. Split by what a row IS:

| | Website | App |
|---|---|---|
| facts about the person | `#/account` | `(tabs)/account.tsx` |
| levers | `#/settings` (new) | `settings.tsx` (new) |
| lifelines | `#/care` (new) | `customer-care.tsx` (new) |
| the wallet | `#/ebupay` (new tab) | `(tabs)/ebupay.tsx` (new tab) |

The tab bar is five on both, in one order: **Home · Chat · Bookings · EBUPAY ·
Account**, labelled.

"Notifications" on the account is the **feed** on both surfaces now
(`#/alerts`, `/(client)/alerts`); notification *settings* moved into Settings,
because choosing what we tell you about is a lever.

### Coming: Home preferences may need to be an account field

Three switches — payment due, book again, browse — decide which sections Home
renders. They live in `localStorage` / AsyncStorage under the same key on both
surfaces (`ebutech_home_prefs_v1`), all default ON, and stored values are
merged over the defaults on read so a switch added later does not arrive off
for existing users.

**Per device on purpose.** They change nothing the server does, nothing another
client would need to agree with, and nothing anybody would miss if a browser
cleared them. But there are now TWO independent copies of the same preference
for one person, and the moment somebody notices their phone and the website
disagree, this is the ask:

```
GET   /api/client/me                → client.homePrefs { owed, again, browse }
PATCH /api/client/me/home-prefs     { owed?, again?, browse? } → { client }
```

Same shape as `me/notifications`. Absent/`undefined` must mean ON, not off —
both clients already merge over defaults and would otherwise hide three
sections from every existing account the day the field ships.

### The FAQ is now a second place the rules are written down

`public/account-page.js` (`FAQS`) and `app/(client)/customer-care.tsx` carry
the same nineteen answers, and they describe what this backend actually does:

- **the four-hour chat window** — `threadOpen()` in `jobMessageController.js`,
  and that it closes counted from completion;
- **the arrival code is the client's, never the worker's** (rule 4) — and it
  says so to clients in as many words, including "give it only to the person
  actually standing at your door";
- **the platform fee is 1% of the bill, never more than ₦1,000** (NEW-69);
- **EBUTECH collects every payment and pays the professional afterwards**
  (rule 3) — and that anyone asking for money to a personal account is
  breaking our rules;
- **a receipt number does not change**;
- **cancellation is possible up until work starts**.

**If any of those changes, both client files are wrong and nothing will fail to
say so.** Write the change here when you make it — that is what this file is
for, and this is the first time the copy a client reads depends on it.

### EBUPAY

**Superseded — EBUPAY is built.** This entry described the tab as a COMING SOON
placeholder waiting for a server side, which is what it was when this was
written and has not been since NEW-30 below: a real wallet, a real ledger and
two funding rails. Left in place rather than deleted because the entries around
it are a record of what was asked for and when, but read NEW-30 for what
actually exists.

### Verified

`node scripts/check-dead-css.js` — extended to sweep `#/settings`, `#/care` and
`#/ebupay`, and to OPEN an FAQ answer, so the rules that style the open state
are proven rather than assumed. Plus the usual suite: navigation,
account-layout, swiss, type-floors, tab-autohide, stale-ui, booking-actions.

---

## NEW-28 — Chrome comes off three screens, and a 10px `<h1>` ✅ BUILT (website + app)

**No API change.** Recorded because one of these was a real rendering bug that
survived a full design pass, a dead-CSS sweep and a type-floor check, and the
technique that finally caught it is worth reusing.

### `em` on `font-size` resolves against the PARENT

EBUCHAT's screen title was reported from a phone as "barely visible". It was:
about **10px**, in an `<h1>`. The rule was

```css
[data-portal] .mast-title.is-caps { font-size: .74em; }
```

written to mean "74% of the 40px this element is already set to". `em` in
`font-size` does not mean that — it resolves against the parent's computed
size, and the parent is a plain wrapper inheriting the 14px body. The long
comment above the rule argued for an optical correction the browser never
applied, which is worse than no comment: it made the number look considered.

Now `calc(var(--fs-display) * .95)`, and `scripts/check-account-split.js`
**measures the rendered size** against another screen's title rather than
reading the stylesheet. Assertions about CSS source cannot catch a unit that
resolves somewhere unexpected; only `getComputedStyle` can.

Worth knowing for anything else in these stylesheets: `em` on `font-size` is
correct for something sized relative to the text AROUND it (an inline code
chip, an "(optional)" marker) and wrong for an element that already sets its
own size.

### The top bar gives way on three screens

The bar — EBUTECH wordmark, "Book a service", bell — is one element shared by
every screen. `render()` now writes `document.body.dataset.view`, and
`portal.css` keys off it:

| screen | wordmark | Book a service | bell |
|---|---|---|---|
| Home, Bookings, everything else | ✓ | ✓ | ✓ |
| EBUCHAT (`#/chats`, `#/chat`) | — | ✓ | ✓ |
| EBUPAY, Account | — | — | — |

The `.topbar` ELEMENT survives on EBUPAY and the account so its
`env(safe-area-inset-top)` padding still holds content out of a notch; its
contents, height, border and blur are dropped. Hidden with `display:none`, so
nothing invisible stays tabbable or announced.

The bell disappearing from the account loses nothing: Notifications is a row on
that screen since NEW-27. `scripts/check-navigation.js` was updated to reach
the feed through that row rather than the bell — the property it tests (back
means BACK, whichever door you came in by) is unchanged.

### EBUPAY is three elements

Both surfaces. It carried three feature steps, a paragraph on paying today and
a payment-safety note; all true, none built, and together a brochure for a
product that does not exist. What was left was a COMING SOON badge, the
wordmark at a size that fills the screen, and the button to Bookings.

**And then it was built.** The three elements are now the BALANCE, two actions
and the ledger — same discipline, real content. See NEW-30.

Both checks now count what the screen says — rendered text on the app, words on
the website — because prose comes back one sentence at a time and every
addition looks reasonable on its own.

### Verified

`scripts/check-account-split.js` gained a measurement section (bar furniture
per screen, collapsed bar height, and both title sizes in px);
`scripts/verify-account-split.js` breaks the arrangement **twelve** ways
including re-introducing the `em` bug, and catches all of them. dead-css,
navigation, account-layout, swiss, type-floors, tab-autohide, stale-ui,
booking-actions and chat-account all pass.

---

## NEW-29 — Settings becomes a list of doors, and the list stops looking scattered ✅ BUILT (website + app)

**No API change.** Recorded because it reverses two decisions written up in
this file and in `README.md`, and a cold session reading the old notes would
put them straight back.

### Settings held its own contents

NEW-27 split the account into Account / Settings / Customer care. Settings then
made the same mistake one level down: it held the doors AND what was behind
them — three Home switches, a paragraph on payment, a second on Home, and every
legal document, all open at once down one scroll. Nothing was findable because
everything was already there.

It is five rows now, with no hints under the labels, and three new screens:

| | website | app |
|---|---|---|
| the switches, each above a preview | `#/home-settings` | `home-settings.tsx` |
| the EBUPAY row | `#/payment-settings` | `payment-settings.tsx` |
| the legal documents | `#/legal` | `legal.tsx` (already existed) |

**The rule, generalised:** if a settings row's contents are longer than its
label, they belong behind it.

### The previews are structure, never data

Each Home switch now sits under a miniature of the section it turns on. They
carry the real labels that appear on Home ("Payment due", "Book") and bars
where the content goes — **no ₦ figure, no name, no photograph**, and both
checks assert that. Full-bleed, the "Payment due" thumbnail was a gold band
with a gold eyebrow on it, which is what a real unpaid booking looks like on
Home three taps away; it is inset and framed so it reads as a picture *of* the
section rather than as the section.

### Reversed: rows in a group are joined again

`README.md` and `portal.css` both argued that the gap between settings rows is
the separator and that a hairline under each "turns six settings into a table".
That holds for a list of filled cards. It does not hold in the Swiss layer,
where rows have no fill, no border and no shadow — with the rule gone the only
marks on screen were a column of grey icon squares floating in black at 74px
intervals. Six islands, not one list, and it was reported as "scattered".

Rows are ~62px (`--sp-row-y: 12px`, a 38px icon block), joined by a full-bleed
hairline, with the last row in a group left open so the space before the next
group's title still does the separating.

### Smaller, in the same pass

- **"You" → "Me"** on the account's first group.
- **"Back to the website" is gone.** The account IS the website; the row took
  somebody from where they were to where they already were.
- **Invite a friend** joined the App group — its own group was a heading over
  one row.
- **The back arrow** on a detail screen is a bare glyph, not a boxed button.
- **`i-gear`** is a new sprite icon for the Settings row. `i-cog` is a circle
  with eight straight rays — a sun — and is also the glyph for the Mechanical &
  Hydraulics and Generator categories, so its shape was already spoken for.
- **EBUPAY's hint wraps** rather than ellipsing; `.row-hint` clips by default
  and the longer line lost its last two words to a "…".

### Verified

`scripts/check-account-split.js` now asserts Settings exposes **no** switch,
**no** legal document and ≤20 words, that Homepage settings has one preview per
switch and no figures in them, and that Payment settings and Legal each stand
alone. `scripts/verify-account-split.js` breaks the arrangement **sixteen**
ways, including inlining each door's contents back onto Settings, and catches
every one. `scripts/shot-account.js` is new: it photographs all seven screens at
390×844 so the layout can be judged by looking, which is how every complaint
about this section has actually arrived.

`check-tab-autohide` was retargeted from `#/account` to `#/care`: the account is
a short list now and at 700px tall it scrolls under 400px, so those tests were
measuring the end-of-page rule instead of the hide threshold. `check-dead-css`
sweeps the three new routes.

---

## NEW-30 — EBUPAY is real: a wallet, a ledger, and four failsafes ✅ BUILT (backend + website)

**This is the money subsystem.** Read `utils/wallet.js`'s header before
touching any of it — every rule lives there, and this section is the contract
the app reads.

### The shape

| | |
|---|---|
| `models/Wallet.js` | one per client. `balanceKobo` is a **cache**; the ledger is the truth. |
| `models/WalletEntry.js` | append-only ledger, signed amounts in **kobo**, `reference` uniquely indexed. |
| `utils/wallet.js` | the engine. **Nothing else in the codebase may move a balance.** |
| `controllers/walletController.js` | the HTTP surface: whose money, what the job costs, giving it back. |

### The four failsafes

1. **The balance moves only under a condition, atomically.** A debit is one
   `findOneAndUpdate` with `balanceKobo: { $gte: amount }` **in the filter**.
   The naive read-then-write is the bug in the brief: two requests both read
   ₦2,000, both decide ₦1,500 is affordable, and EBUTECH has paid ₦3,000 out of
   ₦2,000. There is no read-then-write in the engine.
2. **Every movement claims a reference before it touches a balance.**
   `JOB:<code>` for a payment, `PSK:<paystack ref>` for a top-up,
   `REV:<ref>` for a reversal. A replayed webhook, a double-tapped Pay button
   and two phones on one account all lose that race in the database.
3. **The amount is never the client's to decide.** `payJob` recomputes from the
   job; the request body's opinion is not read.
4. **A debit that does not settle a job is given back.** There is no
   transaction spanning the wallet and the job, so it is compensated instead —
   and `reverse()` refuses to reverse anything that never posted, because that
   would mint money.

Plus reconciliation: `deriveBalanceKobo()` sums the ledger and
`scripts/check-wallet.js` fails on any drift from the cached balance.

**A REFUSAL HANDS ITS REFERENCE BACK; AN ATTEMPT IN FLIGHT DOES NOT.** Failsafe
2 claims `JOB:<code>` before the balance moves, and a *failed* attempt used to
keep it — so a client who was ₦500 short, or whose other phone spent the money
a second earlier, could top up, tap Pay and be refused for ever. The second
call found the reference taken, returned `ok: false`, and the route answered
"you need ₦0 more in EBUPAY". That job was then unpayable from the balance by
any means, permanently, with nothing on any screen able to explain it.

The claim only has to survive the movement it guards. Nothing moved, so the
failed row is restamped `JOB:<code>:F:<entryId>` — unique, still in the ledger
(support has to see a refusal, and the wallet screen renders it struck
through), and `JOB:<code>` is free for a real attempt. A `pending` row is NOT
released: a double-tapped Pay button leaves the first attempt pending while it
is in flight, and the second must lose that race, because reporting success for
a payment that has not happened yet would settle the job and leave it settled
if the first attempt then failed. `check-wallet.js` drives both — refuse, top
up, pay, and a duplicate that still cannot double-charge — and a duplicate
arriving against a pending row.

### Endpoints (all behind `protectClient`)

```
GET   /api/client/wallet             → { balance, balanceKobo, currency, status,
                                         hasPin, lifetimeFunded, lifetimeSpent,
                                         funding: { accountNumber, bankName,
                                                    accountName } | null,
                                         minimumTopUp }
GET   /api/client/wallet/entries?limit=50
                                     → [{ id, kind, amount (SIGNED), balanceAfter,
                                          status, jobCode, channel, note, at }]
      kind: topup | payment | refund | reversal | adjustment
      status: pending | posted | failed
POST  /api/client/wallet/funding-account
      200 { data: <wallet view>, transfer: { available, reason? } }
      ALWAYS 200 when the client is signed in and Paystack has keys. `transfer`
      says whether there is an account number to give: `available: false` with
      reason `not_configured` (no keys) or `not_enabled` (the business is not
      approved for dedicated accounts). Idempotent.
POST  /api/client/wallet/topup  { amount }        ← NEW
      201 { checkoutUrl, reference }   reference is `EBUW-…`
      400 below the minimum · 503 when Paystack has no key.
      NOTHING IS CREDITED HERE. The balance moves only on the signed webhook.
POST  /api/client/wallet/pin  { pin, currentPin? }
                                     → the wallet view. `currentPin` REQUIRED
                                       once a PIN exists. 400 on a weak PIN,
                                       403 PIN_WRONG, 429 PIN_LOCKED.
POST  /api/client/wallet/pin/forgot                ← NEW
      200 { status, message }  ALWAYS, and the SAME body whether or not a PIN
      exists and whether or not the account has an email on it. Emails a
      one-time link. The send is NOT awaited.
POST  /api/client/wallet/pin/reset  { token, pin } ← NEW
      200 → the wallet view.
      400 RESET_LINK_DEAD   expired, already spent, or minted for another
                            wallet. NEVER 401 — a 401 signs the client out of
                            the account they need in order to ask for a new one.
      400 on a weak PIN (the same shape rules as `pin`).
POST  /api/client/wallet/pay  { code, pin }
      200 { paid: true, receiptNumber, wallet }   — or { alreadyPaid: true }
      402 INSUFFICIENT_FUNDS { shortfall, wallet } | WALLET_FROZEN
      409 PAYMENT_IN_FLIGHT  ← a second tap while the first is still going
      428 PIN_REQUIRED    (no PIN set yet)
      403 PIN_WRONG { message carries tries left } · 429 PIN_LOCKED
      409 no bill yet · 404 not your booking
```

**Every wallet route is behind `protectClient`, and the limiters key on the
ACCOUNT, not the address.** EBUTECH's clients are on Nigerian mobile carriers
that put thousands of subscribers behind a handful of NAT addresses, so an
IP-keyed limiter here means the twentieth person to open Add money in an hour
is refused because nineteen strangers went first — a bug nobody can reproduce
and everybody blames on the network. The IP key was also buying very little:
to try a wallet's PIN you need a live session for that account, and the real
brute-force defence is the wallet's own 5-try lockout. The limiters therefore
run **after** `protectClient` — before it, `req.client` does not exist yet and
every account on earth silently shares one bucket, which is the IP bug wearing
the fix's clothes.

Budgets, per account: **20 / 15 min** shared by `pin`, `pin/reset` and `pay`
(sharing is deliberate — guesses spent on one must not be refreshed by moving
to the other), **10 / hr** for `funding-account`, **30 / hr** for `topup` on its
own, **5 / hr** for `pin/forgot`. Asking for a reset link is the tightest
budget on the surface because one tap is one email, and because each new link
retires the last: a client looping on that button empties their own inbox of
working links. **Spending** the link is deliberately NOT on that budget — being
rate-limited out of asking must not also lock somebody out of using the link
they already have.
The card rail needs its own: it shared the setup budget, so a client retrying a
declining card lost the ability to add money at all for an hour. Starting a
checkout credits nothing, so that limit only protects Paystack.

Proven by `scripts/check-wallet-limits.js`, which mounts the REAL router with
stub controllers and drives two accounts from one address;
`scripts/verify-wallet-limits.js` puts the routes back into each shape they
have been in — IP-keyed, one shared budget, limiter before the guard, guard
missing — and requires the check to fail on all five.

**A WRONG PIN IS 403, NEVER 401 — and this is not pedantry about status codes.**
It was 401, and both clients treat a 401 on any endpoint as "your session has
expired" and send the person to the login screen, because for every other route
that is exactly what it means. So a client who fat-fingered their payment PIN
was **signed out**, losing the booking they were in the middle of paying for,
with "Your session has expired" as the explanation. 401 is "we do not know who
you are"; this is "we know exactly who you are and those four digits are
wrong". Both clients additionally refuse to sign out on a 401 carrying
`code: PIN_WRONG | PIN_LOCKED | PIN_REQUIRED` — two locks on one door, because
the cost of getting it wrong is somebody's session.

### The EBUPAY prompt: one card, and mostly silence

Both surfaces show at most ONE card about EBUPAY, and the decision is the same
decision on both. **No new endpoint** — every input is already on
`GET /api/client/wallet` plus the bookings list. If the two implementations ever
disagree, this section is the contract, and the app's version
(`src/ebupayPrompt.ts`, with `scripts/check-prompt.js` and 12 injected faults) is
the reference.

**The five states**, in priority order:

| state | when | says |
|---|---|---|
| `stranded` | `balance > 0 && !hasPin` | Set your payment PIN |
| `short` | a bill is due and `balance < owedTotal` | Top up and pay in one tap |
| `never-funded` | `lifetimeFunded === 0` | Pay for jobs in one tap |
| `empty` | funded before, `balance === 0` | Your EBUPAY is empty |
| — | money and a PIN, or `status !== 'active'` | nothing |

`stranded` outranks everything: money that arrived and cannot be spent is the
most urgent thing on the screen, and nothing said so before.

**The rules about not nagging**, which are the point of the feature:

1. One at a time, by that order.
2. **Nothing before the client's first booking.** A wallet is for paying for
   jobs; offering one to somebody who has never booked is an advert.
3. **Closing it snoozes it 14 days.** Closing a card is an answer.
4. **Three closes and it is retired for good** for that state.
5. It disappears on its own when its state stops being true. Nothing has to be
   dismissed to stop being shown.
6. **`short` is exempt from 3 and 4.** It names a bill waiting right now, is
   only true while that bill exists, and vanishes when it is paid. That is the
   screen doing its job, not an advert.

Dismissals are stored per device (AsyncStorage in the app, `localStorage` on the
website) and **cleared on every sign-in and sign-out** — one person's "stop
asking me" must not silence the wallet for the next person on the same phone.

### Forgetting the PIN

Four digits chosen once and asked for rarely is a thing people forget, and
without a way back the money in the wallet is simply stuck. The way back is a
link emailed to the address on the account — the same bar the account itself
sits behind — and deliberately **not** a security question or a "confirm your
card", because a second, weaker door beside the first only gives an attacker a
choice.

What both clients need to know:

- The link is `<baseUrl>/account#/payment-pin/<token>`. The token is in the
  **fragment**, so it never reaches a server: not our access log, not a proxy's,
  not a `Referer` header on the way out. Anything that moves it into the path or
  a query parameter undoes that, and `scripts/check-wallet-pin-reset.js` §2 goes
  red if it does.
- **30 minutes, one use, one wallet.** Asking again retires the previous link,
  so a screen that fires two requests for one tap kills the link it just sent —
  both surfaces disable the row while the request is in flight.
- **Setting the PIN by any route kills a live link**, including a normal change
  from Payment settings. Otherwise somebody who changed their PIN because they
  were worried still has a bypass sitting in an inbox.
- A reset **clears the lockout**. Somebody who forgot their PIN has usually just
  spent five wrong tries proving it, and a reset that leaves them locked out is
  a fixed problem that still reads as broken.
- **`RESET_LINK_DEAD` is a code, not a sentence.** Both clients take the person
  off the keypad on it rather than leaving them typing into a pad that can never
  succeed; matching the English would break the moment the wording changes.

**In the app**, the row lives in Payment settings and the link opens the website
account. That is deliberate for now: a link that opens the app instead needs
universal links, which need `IOS_APP_ID` and `ANDROID_CERT_SHA256` set on Render
(still outstanding). The wallet is the same wallet either way, so the PIN set on
the website is the PIN the app asks for.

### Funding: two rails, and the one that always works

Tap Add money → a Paystack **dedicated virtual account** is created for the
wallet and shown. The client transfers any amount; the signed webhook credits
what actually arrived. **No amount field on that rail**: asking "how much?"
first creates an expectation the transfer then has to match, and a mismatch is
the pending-limbo this avoids.

**But a dedicated virtual account is an APPROVAL, not a switch.** This route
treated it as guaranteed: on a business Paystack has not enabled DVA for,
`createDedicatedAccount` threw, `next(e)` handed it to the generic handler, and
the client read *"Something went wrong. Please try again later."* for a feature
that was never going to work however many times they tried. That was the live
state, and it is what `POST /wallet/topup` exists for — a hosted checkout for a
stated amount, needing nothing but the keys. Both rails are offered in one
sheet; when there is no account number the sheet says so plainly instead of
failing.

The checkout carries an **`EBUW-…` reference** with `metadata.walletId`, and the
webhook matches that prefix **before** the receiver account number and before
any job — so a top-up can never be mistaken for a job payment or the other way
round. The same reference is the idempotency key when the credit is applied.

**An `EBUW-` reference that cannot find its wallet STOPS.** It does not fall
through to the job matching below it, and that is a failsafe rather than
tidiness: step 2 of that matching is *customer code plus amount*, loose enough
for a ₦25,000 top-up to settle a ₦25,000 bill nobody pointed it at — the money
gone from the wallet's point of view and the job paid with it. It logs at error
level with the reference, and the credit stays replayable by hand because
`PSK:<ref>` is the idempotency key. The `receiver` branch deliberately DOES
fall through: a per-job virtual account has a receiver number too, and falling
through is how a direct transfer to a job gets matched.

`scripts/verify-wallet.js` now patches **two** files for this reason — the
engine, where a balance moves, and the webhook, where money arriving is decided
to be one thing or the other. The engine behaves perfectly throughout that
second bug, which is why one file was not enough.

**The wallet's Paystack customer is deliberately its own**, created against a
`you+ebupay@…` alias. Paystack keys customers by email and gives each one
dedicated account, so a wallet created against the plain address would be handed
the SAME account number as that client's per-job virtual account — and an
inbound transfer would be genuinely ambiguous. The webhook matches a top-up on
the **receiver account number**, before any job fallback, and
`createFundingAccount` refuses to store a number that already belongs to a job.

### One settle path

`paymentController.settleJobAsPaid(job, { channel, gatewayReference, req })` is
now the ONE way a job becomes paid — card, transfer and EBUPAY all end there,
so the receipt number, the worker's `jobsCompleted`, the emails and both push
notifications are identical however the client paid. It is idempotent and it
**throws** rather than swallowing, because the EBUPAY caller has already taken
the money and needs to know to give it back.

**NOTHING MAY BE AWAITED AFTER `await job.save()` IN THAT FUNCTION.** Failsafe
4 — debit, then reverse if the settle throws — is only correct while a throw
means the job did *not* settle. Today it does: the save is the last await, and
the worker's count, both emails and both pushes are fire-and-forget with their
own `.catch()`. Add one `await sendReceipt(...)` after it and the failsafe
inverts — a slow SMTP timeout on a job that really is paid hands the client
their money back and leaves the job settled, EBUTECH absorbs the difference,
and nothing reports a problem because the reversal looks like it worked.
`scripts/check-wallet.js` asserts it structurally and `verify-wallet.js`
injects a stray await to prove the assertion bites.

### Spending it: where a payment starts

**`#/pay` (website) and `/(client)/pay` (app)** — the "Pay a job" action opens a
screen of bookings at `awaiting_payment`, with the balance above them and
"EBUPAY covers this" on the rows it does. It used to be a shortcut into the
whole Bookings list — every job the client has ever had, most of them paid.

**A row opens the BOOKING; it does not pay from there.** The booking screen
carries the price breakdown, so nobody pays a figure they have not seen what is
behind, and it is the one place a payment is initiated — a second Pay button on
a second screen is a second thing to keep in step with this API.

On the booking, the EBUPAY rail leads the payment block (above the transfer
account and the checkout) **when the balance covers the bill**; when it does
not, it shows the balance, the shortfall and Add money, and offers no Pay
button the server would refuse. The comparison is display only — the debit is
the atomic conditional update in `utils/wallet.js`, so a balance read a minute
ago, or one another device has since spent, cannot become an overdraft.

**One gold button on the screen.** Both rails were full-width gold, eight
inches apart — two equally loud answers to "how do I pay", and gold in this
system means LIVE or OWED rather than "a button". The gateway steps down to the
quiet treatment while EBUPAY leads, and takes the gold back when it is the only
way to pay. Same condition on both surfaces, computed once per screen
(`ebupayCovers`) so the rail and the button cannot disagree. The website check
MEASURES what actually paints rather than reading class names, because
`.btn-quiet` could stop being quiet in the stylesheet and the markup would
still look right.

**The PIN keypad is a keypad, not a calculator.** Bare digits with a press
fill, no boxes; the pad sits on the floor of the screen under a thumb with the
slack split above it, and centres instead on a laptop where there is no bottom
edge to reach for.

**The request carries no amount** — only `{ code, pin }`. The amount is read off
the job (failsafe 3), and both check scripts assert the client never sends one.

### Notifying a top-up

`utils/push.js` gained **`notifyClient(clientId, message)`** — the first client
notification not tied to a booking. It records to the in-app feed by
email/phone10 (the Notification model addresses a client that way, and may have
no account), respects `notificationPrefs`, and pushes to the account's devices.
The webhook calls it on a credited top-up with `{ type: 'ebupay_topup' }` and,
per rule 5, **no amount and no account number** — that renders on a locked
screen in public; the figure is on the wallet screen after the tap.

**The app draws it itself when it is open.** `IN_APP_TYPES` in `src/push.ts`
lists the types whose OS banner is suppressed while the app is foregrounded
(`handleNotification` only runs then), and `src/components/InAppNotice.tsx`
renders an in-app banner instead — tappable through to EBUPAY. Backgrounded or
shut, the OS notification arrives exactly as before. A type listed in
`IN_APP_TYPES` with no in-app renderer would silently vanish whenever the app
was open, so that list and that component move together.

### Still open

- **Withdrawal is not built and should not be** until somebody has thought
  about fraud: paying money OUT to a client is a different regulatory posture
  from collecting it.
- **`pending` ledger entries** are a crash between claiming a reference and
  moving the balance — milliseconds wide. `check-wallet.js` reports any that
  survive; a sweeper that reconciles them automatically is not built.

### Verified

`scripts/check-wallet.js` — ten scenarios against the real engine, including
**twenty concurrent payments against a balance covering three** (exactly three
post, the balance lands on zero). `scripts/verify-wallet.js` rewrites the engine
**seven** ways — starting with the read-then-write from the brief — and requires
the check to fail on every one. All seven caught.

There is no MongoDB in the build environment, so those run against an in-memory
harness that reproduces the three database behaviours the engine depends on
(atomic `findOneAndUpdate`, a unique index, and real interleaving). That proves
the engine given those behaviours; it does not prove MongoDB provides them,
which is documented behaviour we rely on. Named here so the scope is not
mistaken.

---

## NEW-31 — A radius scale on both surfaces, and the browse tiles stop repeating ✅ BUILT (website + app)

Two UI changes, both of which the app and the website have to make together or
a client sees two different products. **No API change; nothing here needs the
backend.** It is written down because `--radius-*` in `public/portal.css` and
`radius` in the app's `src/theme.ts` are now a shared contract, and the app's
`scripts/check-swiss.js` reads this repo's CSS to prove they agree.

### The scale

Rule 1 of the design system used to be "no corner radius, anywhere". That was a
real position and it held for a year, but across a whole product it read as
severe rather than as disciplined, and severity is not what somebody wants from
the screen that is about to take their money.

| token | value | for |
|---|---|---|
| `xs` | 4px | a mark, a tick, a checkbox: under ~12px, where more rounds it into a blob |
| `sm` | 10px | controls under the thumb: inputs, icon tiles, small buttons, avatars |
| `md` | 14px | the workhorse: cards, tiles, buttons, bubbles, tabs |
| `lg` | 20px | blocks that own a screen: a sheet, the ID card, the arrival code |
| `xl` | 24px | the one step above `lg`; nothing in the portals or the app's Swiss screens needs it yet |
| `pill` | 999px | genuinely pill-shaped and only that: a count badge, a switch, a dot |

**The curve rises with the box.** A 20px radius on a 24px badge is a circle; a
6px one on a full-width sheet is a rectangle with the corners filed off.
Matching the curve to the size is what makes eight components read as one
family, and it is the reason this is a scale rather than one number.

The numbers live in exactly two places: the `[data-portal]` block in
`public/portal.css` (near the marketing site's own, older tokens — do not
confuse the two) and `radius` in the app's `src/theme.ts`. Nothing may write a
literal. A hand-written `border-radius: 7px` is the drift nobody catches in
review and everybody feels on the screen.

### Where a curve does NOT go

- **A full-bleed band stays square.** A row that touches both edges of the
  screen has no corner of its own: the curve lands a few pixels inside the
  device's own edge and reads as a notch cut out of it.

  **The account is edge-to-edge at phone width**, which makes this most of the
  page rather than an edge case: every block gives itself the screen gutter
  internally (`.card` is `padding: 18px var(--sp-wrap-x)`), so it measures the
  full 390px on a 390px viewport. `.card` and its variants, `.row` /
  `.row-static`, `.row-b`, `.chat-row`, `.notif`, `.isearch` (which breaks out
  of the gutter deliberately, with a negative margin), `.py-card`, the
  `.earn-hero` and the `.idcard` are all bands and all square. The curve lands
  on what is genuinely inset: the browse tiles, icon tiles, chips, inputs,
  avatars, the wallet actions, buttons inside a card, the sheet.

  This was not obvious by eye and was not caught by rendering the screens: a
  14px radius on a block whose background matches the page is invisible until
  the block gains a fill or a border, which only some states do. It took
  measuring every painted element against the viewport width.

  One thing was moved rather than squared. A `.btn` placed as a SIBLING of
  those blocks, rather than inside one, had no gutter and ran the full width
  of the phone ("Book Chidi again" on a finished job; the payout action).
  `[data-portal] #view > .btn` now takes the same gutter its neighbours give
  themselves, so it is inset and rounded — which is what the app does, and a
  control that is flush on one surface and inset on the other is exactly the
  drift this scale exists to prevent.
- **An anchored sheet gets two corners, not four.** Its bottom edge is flush
  with the bottom of the viewport, so rounding it rounds two corners that are
  not there. `border-radius: var(--radius-lg) var(--radius-lg) 0 0`.
- **A full-screen dimmer gets none.** There is nothing outside it to show
  against.

### The browse tiles

A home tile is a quarter of the row, so it carries the **shortest true name**
for its category and the category's own screen carries the full one: "CCTV" on
the tile, "CCTV & Security Systems" at the top of the screen it opens. Nothing
is hidden, and a client scanning eight tiles reads eight words rather than eight
wrapped phrases.

Home shows seven and a More, in this order: **Electrical · Web · Solar · CCTV ·
AC · Interior · Furniture**. It is a preference applied to the LIVE catalogue,
not a hardcoded list — a category the server does not send simply is not there,
and one nobody listed still appears after the ones that are, so adding a
category in the admin panel never makes it invisible.

**The bug this fixes:** two tiles both read "Electrical". The label patterns are
tested most-specific-first and `/electric/` had nothing above it, so "Industrial
Electrical & Automation" matched it too — and the ordering ranked both on the
same pattern, which put the pair side by side. `/interior/` above `/furnitur/`
was the same bug one row down, turning "Furniture & Interior Services" into a
second "Interior". Reordering fixes today's catalogue; a dedupe ladder (the
short label, then the trimmed name, then the full name — first tile to claim a
word keeps it) fixes the collision an admin creates tomorrow, which is the only
version that stays fixed.

### Also in this pass

`.wal-amount` was `clamp(40px, 12vw, 58px)` and grew to 58px on a laptop while
the app's balance sat at a flat 40. One client, two devices, two
different-looking wallets. Now `clamp(34px, 10vw, 40px)`: the clamp stays
because a 320px phone still has to fit ₦1,234,567.89, but it tops out where the
app does.

### Verified

- `scripts/check-swiss.js` (this repo) — the `[data-portal]` tokens are the six
  numbers above, and every `border-radius` in the portal resolves to one of them.
- `scripts/check-swiss.js` §6 (app repo) — a registry of the full-bleed bands
  that must stay square, plus a detector for sheets anchored to the bottom edge.
  It also reads THIS repo's `portal.css` when the two are checked out side by
  side, and says so rather than passing silently when they are not.
- `scripts/verify-swiss-geometry.js` (app repo) — injects the twelve ways this
  can regress (a curve on a full-bleed row, on the progress rail, on the dimmer;
  all four corners on a sheet; the scale quietly changed on one surface; a
  hand-written `7`) and requires the check to fail on every one. All twelve
  caught.
- `scripts/check-cat-icons.js` / the app's `check-category-icons.js` — assert
  the seven labels and their order, that no two categories share a tile label,
  and that adding a deliberately colliding category ("Electrical Maintenance",
  "Interior Fittings") still produces a distinct row.

---

## NEW-32 — The worker panel: a portrait instead of a fifth tab ✅ BUILT (website + app)

A full rebuild of the worker side on both surfaces. **One backend change only**
(a status code, below); everything else is client work, written down here
because the app session cannot see it otherwise and the two halves have to move
together.

### The bar lost Account and gained EBUCHAT

**Home · Jobs · Earnings · EBUCHAT.** Account held a quarter of the bar and it
was the screen a worker opened least. A bar spends its quarters on the places
you WORK; who you are is a thing you check, not a place you work.

EBUCHAT had earned the slot twice over: messages were a screen pushed from
inside Jobs, so a client waiting on a reply was two taps away and had to borrow
the Jobs badge to announce itself. **The unread badge moved with it**, onto the
tab that actually answers the message.

### The account opens from the worker's own portrait

Top left of every worker screen, on both surfaces. Tapping it slides the
account over the app.

- **It covers the tab bar and the desktop rail, deliberately.** A drawer that
  leaves the navigation showing reads as one that failed to open, and it puts
  two navigations on screen at once. In the app it is a `Modal` mounted at the
  worker area's ROOT, not inside the tabs, so Android's back button closes it
  and it survives a push to the job detail.
- **Three ways out**, because a panel you can only close one way is a trap: the
  backdrop, the keyboard (Escape on the web), and dragging it off the left edge
  in the app. The app's backdrop dim is interpolated off the panel's own
  position, so a half-dragged drawer has a half-strength dim.
- **The portrait is on all four tabs**, not only Home. On Home alone, a worker
  in Jobs who wanted their ID card would have to go Home first, which is a
  longer trip than the tab they just lost. The dot on the portrait is the
  drawer's badge: anything waiting inside has no other way to say so.

### The account split three ways

| | |
|---|---|
| **The drawer** | the hub: ID card, payout account, notifications, EBUCHAT, settings, support, sign out |
| **Profile** (`#/profile`, `/(worker)/profile`) | the RECORD: photo, name, credential, trades, standing, and what EBUTECH holds |
| **Settings** (`#/settings`, `/(worker)/settings`) | the part that CHANGES things |

The old account view was doing all three at once and carried five headings of
which exactly one row was a setting. Settings is now only what a worker
genuinely controls: availability, where the money lands, what EBUTECH may
interrupt them about, and the terms. Name, trade, state, phone and email stay
on the profile as facts, because EBUTECH changes those.

**`#/account` still resolves**, to the same screen as `#/profile`. Links to the
old path are loose in the world and a renamed path must never dead-end (rule 1).

### Home stopped repeating the job

It reproduced the live job in full: a bracketed hero with the service, client,
address, next action and two buttons, then a second row for the other live job,
then a link to the rest. Three answers to one question, each a worse version of
the Jobs screen one tap away.

Home now carries **one row**: how many jobs are live, whether any is waiting on
an answer, and an arrow. The row changes WEIGHT rather than SHAPE when
something needs answering, because a second layout for the urgent case would
rearrange the screen under somebody's hand as jobs land.

### The gold bracket is gone from the worker side

A 2px gold rule above and below a faintly gold ground was the system's
construction for "the loudest thing on this screen". On the client side it
appears once per screen and is right. On the worker side it had reached **five
screens in the app and six in the portal**, by which point it marked nothing: an
accent used everywhere is wallpaper, and a gold bar across a dark screen is what
every dark dashboard does.

**The rule now: the accent is INK, not furniture.** Gold is type, a dot, or the
fill behind a tag. Never a rule, a border, or a bracket round a block. What
marks a block instead is the size of what is in it and the air around it: the
payout estimate is 46pt gold on plain black.

The faint gold GROUND stays where a block genuinely is the only thing on the
screen (the ID card, the job's current action). Only the bars came off. On the
website this is a `[data-portal="worker"]` override, because the rule that draws
the bars lives in the shared layer above it.

### The one backend change: a wrong payout PIN was signing workers out

`POST /api/worker/payout` answered a **bare 401** when the confirming PIN was
wrong. Both clients treat a 401 on an authenticated request as "your session is
gone", so mistyping your own PIN while pointing your earnings at a bank account
logged you out and told you your session had expired.

It is the same bug the client wallet had. Fixed the same way:

```
403  { status: 'fail', code: 'PIN_WRONG', message: 'That PIN is not correct.' }
```

**Both clients also carry the guard now**, as a second lock: a 401 whose body
names `PIN_WRONG`, `PIN_LOCKED` or `PIN_REQUIRED` never clears the session.
The app's `request()` (worker) had no such guard at all; `publicRequest()`
(client) already did.

### And the app had no payout screen at all

The portal has had one since the payout engine shipped. A worker who only ever
installed the app could accept jobs, finish them, watch the estimate build up on
Earnings, and have no way to say which account to send it to. Nothing said so
either: Earnings talked about payouts reaching "your account" as though one were
on file.

The app now has `/(worker)/payout`, using the existing endpoints unchanged:
`GET /api/worker/payout`, `GET /api/worker/payout/banks`,
`POST /api/worker/payout/resolve`, `POST /api/worker/payout`. Same three steps
as the portal: pick the bank from a list, resolve so the BANK says whose name is
on the account before any money is pointed at it, then confirm with the PIN.

### Em dashes

Removed from every user-facing string on both surfaces. Both check scripts had
the same blind spot and both are fixed:

- The **app's** read only JSX text and a list of props, so an em dash assembled
  in a ternary or held in a `const` was invisible. Rule 1 reads every string
  literal now. That found 36.
- The **website's** explicitly EXEMPTED a lone `'—'` as a placeholder. That was
  a reasonable position and is no longer the product's: a dash in a figure slot
  reads as a number that failed, not one that is absent. What replaced them says
  something true instead: **"New"** for a professional with no reviews yet,
  **"Not issued"** for a credential that has not been, **"…"** for a figure
  still loading, and nothing at all where a receipt has no line.

### Verified

- `scripts/check-worker-panel.js` (this repo) RENDERS the portal and measures:
  the four tabs, the badge on EBUCHAT, the portrait, that the drawer covers the
  tab bar (a hit test, not a class name), that Escape and the scrim close it,
  that all 11 screens render, and that `#/account` still resolves. The gold
  bracket is checked as a COMPUTED style across all 11 screens, because the rule
  that draws it is in the shared layer and the override that removes it is 2000
  lines further down: only the browser knows which won.
- `scripts/verify-worker-panel.js` breaks each of those twelve ways and requires
  the check to fail every time.
- The app has its own `check-worker-panel.js` / `verify-worker-panel.js` pair
  (13 faults) reading its source, plus `check-swiss` extended to the new
  full-bleed bands.
- `check-account-shape.js` asserted the PIN guard with ONE regex for the shape
  shared by both request paths, so once the worker's grew a copy the regex
  matched whichever still had it and breaking the client's changed nothing. Now
  one assertion per handler, named by the handler it calls.

---

## NEW-33 — A notification lands on the thing it is about, and reading it marks it read ✅ BUILT (backend + website + app)

Reported: *"when I see a notification example a client sent a message like social
media apps does it should take me to the message itself and mark the notification
as read then the number turns off but it's just taking me to the general job lists
of the worker."*

Both halves were true, on all three surfaces.

### 1. Where a notification led

The app routed on the SHAPE of the push payload rather than its `type`: any
`code` meant the client's booking screen and any `jobId` meant the worker's job
screen. That is right for two thirds of the types and wrong for the rest:

| type | carried | landed on | lands on now |
|---|---|---|---|
| `job_message` (worker) | `jobId` | the job | **the conversation** |
| `job_message` (client) | `code` | the booking | **the conversation** |
| `payout_processing` | `payoutId` | **nothing at all** | Earnings |
| `payout_paid` | `payoutId` | **nothing at all** | Earnings |
| `ebupay_topup` | nothing | nothing (patched around) | EBUPAY |

The worker PORTAL was worse. `openNotification` read:

```js
if (jobId && jobs.some(…)) { go('jobs'); return; }
go('jobs');
```

Two branches, one destination: every notification a worker could receive landed
on the job list. The client portal sent everything to its booking, so a message
and a wallet top-up both missed.

**The rule now:** the `type` decides, and the id on the payload says which side
it is for — `job_message` and `payment_confirmed` are sent to BOTH audiences
with a different id each way. Three tables that must agree:

- app: `src/pushRoutes.ts` (`DESTINATIONS`, `routeForPush`)
- both portals: `public/portal-chrome.js` (`NOTIF_DESTINATIONS`, `P.notifRoute`)

An unknown type still falls back to the old shape rules, so a type added on the
server before an app release ships lands on the booking or the job rather than
nowhere.

### 2. NEW ENDPOINT: mark some of them read

```
POST /api/worker/notifications/read    { ids?, jobId?, types? }
POST /api/client/notifications/read    { ids?, code?, types? }
→ 200 { status, data: { unread } }        the count that is LEFT
→ 400 when the body names nothing, or an id/code is malformed
```

Listing the feed was the only thing that ever marked anything read. That is
right for the feed and wrong for everything else, because it is not how anybody
reads a notification: they tap the one on their lock screen, land on the
message, read it, and get on with their day. The bell then kept a dot for
something already dealt with, and the only way to put it out was to open a
screen there was no reason to open.

- **By booking, not by row.** Three messages about one job are three rows;
  reading the thread deals with all three. Clearing only the tapped one would
  leave a badge saying 2 for messages that were just read.
- **At least one selector is required.** An empty body is a 400, not "mark
  everything": clearing a feed is a decision somebody makes on purpose, and a
  bug that sends `{}` must not do it silently.
- **Scoped to the caller's own filter**, exactly like `DELETE /:id`. An id, a
  code or a job from somebody else's feed matches nothing. The client's filter
  is itself an `$or` (email, or a VERIFIED phone), so the selectors are merged
  under `$and` — two `$or` keys in one object is the second silently winning,
  which here would have dropped the ownership rule entirely.
- Answers the remaining count so a badge can be set from the response rather
  than refetched.

Called from: the app's push tap (`app/_layout.tsx`, choosing the endpoint by
which side `routeForPush` returned), and opening any conversation
(`src/useChat.ts`, once per conversation, not per poll).

### 3. Also in this change

- **A shut EBUCHAT thread no longer shows a live composer.** `useChat` started
  `canSend: true` and did not reset it when the conversation changed, so every
  thread rendered a Send button for the length of one request — including ones
  that shut hours before — and a worker who typed into it had the message
  bounce off the server's guard. It starts shut, resets with the conversation,
  and `ChatScreen` draws neither the composer nor the closed-reason bar until
  the thread is known. The server was always right; only the screen was not.
- **The worker's Message button is offered on a finished job**, reading
  "Messages". It was hidden once the thread shut, which took the RECORD of what
  was agreed off the one screen anybody would look for it on.
- **The worker drawer is two rows.** It had eight, and six were somewhere else
  already: payout account, notifications, EBUCHAT, chat with EBUTECH, the
  worker agreement and sign out. What is left is My EBUTECH ID and Settings.
- **The booking code copies.** `EBU-XXXXXX` is what support asks for and what a
  worker quotes when a payment has not landed, and it was plain text. App:
  `CopyCode` in `swiss.tsx`. Portal: `.job-code` with `data-copy`.
- **Worker Home says "Good morning" and a name.** It appended the worker's own
  trade, on their own home screen, beside their own photograph.
- **A wrong payout PIN answers 403 + `PIN_WRONG`, never 401** (carried from
  NEW-32; `check-payout-account.js` asserted `401` and therefore read the fix
  as "a wrong PIN was accepted").

### Verified

- `scripts/check-notification-routing.js` (APP repo) EXECUTES the real routing
  table through sucrase — `src/pushRoutes.ts` has no imports precisely so it
  can be loaded outside React Native. It reads the type list out of THIS repo's
  controllers, so a type added on the server with no destination in the app is
  a failure rather than a silent fallthrough; it resolves every destination to
  a real file under `app/`; it refuses six crafted payloads; and it asserts
  that both feeds and both mark-read call sites exist.
- `scripts/verify-notification-routing.js` breaks it fifteen ways and requires
  the check to fail every time. Two of the fifteen were MISSED on the first
  run, both because a regex matched a name that survived the deletion
  (`markNotificationsRead` still appeared in the helper whose only CALL had
  been removed; `markedRef` still appeared in the `useRef` whose guard had
  been). Both tightened to assert the behaviour rather than the name.

---

## NEW-34 — Every error message in production was an empty string ✅ FIXED (backend + website + app)

Reported: *"when a worker inputs a wrong code it should show invalid code, not
error 403 or timeout. Users don't understand what 403 or 401 mean."*

They were right, and the cause was one line in `middleware/errorHandler.js`.

### What was happening

```js
let error = Object.assign(Object.create(Object.getPrototypeOf(err)), err);
```

`Object.assign` copies **own enumerable** properties. `Error.message` is an own
property that is **not enumerable** — `super(message)` defines it that way, and
every `AppError` goes through `super(message)`.

So `statusCode`, `status` and `isOperational` (ordinary assignments) all copied
across perfectly, and `message` came out as `''`. Every operational error in
production answered:

```json
{ "status": "fail", "message": "" }
```

An empty string is falsy, so both clients fell through it to their own
placeholder — and both placeholders carried the number:

- app: `` `Request failed (${res.status}).` ``
- worker portal: `'That request was refused (error ' + res.status + ').'`

A worker who mistyped a client's arrival code was shown **"error 403"** where
the server had written *"That code does not match. Please check with the client
and try again."* This was true of **every error message in the product**, not
just that one.

**It was invisible in development**, because `sendErrorDev` sends the original
`err` with its message intact. It only ever happened in production.

### The fix, in three layers

1. **`middleware/errorHandler.js` no longer clones.** Every handler below it
   RETURNS a new `AppError` rather than editing the one it was given, so
   working from `err` directly mutates nothing — the clone was never needed.
   The four `if`s became `else if`: they are mutually exclusive kinds of error,
   and re-testing `error.name` after reassigning `error` was reading the NEW
   error's name. `sendErrorProd` also refuses to send a blank message.
2. **Neither client can render a status code.** The app builds its Error text
   from `messageForStatus` (`src/errors.ts`) at the one place an Error is made
   from a failed response, so no screen can print a number even if it forgets
   to call `friendlyError`. Both portals share `P.failureMessage` /
   `P.statusMessage` in `portal-chrome.js`, worded identically to the app's.
   `err.status` still carries the number for support; it is just not in the
   sentence.
3. **A JavaScript fault is not an error message.** `friendlyError` now trusts
   the text of an error only when it carries a `status` (everything `api.ts`
   throws does — a real status, or `0` for a network failure). Anything else is
   a programming fault, and *"undefined is not an object (evaluating
   'j.service.name')"* is not something to put in front of somebody standing at
   a client's door. All 21 screens that rendered `e.message` directly now go
   through it.

### Verified

- `scripts/check-error-messages.js` runs the REAL error handler in production
  mode and reads what comes out for five real sentences off the real
  controllers, asserts it never sends a blank one and never leaks a programming
  fault's text, greps five client surfaces for a status in a string, EXECUTES
  both surfaces' status tables and compares them word for word across 13
  statuses, and walks all 98 app files for a screen printing what it was
  handed.
- `scripts/verify-error-messages.js` breaks each of those ten ways, including
  putting the `Object.assign` line back, and requires the check to fail every
  time.
- The check's first version flagged the handler's own comment, which quotes the
  offending line so the reason survives. It strips comments now: a rule that
  fires on the documentation of itself is a rule nobody keeps.

---

## NEW-35 — EBUPAY: the whole ledger, a receipt, and a staff-verified refund ✅ BUILT (backend + website + app)

**The gap.** The money engine was already right — an append-only ledger as the
source of truth, kobo integers, a unique `reference` as the idempotency key, an
atomic conditional debit, a balance the ledger re-derives (`check-wallet.js`).
What sat on top of it was not.

`GET /wallet/entries` took ONE parameter: a limit, capped at 100. That is a
"recent activity" strip, not a history. "How much did I spend in August",
"where did that ₦20,000 go", "show me the one that failed" and "find PSK-…"
were all unanswerable, and a client with two years of EBUPAY use could not
reach their own eleventh page. There was no per-transaction receipt at all, and
**no admin surface whatsoever** — so a client saying "I paid ₦40,000 and it
never arrived" could not be looked up, and a refund could not be issued short
of a database shell.

### The client's three endpoints

```
GET /api/client/wallet/entries
  ?limit=25                     1..100
  &cursor=<opaque>              from the previous response's nextCursor
  &period=today|week|month|last-month|year
  &from=YYYY-MM-DD &to=YYYY-MM-DD
  &kind=topup|payment|refund|reversal|adjustment
  &status=pending|posted|failed
  &q=<prefix>                   reference, jobCode or gatewayReference

→ { status, results, nextCursor, data: [entry] }
```

**A CURSOR, NEVER AN OFFSET.** `skip` on a collection still being written to
skips ROWS. On a ledger that is a transaction which appears on no page at all,
and to the person reading it that is money that went missing. The cursor is the
sort key itself — `<ISO createdAt>|<id>`, base64url — and both halves are
needed because several entries can share a millisecond.

**Windows are LAGOS windows.** Nigeria is UTC+1 all year, so month boundaries
are computed at +1. In UTC, an 11:30pm top-up on the 31st files into the
following month and the monthly total then disagrees with the list underneath
it. `period=all` (or no period) has no floor: a history with a floor is not a
history.

**Search is an anchored prefix**, escaped, over indexed fields only. An
unanchored regex across a client's whole ledger is a collection scan anyone can
trigger from a phone by typing one letter.

```
GET /api/client/wallet/summary?period=month|year[&at=<ISO>]
→ { period, from, to, funded, spent, refunded, reversed,
    transactions, failed, pending, balance,
    months: [{month, funded, spent}] | null }
```

Computed in the DATABASE over the same window `historyQuery` builds for the
list, so the total and the list cannot disagree. **Failed rows are counted, not
summed**: a refused payment moved no money, so putting it in `spent` would make
the totals disagree with the balance, but hiding it loses the answer to "I
tried three times and it would not go through". `months` is 12 buckets on a
year and `null` on a month. `balance` is a NOW figure, not a window one — both
surfaces label it that way and keep it out of the window-totals block.

```
GET /api/client/wallet/entries/:id
→ { ...entry, balanceBefore, gatewayReference, failureReason,
    decisionNote, createdAt, postedAt }
```

`balanceBefore` is **derived** as `balanceAfter - amount`, never stored: a
second copy of a number already in the row is a second copy that can disagree
with the first. Null on anything that did not post. `decisionNote` is the
reason a staff member gave for a refund. **The staff member's name is
deliberately absent** — the client is owed the explanation, not the identity of
the employee, and putting it on a customer-facing receipt is a way to have them
contacted directly. Scoped by `{ _id, wallet }` in the QUERY rather than
checked after a `findById`.

### The admin desk

```
GET  /api/admin/wallets?q=<email|name|phone>     any admin
GET  /api/admin/wallets/:clientId                any admin
POST /api/admin/wallets/:clientId/refund         MAIN ADMIN ONLY
     { reference, amount?, reason }
```

Reading is a sub-admin's job — answering a client about their own balance is
ordinary support work. Issuing money is not.

The detail response carries a `reconciliation` block (`cached`, `derived`,
`drift`, `agrees`) and the panel prints it in red when they disagree, because a
nightly script is not where somebody handling a live complaint finds out that
the balance and the ledger have diverged.

### A refund is a decision, and it is never automatic

`utils/wallet.js` gained `refund()` alongside `reverse()`, and the difference is
the whole point:

- **`reverse`** is mechanical: a debit posted, the job it was paying for then
  failed to settle, so the money goes back because it never bought anything.
- **`refund`** is a JUDGEMENT. The job happened, the money was correctly taken,
  and a member of EBUTECH staff has read a complaint and decided some or all
  should go back. **There is no path anywhere in the system that does this on
  its own** — not a stage change, not a cancellation, not a rating. If there
  were, "the client says the work was bad" would be a way to have a job done and
  keep the money.

Four guards, each of which is a way money gets minted without it:

1. `adminId` is required — it throws `NO_ACTOR` without one. A ledger row with
   no name against a human decision is the row an audit stops at.
2. The original must have **posted**. Refunding a refused payment credits a
   client for a payment they never made.
3. The amount cannot exceed the original.
4. `RFD:<original reference>` is the idempotency key, so a payment refunds
   **once, for all time**. Two admins on one complaint, or one double-click,
   collapse to a single credit — the database refuses the second, exactly as it
   does a replayed webhook. That is also why there is no partial-then-partial: a
   second partial would need a varying reference, and a varying reference is a
   refund that can be issued twice.

`WalletEntry` gained `actorAdmin` and `reason` for this. No admin path writes
`balanceKobo` — `check-wallet-desk.js` asserts the desk contains no update
operator at all.

### For the app

`clientAuthApi.walletHistory / walletEntry / walletSummary` in `src/api.ts`;
screens at `app/(client)/wallet-history.tsx` and
`app/(client)/wallet-receipt/[id].tsx`, reached from a "See all" on the wallet
tab and by tapping any activity row. The website account has the same two
screens at `#/wallet-history` and `#/wallet-receipt/<id>`.

**Checks:** `check-wallet.js` (unchanged, still green) and the new
`check-wallet-desk.js` — a refund happens once and only against money that
moved, the ledger still re-derives every balance after all of it, a window
means one thing to the list and the total, a cursor cannot drop a row, a
receipt adds up, and no admin path moves money without a ledger entry naming
who did it.

---

## NEW-36 — The application form asks each profession only what it needs ✅ BUILT (backend + website)

**The complaint, verbatim:** *"the form they'll fill based on everything and
some jobs doesn't need certificate (it should be optional) like web development
… the form has too much contents some contents the person might not need to
fill."*

Walking it as six real applicants found worse than that.

- **A CV was required of everybody.** A cleaner, gardener, security guard or
  driver with twenty years of work very often has no CV, no computer and no way
  to make one. That is a hard wall at step four, in exactly the professions
  EBUTECH needs volume in.
- **A remote developer was asked which towns they could reach and how they
  travelled there**, both required, neither answerable.
- **COREN — which regulates ENGINEERS — was in front of every applicant**,
  including cleaners and web developers. Not a neutral extra field: it reads as
  a bar they do not clear.
- **Nobody was ever asked for a driving licence, including the Drivers.**
- **A software applicant could not send a link to their work**, which is the
  single most useful thing about them.
- **The submit endpoint checked NO documents at all.** The browser gated them
  and the browser is advice: `/api/careers/apply` takes a plain multipart POST
  from anywhere, so an application with no identity document could be filed as
  pending like any other. For a company whose whole proposition is that it
  verifies the person it sends into your house, that is the wrong end to be
  lenient at.

### A profession describes its own shape

`Profession.requirements`, on the admin-managed collection — not a lookup table
in code, for the same reason the profession LIST is not one: hardcoding meant a
deploy to hire for something new.

```js
requirements: {
  workMode:       'onsite' | 'remote' | 'either',   // default 'onsite'
  cv:             'required' | 'optional',          // default 'optional'
  certificate:    'required' | 'optional',          // default 'optional'
  licence:        'required' | 'optional' | 'none', // default 'none'
  driversLicence: 'required' | 'none',              // default 'none'
  portfolio:      'required' | 'optional' | 'none', // default 'none'
}
```

`GET /api/professions?forApplication=1` now returns `requirements` on every
row, always complete: `Profession.requirementsOf()` fills the gaps, so a role
seeded before the field existed still answers with the full shape. **The
defaults are the permissive ones** — an admin who adds "Locksmith" tomorrow
gets an onsite trade with nothing mandatory beyond identity, which is a form
somebody can finish.

Seeded shapes: software roles are `remote` + CV + portfolio; regulated
engineers are CV + optional licence (COREN); Safety Officer (HSE) needs the
certificate, because there the certificate IS the qualification; Driver and
Heavy Equipment Operator need a driving licence; every trade and general role
keeps the permissive default. `ensureProfessions` **backfills** existing
installs, writing only where `requirements` is absent, because the seed itself
only ever writes into an empty collection.

### Both halves enforce it, and they cannot drift

The form reads the same document to decide what to show; the submit endpoint
re-reads it to decide what to accept. Three documents are required of EVERYONE
whatever they do — a government ID, a proof of address, and a photograph —
because that is what "verified" means here. A 422 names everything that is
missing in one sentence rather than "please check the form and try again",
which at the end of a seven-step application after a long upload is where
somebody closes the tab.

New: `portfolioUrl` on the application (shown on the admin record as TEXT, not
an anchor — an applicant-supplied link clicked out of an authenticated admin
session is a way to be walked somewhere), and a `driversLicence` upload field
declared to multer.

**Checks:** `check-apply-shape.js` walks the form as six applicants and asserts
what each is shown, what is required, that nothing hidden can block Next, that
a file abandoned by switching profession is not uploaded, that a reload gives a
returning developer their own form back, that a real POST with no documents is
refused, and — the one that matters — that for **all 40 seeded professions the
server demands exactly the set the form asked for**. `verify-apply-shape.js`
breaks ten of those on purpose; all ten are caught.

---

## NEW-37 — The EBUTECH shop: products, basket, orders, payment ✅ BUILT (backend + website + app)

EBUTECH makes products now, the first being the **solar tank**, a portable
5-in-1 solar generator. The shop sells them from the app and the web account,
paid to EBUTECH. Everything is under **`/api/shop`**; the admin half is under
`/api/admin/shop`. Code: `controllers/shopController.js`,
`utils/shopPricing.js` (pure), `models/Product.js`, `models/ShopOrder.js`,
`routes/shopRoutes.js`. Check: `node scripts/check-shop.js`.

### Public (no session)

| Call | Answer |
|---|---|
| `GET /api/shop/products` | `{ data: Product[], checkoutOpen }`, switched-on products in the admin's order |
| `GET /api/shop/products/:slug` | `{ data: Product, checkoutOpen }`, or 404 |
| `POST /api/shop/quote` `{ items: [{ productId, qty }] }` | `{ data: Quote }` (`Quote.checkoutOpen` too) |

**`checkoutOpen` is the shop's switch** (models/ShopSettings, off by default,
flipped by the main admin in the dashboard). While it is `false` the
catalogue, product pages, basket and quote all work, `POST /orders` answers
**503 `CHECKOUT_CLOSED`**, and both clients say "Ordering opens soon" and hold
the Check out button. It is switched on after one real test-mode payment has
gone end to end. Orders already placed can still be paid while it is off.

```ts
Product = {
  id, slug, name, tagline, description,
  highlights: string[], specs: { label, value }[],
  images: { url, thumb }[],   // absolute; url ~1200px for the gallery, thumb ~400px for rows (CDN, best format)
  priceNaira: number, compareAtNaira: number | null,                   // whole naira
  deliveryFeeNaira: number, deliveryNote: string, warranty: string,
  maxPerOrder: number,
  availability: { state: 'in_stock' | 'low' | 'out_of_stock', left?: number }, // left only when low (< 5)
}
Quote = {
  ok: boolean,                       // false when any line cannot be sold as asked
  lines: { productId, slug, name, image, unitNaira, qty, lineNaira, deliveryFeeNaira }[],
  subtotalNaira, deliveryNaira, totalNaira,   // ONE delivery per order, the highest fee
  problems: { productId | null, code, message, available? }[],
}
```

`problems[].code` is one of `empty`, `too_many_lines`, `unavailable`,
`unpriced`, `bad_quantity`, `over_limit`, `out_of_stock`, `low_stock`.
`over_limit` and `low_stock` carry `available` and the line comes back capped
to it, so a client can follow the server rather than refuse the whole basket.
**Anything else on a basket item (a price, a total) is ignored.** The stock
count itself is never sent.

### Client (protectClient)

| Call | Answer |
|---|---|
| `GET /api/shop/cart` | `{ data: CartLine[] }`, the basket kept for the account |
| `PUT /api/shop/cart` `{ items: [{ productId, qty }] }` | `{ data: CartLine[] }`, replaced (unknown products dropped, 1 to 20 each) |
| `POST /api/shop/orders` `{ items, delivery: { name, phone, address, state, notes? } }` | 201 `{ data: Order }` |
| `GET /api/shop/orders` | `{ data: Order[] }`, newest first |
| `GET /api/shop/orders/:number` | `{ data: Order }` (asks Paystack first if unpaid) |
| `POST /api/shop/orders/:number/checkout` | `{ data: { checkoutUrl } }`, a fresh Paystack checkout |
| `POST /api/shop/orders/:number/cancel` | `{ data: Order }`, only while unpaid |
| `POST /api/shop/orders/:number/pay-wallet` `{ pin }` | `{ data: { paid \| alreadyPaid, order } }` |

```ts
Order = {
  number: 'EBS-XXXXXX',
  status: 'pending_payment' | 'paid' | 'processing' | 'shipped' | 'delivered' | 'cancelled',
  items: { productId, slug, name, image, unitNaira, qty, lineNaira }[],   // copies, never re-priced
  subtotalNaira, deliveryNaira, totalNaira,
  delivery: { name, phone, address, state, notes },
  payment: { status: 'unpaid' | 'paid', channel, checkoutUrl /* only while pending */, paidAt },
  trackingNote: string,                         // the courier line, set at "shipped"
  history: { status, at, note }[],
  expiresAt: string | null,                     // the hold, only while pending
  createdAt,
}
```

`CartLine = { productId, slug, name, image, qty, maxPerOrder }`, never a
price. **The basket follows the person**: both clients keep it locally, merge
it with this copy on the first shop screen after signing in (each product
once, at the larger quantity), then PUT it a moment after every change.

Refusals: 400 `DELIVERY_REQUIRED`; 409 `BASKET_CHANGED` (with a fresh quote in
`data`) when a price changed or the last unit sold between quote and order;
`pay-wallet` answers exactly like `/api/client/wallet/pay`: 428
`PIN_REQUIRED`, 403 `PIN_WRONG` (never 401), 429 `PIN_LOCKED`, 402
`INSUFFICIENT_FUNDS` with `data.shortfall`, 409 `PAYMENT_IN_FLIGHT`;
`checkout` answers 503 `CARD_UNAVAILABLE` without a Paystack key and 409
`EMAIL_REQUIRED` without an email on the account.

**Placing is not paying.** An order holds its units for `SHOP_HOLD_MIN`
(default 120) minutes and gives them back if unpaid. The Paystack callback
returns to `LINKS.accountOrder + number` (`/account#/order/EBS-…`).

### Money (rule 3)

Paystack references are ours, `EBUS-<6>-<hex>`, with `metadata.orderId`; the
webhook recognises them BEFORE the wallet and job matching and never lets one
fall through. EBUPAY debits `SHOP:<number>`, once for all time. Both settle
through one function, which refuses a payment whose amount is not the order
total and flags it (`needsAttention`) for a person. A payment that lands after
the hold lapsed is honoured; if the units have since sold, the order is
flagged rather than refused.

Line and item `image`s on a quote and an order are absolute ~400px thumbnails.

### Push (rule 5)

`{ type: 'shop_order', number }` with a fixed body: paid, on its way,
delivered. **App: route it to `/(client)/order/<number>`** (done,
`src/pushRoutes.ts`; validate `EBS-` and six characters). An email receipt
(`sendShopOrderPaidEmail`) goes out when an order is paid, and the office is
told at `ADMIN_EMAIL` (`sendShopOrderAdminEmail`): a parcel to pack.

### Admin

`GET/POST /api/admin/shop/products`, `PATCH /api/admin/shop/products/:id`,
`POST /api/admin/shop/products/:id/photos` (multipart `photo`, up to eight)
are the main admin's. `GET /api/admin/shop/orders`,
`PATCH /api/admin/shop/orders/:number` `{ status, note }` are open to
sub-admins too, except moving an order to `cancelled`, which is the main
admin's (a paid order's refund is manual). Every move is recorded on the
order's history with WHO made it (`by`: the admin's email, `client` or
`system`); the staff view shows it, the client's does not. A product cannot be
switched on without a price; photographs are added through the upload only
(the dashboard shrinks them in the browser first). `GET/PATCH
/api/admin/shop/settings` `{ checkoutOpen }` is the switch (PATCH: main admin).
A fresh deploy seeds one switched-off, unpriced draft, "EBUTECH Solar Tank".

### Hardening (from a previous store's lessons)

The settling claim reads the order as it was AT the claim, so a payment that
races the lapse sweep re-holds its units; a webhook replay, a forged
signature, an under- or overpayment and a closed shop are each exercised in
`scripts/check-shop.js` §6. Order numbers are crypto-random.


## NEW-46 — EBUCHAT photos ✅ BUILT (backend)

A message can carry ONE photo, from either side, on the existing send routes:

- `POST /api/client/bookings/:code/messages` and
  `POST /api/worker/jobs/:id/messages`, as `multipart/form-data` with a file
  field **`photo`** (JPG, PNG, WEBP or HEIC; up to 10MB as sent) and an
  optional text field **`body`** (the caption). Text-only messages are still
  plain JSON `{ body }`, unchanged.
- A message now reads `{ id, from, body, image, authorName, createdAt }`.
  `image` is `null` or `{ url, thumb, width, height }`: `thumb` (640 wide) for
  the bubble, `url` (1280 wide) for the full-screen view, both WebP/AVIF where
  the phone takes it. `body` may be `''` on a photo.
- The inbox row's `lastMessage` gains `photo: true|false`, so a row can say
  "Photo" when there is no caption.
- Push: "…sent you a photo." instead of "…a message." (still no names).

**Where it is stored**: Cloudinary only (`ebutech/chat`), reduced on the way in
to 1280px at automatic quality; MongoDB keeps the link and the size (about 150
bytes). With Cloudinary not configured a photo is refused with **503** and a
plain sentence; text still works. Errors: 415 not a photo, 413 too large or
more than one, 404 not your booking, 409 thread closed. The photo is uploaded
only AFTER ownership and the open thread are checked. 30 photos per account
per 10 minutes (429). No video.

Proved by `scripts/check-chat-photos.js` (real app, test MongoDB, a fake
Cloudinary that records every upload; moving the upload before the ownership
check makes it fail).

**Built on every client now** (website account, worker portal, both sides of
the app). The website shrinks a photo in the browser before sending, to the
same 1280px / JPEG 70% as the app (`EbuPortal.shrinkPhoto`), and opens a photo
full screen on a tap (`EbuPortal.openPhoto`). The inbox on all four is the 2026
messenger design: search, All / Unread / Open chips, Today and Earlier, and
the EBUTECH Assistant pinned at the top with the gold tick, opening the same
support thread as the Help Center (`EbuPortal.inbox`, the app's `ChatInbox`).
Nothing new on the API for any of it.

**Wording: "a team member", never "a person"** (the owner's call). The
assistant's chip is now `Ask a team member` (it was `Talk to a person`), the
hand-over line says "A team member will reply here", and the status under the
chat title is "Ask for a team member any time." / "Waiting for a team member."
`needsPerson` treats both chip texts as `asked_for_person`, so a thread from
before still works, and clients should accept either chip in `actions`.
The inbox rows show the profession (client) or the service (worker), no
booking code, though the code is still searchable; the Assistant row is the
name, the tick and "Ask anything".

**Pages inside the app.** The app opens legal pages in its own browser, whose
user agent ends in `EBUTECHApp` (`siteConfig.APP_UA`; the first URL also has
`?app=1`). `siteConfig.isInApp(req)` sees either, `res.locals.inApp` is set,
and the page gets `body.in-app`: the menu, the footer and the "Book a Service"
scroll banner are hidden (they led out of the app into the web app). A normal
visit is unchanged.

**Fix (assistant on Groq):** the default Groq model was hardcoded and Groq
retired it, so every AI turn failed (404 `model_not_found`); the FAQ fallback
then handed the chat to the team and the assistant went quiet in it. The
model is now chosen from Groq's live model list (re-asked on a 404), and an
AI failure never hands a chat over on its own: the assistant says it cannot
answer right now and offers a team member. "My order" with no store order
answers with the newest booking's status.

**Fix (inbox ids):** `GET /api/client/conversations` no longer lists a booking
that has no `trackingCode` (the field is optional). The client opens a thread
by code, so such a row could not be opened, and two of them came back as two
rows with the same empty `id`: the "Each child in a list should have a unique
key" error the app showed on opening EBUCHAT. Every client row now has its own
non-empty `id`; the worker list is unchanged (it uses the job id).

## NEW-45 — The shop is EBUTECH STORE ✅ BUILT (backend + website + app)

- **Addresses**: the public page is `/store` (`siteConfig.LINKS.shop`, key
  unchanged so shipped apps keep reading `links.shop`); `/shop` 301s to it with
  its query. The web account's view is `#/store`; an old `#/shop` (or
  `#/shop/...`) is rewritten to `#/store` in place by `readHash`, with no extra
  history entry. `LINKS.accountShop` is `/account#/store`.
- **Wording**: "EBUTECH STORE" wherever the shop was named, set small in
  capitals with letter spacing (`.sp-brand`); the main site's menu says
  Store; the admin tab says Store. API paths (`/api/shop`), models and the
  support topic id `shop` are unchanged.
- **Link preview**: the store has its own card, `images/og-store.jpg`
  (`siteConfig.SHARE_IMAGE_STORE`, chosen with `res.locals.shareCard`).
- Seeded help article wording changed. `utils/ensureSupport.js` updates an
  article already in the database on boot, but ONLY where its text is still
  exactly the old seed text: an answer the team edited is never touched.

- **No sign-in flash**: a signed-out visit to `/account#/store` (or a
  product, the basket, the old `#/shop`) is forwarded to `/store` from an
  inline script in the auth page's `<head>`, before the sign-in form paints.
- **Photos**: `images[].url` stays the 1200px Cloudinary URL
  (`w_1200,c_limit,f_auto,q_auto`, WebP/AVIF). The website offers 400/800/1200
  through `srcset`; the app picks one by the box and the screen density
  (`sizedPhoto` in ShopParts) and prefetches the first three from Home. A disk
  photo under `/uploads` is now cached a week.

Proved by `check-shop-public.js` (old `#/shop` lands on `#/store`, signed in
and as a guest) and `check-link-preview.js` (`/store` and `/shop` carry the
store card).

## NEW-46 — Store photos framed on the product, an admin cropper, a store typeface ✅ BUILT (website + admin; app done in the same round)

No API change. What changed around the store's photos:

- **Framed on the product, at delivery.** `images[].url` is still the 1200px
  `w_1200,c_limit,f_auto,q_auto` URL. A client that draws a photo into a box
  of a known shape rewrites the transformation to
  `w_{w},h_{round(w/ratio)},c_fill,g_auto,f_auto,q_auto`: Cloudinary cuts the
  photo to that shape around its main subject. The website does it in
  `shopImg(url, cls, { ratio })` (tiles 1:1, the product gallery 7:6); the app
  in `sizedPhoto(url, points, ratio)`. If that URL ever fails, both fall back
  to the raw URL shown WHOLE (contain), never an accidental crop.
- **The store is a two-column grid** of square tiles on both.
- **Admin cropper.** Every photo picked in Store → Edit → Photographs opens a
  crop screen first (drag; pinch, scroll or slider to zoom; Square, Wide 4:3,
  Original). Only the framed part uploads, at most 1600px, JPEG (PNG stays PNG).
  Cancel stops: photos already framed still upload. The upload endpoint is
  unchanged. Escape anywhere in the admin no longer throws: `closeModal`
  now tolerates an id with no modal on the page (`groupModal` has none).
- **Typeface**: product names in Manrope SemiBold and prices in Manrope Bold,
  self-hosted at `/fonts/manrope-600semibold.woff2` and `manrope-700bold.woff2`
  (no ₦ glyph: the sign falls through to the page font). The app bundles the
  same face through `@expo-google-fonts/manrope`. Fraunces is gone from both.

## NEW-71 — EBUCHAT like WhatsApp, the client's profile for a worker, shorter emails, worker Home's status ✅ BUILT (backend + app + website)

- **`GET /api/worker/jobs/:id/messages` → `data.client` gained the client's
  profile, on the FIRST page only** (no `after`; the poll pages stay small):

  ```jsonc
  "client": {
    "name": "Ada Okafor", "phone": "234…", "photoUrl": "…w_96…",
    "since": "2025-03-14T10:00:00Z", // the client account's createdAt, or null for a guest
    "jobsDone": 7,                  // paid or closed bookings by this email
    "withYou": 2,                   // of those, assigned to the asking worker
    "state": "Imo",
    "photoLarge": "…w_400…"         // null without a photo
  }
  ```

  `jobMessageController.clientProfile()`; `{}` on any error, so the thread
  never fails over it. No address, no email (rule 4: the worker already has
  the phone and the job). The app merges it into the counterpart
  (`useChat`), the worker's client page (`app/(worker)/client/[id].tsx`,
  opened from the DM header with `from=chat`) shows the photo large, "On
  EBUTECH since", Jobs done and With you; the website's twin is
  `viewJobClient`, which fetches the thread once when opened cold.
- **EBUCHAT copy is shorter on both clients (no API change):** "Closes in
  40 min", "Booking cancelled. Chat closed.", "Job closed. Chat closed.",
  "Chat closed 4 hours after the job.", "Say hello to Ada." The inbox is All
  and Unread only (the Open filter is gone), with two-line rows.
- **The manual-transfer notice to staff is its own email now:
  `sendTransferSentEmail({ amount, target, adminUrl })`**, "A client has sent
  payment", the amount and what it is for, and a button to the manual queue
  (`LINKS.adminManualPayments`). It used to go through the payment-settings
  template with six lines of checking instructions; the queue already shows
  the payer's name and the description.
- **Every email is shorter.** Admin notices are a headline, one line and a
  link: a new booking (subject `New booking: Fan repairs for Ada Okafor`, or
  `New booking: 3 services for …`, still listing the services), a new
  application, a paid store order, Support needing a person, payments alerts.
  Client and worker emails lost their explanatory sentences; the anti-fraud
  lines stay ("Pay EBUTECH only, never a professional, and never in cash.",
  "Check their EBUTECH ID before work starts.", the ₦10,000 cap, "We will
  never ask for your bank details"). The worker's new-job email is the
  service, where, when and the client's phone. `scripts/check-emails.js`
  renders all of them (a12-transfer-sent is new).
- **Worker Home (no API change):** the duty capsule with its sliding switch
  is gone; the status sits under the name ("● Available" / "Off duty · 3h"),
  and a tap opens a menu with the two answers (the app: the phone's action
  sheet; the website: an in-place menu, `dutyPill()`, `data-action=
  "duty-menu"` / `"duty-set"`). Same `PATCH /api/worker/me/availability`.
  The next payout left Home; it is on Earnings only, and Home no longer calls
  `GET /api/worker/earnings`.
- **Worker website job page:** before accepting, only Accept and "Can't take
  this job"; "I'm on my way" appears once accepted (the app's order).

## NEW-70 — The bookings list only carries records with a tracking code ✅ BUILT (backend + app)

`GET /api/client/bookings` and the booking count on `GET /api/client/me/summary`
now return only the client's records that HAVE a `trackingCode`. Every booking
made through the booking flow gets one; a record without one is an older plain
enquiry. It reached both apps as a row with no `code`: an undefined React key
(the "Each child in a list should have a unique key" error on Home) and a tap
that opened `/booking/undefined`. The ownership rule (`utils/bookingScope.js`)
is unchanged; the list adds `trackingCode: { $type: 'string', $gt: '' }` on top
of it. The app also keys booking rows through `src/listKey.ts`, so a codeless
row from an older server still renders without the warning.

## NEW-69 — Platform fee is 1% capped at ₦1,000; equipment on the bill; paying by transfer gets a loader and a pour ✅ BUILT (backend + app + website)

**THE FEE RULE CHANGED (the owner's, November 2026).** The platform fee is now
**1% of the whole subtotal — service fee + materials + equipment — never more
than ₦1,000.** It replaces the stepped bands on the service fee alone
(1% / 2% / 1.2%), which are gone. Integer kobo inside `utils/platformFee.js`:
1% of N naira is N kobo, the cap is 100,000 kobo, rounded half up to the
naira. ₦5,050 → ₦51; ₦99,950 → ₦1,000; ₦173,000 → ₦1,000. Only bills completed
from now on use it; a stored `pricing` keeps the fee it was charged.

**Equipment is its own line.** A worker bills materials (hinges, bolts,
washers), equipment (a solar panel, a tank, a generator), or both.

`POST /api/worker/jobs/:id/complete` now takes:

```js
{
  serviceFee: 15000,
  materials: 2752,  materialItems: ['Panel hinges', 'Bolts', 'Washers'],
  equipment: 7000,  equipmentItems: ['200W solar panel'],
}
```

`materialItems` / `equipmentItems` are arrays of names (or one comma-separated
string); the server trims, de-duplicates and caps them (30 names, 60
characters each). A list with no cost is refused ("Enter what the equipment
cost."); a cost with no list is allowed. **The older shapes still work:**
`{ serviceFee, materials, materialsNote }` (the note is read as the material
list) and `{ amount }` (charged exactly, no breakdown). `platformFee` and
`total` are still never read from the body.

**On the wire, `pricing` gains `parts`** (every surface that already carried
`pricing`: tracker, client bookings, worker jobs):

```js
pricing: {
  serviceFee, platformFee, total, currency,
  materials,       // NOW THE PARTS TOTAL (materials + equipment), so an older
  materialsNote,   // client's three rows still add up; note = every name
  parts: {         // null when nothing was supplied
    label: 'Material used' | 'Equipment used' | 'Materials & equipment used',
    amount,                                   // materials + equipment
    materials: { amount, items: [String] } | null,
    equipment: { amount, items: [String] } | null,
  },
}
```

Stored on the booking as `pricing.materials`, `pricing.materialItems`,
`pricing.equipment`, `pricing.equipmentItems` (the stored `materials` is
materials alone; only the serialiser adds them up).

**`GET /api/app-config` → `pricing.platformFee`**: `{ rate: 0.01, capNaira:
1000, base: 'subtotal' }`, the rule the worker's live preview uses (app and
worker website, same integer-kobo arithmetic). `pricing.platformRates` stays,
now one flat band `[{ from: 0, rate: 0.01 }]`, so builds already on phones
preview close; they cannot know the cap, and the server bills correctly
either way.

**The clients (app and website).**
- The bill's parts row is named by `parts.label`, the names on one line that
  ends in an ellipsis wherever the width and text size cut it, and a small
  arrow tilted 60° to the right. A tap opens the whole list (grouped,
  priced) over a blurred page; the names pour in from the top
  (`src/components/PartsRow.tsx`; website `partsRowHtml` / `openParts`).
- Pay by transfer: the button shows three dots in a wave while the request
  runs, then the payment page says **"Loading payment details"** for
  **2 s (EBUTECH's bank account) or 3.1 s (Paystack)**, then the details pour
  down the page (`src/components/LiquidLoad.tsx`, route param `intro`;
  website `state.trIntro`, `.lq-pour`). Only when opened from a booking's or
  a store order's pay button (and from Place order by transfer); reopening a
  payment shows it at once. Reduced motion: no pour. The pour is now a
  staggered settle, block by block.
- **Placing a store order** covers the page with the EBUTECH loader and
  "Placing your order" (app `LoaderCover`, website `.ld-cover`), and every
  working pay button shows the three dots, not a spinner.
- **An online job's bill names digital costs, not materials (backend +
  app + both webs).** The two money fields stay `materials` / `equipment`
  (ledger and fee untouched), but on a remote job they mean SERVICES that
  keep running (domain, hosting, SSL, business email, app store fee) and
  SOFTWARE bought once (theme, plugin, fonts, stock photos). `pricing.parts`
  now carries a `label` on each group: `Materials` / `Equipment` on site,
  `Services and subscriptions` / `Software and licences` online; the row
  label is `Services & licences` when both are present. Clients print the
  group label (old builds fall back to Materials / Equipment). The request
  purpose `materials` reads **Services and licences** on a remote job.
- **Fixed: a worker could ask for more money while the bill was unpaid**
  with Paystack off (`billOpen` read only `payment.amount`, which manual mode
  leaves empty until the client opens the transfer). It now reads the bill
  (`pricing.total` / `quotedAmount`). Found by the new
  `scripts/check-onsite-journey.js`, which drives an on-site job from yes to
  the bill through the real controllers (price question gate, email-only
  answer, one question per job, no code before arrival, wrong code refused,
  a request blocks the bill, the bill blocks a request).
- **Every email redesigned and audited, by journey (backend only; no API
  change the app must follow).** `utils/email.js` keeps every sender's name
  and arguments; the templates are rebuilt in the product's language (no
  rules, soft wells, label over value, one button, gold only when money is
  owed, a few words) and corrected per journey:
  - **Online jobs** (new optional `remote` on the booking-received,
    assigned, new-booking (admin), worker-assigned and price-adjustment
    mails): no "one visit", no "when they arrive", no address or building
    rows; the date is "Needed by"; a price question holds the START.
  - **No payment-provider link** in any email, and every one says so, except
    an admin-approved extra charge with Paystack on: that charge is not on
    the booking yet, so its email keeps Paystack's checkout (the only card
    route today). **Ask for the app:** show `issues` extra charges on the
    booking's Payment tab (with Pay), then that link can go too.
  - The arrival email no longer promises "an official payment link" (the
    bill email said the opposite). Receipts now carry the booking, service,
    professional and time. Times are Nigerian time (Render runs on UTC).
    Payout emails stop promising "within 2 business days", which nothing
    in the payout code guarantees.
  - Fixed: a worker's remote-job email printed "Client Address undefined";
    "as a Electrician"; support contact came from ADMIN_EMAIL rather than
    `siteConfig.SUPPORT`.
  - **Rule 1:** `siteConfig.trackUrl(code, req)` and
    `siteConfig.workerJobUrl(id, req)` replace eleven hand-built
    `${baseUrl(req)}/track?code=` strings (emails, SMS, Paystack callbacks)
    and the worker payout link.
  - **Bug fixed with it:** a remote worker's start code started the work
    while their price question was still unanswered (the gate only ran at
    On my way, which remote jobs never call). `validate-arrival` now answers
    409 `adjustment_pending` on a remote job in that state.
  - `scripts/render-emails.js` renders all 54 cases to HTML and text (OUT=…);
    `scripts/check-emails.js` holds them to the rules (coverage, no em dash,
    no rules, links, online-job words, Lagos time, escaping).
- **An online job in its own words (backend + app + both webs).** The
  lifecycle was already remote-aware (no travel, start code at accept); now
  the WORDS are too, read off the booking's `isRemote`:
  - Request purposes (`payment-purposes`, the stored `label`, the worker's
    and the tracker's `paymentRequests[]`): `materials` reads **Tools and
    services** ("a domain, hosting or a licence"), `labour` **Milestone**,
    `extra_work` **Extra work agreed with you** (in chat). Same keys, rules
    and stages; on-site jobs keep their labels. `specFor(purpose, remote)` in
    paymentRequestController is the one place a label is read from.
  - `estimate.sentence` on the tracker and `POST /api/estimate` says "agreed
    with you in chat", never "on site" / "in person" / "seen the place".
  - `pricing.parts.label` is **Tools and services** on a remote job.
  - Booking: a remote booking may send `preferredDate` (YYYY-MM-DD) from
    "When do you need it?" (this week / two weeks / this month; No rush sends
    nothing). Existing field, no schema change; workers read it as "Needed
    by" on an online job.
  - Checked end to end by `scripts/check-remote-journey.js`.
- **Payment requests: one money question at a time, and the client can pay
  one by bank transfer (backend + app + both webs).**
  - **One open request, of any kind.** `POST /api/worker/jobs/:id/payment-requests`
    answers **409 `request_open`** while any request is `pending_admin` or
    `awaiting_payment`, and **409 `bill_open`** while the job is
    `completed`/`awaiting_payment` with an unpaid bill.
    `POST /api/worker/jobs/:id/complete` answers **409 `request_open`** while a
    request is open. The worker can cancel the open one
    (`POST …/payment-requests/:requestId/cancel`) to unblock both.
  - `GET /api/worker/jobs/:id/payment-purposes` adds `openRequest`
    (the request view, or null) and `billOpen` (bool); every purpose is
    `blocked` while either is true. The worker job view adds `openRequest`
    `{ id, label, amount, status } | null`.
  - **Manual payment for a request:** `POST /api/client/transfers
    { purpose: 'request', request: '<EBU-XXXXXX-P…>' }` (Paystack off only)
    starts a transfer to the company account quoting the request's reference;
    the client must own the booking and the request must be `awaiting_payment`
    (404 otherwise, 409 `ALREADY_PAID`). "I have sent it" and staff
    confirmation are the existing manual-payment endpoints and queue.
  - The tracker's `paymentRequests[]` adds `method` (`paystack|manual|none`)
    and `manualPayment` `{ reference, status, sentAt } | null`.
  - Clients: the Payment tab shows HOW MUCH, WHAT FOR and WHY; the bar's gold
    button pays it (Paystack's checkout, or the transfer page with "I have
    sent it"). Checked by `scripts/check-payment-requests.js`.
- **The rest of the worker panel as a flow (app + worker web; no API
  change).** Home loses the four figures and the photo prompt; Earnings keeps
  the headline, chart and figures and links to the payout account and a new
  **Payout history** page (app `payouts.tsx`, web `#/payouts`); Change PIN is
  two steps (prove it is you, then the new PIN) posting the same
  `POST /api/worker/me/pin` body; Notifications, PIN and security and Terms
  are plain rows with one-line hints.
- **The worker's job is a flow, not one page (app + worker web; no API
  change).** The job page keeps the masthead, the Now card, the one action
  and three rows; the client is its own page (app `client/[id]`, web
  `#/jobclient/<id>`) and billing is a step flow (app `bill/[id]`, web
  `#/bill/<id>`: fee, materials, equipment, the bill). The bill still posts
  the same `POST /api/worker/jobs/:id/complete` body (`serviceFee`,
  `materials`, `materialItems`, `equipment`, `equipmentItems`).
- **The worker's job page is the client's booking page from the other end
  (app + worker web; no API change).** Masthead with the category bead,
  status chip, price and code; the client's Now card with the thread, which
  opens a worker Status page (app `app/(worker)/status/[id].tsx`, web
  `#/jobstatus/<id>`) drawing every step with the time from the job's
  `times` (`assignedAt`, `enRouteAt`, `arrivedAt`, `startedAt`,
  `completedAt`, `paidAt`, `acceptedAt` for remote). Steps live in the app's
  `src/bookingSteps.ts` (`workerJourneyOf`) and the web's `workerJourney`;
  the old seven-row ledger on the job page is gone. If those `times` keys
  are ever renamed, both break silently: say so here.
- **Naira is the main earnings currency; the dollar is the conversion
  (backend + app + worker web). SUPERSEDES the four-currency entry below.**
  - `utils/fxRates.js` offers **NGN then USD only** (euro and pound are gone
    for now) and exports `DEFAULT_CODE = 'NGN'`. App config `currencies`
    still has `base: 'USD'` and per-dollar rates; `options` lists NGN when
    there is a rate, and USD always.
  - **Worker `displayCurrency`** is `NGN | USD`, **default NGN** (model
    default changed; EUR/GBP stay in the enum only so an old saved value
    still validates). The worker view answers `NGN` for any value no longer
    offered. `PATCH /api/worker/me/preferences` accepts only NGN or USD.
  - **Earnings** (app and web) open in the saved choice and carry a **₦ / $
    switch** at the top that flips the page for now without saving (web
    `state.weShow`, `data-we-show`). Home and every other page use the saved
    choice. With no naira rate the clients fall back to dollars.
  - **Rule 3 is unchanged:** figures are still worked out and owed in US
    dollars; the naira is the dollar figure at the public market rate, never
    `PAYOUT_USD_RATE`. So it can differ from the naira that lands in a
    worker's bank. The headline wears "≈", the page says "In naira at
    today's rate". **Set `FX_RATES` on Render** (e.g. `{"NGN":1550}`) so
    naira still shows if the rate source is unreachable.
- **Earnings currency, a redesigned Earnings, and fewer cards on the worker
  side (backend + app + worker web).**
  - **App config `currencies`** `{ base: 'USD', asOf, options: [{ code,
    symbol, name, rate }] }`: what a worker's earnings can be SHOWN in, each
    rate per US dollar. `utils/fxRates.js` refreshes a public market rate
    every 6 hours in the background (`siteConfig.EXTERNAL.fxRates`, override
    `FX_RATES_URL`); if it cannot be reached, `FX_RATES` (JSON per dollar, e.g.
    `{"NGN":1550,"EUR":0.92,"GBP":0.79}`) is used; with neither only USD is
    offered. **Set `FX_RATES` on Render** as the fallback.
  - **Rule 3 holds:** earnings are worked out and owed in US dollars. A
    converted figure is the dollar figure at that public rate, never the
    payout engine's `PAYOUT_USD_RATE` (dividing by it would reveal the
    confidential naira figure), so it is close, not exact: the headline wears
    "≈" and the page says "at today's rate".
  - **Worker `displayCurrency`** (`USD | NGN | EUR | GBP`, default USD) is on
    the worker view; `PATCH /api/worker/me/preferences { displayCurrency }`
    saves it (400 on anything else). A saved currency with no rate today shows
    as USD.
  - **Earnings** (app and web): the owed figure as the page's headline with a
    currency pill, a monthly bar chart (6 months or a year, tap a month) as the
    one surface, three figures, the bank as one row with the gold arrow disc,
    the history by month as rows. Settings gains **Earnings currency**
    (`app/(worker)/currency.tsx`, web `#/currency`).
  - **Fewer cards** on the worker side: Settings, Home, the drawer and the
    profile keep a surface only for their main object (Home: the job that
    needs you; Earnings: the chart); lists sit on the page. App
    `<Card plain>`, web `.wc-plain` / `.wh-flat`.
- **EBUTECH's own tab icons, a quieter drawer, names that fit (app + both
  web portals).** No API change.
  - The bottom bars (worker and client, app and web) draw EBUTECH's own
    glyphs with a label under each: a toolbox for Jobs, a calendar with a tick
    for Bookings, a wallet with the 60-degree arrow for Earnings, the E's three
    bars inside the chat bubble. Chosen, a glyph fills softly in its ink and
    gains the gold dot. App `src/components/EbuIcons.tsx`; web inline SVGs in
    `worker-dashboard.html` and `views/pages/account.ejs` (`.tg`, `.tg-body`,
    `.tg-dot` in portal.css). The same paths on both.
  - The worker drawer is one face card (portrait, name on up to two lines,
    Worker Number) and two rows without hints; the trade line, the safety
    paragraph and the version are gone from it. Its open edge is rounded, it
    arrives on a spring and the contents settle in after it.
  - The profile name (both portals, app and web) steps down a size when long,
    wraps to two centred lines and carries the seal inline after the last word.
- **Worker Settings rearranged, the PIN changed in the panel, and the
  EBUTECH loader on the pages that matter (app + worker web + backend).**
  The owner's second pass on the worker side:
  - **New endpoints** (all `protectWorker`, rate limited per worker, 20 per
    15 minutes):
    - `GET /api/worker/me/pin` → `{ email: "a••••••@example.com" | null, canUseEmail }`.
    - `POST /api/worker/me/pin/code` → 202 `{ email, expiresInMinutes: 10 }`.
      409 with no email on file, 503 with email off, 429 inside a minute of
      the last code or after 5 in an hour. Its own fields on Worker
      (`pinOtp*`), never the email-gate code.
    - `POST /api/worker/me/pin` `{ method: 'pin'|'email', currentPin | code,
      newPin, confirmPin }`. `pin`: wrong is 403 `PIN_WRONG` and counts toward
      the sign-in lockout, locked is 429 `PIN_LOCKED`. `email`: a try is taken
      atomically before the code is compared (5 looks, then 429), expired or
      wrong is 400. Success is the login response shape (`{ token, data:
      { worker } }`): **adopt the token**, because `setPin` moves
      `pinChangedAt` and every older session, this one included, is refused
      after it. An email says the PIN changed.
    - `POST /api/worker/me/pin/forgot` → 201 `{ data: { conversation } }`: a
      Support conversation (topic `account`) with the worker's request,
      already handed to a person, priority high, reason `pin_reset` (the admin
      inbox reads it as "Forgotten PIN: check it is them, then Send login").
      Asking again returns the same open request. Open the chat by its id.
  - **Settings is a short list of places**: Account (Payout account, My
    EBUTECH ID), Preferences (Notifications, PIN and security), Help (EBUTECH
    Support, Terms and policies), then Sign out as a red row. Gone from it:
    Available to work (Home), Earnings (a tab), WhatsApp. New pages: app
    `notification-settings`, `security`, `change-pin`, `legal`; worker web
    `#/notification-settings`, `#/security`, `#/change-pin`, `#/legal` (all
    chrome `off`, each with its own back).
  - **The profile** has the gear for Settings at the top right and a back on
    the left (the website's had no way back at all), the ID straight under the
    hero, the details without the repeated Worker Number, and "Something
    wrong? Ask EBUTECH Support".
  - **The loader on arrival**: 2.6 s on My EBUTECH ID, Earnings and the payout
    account; 1.2 s on a job, the profile and Change PIN (app
    `src/components/PageCover.tsx`, web `PAGE_HOLD`). The page loads under it.
  - `scripts/check-worker-security.js` now also covers the PIN change (an
    object PIN, the shared lockout, fifty codes at once, the new session) and
    Forgot PIN (to a person, once).
- **Worker panel security audit (backend; the app and worker web need no
  change).** What a client of the worker API can now see:
  - `POST /api/worker/auth/logout` **revokes the session**. Worker tokens carry
    a `jti`; signing out stores it in `RevokedToken` (removed by a TTL index
    when the token would have expired anyway), and `protectWorker` answers that
    token with 401 "You signed out. Please sign in again." Before, a copied
    token kept working for the rest of its week. Tokens issued before this
    have no `jti` and simply run out.
  - Worker tokens are verified as **HS256 only**.
  - `pin` on login and set-PIN, and `token` on set-PIN, must be **strings**;
    anything else is 400 before it is compared.
  - The **payout form's PIN shares the sign-in lockout.** Five wrong PINs on
    `PUT /api/worker/payout-account` lock the account like five wrong sign-ins;
    a locked account gets 429 `PIN_LOCKED` there (the app and web already
    show the server's sentence for it). A right PIN clears the count.
  - **Arrival-code tries are counted atomically** before the code is checked:
    simultaneous guesses cannot exceed five. The sixth is 429 as before.
  - **I've arrived and Job done claim their stage atomically.** A second tap
    (or the app and the website at once) gets 409 "You have already marked
    that you arrived." / "This job has already been marked complete." instead
    of a second arrival code or a second bill. Treat 409 as "already done" and
    refresh the job.
  - `scripts/check-worker-security.js` drives the real middleware and
    controllers (no database needed) and fails 9 ways on the code before this.
  - Not changed, noted: the site's CSP still allows `'unsafe-inline'`, and a
    phone's push token re-registered by another worker moves to them (pushes
    carry no personal detail, rule 5).
- **The ID in black and gold, and the worker side dark only (app + worker
  web).** The owner found the first card generic; it is redrawn in the brand's
  colours (black card, fine gold frame, centred emblem and wordmark, the photo
  in a metallic gold frame with a gold tick, the code in black on a curved gold
  panel). The worker portal is dark only: `worker-dashboard.html` sets
  `data-theme="dark"` and no longer reads `ebutech_theme_v1` (the stored choice
  is left alone for the customer account), and worker Settings has no
  Appearance picker. `check-web-theme.js` now requires both. No API change.
- **My EBUTECH ID, redesigned as a printable company ID (app + worker web).**
  A card in the proportions of a real one (CR80, 54 x 85.6 mm, portrait), the
  same in both themes: the emblem, EBUTECH and a VERIFIED seal on a black band;
  the photo square in a gold frame; name, trade; Worker Number, area, issued
  (the month `createdAt`), status; the verification code as the largest figure;
  PROPERTY OF EBUTECH and the site host (`links.home` from app-config) on the
  footer band. One line under it and "Print ID" with the 60-degree arrow. The
  web prints only the card at its real size (`@media print`, `window.print()`);
  the app prints the same card through expo-print (new dependency). No QR: there
  is no public page that verifies a worker, so a code would check nothing. If
  one is ever added, put it in `siteConfig.LINKS` and the card can carry it.
  No API change.
- **Back never loops in the worker portal (app + worker web).** Every in-screen
  back button goes back (`data-action="back"` with a fallback that REPLACES the
  screen on a cold open), and opening a screen that is already behind you goes
  back to it (`go()` checks the portal's own `state.stack`, held in
  `history.state.i`). The app does the same with `openOnce` (router.dismissTo).
  Held by `scripts/check-worker-back.js` in both repos. No API change.
- **The worker profile, redesigned (app + worker web).** The hero is
  unchanged (ProfileHero / `P.profileHero`). Below it: a missing photo is
  Home's nudge card (on the web it keeps `id="photoPrompt"`, which the picker
  is wired to), the record is facts in one card (Worker Number, email with its
  Verified mark, phone, area), and My EBUTECH ID and Settings are rows in
  another. The app now shows the area too, as the web did. No API change.
- **The worker Jobs, redesigned (app + worker web).** The client's Bookings
  list from the worker's end, on the same shared parts (`.gseg`, `.bkc`,
  `.bkp`, `.bkl` on the web; GlassSegmented, StatusChip, Thread, LiquidIcon in
  the app): Active or History with a dot while a client waits on an answer,
  active jobs as cards (the trade's bead, service, client and place, status
  chip, unread count, agreed price, the thread), history by month as two-line
  rows. The web's EBUCHAT row above the list is gone, as in the app (EBUCHAT
  is a tab). Every row opens the job. No API change.
- **The worker Earnings, redesigned (app + worker web).** Home's owed card
  (dollars large, cents small, an On its way chip while a payout moves), the
  four figures in one card (paid to you so far, paid jobs, jobs done, rating),
  the payout account row naming the bank (`GET /api/worker/payout`, now also
  loaded on arrival at Earnings on the web), and the payout history BY MONTH,
  one card a month, a status chip per payout (gold only on money moving). USD
  only, from `GET /api/worker/earnings` as before. No API change.
- **The worker Settings, redesigned (app + worker web).** The same blocks in
  the same order on both: a card for who you are (opens the profile), the
  Home's duty capsule, Appearance in a card, Money (the payout row names the
  bank and last four, from `GET /api/worker/payout`), the three notification
  switches inline (`PATCH /api/worker/me/notifications`, as before), Security,
  Help and legal, then a Sign out button and the safety line. Built from the
  worker panel's card parts: `src/components/CardList.tsx` in the app and the
  `.wc-*` classes / `wcSection`, `wcCard`, `wcRow`, `wcSwitch`, `wcFact` in
  worker-dashboard.js, which Earnings, Jobs and the profile will use next. No
  API change.
- **The worker Home, redesigned (app + worker web).** Built from the client
  Home's parts: the duty capsule (a card with the switch), the job that needs
  the worker most as a live card (`.lv`: status chip, gold thread, one gold
  button that OPENS the job, chat with an unread dot), up to three more as
  rows (`.lrow` with a liquid bead), the payout estimate as its own card (USD
  only), the four figures in one card, and liquid-bead shortcuts to ID, payout,
  Support and Settings. Ordering: waiting on an answer, at the door, on the
  way, working, accepted. No API change: it reads `GET /api/worker/jobs`,
  `/earnings` and `/auth/me` exactly as before, and every action stays on the
  job screen. The blocks settle in once on arrival (`.lq-pour`).
- **Entering EBUTECH Support** covers the Help Center with the EBUTECH loader
  and "Opening EBUTECH Support" with the building dots, for
  `SUPPORT_HOLD_MS` = 2 s and until the answers have loaded (app
  `SupportHome` in `src/components/Support.tsx`; website `supportEntering()`
  in account-page.js and worker-dashboard.js, `.ld-cover`). Only on arriving
  from elsewhere or a refresh: a topic or a chat and back does not show it again.
- **"Verifying payment…", then "Payment successful"** (app
  `src/components/PaymentConfirm.tsx`, website `payConfirm` in
  account-page.js). When a Paystack payment is SEEN to arrive while its page
  is open (a transfer moving from `pending`/`initiating` to `processing` or
  `paid`, a booking's or a store order's `payment.status` turning `paid`),
  the loader covers the page with "Verifying payment" and dots that build up
  one at a time, for at least 7 s; once the server says `paid`, a gold disc,
  a drawn tick, EBUTECH's own two-note chime (`/sounds/payment-success.wav`,
  the app's `assets/sounds/`; not Apple's sound) and "Payment successful".
  Not for a transfer to EBUTECH's own account (staff confirm those later).
  It only follows the server's status. It never decides that money arrived,
  and no backend change was needed for it.
- **Every forward `>` and arrow** in the app and both web portals is the
  arrow beside "Upload" (60° up and to the right): `Arrow60` in the app's
  swiss.tsx, the `i-chev` / `i-arrow` sprite symbols on the web. Back arrows
  are unchanged; dropdowns use `i-down`, chat send `i-send`.
- The worker's bill form (app and worker website) has Material used + names,
  Equipment used + names, and the five-row live preview.
- The FAQ says the fee is "1% of your bill, never more than ₦1,000".

**Verified:** `scripts/check-price-breakdown.js` (rewritten for the rule, the
parts and the older shapes); app typecheck and design checks; rendered app and
website in both themes and at 320px.

## NEW-68 — Notifications audit: what reaches the client ✅ BUILT (backend + one push type in both clients)

**Already right, checked end to end.** A service payment, by card, EBUPAY,
in-app transfer or a transfer confirmed by staff, settles through ONE function
(`settleJobAsPaid`), which sends the receipt email, the client's push and feed
row (`payment_confirmed`) and the worker's. A store order settles through
`markOrderPaid` on every rail: push "Your EBUTECH order has been paid" plus the
order-paid email; shipped and delivered push too. EBUPAY top-ups, transfers
arriving (or held), refunds processed and refund decisions all notify. Every
push writes the in-app feed first, before the push gate.

**Fixed:**
- **Store order cancelled by EBUTECH** told nobody. It now pushes "Your
  EBUTECH order was cancelled." and, when it was paid, "We will contact you
  about your refund." (refunds are manual; it never says refunded).
- **An appointment set by staff** (`PATCH /api/admin/inquiries/:id` with
  `appointmentDate`) changed the booking in silence. It pushes
  `{ type: 'appointment_set', code }`, routed to the booking in the app
  (`src/pushRoutes.ts`) and on the web (portal-chrome.js).
- **The bell missed notifications for unverified accounts.** Feed rows were
  addressed by email and phone, and the feed matches a VERIFIED email or phone
  only (NEW-64), so a client who had not verified got the push and an empty
  bell. `Notification.client` (new, indexed) carries the account; the feed
  matches it by session. check-notifications proves it (and fails without it).

## NEW-67 — Failures say what they are, in a few words ✅ BUILT (app + website; no API change)

The owner's standard: "You're offline", not "You are offline, or we could not
reach EBUTECH. Anything running is still running." One table, on both
surfaces (`src/errors.ts` ERROR_COPY in the app, `EbuPortal.ERROR_COPY` in
portal-chrome.js), each failure a short title and a line:

| kind | title | line |
|---|---|---|
| offline | You're offline | Check your connection and try again. |
| slow | Connection is slow | Please try again. |
| unreachable | Can't reach EBUTECH | Please try again in a moment. |
| server (5xx) | Something went wrong | Please try again shortly. |
| session (401) | Session expired | Please sign in again. |
| busy (429) | Too many attempts | Please wait a moment. |

**Who decides.** The server cannot tell a phone it is offline: with no
connection the request never reaches it. So the CLIENT classifies where the
request failed: the app asks the phone (`expo-network`, new dependency, SDK 58
version), the website asks the browser (`navigator.onLine`). A timeout is
`slow`; connected but no answer is `unreachable`. The server's part is
unchanged: its own sentence is shown when it sends one, and the status
sentences (`messageForStatus` / `statusMessage`) are shorter and still word for
word the same on both (check-error-messages).

**Backend: nothing to do.** Keep sending `{ message }` on every error.

## NEW-66 — The booking section, redesigned ✅ BUILT (app + website; no API change)

The Bookings list and the booking page in the language of Home, the service
picker and Describe the job, on both surfaces, made of Home's own parts.

**The list.** A Liquid Glass segmented control (one capsule, a gold lens that
slides to Active or Past). An active booking is a card: the category's liquid
BEAD, the service, who is doing it, the live card's status CHIP (gold only
while something moves or is owed), the one number that matters now (the
minutes while travelling, what is owed, or the estimate) and the live card's
THREAD. Past bookings are an order history like My orders: by month, two-line
rows, a status word, the amount. Never grouped by status.

**The booking.** The bead beside the service, the chip, the minutes, the code
(copies on a tap). The same glass control for Job, Payment and Help. Job: the
arrival code as a gold CARD (no longer a full-width band), a NOW card (where
the job is, the next thing in a line, the thread; it opens every step), the
professional in a card with a round photo, then a DETAILS card: the services,
where (the state; the tracker carries no street address), the appointment and
when it was booked. Payment: the bill as a receipt card, the ways to pay under
it rather than inside it. The radial is unchanged.

**Two bugs found on the way, both fixed:**
- **App:** `services` on `GET /api/contact/track/:code` is an array of NAMES
  (`serviceNames()`), but the app typed and read it as `{ id, name }`, so the
  ring's services, the status page's title and Book again's pre-chosen services
  read `.name` off a string and drew nothing. It reads either shape now
  (`serviceNamesOf` in src/api.ts). **Backend: no change.** The contract stays
  names; this paragraph is the record of it.
- **Website:** `state.bookingTab` was declared twice in the state literal
  (`'active'` for the list, `{}` for each booking's tab), so the second won and
  the Bookings list opened on Past with neither segment lit. Each booking's
  tab is `state.bookingSection` now.

Web: `bkCard`, `bkPast`, `gseg`, `bkThread`, the Now and Details cards in
account-page.js; the `.gseg`, `.bkc`, `.bkp`, `.bk-now`, `.bk-details` rules at
the end of portal.css. The old list (`.row-b`, `.rw-*`, `bookingCard`) is gone.

## NEW-65 — No em dashes anywhere a person reads ✅ BUILT (website + server copy; no API shape change)

The owner finds the em dash generic. 380 of them were left in text people see
outside the client account: the marketing pages, the admin dashboard, the
worker portal, the tracker, emails (subjects now end `| EBUTECH`), SMS, push
titles and the `message` of API responses. Every one became a full stop, a
comma or a colon; a lone dash that stood for "no value" is now a hyphen.
Comments keep theirs.

**What the app can see:** only the WORDING of some server `message` strings
changed (e.g. "This job is done remotely. There is nowhere to travel to.").
No status code, field or error `code` changed, so nothing that branches on
them is affected. Never match on a message's text; match on its status or code.

`scripts/check-no-em-dash.js` reads the whole site (comments exempt; scripts,
docs and design are not shown to anybody) and fails on any em dash, `&mdash;`
or `\u2014`. It fails on the tree before this change with all 380.

## NEW-64 — Security audit: who owns a booking, the arrival code, sessions ✅ BUILT (backend + website + a one-line app change)

A full pass over login, sign-up, admin auth, payments and the booking routes.
Payments were sound: webhook HMAC is timing-safe and stored before it is
acknowledged, money routes are `restrictTo('admin')`, top-ups are bounded. What
was found and closed, with the behaviour the app can now see:

**1. A booking belongs to an account only by proof.** `utils/bookingScope.js` is
the one rule now (`bookingQuery(client)` for lists, `ownsBooking(booking,
client)` for one booking), used by the booking list, the wallet, EBUCHAT and
the notification feed. A booking is yours when:
- its new `clientAccount` field is your account (set on every booking made
  while signed in: `POST /api/contact` now reads the session if there is one), or
- its email is your **verified** email (`emailVerifiedAt`), or
- its phone is your **verified** phone.

Before, an UNVERIFIED email matched, so anybody could sign up with a
stranger's address and read their bookings, their chat and their
notifications. **Visible effect:** an account whose email is not yet verified
sees only the bookings it made while signed in, and the older ones appear the
moment the email is verified. The app needs no change: the verify-email flow
already exists.

**2. The arrival code and cancel take the email, never the phone.**
`POST /api/contact/track/:code/arrival-code` and `.../cancel` accept:
- **the signed-in account that owns the booking** (Bearer or cookie; nothing
  in the body), or
- `{ email }` matching the booking.

`{ phone }` is **no longer accepted**. The assigned worker is shown the
client's phone on the job screen, so a phone accepted here let the worker fetch
the code and validate their own arrival with nobody at the door (rule 4).
Answers: `400` with nothing to check, `403` "That does not match the details on
this booking." / "Please confirm the email address on the booking.", `429`
after 12 lookups, as before. The app's `clientApi.arrivalCode` now sends
`{ email }` or `{}`, and opens the email field when the saved address does not
match the booking.

**3. A changed phone is an unproved phone.** `PATCH /api/client/me` with a
different number clears `phoneVerifiedAt` (compared in normalised form, so
re-saving the same number written another way keeps it). It used to survive the
edit, which let a verified account type a stranger's number and read their
bookings. The app's `hasPhone` already reads `phone && phoneVerifiedAt`.

**4. An SMS sign-in never lands in somebody else's account.** If
`verify-otp` proves a number that sits UNVERIFIED on an account that has an
email, password or Google sign-in, the number is taken off that account and the
person who proved it gets their own. The response shape is unchanged.

**5. Sessions end when the secret changes.** `Client.passwordChangedAt` (set by
`setPassword`) and `Worker.pinChangedAt` (set by `setPin`): a token issued
before the change is refused with `401` "Your password was changed. Please sign
in again." (clients) or the usual worker 401. The device that made the change
gets a fresh token in the same response, as before, so only OTHER devices are
signed out. Both apps already treat a 401 as "sign in again".

**6. Admin auth.** Forgot-password answers the generic 200 even when the mail
provider fails (it answered 500, which told anybody which staff emails exist
whenever mail was down). Login spends a bcrypt compare on an unknown email, as
the client login now does too, so timing does not say which accounts exist.
Non-text `email`/`password`/`token` fields are refused instead of crashing.

**Checks:** `scripts/check-security-audit.js` drives the real controllers and
middleware (no database) through every item above, and
`scripts/verify-security-audit.js` reopens each hole in the source, one at a
time, and requires the check to go red (all 9 caught; the files are restored
even on Ctrl-C). `check-booking-ownership.js` covers the new rule.
`check-wallet-pin-reset.js` and its verifier were brought up to date with the
send moving into `utils/clientNotify.js` and the `requireEbupay` gate (all 18
faults caught).

## NEW-63 — Home's live card, redesigned; `startedAt` on the booking list ✅ BUILT (app + website + one API field)

**API: `GET /api/client/bookings` rows carry `startedAt`** (ISO date or null):
`stageTimes.startedAt`, the moment the arrival (or start) code validated. Home
counts the work timer from it. Additive; older clients ignore it.

**The card** (app `src/components/LiveCard.tsx`, web `liveCard` in
`public/account-page.js`, CSS `.lv*`), approved by the owner from a live
preview: one card that changes with the job, ONE thing and ONE button per
stage.

| stage | the card shows | button |
|---|---|---|
| requested | rings out of a liquid bead, "Finding your professional" | See who is near (the booking, where the radial offers the two) |
| assigned | "{Name} is getting ready", the face, call, chat | View booking |
| en_route | the minutes large, "6.2 km away · arriving 10:42", a drawn road | Track live |
| arrived | a breathing key bead, "{Name} is at your door" | Show arrival code |
| in_progress | a live work timer from `startedAt` (no stale "min away") | none (call, chat) |
| awaiting_payment | the amount large | Pay now |

- A **liquid thread** (gold flowing to the current stop, a shimmer through it)
  replaces the seven ticks and "Step n of m". The booking code and the second
  Book are off the card; Book sits beside Search.
- **Requested and assigned bookings show on Home again**, ranked below anything
  moving (urgency: arrived, en_route, awaiting_payment, in_progress, assigned,
  requested). A bill can be the card when it is the most urgent thing and
  payment reminders are on.
- **The card belongs to the Live bookings switch**: off, no card, and bills
  stay rows in their band.
- The account stub's `/__stage/:s` now gives each stage its real fields (no
  travel once arrived, `startedAt` while working, an amount when due).
- `scripts/check-live-card.js` drives all six stages: each stage's part and
  button, no code/step/second Book, the timer counts, the switch hides the
  card. check-eta-ui expects "min" (not "min away") beside the figure;
  check-stale-ui looks for the professional strip on an assigned booking.

## NEW-62 — Home Browse is liquid glass beads, on the app and the web ✅ BUILT (app + website; no API change)

The owner chose "Liquid glass" from three drawn styles. Each Browse tile is a
round glass bead of gold liquid that drifts like water, with a glyph drawn in
code that moves for its trade: Electrical glows, Plumbing drips, AC turns,
Cleaning twinkles, CCTV pans, Solar's rays turn, Interior paints, Security
pulses. A press surges the liquid and lifts the glyph. Categories with no
drawn glyph (Web, Furniture, Automation...) keep their icon inside the bead.

- **App**: `src/components/LiquidIcon.tsx` (react-native-svg + native-driver
  transforms, so Android matches iOS). Loops only while Home is focused and
  the grid is on screen; still under Reduce Motion. The Peek uses it too.
- **Web**: `beadHtml`/`glyphKind` in `public/account-page.js`, motion in
  `portal.css` (`.bead`, `.b-*`), paused off screen with an
  IntersectionObserver (`.is-still`), stopped under reduced motion. The web
  Browse now matches the app's layout: four beads to a row with the name
  under each (three under 340px), not two columns of cards. All services
  (`#/categories`) keeps its cards, renamed `.cats-all` / `.cat-card`.
- `glyphKind` is the same list in both, in the same order; change both.
- **Search and Book share one row on web Home**, as on the app: the field
  (`.isearch-row`), then a gold "+ Book" pill (`.home-book`) on the right; the
  field reads "Search" under 380px.

## NEW-61 — Legal pages brought up to date; deleting an account removes its photo ✅ BUILT (website; one API behaviour)

- **Terms, Privacy, Payment Safety, Refund Policy, Community Standards, Worker
  Agreement**: no em dashes, "Last updated 30 October 2026", and each claim
  checked against the code. Brought in line with what is built: the client may
  choose between two professionals (or staff assign); the ₦10,000 pre-travel
  adjustment; money asked for during a job is an in-app request paid to
  EBUTECH; the platform fee is added to the agreed price; card on Paystack's
  page or transfer to the account shown (Paystack's per-booking account, or the
  company account while Paystack is off, confirmed by staff); no payment links
  by SMS; accounts by phone, email or Google; the EBUTECH Store (Terms §9,
  Refund Policy §8a); EBUCHAT, Support, location, EBUPAY and the service
  providers in Privacy; remote start codes. Rescheduling is by contacting us
  (there is no in-app reschedule).
- **`DELETE /api/client/me`** now also clears `avatarUrl`/`avatarPublicId` and
  best-effort destroys the uploaded image, as the Privacy Policy says the
  profile is removed. Response unchanged.

## NEW-60 — The category screen is just the list; the description stays in view ✅ BUILT (app + website; no API change)

- **Category screen**: the category's icon and the "Choose up to 5. One
  professional does them all in one visit." line beside it are gone, on the
  app and the web (owner's request). The services' grouped card sits straight
  under the header. The cap is still said when it bites: the notice that
  slides in at the limit, and the shake and sentence on a refused tap. An
  empty category says "Nothing listed here yet." above See other services.
- **App, Describe**: with photos under the box, the box sat behind the
  keyboard and the Continue band. Now, while the description has the
  keyboard, the page scrolls the box to the top of the space left, the box is
  capped to that space, and the band drops the home-indicator inset the
  keyboard covers. `scripts/check-booking-flow.js` holds it.

## NEW-59 — No services step on the booking: Change goes back to where they were chosen ✅ BUILT (app + website; no API change)

The owner asked for the "What do you need?" step (a category dropdown and a
list of services) to go. Services are chosen only on a **category screen**
or in **search**, as before:

- **Change** on Describe goes back to the screen they were chosen on, with
  the services still ticked, so a client can add or swap one and Continue.
  With no such screen behind the form (Book again, a link) it opens that
  category with them ticked, in the form's place. What was typed in Describe
  is kept for the trip.
- **Book** with nothing chosen (Home, Jobs, the web's top bar) opens the
  categories. A booking address with no services (`#/book` on a refresh)
  does the same.
- **Book again** opens straight on Describe with the old booking's services
  chosen: by id from the booking (`services[]`), else by name from a list
  (`service` + `serviceCategory`); if they are no longer in the catalogue,
  the client chooses on Browse and the repeat request rides along.
- The Describe step itself is unchanged: the chosen services as chips with
  Change beside them. Steps are now describe, where, place (`#/book`,
  `#/book/where`, `#/book/place` on the web).

## NEW-58 — Booking a service is a flow, on the app and the web ✅ BUILT (app + website; no API change)

The booking form was one long page, its "Booking as … Change" opened a second
form where a client could retype their name and email mid-booking, and Back
from there landed on the service list. It is a flow now, the same on both:

1. **What**: the category and services. Skipped when a category screen or
   search already chose them.
2. **Describe**: the job in a few words (a ring fills toward the 10 characters
   the server needs), and photos under an underlined **Upload** with an arrow
   tilted up and to the right. The website sends photos now too: multipart
   `attachments` on `POST /api/contact`, as the app always has; without photos
   the JSON body is unchanged.
3. **Where**: saved addresses as cards, the default already chosen;
   **Add address** is its own page: a name (Home, Office, Shop, Other), the
   location, the kind of building. It is saved with
   `POST /api/client/addresses` and chosen. No State, phone or email field.

**Who is booking is the account's**: name, email and phone are shown on Where
and sent from the account, never typed (changed in Personal details).

**The state is read off the address**, not asked: `public/place-state.js`
(web) and `src/placeState.ts` (app) map state names, capitals and districts to
a state, the last mention winning ("Ondo Street, Port Harcourt" is Rivers). It
shows as a tag the client can correct; with no match it asks. `state` is still
sent on every booking exactly as before. *If the server ever wants to infer or
check it itself, the same table is the place to start.*

**Back walks the steps**: on the web each step is an address (`#/book/what`,
`#/book/describe`, `#/book/where`, `#/book/place`), so the page's arrow and the
browser's own Back go one step at a time; a sent booking rewinds the steps out
of history so Back from the new booking does not walk into a spent form. The
web form no longer asks for a preferred date or a consent tick (the app never
did); `consent: true` is sent with a line under Submit.

Checks: `scripts/check-account-booking.js` (rewritten for the flow, every old
assertion kept), `check-dead-css.js` and `check-eta-ui.js` walk the steps; the
app's `scripts/check-booking-flow.js` also holds the two state readers to the
same answers.

## NEW-57 — The admin Support desk is a full page ✅ BUILT (admin only; no API change)

While the Support tab is showing, the dashboard sidebar and top bar step
aside (`.admin-wrap.sup-full`) and Support has the whole window. Its own bar
carries a menu button (opens the dashboard sidebar as a drawer), the Inbox /
Help articles / Team switch, and the assistant and team-hours pills. Each pane
scrolls inside itself; the page never does. The queue: search with an icon,
the views as one scrolling row of chips with counts, rows with an initial,
time and unread count on one line. The conversation: avatar, name, state, a
Details button; actions on the left and Priority/Owner on the right. Customer
details sit beside it at 1280px and wider and slide over it below that (the
Details button, or Escape). Phone: one pane at a time, Priority and Owner side
by side. Help articles and Team are centred at 920px, with space rather than a
rule under their headings. Every other tab is unchanged.

## NEW-56 — Admin two-step verification (Google Authenticator), and an admin audit ✅ BUILT (backend + admin; admin API only, nothing the app calls)

**Two-step verification, opt-in per admin.** Standard TOTP (RFC 6238:
HMAC-SHA1, 30 s, 6 digits, the step either side accepted), so Google
Authenticator, Microsoft Authenticator, Authy and 1Password all work.
`utils/totp.js`, no new dependency, held to the RFC vectors by
`scripts/check-admin-2fa.js`. The secret is stored encrypted
(`utils/fieldCrypto.js`), never returned after setup. Ten backup codes,
stored as SHA-256 hashes, each usable once. A code is refused twice
(`lastStep`), and five wrong codes lock the second step for 15 minutes.

- `POST /api/admin/auth/login`: with 2FA on, a right password answers
  `{ status: '2fa_required', challenge }` and NO session. The challenge is a
  5-minute JWT with `purpose: 'admin-2fa'`; `protect` refuses any token with a
  `purpose`, so it can never be used as a session.
- `POST /api/admin/auth/login/2fa` `{ challenge, code }` or
  `{ challenge, backupCode }` -> the normal session response.
- `GET /api/admin/auth/2fa` -> `{ enabled, enabledAt, backupCodesLeft }`.
- `POST /api/admin/auth/2fa/setup` `{ password }` -> `{ secret, otpauth, qr }`
  (409 if already on). `POST /auth/2fa/enable` `{ code }` turns it on, returns
  the backup codes once, and signs out every other session.
- `POST /auth/2fa/disable` `{ password, code | backupCode }`;
  `POST /auth/2fa/backup-codes` `{ code }` replaces the set.
- `POST /api/admin/team/:id/2fa/reset`: main admin only, never on self, for a
  team member who lost their phone. No button for it yet.
- The password-reset link no longer signs an admin with 2FA straight in: it
  sets the password, ends every session, and sends them to sign in with the
  code.

Admin UI: Settings -> Two-step verification (QR, the key in groups of four,
backup codes), and a code step on /admin. `scripts/check-admin-2fa-web.js`.

**Bugs the audit found and fixed:**
- `normalizeEmail()` with its defaults strips the dots from a Gmail address,
  so an admin signed up as `first.last@gmail.com` could never sign in, and the
  contact and worker forms stored the address mangled. All three validators
  now keep the address as typed (lowercased only).
- `/api/admin/auth/me` and the login response carried
  `passwordResetToken`/`passwordResetExpires`; both are `select: false` now
  and the session response is a sanitized view.
- /admin/reset-password sent a signed-in admin to the old
  `/admin-dashboard.html`; it goes to `/admin/dashboard`.
- The admin stub's wallet drift knob had no undo, so
  `check-wallet-admin-ui.js` failed on its second run; `/__wallet/agree`.

## NEW-55 — The web sign-in and sign-up, the app's; a signed-in visitor is sent on ✅ BUILT (website; no API change)

/login, /create-account, /forgot-password and /verify-email follow the app's
sign-in (app/(client)/sign-in.tsx): a sentence-case title ("Welcome back",
"Create your account", "Check your email"), labels in sentence case above
soft rounded boxes with their icon inside, an eye in the password box,
"Forgot password?" under the password, one gold pill, "or" in space with no
rules beside it, Google as the one white pill. Create account names what an
account gets (verified professionals, tracked to your door, paid securely),
the 8-character rule lights as it is met, and a refusal outlines its own
field and focuses it. The one-time code is one wide spaced field.

Onboarding: create account -> /verify-email (their address shown) -> the
code -> /account, with `next` carried throughout. **New:** a signed-in
visitor to /login or /create-account is redirected to `next` (own paths
only) or /account instead of being shown the form. The stub gained
/api/client/auth/login, /register and /verify-email/confirm.
`scripts/check-auth-web.js`.

## NEW-54 — The main site's store card: complete products only, smaller, one shape ✅ BUILT (website only)

`public/shop-popup.js` (the card at the foot of the main site) now offers
only a product with a photo, a name, a price and stock, the same 70% rule as
Home and the app's offer card (`showcase.ready` from the server, and the four
checked again). A product with no photo had hidden the picture and the phone
layout squeezed its name into the empty 108px column, one word per line. The
card is one compact shape at every width (photo left, words right, the name
in two lines at most, "View"), and opens the product at `/store/<slug>`.
`scripts/check-shop-popup.js`.

## NEW-53 — The EBUTECH STORE is in search: every product has its own address ✅ BUILT (backend + website; no API change)

The store had never been indexed: /store rendered through the account shell,
whose head always said `noindex`, and products lived behind `#/product/…`,
which crawlers ignore. Now (utils/storeSeo.js):

- **`/store/<slug>` is a product's public address** (`siteConfig.LINKS.shop
  + '/' + slug`). It renders the store opened on that product
  (account-page.js reads the path); an unknown or withdrawn product is a
  404; a signed-in visitor is sent to `/account#/product/<slug>`. **The app
  may use this URL when it shares a product** (it is the canonical one); the
  old `/store#/product/<slug>` still works.
- A guest's `/store` and every product page say `index, follow`, carry a
  canonical, a schema.org `CollectionPage`/`ItemList` (store) or `Product`
  with an `Offer` (price as NGN, InStock/OutOfStock from `stock`, delivery
  fee, brand EBUTECH, made by the EBUTECH organisation), breadcrumbs, and a
  plain-HTML copy in `<noscript>`. Only active products with a price are
  listed; no rating, review or return policy is claimed. Signed-in copies
  stay noindex.
- `/sitemap.xml` lists every product (lastmod = the product's last edit);
  the store's priority is 0.9 and the home page's canonical is `/` (it also
  answers at `/home`).
- The Organization data names the store (`hasOfferCatalog`), says EBUTECH
  manufactures solar tanks and panels, and its logo is the new mark. The home
  title and description mention the store; every client footer links it.

`scripts/check-store-seo.js`.

## NEW-52 — Choosing services on the website is the app's screen ✅ BUILT (website only; no API change)

`#/category/<id>` and the results of `#/search` now draw what the app's
category screen draws (app/(client)/category/[id].tsx, components/Choose.tsx):
the rule once at the top beside the category's mark, the services as one
grouped card, the round gold mark (`.smark`, filled only on the row just
chosen), no counter. The bar at the foot is the app's BasketBar: a glass
band with Clear and a Continue pill carrying the count on a badge (its
aria-label names what is chosen). Reaching the cap slides "Maximum of 5
services" in above the bar, the rows left step back, a tap past it shakes
the refused row; under a cap of one a second tap swaps. The old bar was a
see-through sticky strip and on a phone its words printed over the rows;
the list now ends above the band and the band and notice are opaque glass.
The booking form's list uses the same mark and card (no hairlines between
rows) and keeps its "n of 5" counter. `scripts/check-service-picker-web.js`;
the stub gains `/__catalog/short` to undo `/__catalog/full`.

## NEW-51 — Bug batch: Back never loops, a placed order is never "not placed", the admin's Prices tab and request desks work again ✅ BUILT (website + admin + app; no API change)

No endpoint, field or URL changed. What the other half should know:

- **Web account Back (account-page.js).** The in-app depth now rides in
  `history.state` as `{ ebuDepth: n }` and is read back on boot and on every
  popstate, so a refresh no longer resets it to 0 while the browser still
  holds the entries behind the page. With nothing to go back through, Back
  REPLACES the screen with its parent instead of pushing it, which is what
  made order → My orders → order loop forever after a refresh. A guest's
  parents end in the store, never a sign-in page. The same push-the-parent
  pattern is gone from the professional's screen in a chat, the pay-name
  step, the status page and the transfer page. `scripts/check-back-loop.js`.
- **Card payment from the web checkout** turns the checkout's history entry
  into `#/order/<number>` before leaving for Paystack, so the browser's Back
  from Paystack lands on the unpaid order, not an emptied basket.
- **Place order, web and app.** Only the order request's own failure says
  "could not be placed". Anything that fails after the order exists (the
  transfer account, drawing the order, the card sheet) lands on the order
  with "Your order is placed. The payment did not open, so choose how to pay
  below." (app `scripts/check-pay-open.js`).
- **Admin dashboard.** The price grid and the worker payment-request,
  client-report and refund desks sat after the dashboard's IIFE closed, at
  global scope with no `api()`, `toast()` or `esc()`. The Prices tab threw
  "toast is not defined" and never loaded; Approve, Refuse, Answer and Mark
  refund sent threw before sending anything. The whole file is one scope
  again and `boot()` runs last. `scripts/check-admin-tabs.js` opens all 15
  tabs at desktop and phone width and presses all four desk buttons.
- **A planted fault had been committed, now reverted.** `OBJECT_ID_RE` in
  `public/portal-chrome.js` went out in 87a87b7 as `/^.+$/`, the fault
  `verify-worker-panel.js` plants: a verify run was still going when that
  commit was made. It let a notification's job id go into the worker portal's
  address unchecked. It is `/^[a-f0-9]{24}$/i` again, and
  `scripts/check-no-planted-faults.js` (in both repos) reads every fault the
  verify scripts plant and fails if one is in the code. Run it before every
  commit, and never commit while a verify script is running.
- **App only:** the in-app browser no longer passes `decelerationRate="normal"`
  (Android read it as a number and every legal page crashed); Place order
  resets the stack with a complete state (Expo Router 58 refused the partial
  one with "The action 'RESET' ... was not handled"); the booking's card
  buttons report a payment sheet that did not open.

## NEW-50 — Home shows the products themselves, and only complete ones; a new offer card; saved addresses rebuilt ✅ BUILT (backend + website + app)

**`showcase` on every product** (`productView`, so `/api/shop/products`,
`/products/:slug`, `/promo` and the admin list): `{ ready, score }`.
`ready` is the owner's 70% rule (utils/shopShowcase.js): a photo, a name, a
price above zero and stock (not sold out). Those four are 70 of the 100
points; a tagline or description (15) and a second photo, highlights or specs
(15) are the rest. `ready` needs all four; the rest only raises the score.
- `GET /api/shop/promo` now returns only `ready` products (was: not sold out).
- The admin list adds `showcase.missing` (`['a photo', 'a price', ...]`) and
  the dashboard shows "Not on Home: needs ..." beside such a product.
- The store itself still lists every active product, sold out included.
- Clients read `showcase.ready`, and apply the same four checks to a response
  without it (app `src/showcase.ts`, website `showcaseReady`).

**Home's store row** shows products, not a row about them: up to three tiles
(photo, name, price), two wider tiles when two are ready, one wide card when
one is, and a plain "Visit the store" row when none is. "All" opens the store.
The "EBUTECH products" card is gone from both.

**The offer card** is a card that springs out of the middle over a blurred
page (not a bottom sheet): the photo edge to edge, the tag on glass, name and
price in Manrope, a percent-off when there is a previous price, one gold
View, and "Not now" / "No offers for a week" inside it. The rules for when it
shows are unchanged.

**Saved addresses** (app `app/(client)/addresses.tsx`, website `#/addresses`):
tap an address to make it the default (the gold selection mark, as in the
service picker); hold one (or right-click on the website) to remove it; Add
floats on a glass band and opens a sheet with one-tap labels (Home, Office,
Shop) and "Use it first when I book". No API change: the same
`POST /addresses`, `PATCH /addresses/:id/default`, `DELETE /addresses/:id`.

Proved by `scripts/check-showcase.js` (the rule, the view, the promo feed and
the website's use of it) and `check-promo-web.js`; in the app,
`scripts/check-promo.js` now refuses an offer missing any of the four.

## NEW-49 — The profile: photo sizes, a summary, and a tick that means what it says ✅ BUILT (backend + website + app)

**Why.** Profile photos failed with "Network error" on a working network, were
slow to send and slow to show, and the verified tick could be kept after the
email it vouched for was changed. The upload failure was the app's (below); the
rest was here.

**Photo sizes** (`utils/cloudinary.photoUrls(url, 160)`):
- `clientView` adds `avatarThumbUrl` (160px face crop, `w_160,h_160,c_fill,g_face,f_auto,q_auto,dpr_2.0`)
  and `avatarFullUrl` (`w_1080,c_limit,f_auto,q_auto`: the viewer, never cropped
  or upscaled). `workerView` adds `photoThumbUrl` and `photoFullUrl` the same
  way. `avatarUrl` / `photoUrl` stay the stored value, for older builds.
- A Google sign-in picture (`…googleusercontent.com/…=s96-c`) is asked for at
  `=s320-c` and `=s1080-c` instead. Anything else (the disk fallback, an
  admin's pasted URL) comes back as it is, in both fields.
- Read them as `thumb || url` and `full || url`; a server without them still
  works.
- Uploads (`POST /api/client/me/photo`, `/api/worker/me/photo`) now keep
  **640px** (was 800). Both the app and the website send a 640px JPEG at 60%
  already, a centred square on the website, so nothing is thrown away twice.
  Same field (`photo`), same limits (JPG/PNG/WEBP, 5MB).

**`GET /api/client/me/summary`** (Bearer or cookie) → `{ data: { bookings, orders } }`.
Counts for the profile header, matched by the same rules as the lists
(`bookingQuery`, `ShopOrder.client`). The profile used to download the whole
booking history to read one number off it.

**The verified mark** (`emailVerified`, from `emailVerifiedAt`):
- `PATCH /api/client/me` with a NEW email (compared case-insensitively) clears
  `emailVerifiedAt`, drops any code or link sent to the old address, and, once
  the save has succeeded, mails a code and link to the new one, under the same
  one-a-minute rule as `verify-email/request`. The response's `client` has
  `emailVerified: false`. A save refused because another account holds the
  address (409) mails nobody.
- The magic link's token now carries the address it was mailed to;
  `GET /api/client/auth/verify-email/link` refuses one whose address is not the
  account's current one, or that has none (links minted before this change):
  the page says "Link out of date … resend it".
- Google sign-in verifies the account's email only when it IS the address
  Google proved. An account found by `googleId` that holds a different address
  stays unverified.
- `PATCH /api/admin/workers/:id` with a different email clears the worker's
  `emailVerifiedAt` (the mark that unlocks the app's worker section). The edit
  form sending the same address back changes nothing.

**What the clients draw.** One profile on both sides and both surfaces: a
cover, the face centred over its edge, the name with the seal, then three
figures (client: Bookings, Orders, Joined; worker: rating, Jobs done, Joined).
Tap the face and it grows into a full-width photo (`avatarFullUrl`), with
"Change photo"; the camera badge changes it too. On a client the seal is the
email ("Email verified"); unverified, a "Verify your email" chip sits in its
place. On a worker the seal is EBUTECH's vetting, and the email row says
"Verified" when `emailVerified` is true. Website: `EbuPortal.profileHero` /
`profileFace` / `openProfilePhoto` / `shrinkAvatar` / `sendPhoto` in
`public/portal-chrome.js`. App: `src/components/ProfilePhoto.tsx`,
`src/profilePhoto.ts`.

**The app's "Network error".** From Expo SDK 58 the global `fetch` is
`expo/fetch`, whose FormData encoder throws on React Native's
`{ uri, name, type }` file part before anything is sent. Every multipart call
in the app (profile photos, EBUCHAT photos, booking attachments) now goes
through React Native's `XMLHttpRequest` (`sendMultipart` in `src/api.ts`).
No server change was needed for that.

Proved by `scripts/check-profile-verify.js` (no database: the verification
rules and the photo sizes, which fail 10 ways against the old controllers) and
`scripts/check-profile-photo.js` (stubs: a 4000x3000 photo goes up from each
portal as a 640x640 JPEG of about 40KB, opens in the viewer, and an unreadable
file is refused in words). In the app: `scripts/check-uploads.js`.

## NEW-48 — The bottom bar is a floating capsule with a sliding gold lens ✅ BUILT (website + app)

No API change. On a phone both web portals (account and worker) draw the
bottom bar as the app's `src/components/TabBar.tsx` does: a floating frosted
capsule with a soft gold lens that slides to the chosen tab
(`tabLens` in `public/portal-chrome.js`, styles under "The tab bar" in
`public/portal.css`). The gold line over the chosen tab is gone, on the
desktop rail too (the chosen row takes the lens's gold ground). On a phone
`--nav-h` is the capsule's whole footprint (80px), so everything that clears
the bar by it still does.

## NEW-47 — My orders is an order history; the store is set in Manrope ✅ BUILT (website + app)

No API change. The website's `#/orders` (`viewOrders`) and the app's
`app/(client)/orders.tsx` both list orders newest first under the month they
were placed, each row two lines: the product and a status word on the left
(Payment due, Paid, Processing, Shipped, Completed, Cancelled), the amount
and the date on the right; a cancelled amount is struck through. The words
are the list's own (`HISTORY_WORDS`); the order page keeps `ORDER_WORDS`.
Store names and prices are Manrope (see NEW-46, now Manrope not Fraunces).

## NEW-44 — EBUTECH Support: Help Center, assistant, chat with the team ✅ BUILT (backend + admin + website)

The full design is `docs/SUPPORT-PLAN.md`. What the app needs:

**Public (no sign-in)**
- `GET /api/support/meta` → `{ open, line, window, days, assistant: 'faq'|'ai' }`.
  `line` is the sentence to show under "Chat with EBUTECH" ("We usually reply
  within an hour." / "We're away now. We reply from 8am Monday."). Hours are
  `SUPPORT_HOURS` (default `08:00-20:00`) and `SUPPORT_DAYS` (default `1-6`,
  Monday to Saturday), Lagos time.
- `GET /api/support/articles?audience=client|worker|public` →
  `[{ slug, category, question, answer, keywords }]`. Categories:
  `orders, payments, bookings, account, safety` (clients) and
  `jobs, earnings, account, safety` (workers). Edited by the main admin in the
  dashboard; the app searches them on the phone (same scoring as
  `utils/supportKnowledge.searchArticles`).

**Conversations** (client: `/api/client/support`, Bearer; worker:
`/api/worker/me/support`, worker Bearer; identical shapes)
- `GET  /conversations` → `{ conversations: [Conv], unread }`
- `POST /conversations` `{ body, topic?, context?: { kind: 'booking'|'order', ref }, clientMsgId? }`
  → 201 `{ conversation: Conv, message: Msg }`. An open conversation about the
  same booking/order (or about nothing) is REUSED. A context that is not the
  customer's is silently dropped (same answer either way).
- `GET  /conversations/:id/messages?after=<ISO>` → `{ conversation, messages: [Msg] }`
  (oldest first). Poll this: 4 s while open, 12 s idle (the EBUCHAT pattern).
- `POST /conversations/:id/messages` `{ body, clientMsgId? }` → 201. `clientMsgId`
  (6 to 64 chars `[A-Za-z0-9_-]`) makes a retry idempotent.
- `POST /conversations/:id/read`, `/human` (Talk to a person), `/resolve`,
  `/rate` `{ stars: 1..5 }` (resolved only).
- Not yours → **404**. Limits per account: 12 messages a minute, 200 a day (429).

`Conv = { id, topic, context: {kind, ref}|null, status: 'open'|'resolved',
with: 'assistant'|'waiting'|'team', agentName, typing, lastMessageAt,
lastPreview, lastFrom, unread, rating, createdAt }`. Show "EBUTECH Assistant
is typing" while `typing` is true.

`Msg = { id, from: 'customer'|'ai'|'agent'|'system', name, body, redacted,
articles: [{ slug, question, answer }], actions: [String], createdAt }`.
`articles` render as answer cards under the bubble; each `action` is a chip
that sends its own text as a message ("That helped", "Talk to a person").
`redacted: true` means a card number or PIN was removed: tell the sender
"For your safety we removed a card number or PIN."

**The assistant** answers first. With no AI key it is the built-in FAQ
assistant (free); `GROQ_API_KEY` switches on Groq, `ANTHROPIC_API_KEY` Claude
(preferred when both are set); `SUPPORT_AI=off` forces the FAQ assistant.
Money, refunds, fraud, safety, complaints and "talk to a person" ALWAYS go to
a person, before any engine is asked. Optional env: `SUPPORT_CLAUDE_MODEL`
(default `claude-opus-5-5`), `SUPPORT_GROQ_MODEL`
(optional: with none, or one Groq has retired, the server asks Groq which models
exist and takes the smallest that calls tools well, `openai/gpt-oss-20b` first), `SUPPORT_AI_DAILY_CAP` (500),
`SUPPORT_AI_MAX_TURNS` (8), `SUPPORT_EMAIL` (team alerts; else `ADMIN_EMAIL`).

**Push**: `{ type: 'support_message', conversationId, audience: 'client'|'worker' }`, title "EBUTECH
Support", body "You have a new reply." Sent when a TEAM MEMBER replies (not
for assistant answers). Add it to `src/pushRoutes.ts`.

**`features.support`** in `/api/app-config` (false when `SUPPORT_CHAT=off`):
show the in-app chat when true, otherwise WhatsApp and email as before.
`links.support` (main-site Help Center) and `links.accountSupport` are new.

**Admin** (`/api/admin/support/*`, roles `admin`, `subadmin`, new `support`):
the inbox, notes, assignment, takeover, articles, support accounts. A
`support` account is refused every other admin route (middleware/auth.js).
Payment references are masked except for the main admin.

**On the website** (the app should match these): the web account's
`#/support` is a greeting, one search box, a "Get help with" card for the
latest order or booking (tap opens a chat about it), a "Chat with EBUTECH"
card carrying `meta.line` or the newest reply, a 2x2 grid of topic tiles, your
conversations, and one safety line. A topic is its questions, each tapped
open. The chat opens with the assistant's welcome and chips ("Where is my
order?", "How do I pay?", "How do I book a professional?", "Talk to a
person"); answer cards fold open under the bubble; "Talk to a person" sits
above the compose box only while the assistant has the thread and its last
answer does not already offer it. The worker portal has the same screens with
its own topics. The public Help Center is `links.support` (`/support`).

Proved by `scripts/check-support.js` (21 checks against MongoDB, including
ownership, the takeover race, notes never reaching a customer, redaction,
role masking, the support-role gate and the AI engines against fakes).

## NEW-43 — The shop is open to guests, a shop card on the main site, real names at sign-up ✅ BUILT (backend + website + app)

The owner asked for four things: the shop visible without signing in (signing
in only to buy), Shop in the main site's menu, a popup on the main site
showing the products one after another, and sign-up urging the real name.

### 1. The public shop: `/shop` (`siteConfig.LINKS.shop`, `links.shop`)

- **`GET /shop`** renders the web account's shell in **guest mode** for
  somebody not signed in: the shop, a product and the basket, with Sign in
  and Create account where the tabs and the bell would be. No tabs, no bell
  and nothing else of the account is SENT. A signed-in client who lands there
  is moved to `/account#/shop` (same `#/product/<slug>`) by the page.
- `/account` stays gated (`requireClientPage`). The server cannot see
  `#/shop`, so a guest who opens `/account#/shop` reaches the sign-in page
  with the hash still on the address, and the sign-in page forwards them to
  `/shop#/shop`. Any other account screen (`#/order/EBS-…`) is now carried
  through sign-in instead of being lost.
- A guest calls only public endpoints (the catalogue and the quote); the
  basket stays in the browser and joins the account's basket after signing
  in. "Sign in to check out" returns them to `/account#/checkout`.
- `scripts/check-shop-public.js` proves all of it in a browser.

### 2. `payments` on the public catalogue

`GET /api/shop/products` and `GET /api/shop/products/:slug` now include
**`payments: 'paystack' | 'manual' | 'none'`** beside `checkoutOpen`: how
orders are paid right now (utils/paymentMode.js). The guest shop has no
`client.features` to read it from and must not promise a card while Paystack
is off. Never the account itself. The app may read it; nothing requires it.

### 3. The shop card on the main site (`public/shop-popup.js`)

Products one after another in random order (photo, name, price, "See specs"
into `/shop#/product/<slug>`), from the public catalogue. Only buyable
products, only while `checkoutOpen`. Once per visit, quiet for a day after it
is closed or used, never on a form or a legal page (an allow-list in
`views/partials/footer.ejs`), and on a phone only after the visitor scrolls
past the hero. Shop is also on the main site's bar and menu (`LINKS.shop`).

### 4. Real names at sign-up

The app's sign-up and the website's create-account now ask for the full name
(two names), captioned "Use your real name." (a bank transfer to EBUTECH is
matched to it; the owner dropped "as your bank shows it" from the caption). The same caption is on the profile's
name field. **`POST /api/client/auth/register` is unchanged and stays lenient**
(`fullName` optional) so older app builds keep working; the forms ask.

### 5. Smaller things the app can see

- **Place order leaves the shop in one move** (app `src/leaveFlow.ts`, web
  `history.replaceState`): no more "Your basket is empty" flash before the
  payment page, and Back from the payment is the order.
- **Paystack back on**: a booking billed while it was off gets a Paystack
  checkout even if it predates a now-required field (the checkout save
  validates only the payment). Proved in `check-manual-payments.js`.
- **Security**: the website's sign-in page refused `//host` but not `/\host`
  (an open redirect: browsers read it as another site); fixed. Production
  dependencies patched within their ranges (`proxy-addr`, `compression`,
  `express`, `body-parser`, `qs`, `morgan`, `nodemailer` 9.1.1).
  **Still open: `nodemailer` 10** (an advisory up to 10.0.8) needs Node 20+;
  confirm Render's Node version before raising it.
- **Narrow screens (no API change).** Under 360px (an iPhone on Display Zoom,
  or Safari's page zoom turned up) the web account stacks what sits beside a
  label under it: the live rows' status, the EBUPAY prompt's action, the
  guest shop's top bar and the basket bar stay on one line. The Services grid
  no longer runs 2px off a 320px screen. The app does the same, and also caps
  the phone's text size (its `src/text.tsx`).
- **An order's Progress (no API change).** The order page, app and website,
  opens with the products (each a tap to the product), then the step the
  order is at as a card, then every step behind it newest first with a check
  and a tap for its words. Both build it from fields the order already
  carries: `status`, `history`, `trackingNote`, `delivery`, `payment.channel`.
  Staff notes on `history` entries now reach the client (the system's own
  "Order placed" / "Paid" notes are hidden), so write them for the client.
  The app's `scripts/check-order-journey.js` executes both builders.

## NEW-42 — Paystack off/on, the company account, and bank transfers confirmed by hand ✅ BUILT (backend + website + app)

**Why.** Paystack is not verified yet (test keys only), so the main admin can
switch Paystack OFF. While it is off, every bill (bookings, shop orders,
mid-job payment requests, extra charges) is paid by bank transfer to
EBUTECH's own verified company account, and staff confirm each transfer by
hand. Switching it back ON returns everything to Paystack. The rules live in
`utils/paymentMode.js` (the mode) and `utils/payments/manual.js` (the
transfers); the operating manual is `docs/PAYMENTS-RUNBOOK.md` §10.

### 1. The mode: `client.features.payments` and `payment.method`

- `client.features` gains **`payments: 'paystack' | 'manual' | 'none'`** and
  **`ebupayTopUp: boolean`** (adding money to EBUPAY goes through Paystack, so
  it is `false` in manual mode; spending a balance still works).
- Every bill view says how it is paid NOW: the tracker's `payment.method`,
  `GET /api/payments/:code/status` → `payment.method`, an order's
  `payment.method`. In manual mode `checkoutUrl` and `virtualAccount` are
  `null`, and `payment.manual` is set:
  `{ bankName, accountNumber, accountName, narration, payerName }`.
  `narration` is what the client writes as the transfer description (the
  booking code, the order number, or a request's/charge's own reference).
  `payerName` is the name the transfer must come from.
- The tracker's `payment.manualPayment` and a single order's
  `payment.manualPayment` are `{ reference, status, sentAt } | null`: the
  latest bank transfer to EBUTECH for that bill, **whatever the mode now**
  (so a transfer the client said they sent stays in view after Paystack comes
  back on). `paymentRequests[].manual` is the same as `payment.manual`, per
  awaiting request.
- `GET /api/client/wallet` gains `topUpOpen: boolean`; `funding` is hidden
  while it is `false`.

### 2. Paying: the same transfer routes, a new `method`

`POST /api/client/transfers { purpose: 'job' | 'order', ... }` **in manual
mode** starts a manual payment (reference `EBUM-` + 12) for every signed-in
client, not only the pilot list. `purpose: 'wallet'` answers 409
`PAYSTACK_OFF`. A profile without a usable full name (two words) answers 409
**`NAME_REQUIRED`**: send the client to the name step, one field on its own
page (app `app/(client)/pay-name`, website `#/pay-name/<booking code or order
number>`), which saves `fullName` with `PATCH /api/client/me` and starts the
payment again. The profile name is
**snapshotted** when the payment starts; editing the profile later changes
nothing. Asking again returns the same payment (one per bill).

`TransferSession` gains:

| field | meaning |
|---|---|
| `method` | `'transfer'` (Paystack, as before), `'manual'`, or `'card'` (a card payment held for review) |
| `manual` | `{ payerName, narration, sentAt, canMarkSent }` on a manual payment, else `null` |
| `timeline` | `[{ step: 'pending' \| 'processing' \| 'paid', label, at, state: 'done' \| 'current' \| 'todo' \| 'attention' \| 'ended' }]` on EVERY payment. The last step's `label` says what it became when it was not simply paid ("Being checked", "Refunded"). Draw it; do not compute it. |
| `purpose` | may also be `'request'` or `'charge'` (staff-recorded transfers for mid-job requests and extra charges); `returnTo` is then the booking |
| `updatedAt` | added |

On a manual payment `account` is EBUTECH's company account **only while the
client is meant to send money** (mode manual, status `pending` or
`expired`), never after "I have sent it", and `expiresAt` is `null` (no
countdown). `live` is always `false`; `watch` is true while staff may still
act (poll slowly). `canRestart` is `false`.

New routes:

- **`POST /api/client/transfers/:ref/sent`** — "I have sent it". Pending (or
  not-received-yet) → **processing**, staff are emailed, an order's hold is
  extended. Proves nothing. Idempotent. Works in any mode.
- **`GET /api/client/transfers?before=<ISO>`** — the client's payment history,
  newest first, 30 a page: `{ payments: TransferSession[] (account: null), next }`.

What the states mean on a manual payment: `pending` started, nothing sent ·
`processing` the client said they sent it · `paid` staff confirmed it ·
`review_required` money arrived but the name, the amount or the bill did not
match: held, never applied, returned from the bank · `expired` **"not
received yet"** (staff did not find it; the client can say "I have sent it"
again, and a slow transfer can still be confirmed) · `rejected` nothing to pay
any more (`error.code` `BILL_PAID` or `BILL_GONE`) · `refunded` returned from
the bank. The words are the server's (`headline`, `detail`).

### 3. Admin (website only)

- `GET /api/admin/payment-settings` (any admin) · `GET .../banks`,
  `GET .../pending` (main admin) · `POST .../account { bankCode, accountNumber,
  accountName }` → 202, emails ADMIN_EMAIL a 6-digit code and a link to
  `/admin/payment-account/verify` · `POST .../account/confirm { code } | { token }` ·
  `DELETE .../account/pending` · `PATCH .../paystack { on }`. Writes are main
  admin only and rate limited. The name must be EBUTECH's, typed and as the
  bank resolves it.
- `GET /api/admin/payments/manual` (any admin) · `POST .../manual/confirm`,
  `POST .../manual/hold` (`{ reference } | { kind, target }` plus `{ amount,
  senderName, bankReference, note }`) · `POST .../manual/:ref/not-received`
  (main admin). Confirm requires the EXACT amount, a sender name that matches
  the payer, and a bank reference never used before.

### 4. Push

No new push type. Manual payments reuse `{ type: 'transfer', ref }` with
generic bodies (no amount, no name).

### 5. What the app did

`src/payAccess.ts` (`manual`, `topUp`), `src/components/ManualPay.tsx` (the
booking's Payment tab and the order), `app/(client)/transfer/[ref].tsx` (the
manual page: account, exact amount, description, the name rule, "I have sent
it", the timeline), `app/(client)/payments.tsx` (history, from the account),
checkout's "Bank transfer to EBUTECH", EBUPAY's top-up paused. The website
mirrors all of it (`#/transfer/<ref>`, `#/payments`).

### 6. Short words, and a flow (the owner's feedback)

The first version put everything on one page: a paragraph about online
payment being paused, the account, a how-to list, two blocks of small print.
The owner found it confusing and asked, more than once, for fewer words and a
flow. So, on both clients:

1. **The booking or the order** shows one button, `Pay ₦X by bank transfer`
   (on a booking the sticky bar carries it). Once started, one or two words
   (`Checking your payment`) and `See payment`. No paragraph.
2. **The name step**, only on `NAME_REQUIRED` (above).
3. **Send it**: the server's `headline` (`Send ₦X`) and `detail` (one line:
   from your own bank account, in the name X), one card (bank, account
   number, account name, description; the number and the description copy),
   and `I've sent it`. No timeline, no how-to list, no small print.
4. **Where it is**: the `headline`, one line, the timeline, `Done`, and
   `Contact EBUTECH` while staff are checking or holding it.

**The server's words are short on purpose** (`utils/payments/attempts.js`
`manualWordsFor`, and the notes in `utils/payments/manual.js`): a headline of
four words at most and a detail of twelve, checked by
`scripts/check-manual-payments.js`. Keep them that way; the clients draw them
as they are and add nothing around them. Nothing in the contract changed:
same fields, same routes, same states.


## NEW-41 — The payments core: verified, once, and held for a person when it does not fit ✅ BUILT (backend + website + app)

**Supersedes the money rules and the `TransferSession` shape in NEW-38.** The
calls are the same; what they answer, and what happens to money that does not
fit, changed. The full operating manual is `docs/PAYMENTS-RUNBOOK.md`.

### 1. The pilot gate: `client.features`

Every client view (`/me`, login, register, profile updates) now carries:

```ts
features: { ebupay: boolean, payByTransfer: boolean }
```

- `ebupay`: the client's verified email is on `EBUPAY_ALLOWED_EMAILS` (Render).
  Unset means **nobody**; `*` means everyone.
- `payByTransfer`: `ebupay` AND `PAYSTACK_TRANSFER_ENABLED=true` AND a Paystack key.
- **Read a missing flag as OFF.** Hide the EBUPAY tab, its prompts, the
  EBUPAY and transfer pay options and the payment-PIN settings when off. The
  card is offered to everybody, exactly as before.
- The server enforces it: every `/api/client/wallet*` route and
  `POST /api/shop/orders/:number/pay-wallet` answer **403 `EBUPAY_UNAVAILABLE`**;
  `POST /api/client/transfers` answers **503 `TRANSFER_UNAVAILABLE`**. Both
  carry a sentence that ends in "pay by card".
- Money already on its way is never refused: a top-up landing in a wallet's
  account is credited whatever the list says today.

### 2. A transfer, as the server sends it

`GET /api/client/transfers/:ref` accepts `EBUT-` (a transfer) and `EBUX-` (a
payment EBUTECH holds for review, with a refund on the way). 404 if not yours.

```ts
TransferSession = {
  reference: 'EBUT-XXXXXXXXXXXX' | 'EBUX-XXXXXXXXXXXX',
  purpose: 'wallet' | 'order' | 'job' | 'unknown',
  target: string | null,
  status: 'initiating' | 'pending' | 'processing' | 'paid' | 'review_required'
        | 'rejected' | 'expired' | 'refund_pending' | 'refunded',
  live: boolean,        // poll every ~4 s
  watch: boolean,       // poll every ~30 s (a late success, a refund)
  final: boolean,       // stop polling
  canRestart: boolean,  // offer "Get a new account" (expired, rejected)
  currency: 'NGN',
  amountNaira, amountKobo,                     // what was asked (server-priced)
  receivedNaira, appliedNaira, walletNaira,    // verified; paid the bill; went to EBUPAY
  heldNaira, refundedNaira,                    // waiting on staff; returned to the bank
  account: { bank, accountName, accountNumber } | null,  // ONLY while pending/processing
  expiresAt: ISO | null,                       // Paystack's own expiry; null while initiating
  headline: string, detail: string,            // RENDER VERBATIM
  returnTo: { view: 'ebupay' | 'order' | 'booking', param: string | null },
  createdAt: ISO,
}
```

`POST /api/client/transfers` answers **201** with a live account, **200** with
the same open account (asked again for the same bill, or a timed-out start
that is now resolved), or **202** with `status: 'initiating'` and no account
(Paystack did not answer in time; the server checks the same reference and the
page polls). Never show money instructions until `account` is non-null.

### 3. What happens to the money (the default policy)

Paystack's own rules (verified, see the runbook): a transfer of the wrong
amount is refused (`bank.transfer.rejected`) and refunded by Paystack; the
excess of a second transfer is refunded; a transfer after expiry is refunded.
**Never promise a client that such money goes to EBUPAY.**

| Verified by Paystack | Status | What happens |
|---|---|---|
| exactly the bill | `paid` | the order or booking is paid, or the top-up credited |
| more than the bill | `review_required` | the bill is paid; the excess is HELD for staff (`heldNaira`) |
| less than the bill | `review_required` | nothing is paid; all of it is held |
| the bill was paid another way | `review_required` | nothing is paid twice; all of it is held |
| the booking was cancelled | `review_required` | not paid; held |
| not naira | `review_required` | held |
| Paystack refused a wrong amount | still `pending` | the headline says so; the same account still takes the right amount |
| nothing before expiry | `expired` | "do not send money to it"; a late success still lands for a day |
| Paystack failed it | `rejected` | nothing charged; restart offered |
| staff refunded it | `refund_pending` then `refunded` | `refunded` only after Paystack confirms |

With `PAYMENT_SURPLUS_POLICY=wallet`, money that would be held goes to the
payer's EBUPAY instead, but only for a client on the pilot list.

### 4. Push

Unchanged type: `{ type: 'transfer', ref }`, fixed sentences, no figure. `ref`
may now be `EBUX-` as well as `EBUT-` (a refund notice for a held payment).
The app's `src/pushRoutes.ts` accepts both.

### 5. Webhook (for anyone reading the backend)

Signature over raw bytes, then the event is **stored** (`WebhookEvent`), then
200; a store failure answers 500 so Paystack retries. Processing runs from the
stored row with retries and backoff, and a minute sweep reconciles anything
missed. Card payments are matched exactly as before; what used to be dropped
(a second payment for a paid booking or order, a short payment, a payment
nobody can match) is now held for review with an alert.

### 6. Admin (website dashboard and API)

`GET /api/admin/payments/health`, `GET /api/admin/payments/attempts?status=attention`,
`GET /api/admin/payments/attempts/:ref`, and (main admin) `POST .../credit-wallet`,
`POST .../refund`, `POST .../manual-refund`, `POST /api/admin/payments/reconcile`.
See the runbook, section 6.

### App work that consumed this

`src/payAccess.ts` (the gate, fails closed), the EBUPAY tab hidden when off,
Home's prompt, booking, order, checkout, product page, Pay a job and payment
settings all read it, and `app/(client)/transfer/[ref].tsx` renders the nine
states with live/watch polling, an offline notice, a countdown that asks the
server at zero, a rate-limited "I have sent it", and a restart only when
`canRestart`. Check: `node scripts/check-pay-access.js`.

## NEW-38 — Pay by transfer inside the app, never through a link ✅ BUILT (backend + website + app)

> **Superseded in part by NEW-41 above**: the `TransferSession` shape, the
> statuses and "every outcome has a home in EBUPAY" below are the old rules.
> Money that does not fit is now held for staff by default, and
> `models/TransferSession.js` is gone (`models/PaymentAttempt.js`).

**Why.** Paying used to mean opening a Paystack checkout link. A link is the
one thing a scammer can copy into an email, and somebody used to paying
through links will pay through theirs. Now the server asks Paystack for a
**one-off account number for exactly this payment** (Charge API, Pay with
Transfer) and the app and the website draw it on a page of their own. The
client copies the number into their bank app and sends the money. Nothing is
ever a link. The card stays available, last, on Paystack's own card page.

Code: `controllers/transferController.js`, `models/TransferSession.js`,
`utils/paystack.js` (`chargeBankTransfer`). Check: `node scripts/check-transfers.js`.

### Calls (client session, `protectClient`)

| Call | Answer |
|---|---|
| `POST /api/client/transfers` `{ purpose: 'wallet', amount }` | 201 `{ data: TransferSession }` (a top-up of `amount` naira) |
| `POST /api/client/transfers` `{ purpose: 'order', order: 'EBS-XXXXXX' }` | 201, priced from the order |
| `POST /api/client/transfers` `{ purpose: 'job', code: 'EBU-XXXXXX' }` | 201, priced from the booking's bill |
| `GET /api/client/transfers/:ref` (`?check=1` asks Paystack now) | `{ data: TransferSession }`, 404 if not yours |

Asking again for the same thing while an account is still live (3+ minutes
left) returns **the same account** (200), never a second number for one bill.

Refusals: **503 `TRANSFER_UNAVAILABLE`** when Paystack is not configured or
will not issue an account (Pay with Transfer must be switched on by Paystack
support): both clients say "pay by card instead" and offer the card (on a
booking, also its own virtual account). **400 `EMAIL_REQUIRED`**, **409
`ALREADY_PAID`**, 404 for an order or booking that is not this account's.
The amount for an order or a booking is **always read from it**, never from
the request.

```ts
TransferSession = {
  reference: 'EBUT-XXXXXXXXXXXX',          // ours; also the Paystack reference
  purpose: 'wallet' | 'order' | 'job',
  target: string | null,                   // EBS-… or EBU-…; null for a top-up
  status: 'awaiting' | 'confirming' | 'confirmed' | 'overpaid' | 'underpaid'
        | 'failed' | 'expired' | 'reversed',
  final: boolean,
  amountNaira, receivedNaira, walletNaira, // walletNaira: what went to EBUPAY
  account: { bank, accountName, accountNumber } | null,  // null once it cannot be paid into
  expiresAt: ISO,                          // 30 minutes (TRANSFER_TTL_MIN)
  headline: string, detail: string,        // RENDER VERBATIM: the server writes the words once
  returnTo: { view: 'ebupay' | 'order' | 'booking', param: string | null },
  createdAt: ISO,
}
```

### Every outcome has a home for the money

| What arrived | Status | What happens |
|---|---|---|
| the exact amount | `confirmed` | the order or booking is paid, or the top-up credited |
| more | `overpaid` | it is paid; the difference goes to EBUPAY (`walletNaira`) |
| less | `underpaid` | nothing is paid; **all of it** goes to EBUPAY |
| paid another way meanwhile | `overpaid` | the whole transfer goes to EBUPAY |
| Paystack refused it | `failed` | Paystack returns it to the sender's bank (its rule for wrong amounts, repeat transfers, late transfers) |
| nothing before expiry | `expired` | "do not send money to it"; a late success is still found for 24 hours |
| refunded | `reversed` | said plainly |

Settling is **once**: the webhook (`charge.success`, recognised by `EBUT-`
first, before any other reference, and never falling through to job
matching) and the page's own check can both learn of a payment; a
conditional claim lets exactly one act. Wallet credits are keyed
`PSK:<ref>` / `PSK:<ref>:excess`, and the order and booking settle paths are
idempotent, so a retry after a crash cannot pay twice.

### Push

`{ type: 'transfer', ref }` with a fixed sentence and no figure (rule 5), sent
for a top-up and for every outcome that needs explaining. A booking or an
order that settled sends its own notice as before. The app routes `transfer`
to `/(client)/transfer/<ref>` (src/pushRoutes.ts).

### Where it is offered

The EBUPAY **Add money** (transfer first, card second), the shop **checkout**
(Bank transfer is the default option, then EBUPAY, then Card), an unpaid
**order** (Pay by transfer, Pay from EBUPAY, Pay by card), and a booking's
**bill** (the bar's "Pay ₦X by transfer" for a signed-in client; "Pay by card
instead" beside it). Web page: `#/transfer/<ref>`. App screen:
`app/(client)/transfer/[ref].tsx`.

### ⚠ For the owner

Ask Paystack support to switch on **Pay with Transfer** for the business.
Until they do, every transfer answers 503 and both clients fall back to the
card, so nothing breaks.

## NEW-39 — Offers on Home ✅ BUILT (backend + website + app)

A product can be put **on offer** in the dashboard (Shop → a product → "Offer
it on Home", a tag: Hot, Trending or New, and an optional line of up to 90
characters). `Product.promo = { label: 'hot' | 'trending' | 'new', headline }`
or `null` on every product view.

`GET /api/shop/promo` (public) answers `{ data: Product[] }`: up to three,
**only** active products on offer, **never** one that is sold out, and
**nothing at all while the shop is not taking orders**. Empty is ordinary.

How often is decided on the device, the same rules on both clients
(`src/promo.ts`, `account-page.js` PROMO_*; checks `check-promo.js` in the
app, `scripts/check-promo-web.js` here): once a session, at most once a day,
never while a job is moving, a bill is waiting or the EBUPAY card is asking;
close or Not now puts that product away for three days and the third close
for a month; opening it counts as seen for a week; "Hide offers for a week"
hides all of them for seven days.

## NEW-40 — No API change: Status on its own page, Shop above Browse, the EBUPAY prompt

- **Booking status** is a page of its own: app `/(client)/status/[code]`, web
  `#/status/<code>`. The booking shows one row ("On the way to you · Step 3 of
  7") that opens it. It reads the same tracker; nothing new on the server.
- **Shop** has a row on Home **above Browse**, always drawn, even before
  anything is on sale ("EBUTECH products").
- **"Set up EBUPAY" no longer comes back** once a wallet is opened (a PIN, a
  funding account, or the wallet screen visited), and closing a prompt
  survives signing out and in on the same account.

## Context-aware UI — one rule, two surfaces, no API change

**Nothing here needs the backend.** It is recorded because it is a design rule
the app session has to hold as well, and because both halves now enforce it
with a check that will fail on the other one's mistake.

**The rule:** navigation and controls are on screen when they help and gone
when they do not, and **nothing is hidden for the look of it**.

### Website

`CHROME` in `public/portal-chrome.js` is the ONE table both portals ask.
`P.chrome(portal, view)` is called from `render()` in `account-page.js` and
`worker-dashboard.js`, and those are the only two places either page says
anything about the shell. Three states: `full` (top bar + tabs, a PLACE),
`chrome-min` (tabs, top bar collapsed, a root screen a brand and a bell add
nothing to), `chrome-off` (neither, a TASK you complete and leave).

The line is "a place" against "a task", not shallow against deep: a booking, a
professional, a category, the wallet history and the worker's job stay `full`;
a form, a conversation, the PIN keypad, the payout account and settings are
`off`. A screen marked `off` must carry its own back control and its own
`env(safe-area-inset-top)` padding, because the top bar was providing both.
On a desktop a focused screen keeps the rail — nothing is competing for the
space there.

Held by `scripts/check-context-chrome.js` (26 client screens, 11 worker),
broken ten ways by `scripts/verify-context-chrome.js`.

### App (`fadegreen1/ebutech-app`)

Structurally the same rule, differently expressed, because expo-router already
gives it most of the way: a screen inside `(tabs)/` keeps the bar, everything
else pushes over the whole tab navigator and has none. What the app added:

- **every route declared** in its group's `<Stack>`, so a screen has actually
  been asked how it should be entered;
- **one motion for both halves** — the worker stack declared no `animation`
  while the client declared `slide_from_right`;
- **an exit that would lie is not on screen**: while a request that cannot be
  taken back is in flight (the PIN keypad moving money, the booking form
  creating a job) `src/escapeLock.ts` takes the back gesture and the Android
  hardware button, and `ScreenHeader`'s `busy` fades the arrow it draws and
  stops it answering. Leaving cancels nothing — this server finishes either
  way — so the only thing a swipe changed was whether the client found out;
- **the in-app banner stays off the PIN keypad**, because a tappable card over
  four digits somebody is typing navigates away mid-payment. Nothing is lost:
  `utils/push.js record` writes every notification to the in-app feed
  independently of push, so it is waiting in Alerts either way.

Held by `scripts/check-context-ui.js`, broken eleven ways by
`scripts/verify-context-ui.js`.


---

## Motion and button states — one design, two runtimes, no API change

Recorded for the same reason as the context-chrome entry: nothing here needs
the backend, and both halves now enforce it with a check that fails on the
other one's mistake.

**The motion scale.** `--motion-tap: 90ms`, `--motion-control: 180ms`,
`--motion-surface: 260ms`, `--motion-screen: 320ms` in `public/portal.css`,
matching `src/motion.ts` in the app number for number. The size of the move
picks the step. `scripts/check-motion-web.js` reads the app's file directly and
fails if either side drifts, so changing one means changing both.

**The button sequence.** `EbuPortal.btnState()` on the website and `<Button
state=…>` in the app: `idle → working → done`, `idle → working → failed`. A
refusal takes the label with it and stays pressable. The worker wording is
deliberately identical on both surfaces ("Accepting", "Telling the client"), so
a worker who moves between the phone and the browser mid-job does not have to
learn the product twice.

**Reduced motion** is answered on both, and an ambient loop stops rather than
speeding up.

---

## The completion moment — a client-side screen, no API change

A booking that is finished AND settled now gets one full screen saying so,
naming the professional and asking for a rating, on both surfaces. Recorded
here because the app session cannot see this conversation and the two halves
have to agree.

**It fires at `paid` or `closed`, never at `completed`.** The lifecycle is
`completed → awaiting_payment → paid → closed`, and `completed` means the WORK
is finished, which on most jobs is the moment a bill appears. "Job completed ·
Thanks for using EBUTECH" over an unpaid ₦25,000 congratulates somebody for
owing money. This is the second time a stage has been read as the wrong kind of
"done" here; the first was the price block telling a client who had already
paid that their breakdown was still coming.

**The three conditions, identical on both:** stage is `paid` or `closed`,
`rated` is false, and the booking is not already in the seen-once record.

**Seen-once is local and deliberately so.** `ebutech_job_done_seen_v1` —
AsyncStorage in the app (`src/jobDone.ts`), `localStorage` on the website —
capped at 50 codes, newest first. It is not a fact about a person and its worst
failure is one extra thank you after a reinstall. The rating itself is on the
server, which is the half that matters: `rated` coming back true is what stops
the moment replaying across devices.

**It replaces nothing.** The booking screen underneath keeps its receipt, its
price breakdown, "Book them again" and its own rating control. The rating the
completion screen offers is the SAME control — the app hands back to
`RateSheet`, the website scrolls to `#rateCard` — so there is one rating
implementation on each surface, not two.

**No new fields.** Everything it draws is already on
`GET /api/contact/track/:code`: `stage`, `rated`, `rateable`, `assignedWorker`
(`name`, `profession`, `photoUrl`, `rating`), `service` / `serviceCategory`.

**Verified** by `scripts/check-dead-css.js`, which now drives the overlay on
`EBU-PAID01` rather than exempting its rules, and by a render probe at 390 and
1440 asserting the copy, the two buttons, that "Rate" lands on the rating card,
that reopening does not replay it, and that `awaiting_payment` never gets it.

### Two stub fixtures were lying, and the completion screen is what found them

Both in `scripts/account-stub.js`, both the same shape as the `amount` bug
fixed last week: the detail endpoint invented data the bookings list already
had.

- **`assignedWorker` was always Chidi Obi.** So `EBU-PAID01`'s card said "Ngozi
  Eze · Cleaner · 4.8" and the detail screen it opened said "Chidi Obi ·
  Electrician · 4.9" — a disagreement the real API cannot produce. The
  fixture's worker now wins where there is one.
- **`rateable` was hardcoded to two codes.** Every other finished booking
  reported `rateable: false`, so the screens that offer a rating on a finished
  job were only ever exercised on the two fixtures named after the feature. It
  now follows the stage, the way the real API does.

---

## Forgot the payment PIN — a confirmation and a cooldown, no API change

`POST /api/client/wallet/pin/forgot` is unchanged, and its five-an-hour limiter
(`walletPinResetLimiter`) stays as the backstop for a hostile client. What
changed is both front ends, because an honest client could break their own link
by accident:

**`startPinReset` mints a new token and RETIRES the previous one.** So a second
tap does not repeat the email, it kills the first one. Somebody who tapped
twice and then opened the first message followed a link that was already dead,
thirty seconds after asking for it.

Both surfaces now ask before sending, naming the address the link will go to
(so an account carrying an old address is found out here rather than by waiting
for mail that cannot arrive), and answer a second tap inside **three minutes**
with "the link is already on its way" instead of minting another.

---

## The payment keypad on a cold open — website fix, no API change

`#/payment-pin` is a real address, and the keypad's state lives only in memory,
so a refresh or a bookmark arrived with the pad on screen and nothing behind
it. It guessed twice and both guesses were wrong: `pin.step` fell back to
`'new'`, showing the CREATE flow (which never asks for the old PIN) to somebody
who already had one; and `pin.changing` was undefined, so closing it landed on
EBUPAY, a screen they had never been on.

The pad now waits for `GET /api/client/wallet` before deciding — rendering a
dimmed, inert version of itself with the close control live — and closing it
goes to the screen it was OPENED FROM, recorded at the tap rather than inferred.

The app had the same guess in a narrower form: `payment-pin.tsx` opened on
"Choose a PIN" and corrected itself when the wallet landed, so four fast taps
could enter the create flow and then be yanked back to `current` mid-pair. It
waits too now.

---

## "Book a service" has left the account's top bar — website only

`views/pages/account.ejs`. Home carries the same control directly under the
search field, and the top bar follows you onto every screen in the account — so
it was repeating the offer while somebody read a receipt, paid a bill or
watched an electrician arrive, and it was the widest thing on the bar while it
did it. The bell stays: nothing else on any screen reaches notifications.

The app never had one, so there is nothing to port.

---

# ASK: the radial becomes the matcher (app is BUILT and waiting) ✅ ALL FIVE STEPS BUILT

**Backend status: R-1 through R-5 are shipped**, one commit each, in the build
order below. R-6 and R-7 were already satisfied and are noted as such at the
bottom. Every rule either half of the product depends on is enforced by
`scripts/check-radial-matcher.js`, which runs with no server and no database —
including the three that must not be traded away: the required email on
`choose`, the eligibility guard on the admin's manual assignment as well as the
candidate query, and the fixed major-then-sub search order.

## What the app still has to do, and the five ways to get it wrong

The only *required* app change is two entries in `src/pushRoutes.ts`. Everything
else below is a trap — a place where the shipped backend differs from what the
ask above describes, or where the app's existing habits would produce a bug.
Listed because the app session cannot see the reasoning that produced them.

**1. `src/pushRoutes.ts` gains `candidates_ready` and `search_resumed`, and
KEEPS `worker_reassigning`.** R-4 says `search_resumed` replaces the old type,
and it does for anything sent from now on — but feed rows written before that
deploy are in the database with the old type on them, and a row that leads
nowhere when tapped is worse than no row. Add two, remove none. Both route to
the booking. (`public/portal-chrome.js` on the website carries all three; copy
that table if it helps.)

**2. `choose` takes the booking's EMAIL and will refuse the phone.**
`cancel` and `arrival-code` both accept email **or** phone, so reusing that
helper here gets a `400`. The phone is printed on the assigned worker's own job
screen — they need it to ring the client — and the worker also holds the
tracking code, so accepting it would hand the proof to the party rule 4 exists
to keep out. No phone fallback on this one call.

**3. `searching` and `candidates` are ALWAYS on the payload**, not only while
unassigned as the ask describes. Once somebody is assigned they are `false` and
`[]`. So do not use "is the field present?" to detect whether the backend
supports matching — a field that appears and disappears is one the app has to
guard on every read, which is why they are unconditional.

**4. `searching: false` is not a terminal state. Do not latch it.** It means
"nothing found right now", and it goes back to `true` on its own: a worker
finishing a job frees them, and a newly activated worker triggers a server-side
sweep. If the app caches "found nobody" and stops polling, R-5 cannot reach it —
which is the whole point of R-5. The `candidates_ready` push is the signal for a
phone that has stopped polling; a phone still on screen will see it on the next
poll.

**5. The refusal reason is `code` on the error body, not the message.** All
three are `409`. Read `code` (`worker_taken` / `worker_ineligible` /
`booking_not_choosable`) — matching on message text ties the app to English
prose the backend owns and rewrites.

**And one asymmetry worth knowing**, because the same payload carries both: a
**candidate**'s `rating` is a number or `null` (as the ask specifies), while
`assignedWorker.rating` is still the object `{ avg, count }` it has always been.
A rating renderer shared between the ring and the tracker has to handle both.

---

**Status: the app half is finished, merged and degrading gracefully.** Nothing
below is required for the app to keep working — with none of it built, the ring
spins until a member of staff assigns somebody in the admin, exactly as it does
today. Every piece can land on its own.

**What the app now does, so you know what you are feeding.** The client's
booking screen is a ring. While the booking is unassigned it shows the category
at the centre and the services around it. When a shortlist arrives, up to two
professionals appear on the ring with their face, last name and rating; the
client presses and holds one, the ring stops, and they slide that face into the
middle to choose. From then on the ring IS the job: their face in the hub, four
marks for on the way, arrived, working and done. It hands back to the ordinary
tracker the moment the work is finished, because that is when there is a bill.

App side: `src/components/RadialSearch.tsx`, `app/(client)/booking/[code].tsx`,
types in `src/api.ts` (`RadialCandidate`), enforced by
`scripts/check-radial.js`.

## Build order

Each step is useful on its own and the app handles all of them being absent.

1. **R-3 professions** — the data change everything else reads.
2. **R-2 eligibility** — the rule that makes a candidate list mean anything.
3. **R-1 candidates + choose** — the endpoints. The app lights up here.
4. **R-4 decline** — closes the loop.
5. **R-5 liveness** — push and the activation sweep.

## R-1 · Candidates, not an assignment ✅ BUILT (backend)

**What shipped.** `utils/candidateMatcher.js` holds the search;
`GET /api/contact/track/:code` carries the result and
`POST /api/contact/track/:code/choose` acts on it.

`searching` and `candidates` are **always present**, including once somebody is
assigned (`false` and `[]` then). A field that appears and disappears is one the
app has to guard on every read.

```
searching: true,  candidates: []      still looking — normal, not an error
searching: true,  candidates: [1-2]   pick one
searching: false, [] and no assignedWorker   the search genuinely found nobody
```

The grace window is **90 seconds** from `createdAt`
(`candidateMatcher.SEARCH_GRACE_MS`). Inside it, an empty list still reports
`searching: true`; after it, `false`. Once it has gone false it can go true
again on its own — a worker finishing a job or a new one being activated both
put people back in the pool, and R-5 pushes when that happens.

**Who is never offered**, beyond R-2's eligibility rule and anyone who declined
this booking:

- **off duty** (`isAvailable: false`). The admin's picker keeps off-duty workers
  and sorts them down, because a human can ring them and ask. Nobody is on the
  phone in this path — the client picks and the job is assigned — so offering
  somebody who has said they cannot work today is offering a professional who
  does not turn up.
- **has never set a PIN** (`accessEnabled: false`). They cannot open the app or
  the portal, so the job would be assigned to somebody who will never see it.

**Ranking** runs through `utils/payoutEngine.js` with no jobs, which yields the
standing multiplier from rating and the conduct/transparency flags. That keeps
the ring and the money agreeing about who is doing well, and keeps the weights
in the one confidential file. The number is used for `sort()` and discarded —
**nothing from it reaches the payload** (rule 3).

### `POST /api/contact/track/:code/choose` — `{ workerId, email }`

**The email is required.** It is also the *only* accepted proof — unlike
`cancel` and the arrival code, which take email **or** phone. The booking's
phone number is printed on the assigned worker's own job screen so they can ring
the client; the email is not. Accepting the phone here would hand the proof to
the party rule 4 exists to keep out. A missing email is **400**, a wrong one is
**403 `not_your_booking`**.

On success: the booking moves to `assigned` and the body is the same shape
`track` returns, so the app paints without a second call. The write is a
conditional `findOneAndUpdate` on `stage: 'requested'` and an empty
`assignedWorker`, so two devices holding the same code cannot both assign.

Three refusals, all **409**, told apart by a stable `code` on the error body
(new: `AppError` takes an optional third argument, and the error handler emits
it only when it is a string — Mongo's duplicate-key error sets a numeric one):

| `code` | what happened | what the app should say |
| --- | --- | --- |
| `worker_taken` | they took another booking in between | try again in a moment |
| `worker_ineligible` | off duty, deactivated, declined this job | pick someone else |
| `booking_not_choosable` | already assigned, or cancelled | reload the booking |

---

`GET /api/contact/track/:code` (`controllers/contactController.js`) gains two
fields **while the booking is unassigned**:

```json
"searching": true,
"candidates": [
  {
    "id": "…",
    "firstName": "Musa",
    "lastName": "Bello",
    "photoUrl": "https://…",
    "profession": "Electrician",
    "rating": 4.9,
    "jobsCompleted": 214,
    "matchedOn": "major"
  }
]
```

- **At most two.** Not a placeholder: the client picks by dragging a face into
  the middle of a 330pt ring, and three faces plus what was booked puts each one
  under the 44pt tap floor with nowhere for its name. The app slices to two
  anyway; sending more just wastes a payload.
- **No phone, no address, no email on a candidate.** They have not been assigned
  to anything. This is a shortlist, not a contact card.
- **`rating: null`** for somebody never rated. The app draws "New". Do not send
  0, which says something false about a new professional.
- **`searching: true` with an empty array** is the normal first few seconds and
  is not an error. **`searching: false`, no candidates, no `assignedWorker`**
  means the search genuinely found nobody, which is a different sentence.
- **`matchedOn`** is `"major"` or `"sub"` (see R-3). Never shown to a client; it
  is there so a support call can be answered.

`POST /api/contact/track/:code/choose` with `{ workerId, email }`.

**The email is required and is not optional convenience.** Standing rule 4: the
assigned worker holds `trackingCode`, so anything gated on the code alone is
available to a worker. Deciding who comes to a client's house is not a decision
a code-only caller gets to make. Same proof `cancel` already takes.

On success: the booking moves to `assigned` with that worker, and the response
body is the same shape `track` returns, so the app paints without a second
call.

Three refusals need to be distinguishable, because each is a different sentence
in the app: the candidate was taken by another booking in between, the candidate
is no longer eligible, and the booking is no longer in a state that can be
chosen for.

## R-2 · The eligibility rule that matters most ✅ BUILT (backend + website)

**What shipped.** `utils/workerEligibility.js` is the one implementation, and
both doors go through it:

```js
BUSY_STAGES = ['assigned', 'en_route', 'arrived']   // and nothing else
busyWorkerIds({ exceptBooking })   // one distinct, for a whole candidate list
blockingJobFor(workerId, { exceptBooking })  // for the admin's refusal message
```

A remote job has no journey but has the same gap — `assigned` until the client
reads out their start code — so it blocks the same way.

**On the admin's manual assignment** `POST /api/admin/inquiries/:id/assign` now
answers **409** when the chosen worker is mid-journey, and the message names
the job (`EBU-…`), where it is, and that they free up when they validate that
client's arrival code. `exceptBooking` is this booking, so re-assigning a job,
or reassigning it to the same person, is never blocked by the job itself.

**There is one override and it is narrow.** A **main** admin (`role: 'admin'`,
not a sub-admin) may send `{ workerId, force: true }`. Every use is logged as
`ELIGIBILITY OVERRIDE` with the admin, the worker, both tracking codes and the
blocking stage. It exists because dispatch is done by hand and there are real
reasons to break the rule — two jobs in one building, a worker five minutes
from finishing — and a rule with no deliberate exit gets routed around in
WhatsApp instead, where nothing is recorded.

**The picker says so before the click.** `GET /api/admin/workers?withDuty=1`
adds `onAJob: true` to each worker holding an unstarted job (one small
`distinct`; the plain roster call pays nothing for it). The assign dropdown
sorts those to the bottom, disables them, and labels them
`· ON A JOB — not yet arrived`. Unlike **OFF DUTY**, this is not a "ring them
and ask": a second address means the first client is waiting for somebody who
is not coming.

---

**A worker holding a job they have not yet arrived at and started is not
eligible for another one.** Not discouraged. Not returned at all.

The line is exactly where the arrival code already draws it: eligible again once
they have validated the client's arrival code and the job has moved to
`in_progress`. Between `assigned` and `in_progress` they are travelling to
somebody's house.

Two places, not one:

- a filter on the candidate query (`ContactInquiry`, index
  `{ 'assignedWorker.id': 1, stage: 1 }` already exists and is the right one);
- **a guard on the admin's manual assignment too.** Staff assigning a second job
  to a worker who is en route should be stopped, or at minimum warned with the
  reason. An endpoint that enforces a rule the admin can walk around is not
  enforcing it.

## R-3 · One major profession, several sub-professions ✅ BUILT (backend + website)

**What shipped, and the one thing to know.**

`ProfessionalApplication` now carries `majorProfession` (required) and
`subProfessions` (array, default `[]`). `profession` is kept populated as a
mirror of `majorProfession` by a `pre('validate')` hook on the model, so every
existing reader — the admin list filter, the search, the printed record, the
email join to a worker — is untouched. Write either field; they stay in step,
and `majorProfession` wins if both arrive and disagree.

Existing records are backfilled at boot by
`utils/ensureApplicationProfessions.js` (idempotent, never fatal). Without it,
`majorProfession: required` would refuse an admin's save on any application
written before the split.

**A WORKER record was already this shape and was NOT renamed.** `Worker` has
carried `profession` (one, required) and `professions` (an array) since long
before these names existed, and `profession` is stamped onto every booking's
`assignedWorker`, indexed, filtered on in the admin picker and read by the
payout engine. Renaming it would have touched all of that for a change of
vocabulary. The translation lives in exactly one place —
`majorProfession(worker)` / `subProfessions(worker)` in
`utils/professionForJob.js` — and the matcher speaks the spec's vocabulary
through it.

| the spec says | on `ProfessionalApplication` | on `Worker` |
| --- | --- | --- |
| major profession | `majorProfession` | `profession` |
| sub-professions | `subProfessions` | `professions` |

The public application form has a "What else can you do?" tick-list (optional).
It posts one hidden comma-separated field, `subProfessions`, and the server
drops anything not in the admin's Profession collection — an invented label
would read like a qualification on the record and match no category for the
rest of that worker's time here. The admin's worker form already had the right
two controls and is now labelled **Major profession** / **Sub-professions**.

---

`models/ProfessionalApplication.js` carries a single `profession` string today.
It needs:

- **`majorProfession`** — one, required. What they are.
- **`subProfessions`** — array, optional. What they can also do.

A CCTV technician who is also a plumber and an electrician is ONE record with
one major and two subs, not three records.

**Migration:** existing records set `majorProfession = profession` and
`subProfessions = []`. Keep `profession` populated as a mirror of
`majorProfession` for as long as anything still reads it, rather than renaming
in place and finding the fourth caller in production.

**The search order is fixed and must not be reordered for convenience:**

1. MAJOR profession matches the booking's category, eligible per R-2, ranked by
   whatever the payout engine already knows about them.
2. **Only if that returns nobody**, matching SUB profession, same eligibility.

`matchedOn` says which pass produced the candidate. A booking filled from the
second pass is worth being able to find later.

Admin needs the fields on the worker record
(`controllers/workerRecordController.js` and its view) with the major as a
single select and the subs as a multi-select.

## R-4 · Decline, and going back to the search ✅ BUILT (backend + website)

**What shipped.** `POST /api/worker/jobs/:id/decline` `{ reason? }`. **PATCH on
the same path still works** and is the same handler — every shipped app build
and the website's worker portal already send PATCH, and a worker who cannot
decline is a worker who simply does not turn up. Use POST in new code.

The job returns to `requested`, `assignedWorker` is cleared, and the worker is
recorded in `declinedBy` — which stopped being a note for a human: the matcher
now **excludes those ids from every later search for that booking**, so a client
who has just watched somebody's face slide into the middle of the ring is never
offered them again.

The client push is now **`{ type: "search_resumed", code }`** with a generic
body, *"We're finding you another professional."* The old
`worker_reassigning` type is retired but still routed on both surfaces, because
feed rows written before this deploy are in the database and a row that leads
nowhere is worse than no row.

`matching.candidatesNotifiedAt` (new on `ContactInquiry`) is cleared on a
decline, so the `candidates_ready` push from R-5 can fire again for the fresh
search rather than being suppressed as already-sent.

---

There is nothing to decline with today, because assignment is a fact rather than
an offer.

`POST /api/worker/jobs/:id/decline` (`controllers/workerJobController.js`), with
an optional reason. It returns the booking to `requested`, clears
`assignedWorker`, and **excludes that worker from this booking's candidate list
from then on**. A client who has just watched somebody's face slide into the
middle of the ring must not be offered the same person a minute later. Store the
exclusion on the booking.

The client is notified. Standing rule 5: no name in the body — a generic line
plus `{ type: "search_resumed", code }`. The app puts the ring back and says
"Finding you another professional" rather than "Searching for a professional",
which it can already tell apart on its own.

The worker's own surfaces need the control: the app's job screen and the
website's worker portal, both.

## R-5 · Live, or as close as this stack gets ✅ BUILT (backend + website)

**Both types are sent exactly as written**, generic body, code in `data`:

| type | when | body |
| --- | --- | --- |
| `candidates_ready` | a shortlist appears for a booking that had none | *Your professionals are ready. Open EBUTECH to choose one.* |
| `search_resumed` | R-4, a worker declined and the search restarted | *We're finding you another professional.* |

`src/pushRoutes.ts` in the app needs an entry for each — that half is an app
change. The **website's** table (`public/portal-chrome.js`) and the notification
preference map (`utils/push.js` → `jobUpdates`) already carry both, plus the
retired `worker_reassigning` so old feed rows still route.

**`candidates_ready` fires once per search, not once per poll.** The ring polls
every five seconds; the mark (`matching.candidatesNotifiedAt`) is set by a
**conditional update** and the push only goes out if that call is the one that
set it. Two polls landing in the same second would otherwise both buzz the
phone. R-4 clears the mark so the next search announces itself too.

**The sweep** is `utils/candidateSweep.js`. When somebody enters the pool it
re-searches every unassigned booking in a category they cover — newest first,
100 at most, nothing older than 30 days — and each one that now has a shortlist
pushes. It runs at three moments:

- a worker **sets their PIN** (their worker number is activated)
- an admin **re-activates** a worker who was off the roster
- a worker **comes back on duty**

It refuses to run for anybody the candidate query would itself refuse — off
duty, deactivated, no PIN — because promising a client a shortlist and then
handing them an empty ring is worse than saying nothing.

**Deliberately NOT wired to `validateArrival`,** even though R-2 makes that
worker eligible again the moment they start a job. They are standing in
somebody's house about to begin work, and it is the most frequent transition in
the whole lifecycle; the client's own polling covers it within five seconds.

With nothing matching, a sweep is two indexed queries. It only does real work in
proportion to the number of clients who would benefit, which is why it is
affordable on a path as hot as an availability toggle.

---

The client's phone polls every 5s while the ring is on screen (shipped). That is
enough for somebody who has just booked and is watching. Two things cover what
a phone cannot:

1. **A push when candidates first appear** — `{ type: "candidates_ready", code }`,
   generic body per rule 5. This is the client who locked their phone.
2. **A newly approved worker is considered immediately.** When a worker number
   is activated, run the candidate query across every booking still in
   `requested` whose category they match, and push to any that now have
   somebody. This is the "the radial detects it instantly" case, and it is a
   server-side sweep — a phone cannot know a new professional exists.

`src/pushRoutes.ts` in the app is the one routing table; both new types need an
entry there, which is an app change, not yours. Send the types as written.

## Found while building R-5: booking-scoped pushes reached nobody ✅ FIXED (backend)

**Every client notification addressed to a booking rather than an account has
been landing only on signed-in devices.** A client tracking a booking by code
with no EBUTECH account — which is most of them, since booking needs no
account — got nothing, ever: not `worker_assigned`, not `worker_en_route`, not
`worker_arrived`, not `job_cancelled`.

`ContactInquiry.pushTokens` is `select: false`. On a lean read it is absent, and
`notifyBooking` correctly fell through to a lookup. On a **hydrated** mongoose
document mongoose materialises an unselected array path as `[]` — which is an
array, and which is what every caller passes (`assignWorker`, `cancelBooking`,
every stage change in `workerJobController`). So the guard
`job.pushTokens && Array.isArray(job.pushTokens)` was true for all of them, and
each read zero tokens out of an array mongoose had invented rather than looking
for the real ones.

It was invisible because account-scoped devices are resolved separately, further
down, off `job.phone`/`job.email` — so anyone testing while signed in saw
notifications working perfectly.

The test is now `Array.isArray(...) && .length`: an empty array means "go and
look". No API shape changed and nothing in the app needs updating — the
notifications the app already handles simply start arriving.

**One consequence, fixed in the same place.** `record()` writes the notification
feed row, and is documented as doing so "outside every early return, so the
record survives all the reasons a push does not happen". The device lookup was
not one of those reasons while the bug above meant hydrated callers never
reached it — and fixing the bug put *every* caller through a database read. A
throw there (a Mongo blip, a cold free-tier connection) left the function before
`record()` ran, so the client lost the feed row as well as the push: nothing on
the phone, and nothing to find in the app later. The lookup now has its own
`catch` and degrades to "no booking-scoped devices", which still reaches the
account and still writes the row.

## R-6 · Ratings on the candidate ✅ BUILT (backend)

`rating` and `jobsCompleted` only, and `rating` is `null` rather than `0` for
somebody nobody has rated. The candidate query's `.select()` list is the
boundary: the payout sub-document, phone, email and notes are never loaded, so
no later change to the view can spread one onto the wire.
`check-radial-matcher.js` greps the rendered payload for anything resembling the
payout engine and fails on a hit.

## R-7 · Do not "improve" the catalogue lookup ✅ NOTED — nothing changed

The matcher resolves a booking's category through `serviceCategory.id`, which is
the id already snapshotted on the booking, and touches nothing the app uses to
map a category to an icon. `src/catalogue.ts` and its by-name fallback are
untouched.

---

The app maps a category to its icon and short label BY NAME with a fallback
(`src/catalogue.ts`), precisely so a category added in the admin tomorrow draws
correctly with no app-store release. Recorded here because turning it into an id
lookup looks like a tidy-up and would put every new category behind a review.

---

# ASK: the matcher gets judgement (round two) ✅ ALL FOUR STEPS BUILT

**Backend status: M-1 to M-4 are shipped**, in the build order below, enforced
by `scripts/check-matcher-judgement.js` (no server, no database). The three that
must not be softened each fail that check when broken: the per-category flag
needs a graph entry too, so a flagged Air Conditioning category gets nothing;
the near neighbour is offered privately and stays off the ring; and nobody
half-provisioned is a candidate or assignable, with no override.

**⚠️ THE ONE APP CHANGE: a new push type, `job_offered`.** Worker-facing,
`{ type: 'job_offered', jobId }`, belongs on the jobs screen. See M-3.


R-1 to R-5 shipped and the app is wired to them. This is what the matcher
still cannot do, in the order it should be built. The app needs **no change**
for any of it: the ring renders whatever candidates arrive, and the status
ladder under it already walks the passes described here.

## M-1 · Web Development is not a bookable category at all ✅ BUILT (backend)

**What shipped.** `Web Development` is in `utils/serviceCatalogueData.js` with
`deliveryMode: "remote"`, `allowsMultipleProfessions: true`, and six services:
UI/UX Design, Frontend, Backend, Full Stack, Mobile App, SEO.

**`SEO Specialist` was added to the profession seed in the same commit.** The
category sells an SEO service and no profession existed to apply under — a
bookable service nobody can apply for is the same bug as the missing category,
one service smaller.

**Three plumbing fixes were needed to make it real**, and without them the
change is invisible in production:

- `utils/ensureCatalogueCategories.js` (new, runs at boot) adds categories that
  are in the master list but missing from the live database. The only two ways
  in before were a hand-run seed and the admin's "Update Catalogue" — which
  **drops both collections first**, so nobody presses it on a live system and
  the fix would have reached nobody. Additive and idempotent: it never touches a
  category that already exists, so an admin's renames, ordering and extra
  services survive.
- **The sync and the seed were dropping `deliveryMode` and the new flag.** One
  "Update Catalogue" would have turned Web Development back into an ordinary
  on-site single-trade category, and clients would have been told a developer
  was travelling to their house.
- `ensureProfessions` gains `backfillCategoryLinks()`. The five software roles
  have carried `categories: ['Web Development']` since they were seeded, and the
  seed resolves names to ids **once, into an empty collection** — so on every
  existing install they resolved to nothing and stayed linked to nothing. A
  profession linked to nothing never wins a match. It writes only where
  `categories` is empty.

---


`utils/serviceCatalogueData.js` seeds 22 categories and Web Development is not
one of them. It exists only as a PROFESSION (`utils/ensureProfessions.js`), so
somebody can apply as a UI/UX Designer and no client can ever book one. That is
why UX/UI "doesn't appear in the app or on the website": there is nothing to
appear in.

Add it as a `ServiceCategory` with `isRemote: true`, and give it the services
clients would actually ask for, each matching an existing profession name so
M-2's lookup has something to match on: UI/UX Design, Frontend, Backend, Full
Stack, Mobile App, SEO.

**The app needs nothing for this.** It maps a category to its icon and short
label by NAME with a fallback (`src/catalogue.ts`), so a category added here
draws correctly with no app release. "Web Development" already resolves to a
globe.

## M-2 · Multiple professions within ONE category, and only where it is true ✅ BUILT (backend)

**What shipped.** `ServiceCategory.allowsMultipleProfessions` (default `false`,
settable by an admin so a second such category never needs a deploy), and
`utils/professionGraph.js` for the two trade relationships.

**TWO GATES, BOTH REQUIRED.** A category needs the flag **and** an entry in the
graph. The flag alone does nothing — an admin who sets it on Air Conditioning
gets no inferences, because there are none to make — and an entry alone does
nothing either, so clearing the flag on Web Development really does switch this
off rather than leaving a table quietly in charge. A solar engineer is never
offered as an AC technician.

| relationship | meaning | what happens |
| --- | --- | --- |
| `IMPLIES` | Full Stack **is** Frontend and Backend | a straight match. A Frontend search finds them and the ring draws them |
| `NEAR` | Frontend is UI/UX's nearest trade | **not** a match. It is the M-3 fallback, offered privately first |

`IMPLIES` is one-directional: Full Stack covers Frontend, Frontend does not
cover Full Stack — a client who booked Full Stack and got a frontend developer
got half a developer.

**Inside a flagged category the subs are peers**, found in the same pass as a
major. **Outside it nothing changed**: major first, sub only when the major pass
returns nobody, exactly as R-1 fixed it. `matchedOn` is still answered per
worker, from the field that actually matched.

`professionGraph.specialtyFor()` turns the booked service into the profession
being asked for ("Frontend" → "Frontend Developer"). It is a table, because the
two that do not line up are the two that matter: "UI/UX Design" is a service and
"UI/UX Designer" is a person. A service an admin adds tomorrow resolves too, but
only when **exactly one** profession in the category matches it — an ambiguous
guess narrows the search wrongly, which is worse than not narrowing it.

---


Today a worker has one `majorProfession` and a list of `subProfessions`, and
the search tries major first, then subs.

What is missing is the rule about which combinations are real. A solar engineer
is not also an AC technician; those are different trades and offering one for
the other is how a client gets somebody who cannot do the job. But a Full Stack
Developer genuinely is a Frontend Developer and a Backend Developer, and most
Frontend Developers can do UI/UX.

**The proposal, and it is deliberately narrow:** a category carries a flag,
something like `allowsMultipleProfessions`, and **only Web Development has it
set today**. Within such a category the subs are peers and the matcher may
offer any of them. Outside it, subs stay what they are now: a second pass,
still the worker's own declared trades, never an inference.

Two relationships are worth encoding inside Web Development rather than leaving
to the subs list, because they are facts about the trade rather than about a
person:

- Full Stack **implies** Frontend and Backend. Somebody who declares Full Stack
  should be found by a Frontend search without having to tick three boxes.
- Frontend is the **near neighbour** of UI/UX. Not an implication — it is the
  fallback M-3 uses, and it stays visible as a fallback rather than being
  silently treated as a match.

## M-3 · When nobody holds the specialty: offer, do not display ✅ BUILT (backend + website)

**⚠️ THE ONE APP CHANGE ROUND TWO NEEDS: a new push type, `job_offered`.**
It goes to the WORKER, carries `{ type: 'job_offered', jobId }`, and should land
on the jobs screen. `utils/push.js` maps it to the `newJobs` preference and
`public/portal-chrome.js` routes it; `src/pushRoutes.ts` needs the matching row.

**The offer lives on the booking** as `matching.offer`, with `matching.offeredTo`
recording everybody already asked so nobody is ever asked twice:

```
status: pending    asked, waiting. The client sees a turning ring and NO FACE.
        accepted   they agreed. NOW they are a candidate and the ring draws them.
        declined   the next neighbour is asked, silently.
        expired    same.
```

Three fields, not one, and the difference is the whole point: `specialty` is
**what the client booked** (UI/UX Designer), `neighbourTrade` is **what this
worker was asked about** (Frontend Developer), `profession` is **what they
actually hold**. A support call asking "why was a frontend developer offered a
UI/UX job?" has no answer without all three.

**Accepting is not an assignment.** It puts them on the client's ring; the
client still chooses. The response says so in words, because "accept" means
assignment everywhere else in this product.

**The offer lifetime is 2 minutes** (`candidateMatcher.OFFER_TTL_MS`), and
nothing runs a timer: the client's own five-second poll is the tick, which is
exactly when the answer matters. An expiry closes the offer and asks the next
neighbour in the same pass.

The worker's side, new:

| endpoint | what it does |
| --- | --- |
| `GET /api/worker/offers` | live offers for this worker. **No client contact details or address** — nothing has been assigned, so there is nobody to ring |
| `POST /api/worker/jobs/:id/offer/accept` | agree to be shown to the client |
| `POST /api/worker/jobs/:id/offer/decline` | `{ reason? }` — pass. The next worker is asked |

Declining an offer does **not** increment `jobsDeclined`. That signal is for
turning down work you were **assigned**, and it costs ranking position. Passing
on a job outside your own trade is the system asking a favour, and charging
somebody for refusing a favour is how you stop being told the truth about what
they can do.

Refusals carry codes so the app can tell them apart: `not_your_offer` (403),
`offer_expired`, `offer_closed` (409). The expiry message says explicitly that
the worker did nothing wrong — they could not see the timer.

M-4 applies to the offer pass too. Otherwise the one route that bypasses the
candidate query would be the one that reaches a client.

---


A client books UI/UX Design and no worker has it, as major or sub. Today that
is `searching: false` and a client staring at an empty ring.

**What should happen, in order:**

1. Anyone whose major or sub is UI/UX. (That is M-2, already the behaviour.)
2. Nobody? Then find the best Frontend Developer by track record and **offer**
   the job to them privately: an in-app notification, not a candidate.
3. **Their face does not go on the ring while this is happening.** The client
   must never see somebody who has not agreed to come. If they accept, they
   become a candidate and the ring draws them. If they decline or time out,
   the next one is offered, still silently.
4. The client sees the status ladder moving the whole time, which is already
   built: "Looking wider" is exactly this pass.

This needs an offer with a lifetime — an accepted offer becomes a candidate, a
declined or expired one moves to the next person and is never offered again for
this booking. `search_resumed` already exists for the decline path.

**Why silent matters.** A face appearing and vanishing is worse than a slower
search: the client has already started choosing, and the person they were
looking at was never available.

## M-4 · Nobody unverified is ever offered ✅ BUILT (backend + website)

**What shipped.** `utils/workerEligibility.js` gains `VERIFIED_FILTER` and
`verificationGaps()`, and both doors read them — the candidate query and
`POST /api/admin/inquiries/:id/assign`.

There is no single `isVerified` column, so being verified is **four facts**,
listed rather than collapsed because each means something on its own:

| fact | why it is in the list |
| --- | --- |
| `isActive` | an admin put them on the roster and has not taken them off |
| `workerNumber` | the portal login was issued, so EBUTECH created this deliberately |
| `accessEnabled` | they set a PIN through an emailed link, which also proves they control that mailbox. Without it they cannot open the app, so a job assigned to them is a job nobody will ever see |
| `verificationCode` | the `EBT-` badge the client checks at the door — the one thing the client was actually promised |

**There is no `force` override, and that is the difference from R-2.** The busy
rule takes one from a main admin because a worker five minutes from finishing
genuinely can take a second job and a dispatcher may know that. There is no
fact anybody can know that makes an unchecked person safe to send to a
stranger's house. The refusal is **409 `worker_unverified`** and it **names
which of the four is missing** — "not verified" on its own sends an admin
hunting through a record, and they guess.

The assign picker shows it before the click: `GET /api/admin/workers?withDuty=1`
now also returns `verificationGaps[]`, and those workers sort below even the
busy ones, disabled, labelled `· NOT SET UP — <what is missing>`. Unlike
**ON A JOB**, there is nothing a dispatcher can do in the moment except finish
provisioning the worker.

This replaced a bare `isActive` check on the assign endpoint, which was one of
the four.

---

This one is not a preference. A candidate must have:

- a worker number issued, and
- the worker profile verified / activated.

An applicant mid-review must never reach a client's ring. Add it to the
eligibility filter beside the R-2 rule, and to the admin's manual assignment
guard, for the same reason R-2 is in both places: a rule the admin can walk
around is not a rule.

## Build order

1. **M-4** — one clause, and it is the one with a real-world cost if wrong.
2. **M-1** — data, and it unblocks any testing of the rest.
3. **M-2** — the category flag and the two Web Development relationships.
4. **M-3** — the offer loop, which is the only genuinely new machinery.

## What the app already does for all of this

- The status ladder under the ring walks the passes above and is counted from
  the booking's `createdAt`, so a long search reads as work rather than as a
  stall. Nothing to send: it is driven by elapsed time, not by the server.
- `candidates` arriving late is the normal case and is handled.
- A candidate who disappears between the list being drawn and the client
  choosing is already a refusal the app answers by name (`worker_taken`,
  `worker_ineligible`).

---

# ASK: email is for what matters, push is for the rest (round three) ✅ ALL FOUR BUILT

**Backend status: E-1 to E-4 are shipped, and both defects are fixed.** The
gate is `utils/clientNotify.js`; `scripts/check-client-notify.js` enforces it
(no server, no database).

**A booking now sends five emails, not seven.** `worker_en_route` and
`rating_request` are off email.

**THE APP NEEDS NOTHING.** No new push type: every type the table sends is one
`utils/push.js` already maps and `src/pushRoutes.ts` already routes. (The only
new push type across both rounds is round two's `job_offered`.)


Do this AFTER the matcher round two. It touches many of the same controllers
and the merge is not worth fighting.

**The problem in one line.** A single booking can send a client seven emails,
nothing consults their preferences before sending any of them, and the mailer
has a finite credit balance that this will exhaust.

## What a booking sends today

Seven, in order: the auto-reply with the tracking code, assignment, on the
way, the arrival code, payment requested, the receipt, and the rating request.
Every one is a direct call from a controller to a helper in `utils/email.js`.

**Push already has a policy table and email does not.** `utils/push.js` maps
each type to a preference key (`jobUpdates`, and so on) and refuses to send
when the client has that switched off. There is no equivalent anywhere for
email: a controller imports a helper and calls it. That asymmetry is the whole
bug, and everything below follows from closing it.

## Two defects found while mapping this, worth fixing regardless ✅ BOTH FIXED

**1. The rating request is gone from both controllers**, and it does not email
at all now. Fixing the duplicate by picking one of the two sites would have
been the wrong fix: the app asks at the end of the job, in the ring, and the
website's tracker shows the rating form the moment the booking is rateable. An
email a day later is a second ask for something already asked. The
`rating_request` event stays in the policy table, sending nothing and marked
`once`, so the decision is visible — and so a future channel cannot bring the
duplicate back with it.

**2. Email reads `notificationPrefs` now**, through the same kind of table push
has always had.

**A third, found while wiring it.** The gate originally claimed the `once` mark
and the ceiling slot BEFORE reading the preference. So a muted client's
suppressed email was *recorded as sent* — somebody who muted job updates,
missed their booking confirmation, then switched the setting back on would
never have received it, because the mark said it had already gone. The
preference is now read first, and `check-client-notify.js` asserts both halves:
a suppressed email spends nothing, and un-muting still delivers it.


1. **`sendClientRatingRequest` fires from two places** —
   `paymentController.js:441` and `workerJobController.js:688`. A client who
   completes and then pays gets the same email twice.
2. **No controller consults `notificationPrefs` before emailing.** A client who
   has deliberately muted job updates still receives all seven. Push respects
   the setting; email ignores it. That is a trust problem before it is a cost
   problem: the switch is there, the client used it, and it did nothing.

## E-1 · One table, one gate ✅ BUILT

`utils/clientNotify.js`. A controller says what happened and the table decides:

```js
notifyClientEventInBackground('worker_en_route', { booking: job, push: {...} });
```

Per event the table holds `mail` (the helper in `utils/email.js`, or `null`),
`push` (the `data.type`, or `null`), `pref` (the key that gates the email),
`exempt`, `once`, and `why`. **The per-type PUSH preference stays in
`utils/push.js`** rather than being restated here — a rule in two places is a
rule one of them gets wrong.

**No controller imports a client email helper**, and the check greps every file
in `controllers/` to keep it that way. **An event missing from the table sends
nothing and logs an error**, because sending on an unknown name is how a table
stops being a gate one commit at a time.

Out of scope, deliberately and noted in the file: worker email (assignment,
payouts, login setup), the admin's new-request notification, and
`sendNewDeviceLoginEmail` — which E-2 lists under security but which goes to the
**main admin**, not a client. Claiming this gate governs it would be a lie about
where that decision lives.

---


Every client email goes through a single function that takes an EVENT name, not
a helper. One table says, per event, whether it goes by email, by push, or by
both, and which preference key gates it. Mirror `utils/push.js` deliberately,
so somebody reading one can read the other.

A controller then says "this booking reached `worker_en_route`" and the table
decides. No controller imports a client email helper directly after this.

## E-2 · The classification, and the rule behind it ✅ BUILT

| event | email | push | gated by |
| --- | --- | --- | --- |
| `booking_received` | yes, **once** | — | `jobUpdates` |
| `worker_assigned` | yes | `worker_assigned` | `jobUpdates` |
| `worker_en_route` | **no** | `worker_en_route` | `jobUpdates` |
| `arrival_code` | yes | `worker_arrived` | `jobUpdates` |
| `payment_requested` | yes | `payment_requested` | `payments` |
| `receipt` | yes, **once** | `payment_confirmed` | `payments` |
| `rating_request` | **no** | **no** | — |
| `email_verification` · `password_reset` · `wallet_pin_reset` · `bookings_list` | yes | — | **exempt** |

`worker_assigned`, `arrival_code` and `payment_requested` are **not** `once`:
a worker declines and somebody else is assigned, a code gets re-issued, an admin
can re-request a payment. `receipt` is `once` for a concrete reason — Paystack
redelivers webhooks, which is a documented way to send one receipt twice.

---


**An email is for something the client needs when the app is NOT in their hand,
or needs a durable record of. Everything else is a push.**

KEEP AS EMAIL:

- **Booking received** — carries the tracking code, and a client who booked
  from the website signed out has no other way back to it.
- **Professional assigned** — the one the product is about.
- **Arrival code** — needed at the door, and rule 5 means a push can never
  carry it.
- **Payment requested** — money owed, with the account details on it.
- **Receipt** — proof of payment.
- **Everything in auth and security** — verification, password reset, wallet
  PIN reset, new device login. These are often the only channel, and two of
  them are how somebody recovers an account they cannot get into.

PUSH ONLY, no email:

- **On the way.** The timeliest event in the product and the least durable:
  useful for ten minutes, worthless after. This is the one that most looks
  like activity and least justifies a credit.
- **Rating request.** The app already asks at the end of the job, in the ring.
  An email a day later is a second ask for something already asked once.

That is two of seven off every booking, and the two with the shortest useful
life. Do not cut further without asking: each remaining one is either money,
the door, or the way back in.

## E-3 · Email respects the preference, like push does ✅ BUILT

Read before anything is claimed or sent, matched to a `Client` by the email or
the last ten digits of the phone on the booking — the same way `push.js` finds
their devices, because **a booking needs no account**. No account, or no
preference object, means **send**: anything else silences most of the customer
base.

Security mail is `exempt: true` **in the table**, not routed around the gate, so
the exemption is visible to the next reader instead of being an absence they
have to notice.

---


The gate in E-1 reads `client.notificationPrefs` before sending. Security email
is exempt and should be marked exempt IN THE TABLE rather than by being routed
around it, so the exemption is visible to the next reader.

## E-4 · A ceiling per booking ✅ BUILT

`ContactInquiry.notified.count`, capped at **8**
(`clientNotify.MAX_EMAILS_PER_BOOKING`), enforced in the same conditional write
as the `once` mark so neither can be raced past. Eight rather than five because
an arrival code legitimately gets re-issued and an admin can legitimately
re-request a payment — a cap that fires during normal operations is a cap
somebody raises without reading it.

Hitting it logs `EMAIL CEILING HIT` at warn with the tracking code and the
count, and the caller gets `reason: 'cap_reached'` rather than
`'already_sent'`: one is routine, the other means something upstream is
retrying.

---


Even correctly classified, a pathological job should not be able to send ten
emails. A simple per-booking counter with a sane cap, logged when it bites, is
enough. It is a backstop against a retry loop, not a product rule.

## What the app needs

Nothing. The app already receives every one of these as a push and routes it
(`src/pushRoutes.ts`), the completion moment already asks for a rating in the
ring, and `worker_en_route` already lands on the booking screen. Moving an
event from email to push removes a message; it does not change a screen.

If the table ever introduces a NEW push type, that is the one thing that needs
an app change, and `check-notification-routing.js` in the app repo fails until
it gets one.

---

# BUILT: a booking holds the whole job (up to five services, one for Web Dev)

**This was a live bug, not a feature request.** The app has let a client tick up
to three services under one category for a while, and
`ContactInquiry.specificService` is **singular** — so two of the three were
**silently discarded**. The admin never saw them, the worker never saw them, and
the client was at home expecting three jobs doing.

A homeowner asking for switches, sockets and a rewire is describing one visit
from one electrician. The form was right; the server was throwing two thirds of
the request away.

## The model

`ContactInquiry.services[]` is the truth. **`specificService` is still the FIRST
of them** and still populated, because roughly thirty things read it — the admin
list and modal, the worker's job payload, the client's tracker, six email
templates, the matcher, the payout engine, the receipt, the printed records.
`ContactInquiry.mirrorServices()` keeps them in step **both ways**, so a booking
written by a path that has not been updated does not read as having no services.

The first is not arbitrary: it is the one the client picked first, so every
screen written before this change still leads with what they think of as the
main job.

## The cap is PER CATEGORY

`ServiceCategory.maxServicesPerBooking` — **5 by default, 1 for Web
Development**, admin-settable, and **published on the catalogue tree** so both
clients read the number instead of hardcoding it. The app hardcoded three.

The reason is what one worker can actually finish in one engagement. An
electrician genuinely does change switches, replace sockets and rewire a
building in an afternoon — forcing three bookings sends three workers to one
house. A **backend developer is a backend developer**: they often cannot do the
frontend, so "backend and frontend and UI/UX" is three engagements, and
bundling them would assign one person work they cannot deliver.

**This is NOT the same axis as `allowsMultipleProfessions`, and Web Development
being the exception to both in opposite directions is the proof.** That flag is
about MATCHING — several professions are one trade, so a Full Stack Developer
answers a Frontend search. This is about SCOPE — how much work one booking may
hold. A category can want either, both or neither.

## The API

`POST /api/contact` accepts **`specificServiceIds`** — repeated keys, a JSON
array, or one comma-separated string, because multipart delivers all three
shapes for the same thing. **`specificServiceId` still works** and every shipped
client keeps booking; the two are merged and de-duplicated, order preserved.

Two refusals, both **422** and both explaining themselves rather than saying
"invalid":

- over the category's cap — the message names the number, and for a
  one-service category says each is its own piece of work and to book
  separately;
- **a booking cannot be half-remote.** Mixing a remote service with an on-site
  one would need a lifecycle that both includes and skips the journey: the
  worker asked to validate an arrival code at an address nobody is visiting, or
  the client told nobody is coming to a job at their house.

## What every surface shows now

`utils/serviceScope.js` is the one helper, because six places show this and five
hand-rolled joins is five chances for one to name only the first of three.

| surface | what changed |
| --- | --- |
| **Admin email** | numbered `Services Booked (3)` block, and **the count is in the subject** — an admin triaging on a phone decides what to open from that alone |
| **Admin list** | first service plus a gold count badge, full list on hover. A dispatcher scanning twenty rows triages by size |
| **Admin modal** | the full numbered list, plus "all 3 are one visit by one professional — quote for the whole job" |
| **Worker assignment email** | numbered `Services To Do (3)`. **The most important one:** somebody who arrives for a switch and is asked to rewire a building either refuses in a client's hallway or does it for the price of a switch |
| **Worker job payload** | `service.all[]` and `service.count`, with `service.specific` unchanged. One entry on an ordinary booking, so a client can render it unconditionally |
| **Worker offer payload** | the same, because somebody weighing up an offer is weighing up all of it |
| **Worker assignment push** | "Changing switches +2 more" instead of naming only the first |
| **Client tracker** | `services[]` alongside the unchanged `service` |
| **Client confirmation email** | their own order read back, numbered — how a mis-tap gets caught before somebody is in their hallway |
| **Website booking form** | an "Anything else in the same visit?" tick-list, capped from the catalogue, hidden entirely on a one-service category |

**The app needs nothing to keep working**, and two things to take advantage of
it: send `specificServiceIds`, and read `maxServicesPerBooking` off the
catalogue tree instead of the hardcoded three. `service.all` and `services[]`
are additive and present on every booking.

Enforced by `scripts/check-multi-service.js` (no server) and
`scripts/check-booking-extras.js` (a real browser against the form).

### Production said FIVE for Web Development, and every check said one

The owner booked a backend and a frontend service as one job in the app and
it went through. The app was reading the cap correctly. The cap it read was 5.

Every check in this repo that "proved" Web Development caps at one read
`utils/serviceCatalogueData.js`, the master list, and never the database.
The live Web Development category existed before the cap did, so the boot
routine that adds missing categories never ran for it and nothing ever wrote
the 1. Mongoose filled in the schema default of five on every read, the tree
sent five, the app allowed five, and `resolveSelection` accepted five. There
is also no field for this in the admin dashboard, so nobody could have fixed
it by hand.

`utils/ensureCatalogueCategories.js` now has a second pass,
`ensureServiceCaps()`, that runs on EVERY boot (not only when a category was
added: on a live install nothing is missing, and an early return is how it
would have skipped the one place it was needed). It lowers a live category's
cap to the master list's number when:

- the master list sets a cap BELOW the default of five, and
- the live row's cap is missing, null, or exactly five.

It never raises a cap and never touches one somebody set to anything else.
Idempotent. **The next deploy fixes production with nothing to run.** The
server logs `Catalogue: "Web Development" now caps at 1 service(s) per booking.`
the first time, and nothing after.

Verified by driving the real routine against production's state with a
MongoDB query engine (the container cannot download a mongod): the cap lands,
an operator's deliberate 2 is untouched, a trade on the default is not
rewritten, a category merely containing the words is not matched, and a
second boot changes nothing.

### The ACCOUNT's form was the one that never caught up

"Website booking form" above meant `/book-a-service`. The form inside
`/account` was still a single `<select>`, which cannot express more than one
service however the server behaves — so a client who booked switches, sockets
and a rewire as one job in the app could book exactly one of them on a laptop,
and nothing on the screen said why. It sends `specificServiceIds` now.

**`public/basket.js` is the one place the rule lives on the web** — the cap off
`maxServicesPerBooking`, the one-category rule, and the refusal sentences. It
mirrors the app's `src/basket.ts` function for function so the two cannot
answer differently. Three readers in the account (the form, a category screen,
search) and a fourth on the public site. If you change what a booking may
carry, change it on the catalogue and nothing else: every reader takes the
number from there, and `EBUBasket.cap()` holds the only fallback (5, matching
the server's own).

One contract detail worth stating because it is easy to drop: the account sends
**both** `specificServiceIds` (all of them, in tick order) **and**
`specificServiceId` (the first). Readers on the server still reach for the
single field, so sending only the array is a quiet regression for anything that
does.

`scripts/account-stub.js` now carries `maxServicesPerBooking` on every
category — 1 for Web Development, 5 elsewhere, which is production's answer.
It did not before, so every browser check watched the form fall back to its
default and a run could tick a backend AND a frontend service and call it a
pass. A fixture thinner than the server is a fixture that cannot fail.

---

# BUILT: the three booking surfaces, and the web app stops leaking

## Where a client can book, and which one each surface should offer

| surface | path | account needed | why it exists |
| --- | --- | --- | --- |
| **Guest form** | `/book-a-service` (`LINKS.book`) | no | the shortest path to a FIRST booking. Nothing saved, no history, no EBUPAY |
| **Web app** | `/account#/book` (`LINKS.accountBook`) | yes | saved addresses, booking history, EBUPAY, chat |
| **Mobile app** | — | yes | the ring, push, the whole lifecycle |

`LINKS.accountBook`, `LINKS.login` and `LINKS.createAccount` are now in
`utils/siteConfig.js` (rule 1), and `res.locals.LINKS` makes the whole table
available to every template — a view that hardcoded a path would be a fourth
copy of "our URLs", which is the drift rule 1 exists to stop.

**The scroll banner now chooses by where you are.** Everywhere it offers the
guest form, which is the shortest path to a booking. **On the guest form itself
it offers the web app**, because a visitor already looking at the form does not
need a link to it — what they can usefully be given is the better version. The
label changes with it ("Book with an account", or "Book in your account" when
they are already signed in).

Its click handler was also throwing. It passed the href straight to
`querySelector`, which was fine while the banner pointed at `#contact` and
became a `SyntaxError` the day it pointed at a path — `/book-a-service` is not a
valid selector. The link worked by accident (the throw happened before
`preventDefault`, so the browser followed it) while logging an exception on
every click and never running the dismissal that follows it.

## 🔒 FIXED: `/account` rendered the whole web app to strangers

**`/account` had no server-side auth check at all.** The HTML rendered, the
shell painted, and `account-page.js` then called `/api/client/auth/me` and
redirected to sign-in when it failed. So anybody who opened the link **saw the
inside of the app** — the shell, the tabs, the empty EBUPAY card, the booking
screens — for as long as that round trip took. On a slow connection that is a
second of somebody else's account furniture; on a throttled one it never
redirected at all.

No client-side check could fix it: the content it was hiding had already been
sent. `middleware/clientAuth.requireClientPage` now refuses **before**
`res.render`, so an unauthenticated request gets a 302 to
`/login?next=…` and **no markup** — the removed-gate mutation of the check
measures the leak at 14,921 bytes.

It verifies the **signature**, not merely that a cookie exists: a cookie is
attacker-controlled, and a worker's token cannot open it either (the `kind`
claim). It deliberately does **not** hit the database — this runs before every
paint of the slowest screen in the product, and every endpoint behind it uses
`protectClient`, which does load and check the account.

Sign-in, sign-up, forgot-password and verify-email stay **open**: gating
password recovery behind sign-in is a locked door with the key inside.

Enforced by `scripts/check-account-gate.js`.

## Two reporting regressions from multi-service, both fixed

Found by reading the aggregation rather than by anything failing:

- **Admin search** matched `specificService.name` only, so searching
  "Full wiring" missed the booking where it was the third item — which is
  exactly the booking somebody searches for rather than scrolls to.
- **"Most requested services"** GROUPED on the same field, so a five-service
  booking counted once and the other four were invisible in the one report that
  says what EBUTECH should be hiring for. A rewire usually booked alongside
  something else looked like a service nobody wants. It now unwinds `services`,
  with an `$ifNull` fallback so the entire pre-change history still counts.

---

# 📋 FOR THE APP SESSION — what to do in the app repo

Everything below is already live on the backend. The app keeps working with
none of it; this is what it takes to use it.

## 1. Send several services on a booking · HIGH

`POST /api/contact` accepts **`specificServiceIds`** — repeated keys, a JSON
array, or one comma-separated string. `specificServiceId` still works, so
nothing breaks by waiting, but **a client who ticks three services and sends
only the first has two of their requests silently dropped**, which is the bug
this fixed on the server.

## 2. Read the cap off the catalogue, do not hardcode 3 · HIGH

Each category on `GET /api/services/tree` now carries
**`maxServicesPerBooking`** — `5` for a trade, **`1` for Web Development**.

Please drop the hardcoded 3. The reason the number differs is real: an
electrician genuinely changes switches, replaces sockets and rewires a building
in one visit, and a **backend developer is a backend developer** — they often
cannot do the frontend, so "backend + frontend + UI/UX" is three engagements and
bundling them assigns one person work they cannot deliver.

On a category of `1`, **hide the multi-select entirely** rather than offering it
and having the submission refused. The server returns **422** with a sentence
that explains why, and a client should not need to read it.

Two refusals to handle (both 422, both with usable messages): over the cap, and
**a booking cannot mix a remote service with an on-site one** — its lifecycle
would have to both include and skip the journey.

## 3. Show the whole scope, everywhere a service name appears · HIGH

Additive, and present on **every** booking (one entry on an ordinary one), so
these can be rendered unconditionally:

| payload | new |
| --- | --- |
| `GET /api/contact/track/:code` | `services: string[]` beside the unchanged `service` |
| `GET /api/worker/jobs` · `/jobs/:id` | `service.all: string[]`, `service.count`, with `service.specific` unchanged |
| `GET /api/worker/offers` | the same `service.all` / `service.count` |

**The worker's screens are the ones that matter.** Somebody who arrives
expecting to change a switch and is asked to rewire a building either refuses in
a client's hallway or does it for the price of a switch. Both are how EBUTECH
loses a worker. Please show it numbered, as a checklist — "3 of 3" is something
a worker works down and a client agrees to, where three bullets read as one
vague job.

## 4. `job_offered` — the one new push type · HIGH

Worker-facing, `{ type: 'job_offered', jobId }`, belongs on the jobs screen.
`check-notification-routing.js` fails until `src/pushRoutes.ts` has the row.

It fires when a client books a specialty nobody holds and this worker holds the
nearest trade (M-3). They are being **asked**, not assigned.

New endpoints, and the app needs a screen for them or every offer expires
unanswered:

```
GET  /api/worker/offers                      live offers for this worker
POST /api/worker/jobs/:id/offer/accept       agree to be shown to the client
POST /api/worker/jobs/:id/offer/decline      { reason? } — pass
```

**Accepting is NOT an assignment.** It puts them on the client's ring; the
client still chooses. Please say so in the UI — "accept" means assignment
everywhere else in this product, and a worker who thinks they have a job and
then does not is a worker who stops trusting the app. The success message from
the endpoint already words it.

Declining costs them **nothing** and does not touch `jobsDeclined`. Worth
saying on screen too: passing on work outside your own trade is the system
asking a favour.

Refusal codes: `not_your_offer` (403), `offer_expired`, `offer_closed` (409).
The expiry message says explicitly that the worker did nothing wrong — they
could not see the timer. Offers live **2 minutes**.

## 5. `search_resumed` and `candidates_ready`, and keep `worker_reassigning` · MEDIUM

From round two. Add the two; **remove none** — feed rows written before that
deploy carry the old type, and a row that leads nowhere when tapped is worse
than no row.

## 6. Two things NOT to change · reference

- **`choose` takes the booking's EMAIL and will refuse the phone.** `cancel` and
  `arrival-code` accept either, so reusing that helper gets a 400. The phone is
  printed on the assigned worker's own job screen and the worker holds the
  tracking code, so accepting it would hand the proof to the party rule 4 keeps
  out.
- **`searching: false` is not terminal. Do not latch it.** It goes back to
  `true` on its own when a worker frees up or a new one is activated, and
  `candidates_ready` is the push for a phone that has stopped polling.

## 7. Email moved off two events · reference, nothing to build

A booking now sends five emails, not seven. **On the way** and the **rating
request** are no longer emailed. Both already arrive as pushes the app routes,
and the completion moment already asks for a rating in the ring, so nothing
changes on screen — there are just two fewer messages.

---

# BUILT: a worker can report what went wrong (and bill for missed work)

A worker could accept, travel, arrive, validate, finish and bill, and had
nowhere to say the client was out, the address was wrong, the site was unsafe,
or — the one that costs money — that they did work the booking never listed and
have already been paid without it. All of that was happening on WhatsApp, or
not at all.

## The seven kinds

`GET /api/worker/jobs/:id/issue-kinds` → which ones apply **right now**. The app
must read this rather than hardcoding the list, because the stage decides.

| kind | allowed stages | money |
|---|---|---|
| `missed_service` | `completed`, `awaiting_payment`, `paid`, `closed` | **yes** |
| `client_absent` | `assigned`, `en_route`, `arrived` | no |
| `wrong_address` | `assigned`, `en_route`, `arrived` | no |
| `could_not_complete` | `arrived`, `in_progress` | no |
| `scope_changed` | `arrived`, `in_progress` | no |
| `unsafe` | **every stage, including `closed`** | no |
| `other` | every stage | no |

`unsafe` is deliberately ungated. Somebody reporting that they were threatened,
or that a site was dangerous, must never meet a rule about when they were
allowed to say so.

Response:

```json
{ "status": "success", "data": {
  "kinds": [{ "kind": "unsafe", "label": "The site or the situation was unsafe", "needsAmount": false }],
  "alreadyBooked": ["<serviceId>", "..."],
  "canRaiseMoneyRequest": true,
  "windowDays": 7
} }
```

## Raising one

`POST /api/worker/jobs/:id/issues` — `{ kind, note?, serviceId?, amount? }`

`serviceId` and `amount` are required for `missed_service` only. The service
comes from **the catalogue**, never a text box: it must be active, belong to the
booking's own category, and must not already be on the booking. A catalogue name
is something an admin can price against the same service on other jobs and a
client recognises from what they booked; a typed one is an argument.

Refusals carry a machine-readable `code`:

| code | status | means |
|---|---|---|
| `wrong_stage` | 409 | that report does not apply at this stage |
| `already_booked` | 409 | that service is on the booking — it is what they were paid for |
| `already_open` | 409 | one money request at a time, per booking |
| `window_closed` | 409 | the job finished more than 7 days ago |
| — | 422 | the service is not active, or belongs to another category |

**Raising a `missed_service` bills nobody.** No reference is minted, the client
is not told, and the status stays `open`. This case — unlike the on-site payment
requests documented in the next section — happens on a job the client has
already **paid and filed a receipt for**, so there is no live conversation to
protect them. An admin reviews it.

## Deciding one (admin)

`POST /api/admin/inquiries/:id/issues/:issueId/decide` — `{ approve, amount?, note? }`

Behind `protect`, **not** `restrictTo('admin')`: a sub-admin dispatches jobs all
day and is exactly who should answer these. Every decision records the deciding
admin's email either way.

- The **admin's `amount` wins** where they give one. That is the normal case, not
  the exception: the worker knows what they did, EBUTECH knows what it charges.
- Approval mints its **own** reference, `EBU-XXXXXX-X<base36>`, and its own
  Paystack checkout. It never touches `job.payment`, `job.stage` or the receipt
  number — the client's filed receipt must not become a lie.
- Approval stands even when Paystack is unavailable (rule 6); the log carries the
  reference and the client can be collected from by hand.
- The **worker is always told**, approved or refused. A request that vanishes
  silently sends somebody back to ringing the client directly, which is the
  behaviour this feature exists to replace.

## `issue_decided` — a NEW worker push type · the app must route it

```json
{ "type": "issue_decided", "jobId": "<id>" }
```

Sent on rejection, on acknowledgement, on approval, and again when the client
pays an approved charge. Rule 5: the title and body carry no amount, no service
and no client detail — the app fetches the job and reads `issues[]`.

## The worker's job payload now carries `issues[]`

```json
{ "id": "...", "kind": "missed_service", "label": "Did work that was not on the booking",
  "note": "Fitted an extra socket", "service": { "id": "...", "name": "Changing sockets" },
  "amount": 12000, "status": "open|approved|rejected|paid",
  "raisedAt": "...", "raisedBy": "Musa Bello",
  "decidedAt": null, "decisionNote": null,
  "charge": null }
```

`charge` is `{ requestedAt, paidAt }` once approved — deliberately **not** the
checkout URL, so the worker can see that EBUTECH asked without being able to
chase it.

## The client can add a service they forgot

`POST /api/contact/track/:code/add-service` — `{ serviceId, email }`

Email-checked, like `choose`, and for the same reason: the assigned worker holds
the tracking code. Allowed **only while nobody is assigned** — the scope a worker
accepted is the scope they accepted. Codes: `already_assigned`, `not_your_booking`.
Goes through the same `resolveSelection` as a new booking, so the per-category
cap, the belongs-to-this-category rule and the no-half-remote rule are enforced
once, in one place.

## Experience is now per category

`Worker.byCategory[]` — `{ categoryId, name, jobsCompleted, rating { avg, count } }`.

A worker with 214 electrical jobs was reading as experienced at UI/UX. The
number was true and the impression was false. Written at the same two moments the
global figures are — the count when **payment is confirmed**, the rating when the
client reviews — and read by the matcher's ranking and the admin's worker record.

**The candidate payload the client reads still carries the global figures**, so
there is nothing for the app to change here. Narrowing what a client sees is a
separate decision about how EBUTECH presents people.

## Two bugs fixed while building this

- The Paystack webhook answered a second time (`res.sendStatus(200)`) after
  settling an additional charge, having already acknowledged up front. That
  throws `ERR_HTTP_HEADERS_SENT` and logs a failure for a delivery that
  succeeded. Every early exit in that handler now returns bare.
- `scripts/boot-check.js` builds its own Express app and so never got
  `res.locals.LINKS`. Every page carrying the footer 500'd **in the harness
  only** — the real app was fine. The stub now takes the real `siteConfig`
  object, so a link added there is covered without anybody remembering.

---

---

# BUILT: price bands per service × property type — the client gets a number

Every booking used to go out with no figure on it. The client found out what
the job cost when a worker was standing in their hallway, so the decision to
book was made blind and the first conversation on arrival was about money.

**"Full building wiring" in a two-bedroom flat is an afternoon; in a secondary
school it is a fortnight.** Same words, different job. So a price attached to
the service alone is wrong for almost everybody who reads it — too high for the
flat, and so far too low for the school that EBUTECH would have to walk it back
on site. The missing variable is the building, and that is what the grid is
keyed on.

## `GET /api/property-types[?segment=residential]`

```json
{ "status": "success", "results": 21, "data": [
  { "id": "...", "name": "Home / House", "slug": "home-house",
    "hint": "A standard family house", "icon": "🏠" }
] }
```

**This replaces four hardcoded lists.** They lived in
`views/pages/book-a-service.ejs` (one per audience) and were mirrored by a
whitelist in `middleware/validators.js` under a comment reading *"MUST stay in
sync with"* — so a type added to one and not the other was either invisible on
the form or rejected on submit. Exactly the trap the category segments were in
before `utils/segmentRules.js` was retired.

**The app should read this instead of holding a list.** An unknown or absent
`segment` returns everything rather than nothing.

### Aliases, and why the short labels still work

The general form said `"Home"`; the residential one said `"Home / House"`. Both
are on real bookings. A `PropertyType` therefore carries `aliases[]`, and a
booking's free-text label resolves against name, slug **and** aliases. The
alternative was a column per spelling in the price grid, each needing its own
band and each a chance to disagree about what a house costs.

## `POST /api/estimate` — `{ serviceIds: [...], propertyTypeId? }`

```json
{ "status": "success", "data": {
  "basis": "banded",
  "min": 88000, "max": 165000, "typical": 121500, "currency": "NGN",
  "propertyTypeName": "Home / House",
  "excludesMaterials": false,
  "lines": [
    { "serviceId": "...", "name": "Full building wiring", "priced": true,
      "min": 80000, "max": 150000, "typical": 110000, "note": null,
      "excludesMaterials": false },
    { "serviceId": "...", "name": "CCTV installation", "priced": false,
      "min": null, "max": null, "typical": null }
  ],
  "pricedCount": 1, "serviceCount": 2,
  "sentence": "Expected: ₦121,500 (usually ₦88,000 – ₦165,000) for a home / house. This is EBUTECH's estimate, not a final bill: the exact figure is agreed with you in person before work starts.",
  "propertyTypeRequired": true, "remote": false,
  "categoryName": "Electrical Services"
} }
```

### `basis` is the field that matters

| value | means | what to show |
|---|---|---|
| `banded` | every line priced | the figure |
| `partial` | some lines priced | the figure **and** that part is priced on site |
| `none` | nothing priced | "EBUTECH will confirm the price with you on site" — **no number** |

**An unpriced cell never borrows a number.** Not from another building type,
not from the remote cell, not from a midpoint of nothing. A borrowed figure
presented as this building's figure is worse than silence, because nobody
checks a number that looks computed.

### Render `sentence`, don't compose your own

It is written server-side and deliberately says what the number is **and what
it is not**, in one breath. Those two facts arriving separately is how an
estimate becomes a grievance. It also carries the materials caveat — the
inverter problem — where the band excludes hardware.

### `propertyTypeRequired` tells the app whether to ask

`false` for remote work. Web Development is delivered to an inbox: there is no
building, so asking is a question with no honest answer, and a required field
with no honest answer is one people put rubbish in. **Do not ask for a property
type on a remote category**, and do not infer remoteness from a category name —
this field is the answer.

## The booking carries both

`POST /api/contact` now accepts **`propertyTypeId`** alongside the existing
free-text `propertyType`. Send both; the server prefers the id and falls back to
resolving the label by name or alias, so an older build still lands in the right
cell.

Stored on the booking:

- `propertyType` — the name, **still the field every existing reader uses**
- `propertyTypeRef` — the id, the link to the grid (nullable: remote work,
  `"Other"`, or an unrecognised label)
- `estimate` — `{ basis, min, max, typical, excludesMaterials, quotedAt }`,
  **snapshotted and never recomputed**, for the same reason `isRemote` is: an
  admin repricing the catalogue in March must not rewrite what somebody agreed
  to today.

## The admin grid (reference — website only)

| route | who |
|---|---|
| `GET /api/admin/price-grid?categoryId=` | any admin |
| `GET /api/admin/price-grid/coverage` | any admin |
| `PUT /api/admin/price-grid/cell` | main admin |
| `POST /api/admin/price-grid/bulk` | main admin |
| `POST /api/admin/price-grid/import` | main admin |
| `GET/POST/PATCH/DELETE /api/admin/property-types` | read any · write main |

`bulk` takes either `{ cells: [...] }` or **`{ serviceId, propertyTypeIds: [...], minAmount, maxAmount }`** — one band across several buildings in one call,
which is the common move: a socket costs the same in a shop as in a house, and
typing it twenty times is how a grid stays nine-tenths empty.

Writing is main-admin only because a band is a commercial commitment **and** it
sets the ceiling under which a worker can bill a client with nobody approving it
(below). Widening a band quietly widens that ceiling.

**No prices are seeded.** The grid starts empty on purpose: a made-up band
quotes a client a number EBUTECH never agreed to.

## The second job the band does: `withinBand`

The estimate is the only number on a job that nobody standing in the building
has an interest in — the client wants it low, the worker wants it high, and
EBUTECH published it last month in the cold light of day. That makes it the
right thing to measure an on-site payment request against:

- **inside `estimate.max × 1.5`** → no permission needed
- **beyond it** → an admin agrees first
- **no band at all** → an absolute ceiling of ₦150,000 stands in

Measured against the **whole job**, not one request: three requests of ₦40,000
each on a ₦50,000 job is the pattern worth catching, and checking them one at a
time never would. And against the booking's **snapshot**, not today's grid.

---

---

# BUILT: a worker can ask the client for money, mid-job

A worker who arrives at a solar job and finds no inverter on the wall needs
₦180,000 of hardware before anything can start. They cannot buy a client's
battery out of their own pocket, and the only route open to them was to
telephone the client and ask for a transfer — **the single act every client is
warned never to perform (rule 3)**, and indistinguishable from the fraud the
arrival code exists to catch. An honest worker doing the only thing available
to them looked exactly like a thief.

## This is NOT the same thing as `issues` / `missed_service`

| | `paymentRequests` (this) | `issues.missed_service` |
|---|---|---|
| when | somebody is **in the building** | job finished, **paid and filed** |
| price agreed | in person, on arrival | never — it is remembered afterwards |
| who approves | **the client, by paying it** | an admin, first |
| why | there is a live conversation to protect them | there is none |

Both exist. Neither replaces the other.

## The four purposes

`GET /api/worker/jobs/:id/payment-purposes` — **read this, do not hardcode it.**

| purpose | stages | items | reason | notes |
|---|---|---|---|---|
| `materials` | `arrived`, `in_progress` | **required** | 2nd+ only | blocks work |
| `labour` | `arrived`, `in_progress`, `completed`, `paid` | — | **required** | |
| `extra_work` | `in_progress`, `completed`, `paid` | — | **required** | |
| `shortfall` | `in_progress`, `completed`, `paid` | — | **required** | `urgent` |

- **`materials` only from `arrived`.** The whole point is that somebody has
  *seen* the place — a materials request before arrival is a guess, and the
  price grid already guesses better.
- **`paid` is in three of these lists on purpose.** "I did not collect the full
  amount" is something a worker discovers when the money lands and it is short.
  Not `closed` — that is `missed_service`'s path, with its own window.
- **`materials` is meant to happen once.** A second is allowed (walls come
  down) but requires a written reason, and both the client and the admin see
  that it is the second.

```json
{ "status": "success", "data": {
  "purposes": [{ "purpose": "materials", "label": "Materials and equipment",
    "hint": "What the professional needs to buy before the work can be done.",
    "needsItems": true, "blocksWork": true, "urgent": false,
    "blocked": false, "reasonRequired": false, "timesRaised": 0 }],
  "alreadyRequested": 0,
  "goesToAdminAbove": 180000,
  "estimate": { "typical": 90000, "min": 60000, "max": 120000 },
  "blockedOnMaterials": false
} }
```

`goesToAdminAbove` lets the flow warn **before** somebody types a figure that
will go to a desk. A worker who finds that out after submitting assumes the
feature is broken.

## Raising one

`POST /api/worker/jobs/:id/payment-requests`
— `{ purpose, amount, reason?, items? }`

`items` is `[{ name, qty?, amount? }]`. **Per-line amounts are optional** — a
worker reading a receipt in a shop should not have to apportion VAT to tell
EBUTECH what they bought.

Response carries **`needsAdmin`** and **`sentToClient`** so the flow's last
screen can say which of the two things happened in the worker's own terms.

| code | status | means |
|---|---|---|
| `wrong_stage` | 409 | not at this stage |
| `already_open` | 409 | one live request per purpose |
| `items_required` | 400 | materials with no list |
| `reason_required` | 400 | anything but a first materials request |

### Who it goes to, and why

**Straight to the client** when the amount is inside EBUTECH's own band —
`estimate.max × 1.5`, measured across the **whole job**, or a flat ₦150,000 on
an unpriced one. The client gets an email with the itemised list and a Paystack
checkout. **Nothing is ever taken automatically.**

**To an admin first** when it is beyond that, or the job is already `paid`.
`review.becauseOver` / `review.becauseSettled` record which, so the admin
opening it does not have to work it out.

`POST /api/admin/inquiries/:id/payment-requests/:requestId/decide`
— `{ approve, amount?, note? }`. The admin's amount wins. Behind `protect`,
not `restrictTo('admin')`.

### `POST /api/worker/jobs/:id/payment-requests/:requestId/cancel`

"I asked for the wrong thing." Only while unpaid, and **only the worker who
raised it** — a job can be reassigned, and the first worker may already have
bought the materials.

## The flow must be stepped, not one screen

The worker picks a purpose → adds items (materials only) → enters the amount →
writes the reason → reviews → sends. **One step per screen.** A single form
carrying an itemised list, a figure and a free-text box is a wall of inputs on
a phone in somebody's compound.

## `-P` is the reference marker

An approved request mints `EBU-XXXXXX-P<base36>`, matched by the webhook
**before** the job's own reference. A materials payment is not the job being
paid for: letting it reach `settleJobAsPaid` would mark the whole booking paid
and issue its receipt for the price of a battery. It never touches `payment`,
`stage` or `receiptNumber`.

## New push types the app must route

```json
{ "type": "payment_request_decided", "jobId": "..." }   // worker
{ "type": "payment_request_paid",    "jobId": "..." }   // worker
{ "type": "price_adjustment_decided","jobId": "..." }   // worker
```

`payment_request_paid` on a **materials** request is the difference between a
worker waiting and working — its title says "Materials paid — you can start".
Rule 5 still applies: no amount, no item list, no client detail.

Client-side pushes reuse the existing `payment_requested` / `payment_confirmed`
types, so nothing new to route there.

---

# BUILT: "this job is smaller than the trip to it" — a capped adjustment

The price grid is a good number and a **stale** one: cable prices move, a band
set in January is read in June, and the grid cannot know this ₦9,000 socket job
is forty minutes across Port Harcourt in traffic.

```
worker accepts → proposes ONE adjustment, capped, with a reason
               → the CLIENT accepts → only then does anybody travel
```

- `POST /api/worker/jobs/:id/adjustment` — `{ amount, reason }`, at `assigned`
  only, **once per job**. Codes: `over_cap`, `reason_required`, `already_asked`,
  `wrong_stage`.
- `POST /api/contact/track/:code/adjustment` — `{ accept, email }`. **Email**,
  never phone: the worker's job screen shows the client's phone number.
- **`PATCH /jobs/:id/on-my-way` now refuses with `adjustment_pending`** while
  the client has not answered. Enforced server-side, because a UI that hides
  the button is not the rule — an older app build still shows it.

**The cap is ₦10,000** and it is load-bearing: it is what makes a worker-set
figure acceptable without a human checking each one. A decline strands nothing
— the original price stands and the worker may travel or decline the job
normally. Nobody is forced: not the client into paying more, not the worker into
a job that does not pay for itself.

On the booking: `priceAdjustment { amount, reason, status, proposedAt, decidedAt, cap }`,
and on the tracker as `priceAdjustment`. **Carry the reason** — a screen showing
only a figure asks somebody to agree to nothing.

---

# BUILT: the client can report a problem, and refunds are MANUAL

A worker could report seven kinds of problem. A client could report none — their
only route was the support number at the bottom of an email, which puts the
complaint in a call log and nowhere near the booking.

`GET /api/contact/track/:code/report-kinds` ·
`POST /api/contact/track/:code/reports` — `{ kind, note, amount?, email }`

| kind | money | available |
|---|---|---|
| `overpaid` | yes | once something has been paid |
| `charged_for_work_not_done` | yes | once something has been paid |
| `asked_for_cash` | no | **any stage, never gated** |
| `work_quality` · `damage` · `conduct` · `other` | no | any stage |

`asked_for_cash` is ungated deliberately: it is the exact behaviour rule 3 and
this whole flow exist to remove, and it is logged at `warn`.

A `note` of at least 10 characters is required — the whole advantage over the
phone line is that the complaint ends up **on the booking, in the client's own
words**.

## The exact envelopes — written down because guessing them cost a red screen

The table above says `money`; **the wire does not**. The app read this section,
typed `report-kinds` as a bare array of `{ kind, label, hint, money }`, and a
client tapping "something went wrong with this job" got
`kinds.map is not a function`. Both halves were wrong, and nothing but running
it on a phone could have said so. So, verbatim:

```
GET /api/contact/track/:code/report-kinds   ->  200
{ status: 'success',
  data: {
    kinds: [{ kind, label, hint, needsAmount, alreadyOpen }],
    refundsAreManual: true,
    refundNote: '…'                    // show it on the form
  } }
```

- **`needsAmount`**, not `money` — true on the two money kinds, so the form
  asks for a figure.
- **`alreadyOpen`** — one open case per kind per booking. Draw the row as
  already-with-EBUTECH instead of letting the tap come back `409 already_open`,
  which reads to a client as the app being broken.
- `data` is the **wrapper**. The list is `data.kinds`.

```
POST /api/contact/track/:code/reports       ->  201
{ status: 'success', message: '…', data: <the one report> }
```

**The response is the REPORT, not the booking.** A client putting that into a
booking screen's state empties the screen. Reload the booking after a 201.

```
<report> = { id, kind, label, note, amount, status,
             outcome, answer, refundAmount, refundSent, raisedAt, decidedAt }
```

`raisedAt`, never `createdAt`. Same on `paymentRequests[]`, which also carries
`urgent`, `paidAt`, `raisedBy` and `reviewNote`.

**`refundSent` is now on this view** (it was stored and drawn on the admin
dashboard but withheld from the client). It is a **separate fact** from
`outcome: 'refund'`: the decision is "a refund is owed", `refundSent` is "the
money has left Paystack". A screen may say *agreed* before the tick and *sent*
after it, and must never say sent before.

## Refunds are manual, and will stay manual

**There is no automatic refund rail in this product.** A client saying "I was
overcharged" is making a claim about what happened in a building, and software
cannot adjudicate that. A one-click refund is how a wrong one gets issued at
speed, and a refund wrongly issued cannot be taken back.

Two separate admin acts:

1. `POST /api/admin/inquiries/:id/reports/:reportId/decide` —
   `{ outcome: 'refund'|'upheld'|'declined', refundAmount?, note }`. A `note` is
   **required**: "declined" with no explanation is how you lose a customer who
   was right. Sets `decision.refundSent = false`.
2. `POST /api/admin/inquiries/:id/reports/:reportId/refund-sent` — ticked once
   the transfer has actually left Paystack.

Collapsing those two would make the record claim money has moved when nobody
has sent anything.

## What the worker sees of a client's report

**The kind and the status only.** Not the note, not the amount. A worker reading
a complaint about themselves verbatim, with a figure attached, is a conversation
on a doorstep rather than one at EBUTECH.

## On the tracker

```json
{ "estimate": { "typical": 90000, "sentence": "...", "excludesMaterials": false },
  "paymentRequests": [{ "purpose": "materials", "label": "Materials and equipment",
    "amount": 95000, "items": [{ "name": "200Ah battery", "qty": 1, "amount": 60000 }],
    "status": "awaiting_payment", "blocksWork": true,
    "checkoutUrl": "https://...", "reference": "EBU-K7M2QP-P..." }],
  "awaitingMaterials": true,
  "priceAdjustment": null,
  "reports": [{ "kind": "overpaid", "status": "resolved", "outcome": "refund",
    "answer": "You are right — the extra was not agreed.", "refundAmount": 20000 }] }
```

`pending_admin` requests **are** included: a worker who has told the client "I
have sent it" and a client who sees nothing is the worst version of this.

---

# 📋 FOR THE APP SESSION — round two of the task list

Everything in this block is already live on the backend. The app is a pure
client on top of it; nothing here needs a backend change.

**Read the three sections above this one first** — they carry the contracts.
This is the build order and the things that will bite.

## 1. Property type and the estimate on the booking form · HIGH

**Stop holding a property-type list.** `GET /api/property-types?segment=…`
returns it. Four hardcoded lists on the website were just retired for the
reason the app will hit too: a type added in the admin panel appeared nowhere.

Send **`propertyTypeId`** on `POST /api/contact` alongside the existing
free-text `propertyType`. Both, not one — the name still resolves on its own, so
an older build keeps working, but the id is what lands the booking in the right
priced cell.

Then call `POST /api/estimate` as the selection changes and render
**`data.sentence`** verbatim. Do not compose your own from `min`/`max`/`typical`:
the sentence says what the figure is **and what it is not** in one breath, and
those two facts arriving separately is how an estimate becomes a grievance.

**Do not ask for a property type when `propertyTypeRequired` is `false`.** That
is remote work — web development is delivered to an inbox, so the question has
no honest answer. Read the flag; do not infer it from a category name.

Debounce it (~200ms) and **take the last response, not the last to arrive** —
ticking three services fires three requests and they come back out of order.

## 2. The worker's "Request a payment" flow · HIGH

The single biggest addition. `GET /jobs/:id/payment-purposes` →
`POST /jobs/:id/payment-requests`.

**Build it as a flow, one question per screen**, not a form:

```
purpose  →  items (materials only)  →  amount  →  reason  →  review  →  done
```

Four inputs on one screen is a wall on a phone held in one hand, in somebody's
compound, often with the client standing there. The website's worker portal
does it this way (`public/worker-dashboard.js`, `viewPayRequest`) — match the
shape so a worker who uses both does not learn it twice.

Things that are easy to get wrong and expensive:

- **Hold the step state outside the view.** The web portal re-renders on every
  background poll; whatever your equivalent is, four typed items must survive
  it. This is the worst failure available to this flow.
- **Carry typed values BACKWARDS too.** Stepping back to fix a figure and
  finding the reason gone is what makes people abandon it.
- **Return focus to the item-name field after adding one.** Five items should be
  five words, not five hunts for the right box.
- **Only suggest a total when every line is priced.** A sum over a part-priced
  list understates it, and a suggestion that is quietly too low is the one a
  tired worker taps.
- **State `goesToAdminAbove` before a figure is typed.** A worker who finds out
  after submitting that it went to a desk assumes the feature is broken.
- **The review screen is the client's view, shown back.** Put rule 3 on it —
  "the client pays EBUTECH, never take cash" — because that is the screen
  immediately before somebody sends a request for money.
- **The last screen must say WHICH of two things happened**, from `sentToClient`.
  A worker who thinks they billed a client and then hears nothing picks the
  phone back up, which is the whole thing this replaces.
- **Never show the worker a checkout link.** The server withholds it from their
  payload deliberately; do not reconstruct one.

## 3. "This job is too small for the trip" · HIGH

`POST /jobs/:id/adjustment` at `assigned` only, once per job, capped at
**₦10,000**, reason required.

**`on-my-way` now returns 409 `adjustment_pending`** while the client has not
answered. Handle that code with the real sentence — "they have not answered
yet" — rather than a generic failure, or a worker will think the button is
broken.

State the cap on the first screen. Somebody who writes a paragraph for a figure
that cannot be sent loses the paragraph.

## 4. Three new worker push types to route · HIGH

```json
{ "type": "payment_request_decided", "jobId": "..." }
{ "type": "payment_request_paid",    "jobId": "..." }
{ "type": "price_adjustment_decided","jobId": "..." }
```

Plus `issue_decided` from the section above, if it is not routed yet. All four
open the job. `payment_request_paid` on a materials request is the difference
between a worker waiting and working, so do not batch or delay it.

## 5. The job screen carries four new things · HIGH

`paymentRequests[]`, `priceAdjustment`, `awaitingMaterials`, `clientReports[]`.

- **`awaitingMaterials` is a headline, not a footnote.** It is the most common
  reason a worker is standing in a compound doing nothing.
- **`clientReports[]` carries the kind and status only** — no note, no amount,
  by design. Do not go looking for the detail; a worker reading a complaint
  about themselves verbatim is a conversation on a doorstep.

## 6. The client's side · MEDIUM

On the client app's booking screen:

- **`estimate`** — render `sentence`. Hide it once a real bill exists; two
  figures on one screen is somebody working out which they owe.
- **`priceAdjustment`** when `status === 'proposed'` — this **blocks the job**,
  so it goes above everything, leads with the **reason**, and has Accept /
  Decline. `POST /api/contact/track/:code/adjustment` with `{ accept, email }`.
- **`paymentRequests[]`** — the **itemised list is the point**. Show it. Include
  `pending_admin` rows as "EBUTECH is checking this": a worker who said "I have
  sent it" and a client who sees nothing is the worst version of this.
- **`reports[]`** plus `GET /track/:code/report-kinds` →
  `POST /track/:code/reports`. Keep it **collapsed by default** — a complaint
  form open on a screen somebody is happy with reads as EBUTECH expecting
  trouble.

**Refunds are manual. Never imply money has moved.** The decision email says
what was decided; `decision.refundSent` is a separate fact an admin ticks once
the transfer has actually left Paystack.

## 7. Email, phone, and what authorises what · reference

Both new client endpoints (`/reports`, `/adjustment`) take the booking's
**EMAIL**, never the phone — the assigned worker holds the tracking code *and*
is shown the client's phone number on their job screen. Same rule as `choose`
and `add-service`. Do not offer a phone fallback "for convenience".

## 8. Two things NOT to build · reference

- **No refund button anywhere.** There is no refund API in this product and
  there is not going to be one.
- **No worker-facing "chase the client" action.** No checkout link, no "remind
  them" button. The money is not theirs to collect (rule 3), and a reminder
  button is a way to lean on somebody.

---

# ✅ APP: round two of the task list is BUILT (items 1 to 6)

All six items are on `claude/ebutech-app-setup-u1c0dw`. Nothing below needed a
backend change. Two things found along the way are worth your attention.

## What was built

| item | where |
|---|---|
| 1 · property types + live estimate | `app/(client)/request.tsx`, `scripts/check-estimate.js` |
| 2 · the payment-request flow | `app/(worker)/pay-request/[id].tsx` |
| 3 · the capped adjustment | `app/(worker)/adjust-price/[id].tsx` |
| 4 · the new push types | `src/pushRoutes.ts` |
| 5 · four new facts on the job | `app/(worker)/job/[id].tsx` |
| 6 · the client's side | `app/(client)/booking/[code].tsx` |

Held by `check-estimate.js`, `check-pay-request.js` and `check-radial.js`;
`verify-radial.js` injects 28 faults and all are caught.

## The service cap moved with it

The app hardcoded three. It reads `maxServicesPerBooking` off the catalogue
now, and five is the fallback so it refuses exactly what you refuse. The ring
is a separate number (`RING_NODES = 3`, a drawing constraint): a five-service
booking draws three nodes and names them all underneath. They were the same
number by coincidence and keeping them one number is how a circle would have
decided a product rule.

The "Also booked on this job" line is gone from the description. It existed
only because the server kept one service, and it is now the same facts twice.

## ⚠ TWO THINGS FOR YOU

**1. `check-notification-routing.js` in the app scans your source to find
every push type, and it went blind twice this round.** It reads
`controllers/` and `utils/` for `data: { type: '…' }`. When the matcher
started sending `candidates_ready` from `utils/candidateMatcher.js` it was
nearly missed, and when round three moved client notifications into
`utils/clientNotify.js` the type became a `push: 'x'` FIELD rather than a
literal payload — so `worker_assigned`, `worker_en_route` and `worker_arrived`
all reported as DEAD ROWS in the app. They are most of what a client is ever
told.

It reads the policy table too now. **If you add a third place a push type can
be born, say so in this file**, because the app's check will either report
your live types as dead or miss them entirely, and both failures look like the
app being wrong.

**2. `worker_reassigning` is still routed in the app, deliberately.** Nothing
sends it; feed rows written before R-4 carry it, and a row that leads nowhere
when tapped is worse than no row. It is listed in a `RETIRED` map that names
`search_resumed` as its replacement, and the check fails if you ever start
sending it again.

## One contract question

`estimate.sentence` is rendered verbatim and a check forbids the app
composing its own from `min`/`max`/`typical`. The app therefore shows nothing
at all if `sentence` is ever absent while the band is present. If that
combination is possible, say so and the app will add a fallback; today it
assumes `sentence` is always there when there is anything to show.
