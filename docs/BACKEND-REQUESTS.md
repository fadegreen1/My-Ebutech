# Backend requests from the app session

---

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

# Original request document



> **This file is the handoff channel from the EBUTECH app repo to this one.**
> The app session writes here and pushes; it never touches backend code. The
> canonical copy lives at `docs/BACKEND-REQUESTS.md` in `fadegreen1/ebutech-app`
> and is mirrored here — expect it to be updated in place as items land or new
> ones are found.

> One batched list, written after auditing the whole app against the backend on
> `claude/ebutech-website-overhaul-b3kenx`. Everything the app needs that the API
> doesn't have yet, in priority order, with a proposed contract for each.
>
> **Nothing here is blocking today.** Both the worker and client apps are built
> and working against the live API. This is what stands between "working" and
> "Bolt-level".
>
> Already delivered and wired up: worker `rating` + `verificationCode` on the
> booking tracker (backend `1c51348`).

---

## P0-1 · Push notifications

**Why.** Nobody in the system gets interrupted. A worker learns they've been
assigned by opening the app and pulling to refresh; a client learns their worker
is on the way the same way. Every other channel (email, SMS) is push-driven — the
two people who actually have the app are the two who get nothing. This is the
single biggest gap between the app and a Bolt-grade experience.

**Schema**
- `Worker.pushTokens: [{ token, platform, lastSeenAt }]` — array (a worker may
  carry a phone and a tablet), deduped on `token`.
- Clients have **no accounts**, so their token has nothing to hang off. Proposal:
  `ContactInquiry.pushTokens: [{ token, platform, lastSeenAt }]` — registered
  against the booking. See the security note below before committing to this.

**Endpoints**
```
POST   /api/worker/devices          (protectWorker)  { expoPushToken, platform }
DELETE /api/worker/devices/:token   (protectWorker)
POST   /api/contact/track/:code/devices              { expoPushToken, platform }
```

**Sender.** `utils/push.js`, same graceful-fallback shape as `utils/sms.js` and
`utils/paystack.js` — unconfigured means log and no-op, never throw into a
lifecycle transition. Expo's push API takes batches of up to 100.

**Events**

| Recipient | Trigger | Body |
|---|---|---|
| **Worker** | admin assigns a job | "New job in {state} — {service}" |
| **Client** | worker assigned | "Your worker has been assigned." |
| **Client** | worker taps *on my way* | "Your professional is on the way." |
| **Client** | payment requested | "Payment details for your job are ready." |
| Worker | payment confirmed | "Client paid for {trackingCode}" |
| Worker | payout processed | "${X} is on its way" |

Only the first two are load-bearing; the rest can follow.

**Privacy constraint.** Payloads carry `{ type, jobId }` or `{ type, code }` and a
generic title — **no client name, phone, or address; no worker name**.
Notifications render on locked screens in public. The app fetches detail over the
API once tapped.

**Security note on the client endpoint.** Registering a device against a booking
makes the **tracking code the thing that authorises push registration**. Anyone
holding the code could subscribe a device to that booking's notifications. Give it
the same rate limiting as `GET /track/:code`, cap tokens per booking (2–3), and
consider expiring them when the job closes.

**Token hygiene.** Expo returns `DeviceNotRegistered` receipts for dead tokens —
prune them or the arrays grow unboundedly.

**Testing note.** Remote push doesn't work reliably in plain Expo Go; this needs
an EAS development build to test end to end.

---

## P0-2 · Give the client their arrival code in the app — but NOT on the tracker

**Why.** The worker is at the door. The client has the app open. The 6-digit
arrival code they need to hand over is… in an SMS or an email they now have to go
digging for. This is the worst moment in the product to send someone to another
app.

**⚠️ The trap — please read before implementing.**
Do **not** add the arrival code to `GET /api/contact/track/:code`.

`workerJobController.jobView()` returns `trackingCode` to the assigned worker. So
**every worker already knows their job's tracking code.** If the arrival code
appeared on the public tracker, a worker could fetch it themselves and validate
their own arrival without the client ever being present — which defeats the
entire point of arrival validation, and it's the exact fraud the mechanism exists
to prevent. The current code is careful not to leak this; it would be easy to
undo by accident.

**Proposed contract.** A separate endpoint that requires something only the
client has:

```
POST /api/contact/track/:code/arrival-code   { email }   →  { code }
```

- `email` (or `phone`) must match the booking's own.
- Only returns a code while `stage === 'arrived'` and the code is unvalidated.
- Hard rate limit (≈5 / 15 min / IP) and a per-booking attempt counter, like the
  worker's validate endpoint already has.

Alternatively, once P0-1 lands, **push the code to the client's registered
device** — that goes to a device the client actually holds, not to anyone holding
the tracking code, which is a cleaner trust boundary. Your call which lands first.

---

## P1-1 · Worker accept / decline a job

**Why.** PRODUCT-SPEC §2 says a worker must respond fast "or the job is
reassigned" — but there's no worker-side action for it. From `assigned`, the only
forward move in `workerRoutes.js` is `on-my-way`. A worker who is sick, off-shift,
or too far has no way to say so, so the job sits silently until an admin notices.
Accept/decline is the core of the Bolt loop.

```
PATCH /api/worker/jobs/:id/accept    (protectWorker)   assigned → accepted
PATCH /api/worker/jobs/:id/decline   (protectWorker)   { reason? }  → back to pool
```

Decline should clear `assignedWorker`, return the job to `requested`/unassigned,
flag it for the admin, and ideally record the decline against the worker (repeated
declines are a ranking signal for the payout engine).

Whether `accepted` is a new stage or `assigned` just gets an `acceptedAt`
timestamp is your call — the app can render either.

---

## P1-2 · Client cancel a booking

**Why.** There is no client-facing cancel anywhere in the API. `cancelled` exists
as a stage but only an admin can get a job there. A client who books by mistake, or
whose problem resolves itself, currently has to phone someone.

```
POST /api/contact/track/:code/cancel   { reason? }
```

Allow only before `in_progress` (once work has started, cancelling is a support
conversation, not a button). Notify the assigned worker if there is one.

---

## P2-1 · Worker photo

**Why.** The client's tracker shows the assigned worker as **initials in a
circle**. A photo of the person who's about to knock on your door is the single
biggest trust upgrade available in this product, and it costs one field.

`Worker.photoUrl` (Cloudinary is already wired up in `utils/cloudinary.js`, and
`ProfessionalApplication` may already collect a photo worth reusing). Add
`photoUrl` to the `assignedWorker` object on the tracker alongside `rating` and
`verificationCode`.

---

## P2-2 · Recover bookings without the code

**Why.** Clients have no accounts. The app keeps a device-local list of tracking
codes, but reinstall the app or switch phones and it's gone — the only recovery is
finding the original email.

**Security-sensitive.** Do **not** build `GET /bookings?email=…` returning data —
that lets anyone enumerate bookings by guessing emails. Instead:

```
POST /api/contact/my-bookings   { email }   →  202, always
```

…and *email* the list to that address. Same shape as the worker's
`request-setup`: always returns the same generic response so it can't be used to
probe whether an address exists.

---

## P2-3 · Live location / ETA (PRODUCT-SPEC §9, Phase 7)

Deferred by the spec, listed for completeness. Phase A (capture the worker's
location once at *on my way*, compute a coarse ETA via a routing API, show the
client "~12 min") needs a location-ingest endpoint and a routing provider
decision. Phase B (live map) needs a realtime channel. Not worth starting before
push exists.

---

## Summary

| # | Item | Blocking? | Size |
|---|---|---|---|
| P0-1 | Push notifications | No, but it's the biggest gap | Large |
| P0-2 | Client arrival code in-app (separate endpoint) | No | Small |
| P1-1 | Worker accept / decline | No | Medium |
| P1-2 | Client cancel booking | No | Small |
| P2-1 | Worker photo | No | Small |
| P2-2 | Recover bookings by email | No | Small |
| P2-3 | Location / ETA | No | Large |

If only one thing gets built: **P0-1 (push)**. If two: **P0-2** as well — it's
small, and it closes a real hole in the product's best moment.
