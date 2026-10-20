// utils/supportAssistant.js
// EBUTECH Assistant: the first reply in an EBUTECH Support conversation.
//
// THREE ENGINES, chosen by what is configured, best first:
//   claude   ANTHROPIC_API_KEY is set           (the official Anthropic SDK)
//   groq     GROQ_API_KEY is set                (Groq's own HTTP API, free tier)
//   faq      neither                            (built in, costs nothing)
// SUPPORT_AI=off forces the built-in FAQ assistant whatever keys exist. So
// the owner turns the AI on by adding a key in Render, and off by setting
// SUPPORT_AI=off; no deploy either way.
//
// WHAT NONE OF THEM CAN DO, enforced here in code and not only in a prompt:
//   · answer a money, refund, dispute, fraud or safety message. Those never
//     reach an engine: utils/supportKnowledge.needsPerson runs first and the
//     conversation goes straight to a person;
//   · read anything but THIS customer's own bookings and orders, through
//     three fixed, read-only lookups (utils/supportContext.js);
//   · change anything. There is no tool that writes;
//   · promise a refund or say it did something. A reply that does is
//     replaced with a hand-over to a person.
// Any engine error, timeout or odd output falls back to the FAQ engine for
// that turn, and an answer it cannot find goes to a person.

'use strict';

const logger = require('./logger');
const { searchArticles, needsPerson, hours } = require('./supportKnowledge');
const { recentFor, resolveContext } = require('./supportContext');

const TIMEOUT_MS = 20000;

/* ── Which engine ────────────────────────────────────────────────────── */

function engine() {
  const off = String(process.env.SUPPORT_AI || '').trim().toLowerCase();
  if (off === 'off' || off === 'false' || off === '0') return 'faq';
  if (process.env.ANTHROPIC_API_KEY) return 'claude';
  if (process.env.GROQ_API_KEY) return 'groq';
  return 'faq';
}

/** Turns the AI engines may take in a day before everything goes to the FAQ engine. */
function dailyCap() {
  const n = Number(process.env.SUPPORT_AI_DAILY_CAP);
  return Number.isFinite(n) && n > 0 ? n : 500;
}

/** Assistant turns in one conversation before it is handed to a person. */
function maxTurns() {
  const n = Number(process.env.SUPPORT_AI_MAX_TURNS);
  return Number.isFinite(n) && n > 0 ? n : 8;
}

/* The day's AI usage, counted from the messages themselves the first time it
   is asked for after a restart, so a redeploy does not reset the cap. */
let usage = { day: '', count: 0, seeded: false };
async function aiTurnsToday() {
  const day = new Date().toISOString().slice(0, 10);
  if (usage.day !== day) usage = { day, count: 0, seeded: false };
  if (!usage.seeded) {
    try {
      const SupportMessage = require('../models/SupportMessage');
      usage.count = await SupportMessage.countDocuments({
        from: 'ai', via: { $in: ['claude', 'groq'] }, createdAt: { $gte: new Date(`${day}T00:00:00Z`) },
      });
    } catch (e) { /* count from zero */ }
    usage.seeded = true;
  }
  return usage.count;
}
function countAiTurn() { usage.count += 1; }

/* ── Words ───────────────────────────────────────────────────────────── */

const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || '';

function handoffLine(reason) {
  const line = hours().line;
  if (reason === 'safety' || reason === 'fraud') {
    return `I've passed this to our team as urgent. A team member will reply here. ${line} If you are in danger now, call the police on 112.`;
  }
  if (reason === 'no_answer') return `I couldn't find the answer to that, so I've passed it to our team. A team member will reply here. ${line}`;
  return `I've passed this to our team. A team member will reply here. ${line}`;
}

/** Quick replies offered under an answer. Each is sent as an ordinary message. */
const AFTER_ANSWER = ['That helped', 'Ask a team member'];
const HELPED = /^\s*(that helped|thanks?|thank you|ok(ay)?|great|perfect|solved|done)\b/i;

/* Replies no engine may send: a promise only a person can make, or a claim
   to have done something the assistant cannot do. */
const FORBIDDEN = [
  /\brefund\w*\b[^.]{0,40}\b(approved|processed|on (its|the) way|granted|initiated|issued)\b/i,
  /\b(i|we)('ve| have| will|'ll)\s+(refund\w*|revers\w*|cancel\w*|credit\w*|chang\w*|updat\w*|resolv\w*)\b/i,
  /\b(guarantee|promise)\b/i,
];

function statusLine(s) {
  if (!s) return '';
  const bits = [`${s.kind === 'order' ? 'Order' : 'Booking'} ${s.ref}: ${s.status}.`];
  if (s.kind === 'order' && s.tracking) bits.push(s.tracking.replace(/\.?$/, '.'));
  if (s.kind === 'booking' && s.professional && ['assigned', 'en_route', 'arrived', 'in_progress'].includes(s.stage)) {
    bits.push(`Your professional is ${s.professional}.`);
  }
  return bits.join(' ');
}

/* ── The FAQ engine (free, always available) ─────────────────────────── */

async function faqTurn({ text, conversation, customer, articles, context, aiFailed = false }) {
  const name = firstName(customer.name);
  if (HELPED.test(text) && text.trim().split(/\s+/).length <= 4) {
    return { body: `Glad that helped${name ? `, ${name}` : ''}. Anything else, just ask here.`, actions: [] };
  }
  const found = searchArticles(articles, text, { limit: 2, min: 3 });

  // "Where is my order?" with an order attached, or only one recent: say
  // where it is, from the record.
  const asksStatus = /\b(where|status|track\w*|update|progress|arriv\w*|when|deliver\w*)\b/i.test(text);
  let status = '';
  if (asksStatus) {
    if (context) status = statusLine(context);
    else {
      const recent = await recentFor(customer.ref, 3).catch(() => null);
      const wantsOrder = /\b(order|deliver\w*|ship\w*|parcel|package|tank|product)\b/i.test(text);
      // "My order" is often a booking: a customer with no store order but a
      // booking means the booking.
      const pick = recent && (wantsOrder ? (recent.orders[0] || recent.bookings[0]) : (recent.bookings[0] || recent.orders[0]));
      if (pick) status = statusLine(pick);
    }
  }

  if (!found.length && !status) {
    const words = text.trim().split(/\s+/).length;
    if (words <= 3) {
      return {
        body: `Hi${name ? ` ${name}` : ''}. Tell me in a few words what you need help with, or pick one below.`,
        actions: customer.kind === 'worker'
          ? ['When do I get paid?', 'How do I get jobs?', 'Ask a team member']
          : ['Where is my order?', 'How do I pay?', 'How do I book a professional?', 'Ask a team member'],
      };
    }
    /* THE AI FAILED, so this is not a real "no answer": keep the chat. A
       hand-over here passed the conversation to the team because Groq was
       down for a moment, and a chat waiting for the team gets no more
       assistant replies, so the assistant went silent for good. */
    if (aiFailed) {
      return {
        body: 'I can\'t answer that one right now. Ask me again in a moment, or ask a team member.',
        actions: ['Ask a team member'],
      };
    }
    return { handoff: { reason: 'no_answer', priority: 'normal' }, body: handoffLine('no_answer') };
  }
  return {
    body: status || (found.length > 1 ? 'Here is what I found.' : 'Here is the answer.'),
    articles: found.map((r) => ({ slug: r.article.slug, question: r.article.question, answer: r.article.answer })),
    actions: AFTER_ANSWER,
  };
}

/* ── The AI engines ──────────────────────────────────────────────────── */

const TOOLS = [
  {
    name: 'my_recent_activity',
    description: "The customer's five most recent bookings and shop orders, with their current status read from EBUTECH's records.",
    input_schema: { type: 'object', properties: {}, additionalProperties: false, required: [] },
  },
  {
    name: 'booking_status',
    description: "One of the customer's own bookings by its code (looks like EBU-XXXXXX). Returns null if it is not theirs.",
    input_schema: { type: 'object', properties: { code: { type: 'string' } }, additionalProperties: false, required: ['code'] },
  },
  {
    name: 'order_status',
    description: "One of the customer's own shop orders by its number (looks like EBS-XXXXXX). Returns null if it is not theirs.",
    input_schema: { type: 'object', properties: { number: { type: 'string' } }, additionalProperties: false, required: ['number'] },
  },
  {
    name: 'hand_to_person',
    description: 'Pass the conversation to a person on the EBUTECH team. Use it whenever the knowledge does not answer the question, the customer asks for a person, or the message is about a payment problem, a refund, a dispute, a complaint, fraud or safety.',
    input_schema: {
      type: 'object',
      properties: {
        reason: { type: 'string', enum: ['no_answer', 'asked_for_person', 'payment_problem', 'refund', 'complaint', 'fraud', 'safety', 'other'] },
      },
      additionalProperties: false,
      required: ['reason'],
    },
  },
];

function knowledgeText(articles) {
  const by = {};
  for (const a of articles) (by[a.category] = by[a.category] || []).push(a);
  return Object.keys(by).sort().map((cat) => `## ${cat}\n` + by[cat]
    .map((a) => `Q: ${a.question}\nA: ${a.answer}`).join('\n\n')).join('\n\n');
}

/* The cached half of the instructions: identical for every conversation with
   the same knowledge, so it is the prefix the API can reuse. */
function stableSystem(articles) {
  return [
    'You are EBUTECH Assistant, the first reply in EBUTECH Support inside the EBUTECH app and website.',
    'EBUTECH is a Nigerian company: a marketplace for verified skilled services (electricians, plumbers, cleaners, technicians and more) and a shop for products EBUTECH makes, such as solar power tanks.',
    '',
    'How you answer:',
    '- Use only the EBUTECH knowledge below and the results of your tools. If they do not answer the question, call hand_to_person with reason no_answer. Never guess a policy, a price, a fee, a date or a time.',
    '- You can read the customer\'s own bookings and orders with the tools, and say what the record shows ("Your order shows as on its way"). You cannot change anything: no cancelling, refunding, rebooking or editing. Say how the customer does it in the app, or hand to a person.',
    '- Never say a payment is confirmed unless a tool result says Paid. Never promise a refund, a reversal, compensation or a delivery date.',
    '- A payment that went wrong, a refund, a dispute, a complaint about a professional, fraud, or anything about someone\'s safety: call hand_to_person at once with the matching reason.',
    '- If the customer asks for a person or a team member at any point, call hand_to_person with reason asked_for_person.',
    '- Call the EBUTECH staff "a team member" or "our team", never "a person".',
    '- Never ask for a card number, PIN, password or one-time code. If the customer shares one, tell them not to share it, and carry on.',
    '- Write like a helpful person at EBUTECH: plain words, one to three short sentences, steps only when they help. No emoji. Never use an em dash; use a full stop or a comma.',
    '',
    '# EBUTECH knowledge',
    knowledgeText(articles),
  ].join('\n');
}

function liveSystem(customer, context) {
  const h = hours();
  const lines = [
    `The customer is ${customer.kind === 'worker' ? 'an EBUTECH professional (a worker)' : 'an EBUTECH client'}. Their first name is ${firstName(customer.name) || 'not known'}.`,
    `Team hours: ${h.window}, Monday to Saturday, Lagos time. Right now: ${h.open ? 'the team is in' : 'the team is away'}.`,
  ];
  if (context) lines.push(`This conversation is about ${context.kind} ${context.ref}. Its record says: ${JSON.stringify(context)}`);
  return lines.join('\n');
}

/** Run a read-only tool for THIS customer. The model chooses; the server scopes. */
async function runTool(name, input, customer) {
  if (name === 'my_recent_activity') return recentFor(customer.ref, 5);
  if (name === 'booking_status') return resolveContext(customer.ref, 'booking', input && input.code);
  if (name === 'order_status') return resolveContext(customer.ref, 'order', input && input.number);
  return { error: 'unknown tool' };
}

/** The conversation as the model sees it: the last 20 turns, oldest first. */
function transcript(history) {
  const out = [];
  for (const m of history.slice(-20)) {
    if (m.from === 'customer') out.push({ role: 'user', content: m.body || '(empty)' });
    else if (m.from === 'ai' || m.from === 'agent') {
      const extra = (m.articles || []).map((a) => `\n[${a.question}] ${a.answer}`).join('');
      out.push({ role: 'assistant', content: `${m.from === 'agent' ? `(EBUTECH team, ${m.author && m.author.name ? m.author.name : 'staff'}) ` : ''}${m.body || ''}${extra}` || '(empty)' });
    }
  }
  // The API wants the first turn from the user.
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

async function claudeTurn({ customer, articles, history, context }) {
  const { Anthropic } = require('@anthropic-ai/sdk');
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: TIMEOUT_MS, maxRetries: 1 });
  const model = process.env.SUPPORT_CLAUDE_MODEL || 'claude-opus-5-5';
  /* Server-side refusal fallback on the models that take it; on the others a
     refusal simply goes to a person, below. */
  const withFallback = /^claude-(opus-5-5|opus-5|fable-5-1|sonnet-5-5)$/.test(model);
  const messages = transcript(history);
  const tools = TOOLS.map((t) => ({ ...t, strict: true }));
  const system = [
    { type: 'text', text: stableSystem(articles), cache_control: { type: 'ephemeral' } },
    { type: 'text', text: liveSystem(customer, context) },
  ];
  let inputTokens = 0;
  let outputTokens = 0;

  for (let i = 0; i < 4; i += 1) {
    const params = { model, max_tokens: 4096, system, tools, messages };
    // Effort is the depth control on current models; a short support reply
    // does not need much of it. Older Haiku models reject the parameter.
    if (!/haiku-4/.test(model)) params.output_config = { effort: 'low' };
    const res = withFallback
      ? await client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
      : await client.messages.create(params);
    inputTokens += (res.usage && res.usage.input_tokens) || 0;
    outputTokens += (res.usage && res.usage.output_tokens) || 0;

    if (res.stop_reason === 'refusal') {
      return { handoff: { reason: 'other', priority: 'normal' }, body: handoffLine('other'), inputTokens, outputTokens };
    }
    const uses = res.content.filter((b) => b.type === 'tool_use');
    const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    const hand = uses.find((u) => u.name === 'hand_to_person');
    if (hand) {
      const reason = (hand.input && hand.input.reason) || 'other';
      return { handoff: { reason, priority: ['fraud', 'safety'].includes(reason) ? 'urgent' : ['refund', 'payment_problem', 'complaint'].includes(reason) ? 'high' : 'normal' },
        body: handoffLine(reason), inputTokens, outputTokens };
    }
    if (res.stop_reason !== 'tool_use' || !uses.length) {
      if (res.stop_reason === 'max_tokens' || !text) throw new Error(`claude: no usable reply (${res.stop_reason})`);
      return { body: text, inputTokens, outputTokens };
    }
    // Append the whole assistant turn unchanged, then every result in ONE
    // user message.
    messages.push({ role: 'assistant', content: res.content });
    const results = [];
    for (const u of uses) {
      const out = await runTool(u.name, u.input, customer).catch(() => ({ error: 'lookup failed' }));
      results.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out == null ? null : out) });
    }
    messages.push({ role: 'user', content: results });
  }
  throw new Error('claude: too many tool rounds');
}

/* ── Which Groq model ─────────────────────────────────────────────────
   ASKED, NOT HARDCODED. The first version named llama-3.3-70b-versatile, and
   when Groq retired it every request came back 404 model_not_found: the
   assistant fell to the FAQ answers and then handed the chat to the team.
   Groq's list of models is an API call, so the server asks which exist and
   takes the first of these that does (smallest that reliably calls the
   order and booking lookups first, so the free tier lasts longest), or any
   chat model at all if none of them is there any more. SUPPORT_GROQ_MODEL
   still wins when it is set and exists. The answer is kept for six hours and
   forgotten on a 404, so a retirement mid-day costs one failed turn. */
const GROQ_PREFERENCE = [
  'openai/gpt-oss-20b',
  'llama-3.1-8b-instant',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'qwen/qwen3-32b',
  'openai/gpt-oss-120b',
  'llama-3.3-70b-versatile',
];
const NOT_CHAT = /whisper|tts|guard|embed|distil|playai|orpheus|compound|allam|safeguard/i;
let groqPick = { model: '', at: 0 };

async function groqModel() {
  if (groqPick.model && Date.now() - groqPick.at < 6 * 3600 * 1000) return groqPick.model;
  let ids = [];
  try {
    const res = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      const d = await res.json();
      ids = (d.data || []).filter((m) => m && m.id && m.active !== false).map((m) => m.id);
    }
  } catch (e) { /* the list is unreachable: fall through to the preference */ }
  const wanted = String(process.env.SUPPORT_GROQ_MODEL || '').trim();
  const pick = !ids.length ? (wanted || GROQ_PREFERENCE[0])
    : (wanted && ids.includes(wanted) ? wanted
      : GROQ_PREFERENCE.find((m) => ids.includes(m)) || ids.find((m) => !NOT_CHAT.test(m)) || ids[0]);
  if (wanted && ids.length && pick !== wanted) logger.warn(`SUPPORT_GROQ_MODEL ${wanted} is not on Groq; using ${pick}`);
  if (pick !== groqPick.model) logger.info(`Support assistant: Groq model ${pick}`);
  groqPick = { model: pick, at: Date.now() };
  return pick;
}

async function groqTurn({ customer, articles, history, context }) {
  let model = await groqModel();
  const messages = [
    { role: 'system', content: `${stableSystem(articles)}\n\n${liveSystem(customer, context)}` },
    ...transcript(history),
  ];
  const tools = TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  let inputTokens = 0;
  let outputTokens = 0;
  let repicked = false;

  for (let i = 0; i < 4; i += 1) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let data;
    try {
      const body = { model, messages, tools, tool_choice: 'auto', temperature: 0.2, max_tokens: 1200 };
      // The gpt-oss models think before they answer; low keeps that short
      // (fewer tokens, so the free tier lasts) and leaves room for the reply.
      if (/^openai\/gpt-oss/.test(model)) body.reasoning_effort = 'low';
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (res.status === 404 && !repicked) {
        // Retired since it was picked: forget it, ask again, try ONCE more.
        repicked = true;
        groqPick = { model: '', at: 0 };
        model = await groqModel();
        i -= 1; // this round does not count
        continue;
      }
      if (!res.ok) throw new Error(`groq: HTTP ${res.status}`);
      data = await res.json();
    } finally {
      clearTimeout(timer);
    }
    inputTokens += (data.usage && data.usage.prompt_tokens) || 0;
    outputTokens += (data.usage && data.usage.completion_tokens) || 0;
    const msg = data.choices && data.choices[0] && data.choices[0].message;
    if (!msg) throw new Error('groq: empty response');
    const calls = msg.tool_calls || [];
    const hand = calls.find((c) => c.function && c.function.name === 'hand_to_person');
    if (hand) {
      let reason = 'other';
      try { reason = JSON.parse(hand.function.arguments || '{}').reason || 'other'; } catch (e) { /* other */ }
      return { handoff: { reason, priority: ['fraud', 'safety'].includes(reason) ? 'urgent' : ['refund', 'payment_problem', 'complaint'].includes(reason) ? 'high' : 'normal' },
        body: handoffLine(reason), inputTokens, outputTokens };
    }
    if (!calls.length) {
      const text = String(msg.content || '').trim();
      if (!text) throw new Error('groq: no text');
      return { body: text, inputTokens, outputTokens };
    }
    messages.push({ role: 'assistant', content: msg.content || '', tool_calls: calls });
    for (const c of calls) {
      let args = {};
      try { args = JSON.parse(c.function.arguments || '{}'); } catch (e) { /* empty */ }
      const out = await runTool(c.function.name, args, customer).catch(() => ({ error: 'lookup failed' }));
      messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(out == null ? null : out) });
    }
  }
  throw new Error('groq: too many tool rounds');
}

/* ── One turn ────────────────────────────────────────────────────────── */

/**
 * Decide the assistant's reply to the customer's latest message.
 *
 * `customer` is { kind, name, ref } where `ref` is what supportContext takes
 * ({ kind, client } or { kind, worker }). Returns one of:
 *   { body, articles?, actions?, via }                         an answer
 *   { handoff: { reason, priority }, body, via }               to a person
 */
async function reply({ text, conversation, customer, articles, history }) {
  // 1. The gate no engine can argue with.
  const gate = needsPerson(text);
  if (gate) return { handoff: gate, body: handoffLine(gate.reason), via: 'rules' };

  // 2. Too many turns without a person: hand over.
  if ((conversation.ai && conversation.ai.turns || 0) >= maxTurns()) {
    return { handoff: { reason: 'long_conversation', priority: 'normal' }, body: handoffLine('other'), via: 'rules' };
  }

  const ctx = conversation.context && conversation.context.kind
    ? await resolveContext(customer.ref, conversation.context.kind, conversation.context.ref).catch(() => null)
    : null;

  // 3. An AI engine, inside the day's cap; the FAQ engine otherwise or on any failure.
  let which = engine();
  if (which !== 'faq' && (await aiTurnsToday()) >= dailyCap()) which = 'faq';
  let aiFailed = false;
  if (which !== 'faq') {
    try {
      const out = which === 'claude'
        ? await claudeTurn({ customer, articles, history, context: ctx })
        : await groqTurn({ customer, articles, history, context: ctx });
      countAiTurn();
      if (!out.handoff && FORBIDDEN.some((re) => re.test(out.body))) {
        return { handoff: { reason: 'needs_check', priority: 'normal' }, body: handoffLine('other'), via: which,
          inputTokens: out.inputTokens, outputTokens: out.outputTokens };
      }
      return { ...out, actions: out.handoff ? [] : ['Ask a team member'], via: which };
    } catch (e) {
      // The message never goes in the log; the failure does.
      logger.warn(`Support assistant (${which}) failed, using the FAQ assistant: ${e.message}`);
      aiFailed = true;
    }
  }
  const out = await faqTurn({ text, conversation, customer, articles, context: ctx, aiFailed });
  return { ...out, via: 'faq' };
}

/** Tests only: forget the Groq model picked, as a restart would. */
function resetGroqModel() { groqPick = { model: '', at: 0 }; }

module.exports = { reply, engine, handoffLine, statusLine, TOOLS, stableSystem, transcript, FORBIDDEN, faqTurn, groqModel, resetGroqModel };
