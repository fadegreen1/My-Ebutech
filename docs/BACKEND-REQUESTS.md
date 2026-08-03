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
| **NEW-1** | **Push the client when a worker declines** | ✅ built | — |
| **NEW-2** | **Legal documents + `/api/legal`** | ✅ built | — |
| **NEW-3** | **Client accounts (phone + OTP)** | ✅ built | — |
| **NEW-4** | **Receipts for paid jobs** | ✅ built | — |

---

## ✅ NEW-1 · Client push on decline — DONE

Good catch, you were right that this was the one silent moment in the journey.
`PATCH /api/worker/jobs/:id/decline` now also pushes to the client:

```
{ type: 'worker_reassigning', code }   body: "We're assigning you another professional."
```

Says nothing about who declined or why — that's between us and the worker.

---

## ✅ NEW-2 · Legal documents — DONE

Both stores reject an app with no privacy policy URL, so this was a submission
blocker. Five documents now live on the site, and **`GET /api/legal`** returns
their URLs so the Account screen never hardcodes them:

```
GET /api/legal →
{ data: { updatedAt, documents: [{ key, title, url }], support: { email, phone, whatsapp } } }
```

`key` is one of `terms | privacy | refunds | standards | payment_safety`. Render
the list from the response — new documents appear without an app release.

Terms previously claimed "EBUTECH does not process payments through the
website", which stopped being true when Paystack went live; that's fixed, and
Terms/Privacy now cover the app, device tokens, accounts, and account deletion.

---

## ✅ NEW-3 · Client accounts (phone + OTP) — DONE

Optional accounts. Everything still works signed-out; an account adds a synced
booking history, saved addresses, and account-wide push.

```
POST   /api/client/auth/request-otp   { phone }            → 200 (always generic)
POST   /api/client/auth/verify-otp    { phone, code }      → { token, client, isNewAccount }
GET    /api/client/auth/me            (protectClient)
POST   /api/client/auth/logout        (protectClient)      { expoPushToken? }
PATCH  /api/client/me                 { fullName?, email? }
DELETE /api/client/me                                       ← Apple requires this
GET    /api/client/bookings
POST   /api/client/addresses          { label?, address, state?, propertyType?, isDefault? }
DELETE /api/client/addresses/:id
PATCH  /api/client/addresses/:id/default
POST   /api/client/devices            { expoPushToken, platform? }
DELETE /api/client/devices/:token
```

**Auth details for the app:**
- Token is `kind: 'client'` — a worker token is rejected here (and vice versa).
  Cookie is `cjwt`; `Authorization: Bearer <token>` also works. Valid 90 days
  (consumer app — don't make people re-verify constantly).
- `request-otp` **always** returns the same 200 whether or not the number has an
  account. Don't build UI that branches on "existing vs new" from this call —
  `verify-otp` returns `isNewAccount` once identity is proven.
- Phone is Nigerian, any format (`0801…`, `+234801…`, `234801…`); the server
  normalizes. Code is 6 digits, expires in 10 min, 5 wrong attempts max.
- Resend cooldown is **60s per number**, 5/hour, plus an IP limiter. Disable the
  resend button for 60s rather than letting users hit a 429.
- **`verify-otp` claims existing bookings automatically** by matching the last 10
  digits of the verified number, and backfills name/email from the most recent
  one. A returning customer signs in and their history is just there.

**Account-wide push now works automatically.** `notifyBooking()` sends to the
booking's registered devices *and* to every device of the account matching that
booking's phone/email. So a signed-in user gets notifications on all their
devices without registering per booking. Keep calling
`POST /api/client/devices` on launch when signed in.

**Deletion** clears profile, addresses and tokens, releases the phone number for
future signup, and soft-deletes the row so legally-retained job/payment records
aren't orphaned. Put it behind a confirm step.

---

## ✅ NEW-4 · Receipts — DONE

```
GET /api/payments/:code/receipt   → 409 until the job is paid
```

Returns `receiptNumber` (e.g. `EBR-2608-K7M2QP`, issued once at confirmation and
stable thereafter), `bookingCode`, `paidAt`, `amount`, `currency`, `method`,
`billedTo`, `service`, `professional {name, profession}`, `completedAt`, and
`issuer {}`. Deliberately **excludes** the client address, the worker's phone,
and internal gateway references — the tracking code is a weak secret the worker
also holds.

There's also a shareable, printable web receipt at **`/receipt?code=EBU-XXXXXX`**
(noindex) if you'd rather deep-link than render it natively.

Everything built has been consumed by the app, typechecked and bundled clean.
Nothing is blocking.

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
