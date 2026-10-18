# EBUTECH Support: audit and implementation plan

Status: **PROPOSAL, awaiting the owner's decisions (section 10).** Nothing in
this file is built yet. It is written for the session that builds it, so it
names files, fields and routes exactly.

Scope: one support system for clients and workers, on the app, the web
account and the main website. A searchable Help Center, an in-app chat with
the EBUTECH team, an admin Support Inbox, and later an AI assistant that
answers first and hands over to a person.

---

## 1. Verified architecture map

Checked against the code on 18 Oct 2026, not assumed.

| Piece | What it really is |
|---|---|
| Backend | Node 18+, **Express 4**, **Mongoose 8** on MongoDB. Entry `server.js` (boot, `utils/ensure*.js` run once at start) and `app.js` (helmet, CSP `connectSrc 'self'`, cors, hpp, mongo-sanitize, xss-clean, a global `express-rate-limit` on `/api`, then routers). |
| Hosting | Render, `render.yaml`: one web service, **plan: free**, branch `claude/ebutech-website-overhaul-b3kenx`, health check `/api/health`. Free plan sleeps when idle and has no persistent disk. |
| Website | Server-rendered EJS (`views/pages/*`), plain JS, `public/style.css` for the main site, `public/portal.css` + `public/account-page.js` for the client web account (`/account`, hash routes), `public/worker-dashboard.js` for the worker web portal, `public/admin-dashboard.{html,js,css}` for the admin. No frontend framework. |
| App | Separate repo `ebutech-app`: Expo SDK 57, expo-router, TypeScript, React 19. Design language `src/components/swiss.tsx`, tokens `src/tokens.ts`, text `src/text.tsx`. |
| Admin auth | `models/Admin.js`, roles **`admin`** (main, full access) and **`subadmin`** (day-to-day, no deletes, no editor). JWT in `Authorization: Bearer` or HttpOnly cookie, per-device `sessions[]` with `sid` checked on every request (`middleware/auth.js` `protect`, `restrictTo(...)`). |
| Client auth | `models/Client.js`. `middleware/clientAuth.js` `protectClient`: Bearer (app) or `cjwt` cookie (web). Signature verified, not just presence. |
| Worker auth | `models/Worker.js`, `middleware/workerAuth.js`, Worker Number + PIN. |
| Bookings | `models/ContactInquiry.js` IS the booking. Owned by the client through `email` / `phone10` (indexed). Worker via `assignedWorker.id`. |
| Shop orders | `models/ShopOrder.js`, `number` unique, `client` ref indexed. |
| Payments | `models/PaymentAttempt.js`, `WebhookEvent.js`, `Payout.js`; EBUPAY `Wallet.js` + `WalletEntry.js` (ledger). **Support touches none of these except to READ a summary.** |
| Existing chat | `models/JobMessage.js` (client and worker per booking, `readAt`, index `{booking, createdAt}`), `controllers/jobMessageController.js`, EBUCHAT on app and web. **Polling**, not sockets: the app's `src/useChat.ts` polls every 4 s while active, 12 s idle. No WebSocket or SSE anywhere in the stack. |
| Problem reports | `controllers/clientReportController.js`: a client opens a CASE about a job, an admin decides, money never moves automatically (refunds are manual by policy). Support links to these, does not replace them. |
| Notifications | `utils/push.js` `sendPush(tokens, {title, body, data})` (Expo); `Client.pushTokens`, `Worker.pushTokens`; `models/Notification.js` feed with a **180-day TTL**; `utils/email.js` (Brevo); `utils/sms.js` (Termii). All best-effort, gated on env keys. Admins have no push tokens; they are reached by email and the dashboard. |
| Logging | `utils/logger.js` winston to the console (Render's log stream). No file logs survive a restart. |
| Links | `utils/siteConfig.js` is the only place a URL or support contact lives (`LINKS`, `support.whatsapp`, etc.). The app reads `GET /api/app-config`. |
| Current support UI | App: `app/(client)/customer-care.tsx` (a hard-coded FAQ list, WhatsApp, email, Safety). Web account: `#/care`. Worker app: Settings > "Chat with EBUTECH", which opens **WhatsApp**. Worker web: the same row in `worker-dashboard.js`. Admin: no support area; the nearest is the Reports tab. |

### Constraints and risks found

1. **Render free plan sleeps.** The first message after a quiet spell waits for
   a cold start (tens of seconds). Polling copes; a chat product feels it.
2. **No real-time layer** and CSP `connectSrc 'self'`. Sockets would be new
   infrastructure on a host that drops idle connections. Polling is the house
   pattern and already proven by EBUCHAT.
3. **Two admin roles only.** A support hire given `subadmin` would also be able
   to assign workers and touch day-to-day operations. A narrower role is safer.
4. **FAQ copy lives in three places** (app, web account, main site). A
   knowledge base in the database fixes that and is what the AI reads.
5. **Card numbers and PINs pasted into chat.** People do this. Must be scrubbed
   before storage and before anything reaches an AI provider.
6. **Internal notes leaking to customers** is the classic support-tool bug.
   Storing notes in a separate collection makes it structural, not a filter.
7. **Booking ownership is by email/phone, not an id.** Attaching a booking to a
   conversation must check it the same way `my-bookings` does, and answer
   identically whether or not the code exists (CLAUDE.md rule 7).

---

## 2. Files to reuse or modify

| Reuse | For |
|---|---|
| `middleware/auth.js` `protect` / `restrictTo` | every admin support route |
| `middleware/clientAuth.js` `protectClient`, `middleware/workerAuth.js` | customer routes |
| `utils/push.js`, `utils/email.js` | reply notifications, new-conversation alerts |
| `utils/siteConfig.js` | `LINKS.support` (and a 301 from any retired path) |
| `jobMessageController.js` view/cursor shape | message list `?after=` cursor |
| `src/useChat.ts` (app) | generalise into a polling hook both chats use |
| EBUCHAT bubbles (app `app/(client)/chat/[code].tsx`, web `account-page.js` chat view) | the support chat screen |
| `src/orderJourney.ts`-style pure modules + check scripts | the FAQ search and the redaction rules, executed by checks |
| `utils/ensure*.js` boot convention | indexes and the FAQ seed |
| `src/pushRoutes.ts` (app) | one new row: `support_message` lands on the conversation |

| Modify | Change |
|---|---|
| `app/(client)/customer-care.tsx` | becomes **EBUTECH Support** (new `support/index.tsx` + `support/[id].tsx`; the old route redirects) |
| `app/(worker)/settings.tsx` | "Chat with EBUTECH" opens the in-app chat; WhatsApp stays as a second row |
| `public/account-page.js` `#/care` | `#/support`, `#/support/:id` (old hash redirects) |
| `public/worker-dashboard.js` | the same row, in-app |
| `public/admin-dashboard.*` | a **Support** tab (section 7) |
| `views/pages/*` + `public/style.css` | a public Help Center page at `/support` on the main site |
| `routes/clientRoutes.js`, `routes/workerRoutes.js`, `routes/adminRoutes.js` | mount the new routes |
| `models/Admin.js` | add role **`support`** (if approved), backward compatible |

New files: `models/SupportConversation.js`, `SupportMessage.js`,
`SupportNote.js`, `SupportAudit.js`, `SupportArticle.js`;
`controllers/supportController.js` (customer), `adminSupportController.js`;
`utils/supportRedact.js`, `utils/supportContext.js`, `utils/supportAi.js`
(phase 5); `utils/ensureSupport.js`.

---

## 3. Schemas (Mongoose, `timestamps: true`, house conventions)

**SupportConversation**
```
customer:      { kind: 'client'|'worker', client: ObjectId<Client>?, worker: ObjectId<Worker>? }
topic:         'booking'|'payment'|'shop'|'account'|'safety'|'other'
context:       { kind: 'booking'|'order'|null, ref: String }   // tracking code / order number, ownership-checked
status:        'open'|'resolved'|'closed'
handler:       'ai'|'queue'|'agent'          // who answers next; 'agent' means AI is silent
assignedTo:    ObjectId<Admin>|null
priority:      'normal'|'high'|'urgent'      // safety and payment topics start 'high'
lastMessageAt, lastMessagePreview (80 chars, redacted), lastFrom
customerUnread, agentUnread: Number          // counters, reset by /read
escalation:    { reason, at }|null
ai:            { turns, lockUntil: Date|null }  // the takeover lock, see 6
rating:        1..5|null                     // optional, after resolution
resolvedAt, resolvedBy
indexes: {customer.client, lastMessageAt:-1}, {customer.worker, lastMessageAt:-1},
         {status, handler, priority:-1, lastMessageAt:-1}, {assignedTo, status}
```

**SupportMessage** (what the customer can see, and only that)
```
conversation: ObjectId, from: 'customer'|'agent'|'ai'|'system'
author: { admin: ObjectId?, name: String }    // agent shown by first name
body: String (max 2000, redacted before save), redacted: Boolean
clientMsgId: String                           // offline retry, idempotent
indexes: {conversation, createdAt}, unique partial {conversation, clientMsgId}
```

**SupportNote** (internal, never on a customer route; its own collection so a
filter bug cannot leak it): `conversation, admin, body, createdAt`.

**SupportAudit** (append-only; no update or delete route exists):
`conversation, actor {type: admin|system|customer, id, name}, action`
(`assigned`, `unassigned`, `took_over`, `handed_to_ai`, `priority`, `status`,
`resolved`, `reopened`, `note_added`, `viewed_payments`, `ai_escalated`),
`detail, at`.

**SupportArticle** (the FAQ and the AI's knowledge, one source)
```
slug (unique), category: 'bookings'|'payments'|'shop'|'account'|'safety'|'workers'
question, answer (plain text, short), audience: ['client','worker','public']
published: Boolean, order: Number, updatedBy: ObjectId<Admin>
```
Seeded once from today's app/web FAQ copy by `ensureSupport.js`
(insert-if-missing, never overwrite an edited article).

**Retention**: messages and conversations kept for the period in decision 5,
then removed by a TTL on `closedAt`. Audit rows kept as long as the
conversation. Notification feed keeps its existing 180 days.

**Redaction** (`utils/supportRedact.js`, pure, executed by a check): card-like
digit runs that pass Luhn, CVV/PIN/OTP/password phrases with digits, and bank
account numbers next to "PIN" are replaced with "[removed for your safety]"
before saving AND before any AI call. The customer sees a one-line notice.

---

## 4. API routes

Customer, client (`protectClient`), under `/api/client/support`; worker
(`protectWorker`) the same under `/api/worker/me/support`:

| Route | Does | Guard |
|---|---|---|
| `GET /conversations` | own list, newest first, unread counts | owner only |
| `POST /conversations` | `{topic, context?, body, clientMsgId}`; context ownership checked like `my-bookings` | owner; rate-limited |
| `GET /conversations/:id/messages?after=` | cursor list | owner, else **404** (not 403: does not confirm it exists) |
| `POST /conversations/:id/messages` | `{body, clientMsgId}`; idempotent | owner; per-customer limit |
| `POST /conversations/:id/read` | resets `customerUnread` | owner |
| `POST /conversations/:id/human` | "Talk to a person": `handler: 'queue'`, audit | owner |
| `POST /conversations/:id/resolve`, `/rate` | customer closes, optional stars | owner |

Public: `GET /api/support/articles?audience=` (published only, cacheable), for
the main site's Help Center and the apps.

Admin (`protect` + `restrictTo('admin','subadmin','support')`), under
`/api/admin/support`:

| Route | Does | Extra guard |
|---|---|---|
| `GET /conversations?view=needs|mine|unassigned|ai|resolved&q=&priority=&cursor=` | the queue | |
| `GET /conversations/:id` | transcript + notes + audit + context summary | |
| `POST /conversations/:id/messages` | agent reply; takes over from AI atomically | |
| `POST /conversations/:id/notes` | internal note | |
| `POST /conversations/:id/assign` `{admin|null}` | assign / unassign | |
| `POST /conversations/:id/takeover`, `/hand-to-ai` | handler switch, audited | |
| `PATCH /conversations/:id` `{priority, status}` | | |
| `GET /conversations/:id/context` | booking / order / payment summary, read-only | payment references masked unless `admin`; each view audited |
| `GET/POST/PATCH/DELETE /articles` | edit the knowledge base | `admin` only |
| `GET /stats` | queue counts for the tab badge | |

Nothing under support writes to a booking, order, payment, payout, wallet or
ledger. Refund and dispute requests become a link to the existing Reports
case, decided by a person as today.

---

## 5. Real-time: polling now, sockets not yet

Recommendation: **adaptive polling**, the EBUCHAT pattern, on an indexed
`?after=` cursor: 4 s while the chat is open and active, 12 s idle, paused in
the background, plus **push** for replies while the app is closed.

Why not WebSockets/SSE now: new infrastructure, a CSP change, and Render's
free plan sleeping and dropping idle connections would make them less
reliable than polling, not more. Revisit if traffic grows or the plan
changes; the API shape (cursor + push) does not change when it does.

Admin inbox: polls `GET /stats` every 15 s for the badge and the open
conversation every 4 s. New conversations and "needs a person" also email the
support address (throttled, generic subject, no customer details in the
subject line).

Push text follows CLAUDE.md rule 5: "EBUTECH Support replied", data
`{ type: 'support_message', conversationId }`. Nothing personal on a lock
screen.

---

## 6. AI assistant (phase 5, off until approved)

- **Provider**: Anthropic's Claude API, called from the backend only
  (`utils/supportAi.js`), key in Render env, never in the app or the web
  page. A small, fast model by default; the model is an env setting.
- **Knowledge**: the published `SupportArticle`s. The set is small (dozens of
  answers), so it goes into the system prompt in full, with prompt caching. No
  vector database, no separate store, no scraping.
- **Tools, read-only and scoped by the server, never by the model**:
  `my_bookings()`, `booking_status(code)`, `order_status(number)`,
  `escalate(reason)`. The server resolves "my" from the authenticated
  conversation owner and returns a fixed small projection (stage, payment
  status from the real records, ETA wording). The model never sees a query,
  never runs one, never sees another customer.
- **Hard rules, enforced in code as well as in the prompt**:
  - money, refunds, disputes, safety, complaints about a worker: escalate
    immediately; a keyword gate escalates even if the model does not;
  - never states a payment is confirmed unless the payment record says so,
    never promises a refund or a delivery date;
  - structured output `{reply, escalate, reason}`; anything else, a timeout
    (15 s) or a provider error gives a fixed safe reply and hands to a person;
  - clearly labelled "EBUTECH Assistant (AI)" in the chat.
- **Takeover lock**: the AI only answers when `handler === 'ai'`, takes
  `ai.lockUntil` atomically before calling the provider, and re-checks before
  posting. An agent's reply sets `handler: 'agent'` in the same atomic update,
  so the AI's late answer is discarded, never posted beside a human's.
- **Usage controls**: per-customer message limits, a cap on AI turns per
  conversation (then a person), and a global daily cap after which the AI
  switches itself off for the day and everything queues for the team. Token
  counts logged per conversation; message text never logged.
- **Privacy**: the redactor runs first; the model gets the customer's first
  name and the scoped tool results, not phone, email or address.

---

## 7. Admin Support Inbox and roles

A **Support** tab in `admin-dashboard`, the dashboard's own style.

- **Desktop, three panes**: queue (views: Needs a person, Mine, Unassigned, AI
  handling, Resolved; search by name, email, order number or booking code;
  priority dot) | conversation (transcript, AI turns labelled, reply box,
  Take over, Hand back to AI, Resolve) | context (customer, the linked booking
  or order with its live status, payments read-only, internal notes, audit
  trail). **Phone**: queue, then the conversation, context in a sheet.
- Internal notes are visibly different and say "Only the team sees this".
- Unread badge on the tab; a conversation is "read" for the agent who opens it.

| Can | admin | subadmin | support (new) |
|---|---|---|---|
| See and answer conversations | yes | yes | yes |
| Assign, take over, resolve, notes | yes | yes | yes |
| Full payment references | yes | masked | masked |
| Edit the knowledge base | yes | no | no |
| Turn the AI on/off, set caps | yes | no | no |
| Rest of the dashboard | yes | as today | **Support tab only** |

---

## 8. Migration, testing, deployment

**Migration**: new collections only. Indexes and the FAQ seed by
`utils/ensureSupport.js` at boot (insert-if-missing). The `support` role is an
enum addition; existing admins are unchanged. Nothing destructive; nothing to
run by hand.

**Tests** (check scripts, the repo's convention, against the local replica
set; each one also broken on purpose to prove it notices):
ownership (client A gets 404 on B's conversation; a worker cannot reach a
client's; a booking code that is not yours attaches nothing and answers the
same as one that does not exist); internal notes never in any customer
payload, and no customer controller imports `SupportNote`; agent takeover
beats a concurrent AI turn; redaction (Luhn card numbers, PINs, OTPs); rate
limits; role masking; audit rows written and no route mutates them; AI
failure modes against a stub provider (timeout, malformed output, provider
down, daily cap, keyword escalation). App and web: the usual checks plus
renders at 390 and 320 wide, both themes.

**Deployment order**: backend (inert until used) > admin inbox > web account
and main-site Help Center > app release. A `features.support` flag in
`/api/app-config` lets the app show the chat only when the server has it. AI
last, with `SUPPORT_AI_ENABLED` unset (off) until the owner approves.

---

## 9. External services, environment, costs

| Item | Needed for | Cost |
|---|---|---|
| MongoDB (existing) | everything | no change; a few small collections |
| Brevo email (existing) | team alerts | within current use |
| Expo push (existing) | reply notifications | free |
| Render | hosting | free works; **Starter (paid, monthly)** removes cold starts, recommended for live chat; see Render's pricing page |
| Anthropic Claude API | phase 5 only | pay per use; small per conversation with a small model; a hard daily cap env bounds it; see Anthropic's pricing page |

New env (names only; values set in Render, never committed):
`SUPPORT_EMAIL` (where team alerts go), `SUPPORT_HOURS` (e.g. `08:00-20:00`,
Africa/Lagos), and for phase 5 `ANTHROPIC_API_KEY`, `SUPPORT_AI_ENABLED`,
`SUPPORT_AI_MODEL`, `SUPPORT_AI_DAILY_CAP`, `SUPPORT_AI_MAX_TURNS`.

---

## 10. Decisions for the owner

1. **Who answers, and when?** Sets "We usually reply within …" and what
   happens out of hours.
2. **A new `support` role** for support staff (recommended), or use subadmins.
3. **Main website guests**: Help Center public; chat needs sign-in, with
   WhatsApp for guests (recommended), or a guest chat by email.
4. **Workers in phase 1** (recommended: yes, same system, their own FAQ).
5. **How long to keep conversations**: 24 months (recommended), then removed.
6. **Render plan**: stay free (cold starts) or move to Starter.
7. **AI**: Anthropic Claude via the backend, built behind a switch, turned on
   only when you approve and the key is in Render. AI replies labelled.

## Build order once approved

1. Backend core: models, customer and admin routes, redaction, audit, push,
   seed, checks.
2. Admin Support tab.
3. Web account `#/support`, main-site `/support` Help Center, worker web.
4. App: client Support + chat, worker in-app chat.
5. AI behind the switch, tested against a stub provider; on when approved.
