// Token gateway: an OpenAI-compatible proxy in front of OpenRouter.
// Agents point their base URL at  http://<rbbrowser>/llm/<agent-name>/v1  and keep using their own OpenRouter key.
// It logs tokens and cost per agent, enforces daily budgets, improves prompt-cache hits and answers exact repeats from memory.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const config = require('./config');

const G = {
  upstream: (process.env.LLM_UPSTREAM || 'https://openrouter.ai/api/v1').replace(/\/$/, ''),
  // "meera:2,chanakya:1.5,*:1" = USD per agent per day; "*" applies to agents not listed. Empty = no limits.
  budgets: Object.fromEntries((process.env.LLM_BUDGETS || '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => { const [a, v] = x.split(':'); return [a.trim().toLowerCase(), parseFloat(v)]; })),
  totalBudget: parseFloat(process.env.LLM_DAILY_BUDGET || '0'), // USD across all agents, 0 = none
  stickyCache: process.env.LLM_STICKY_CACHE !== 'false',
  autoCacheAnthropic: process.env.LLM_AUTO_CACHE !== 'false',
  dedupeTtlSec: parseInt(process.env.LLM_DEDUPE_TTL_SEC || '120', 10),
  logBodies: false,
};
const DIR = path.join(config.dataDir, 'llm');
fs.mkdirSync(DIR, { recursive: true });

// Budgets reset at local midnight (default India, UTC+5:30)
const TZ_MIN = parseInt(process.env.LLM_TZ_OFFSET_MIN || '330', 10);
const day = (d = new Date()) => new Date(d.getTime() + TZ_MIN * 60000).toISOString().slice(0, 10);
const usageFile = (d) => path.join(DIR, `usage-${d}.ndjson`);

// ---------- today's spend (for budgets) ----------
let spend = { day: day(), byAgent: {}, total: 0 };
function loadToday() {
  spend = { day: day(), byAgent: {}, total: 0 };
  try {
    for (const l of fs.readFileSync(usageFile(spend.day), 'utf8').split('\n')) {
      if (!l) continue;
      const e = JSON.parse(l);
      if (typeof e.cost === 'number') { spend.byAgent[e.agent] = (spend.byAgent[e.agent] || 0) + e.cost; spend.total += e.cost; }
    }
  } catch (_) {}
}
loadToday();
function record(e) {
  if (spend.day !== day()) loadToday();
  fs.appendFile(usageFile(spend.day), JSON.stringify(e) + '\n', () => {});
  if (typeof e.cost === 'number') { spend.byAgent[e.agent] = (spend.byAgent[e.agent] || 0) + e.cost; spend.total += e.cost; }
}
function budgetFor(agent) {
  if (agent in G.budgets) return G.budgets[agent];
  if ('*' in G.budgets) return G.budgets['*'];
  return 0;
}
function overBudget(agent) {
  if (spend.day !== day()) loadToday();
  const b = budgetFor(agent);
  if (b > 0 && (spend.byAgent[agent] || 0) >= b) return `daily budget for "${agent}" reached ($${(spend.byAgent[agent] || 0).toFixed(3)} of $${b})`;
  if (G.totalBudget > 0 && spend.total >= G.totalBudget) return `total daily budget reached ($${spend.total.toFixed(3)} of $${G.totalBudget})`;
  return null;
}

// ---------- exact-repeat cache ----------
const dedupe = new Map(); // key -> { at, status, headers, body (string), usage }
function dedupeGet(k) {
  const v = dedupe.get(k);
  if (!v) return null;
  if (Date.now() - v.at > G.dedupeTtlSec * 1000) { dedupe.delete(k); return null; }
  return v;
}
function dedupeSet(k, v) {
  dedupe.set(k, { ...v, at: Date.now() });
  if (dedupe.size > 300) dedupe.delete(dedupe.keys().next().value);
}

// ---------- request shaping ----------
function shape(agent, body) {
  const notes = [];
  if (!body || typeof body !== 'object' || !Array.isArray(body.messages)) return notes;
  const model = String(body.model || '');
  // Keep each agent on the same provider so its long, repeated prompt prefix stays cached
  if (G.stickyCache && !body.prompt_cache_key && !body.session_id) { body.prompt_cache_key = `rbgate-${agent}`; notes.push('sticky'); }
  // Anthropic models only cache when asked; enable automatic caching unless the caller already set breakpoints
  if (G.autoCacheAnthropic && /^anthropic\//.test(model) && !JSON.stringify(body).includes('"cache_control"')) {
    body.cache_control = { type: 'ephemeral' };
    notes.push('auto-cache');
  }
  // Ask OpenRouter to include usage (incl. cost) in streamed responses too
  if (body.stream) body.stream_options = { ...(body.stream_options || {}), include_usage: true };
  body.usage = { ...(body.usage || {}), include: true };
  return notes;
}

function usageOf(u) {
  if (!u) return {};
  return {
    prompt: u.prompt_tokens ?? u.input_tokens ?? null,
    completion: u.completion_tokens ?? u.output_tokens ?? null,
    cached: u.prompt_tokens_details?.cached_tokens ?? 0,
    cacheWrite: u.prompt_tokens_details?.cache_write_tokens ?? 0,
    reasoning: u.completion_tokens_details?.reasoning_tokens ?? 0,
    cost: typeof u.cost === 'number' ? u.cost : null,
  };
}

function openaiError(res, status, message, type = 'rbgate_error') {
  res.status(status).json({ error: { message, type, code: status } });
}

// ---------- which agent is calling? ----------
// Path /llm/<agent>/v1 or header x-rbgate-agent win. With one shared address (/llm/openclaw/v1) we look at what the
// client sends (session ids, user, metadata, headers) for an agent name. Known names come from LLM_AGENT_NAMES.
const KNOWN = (process.env.LLM_AGENT_NAMES || 'main,meera,chanakya,valmiki,krishna,claude,gemini,sahadev,kabir').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
const GENERIC = new Set(['openclaw', 'default', 'shared', 'unknown', 'agent']);
function detectAgent(req, body) {
  const hdr = req.headers['x-rbgate-agent'];
  if (hdr) return String(hdr);
  const p = String(req.params.agent || '').toLowerCase();
  if (p && !GENERIC.has(p)) return p;
  const hay = [
    body?.user, body?.session_id, body?.prompt_cache_key, body?.metadata && JSON.stringify(body.metadata),
    req.headers['x-openclaw-agent'], req.headers['x-openclaw-session'], req.headers['x-session-id'], req.headers['x-title'],
  ].filter(Boolean).map((x) => String(x).toLowerCase()).join(' | ');
  const m = hay.match(/agent[:/_=\s-]+([a-z0-9_-]{2,40})/);
  if (m && !GENERIC.has(m[1])) return m[1];
  for (const k of KNOWN) if (new RegExp(`(^|[^a-z0-9])${k}([^a-z0-9]|$)`).test(hay)) return k;
  return p || 'unknown';
}
// Last requests' metadata (no message content, no keys) to see what a client sends: GET /v1/llm/debug
const debugLog = [];
function remember(req, body, agent) {
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !/authorization|cookie|api-key/i.test(k)));
  const top = body && typeof body === 'object' ? Object.fromEntries(Object.entries(body).filter(([k]) => !['messages', 'input', 'tools', 'prompt', 'system'].includes(k)).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 200) : v])) : null;
  debugLog.unshift({ t: new Date().toISOString(), path: req.originalUrl, agent, headers, body: top, messages: Array.isArray(body?.messages) ? body.messages.length : null });
  debugLog.length = Math.min(debugLog.length, 20);
}

// ---------- proxy ----------
const router = express.Router();
router.all('/:agent/v1/*', async (req, res) => {
  const agent = String(detectAgent(req, req.body)).toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40) || 'unknown';
  remember(req, req.body, agent);
  const sub = req.params[0];
  const auth = req.headers.authorization;
  if (!auth) return openaiError(res, 401, 'missing Authorization header (send your OpenRouter key as Bearer)');
  const isChat = req.method === 'POST' && /^(chat\/completions|completions|responses|messages)$/.test(sub);

  if (isChat) {
    const why = overBudget(agent);
    if (why) {
      record({ t: Date.now(), agent, model: req.body?.model, status: 429, blocked: 'budget' });
      return openaiError(res, 429, 'rbgate: ' + why + '. Resets at midnight (local time). Ask Rakesh to raise the limit if this is important.', 'budget_exceeded');
    }
  }

  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : (req.body && typeof req.body === 'object' ? req.body : {});
  const notes = isChat && /completions$/.test(sub) ? shape(agent, body) : [];
  const payload = body === undefined ? undefined : JSON.stringify(body);

  // Exact repeats (same agent, same full request) within the TTL are answered from memory
  const key = isChat && G.dedupeTtlSec > 0 && req.headers['x-rbgate-no-cache'] === undefined ? crypto.createHash('sha256').update(agent + '\n' + sub + '\n' + payload).digest('hex') : null;
  if (key) {
    const hit = dedupeGet(key);
    if (hit) {
      record({ t: Date.now(), agent, model: body.model, status: hit.status, localCacheHit: true, prompt: 0, completion: 0, cost: 0, savedCost: hit.usage?.cost ?? null, savedPrompt: hit.usage?.prompt ?? null });
      res.status(hit.status);
      res.setHeader('content-type', hit.contentType);
      res.setHeader('x-rbgate-cache', 'hit');
      return res.end(hit.body);
    }
  }

  const started = Date.now();
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  let up;
  try {
    const headers = { authorization: auth, 'content-type': 'application/json' };
    for (const h of ['http-referer', 'x-title', 'x-openrouter-title', 'accept']) if (req.headers[h]) headers[h] = req.headers[h];
    if (!headers['x-title']) headers['x-title'] = `rbgate:${agent}`;
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    up = await fetch(`${G.upstream}/${sub}${qs}`, { method: req.method, headers, body: payload, signal: ac.signal });
  } catch (e) {
    record({ t: Date.now(), agent, model: body?.model, status: 502, error: e.message });
    return openaiError(res, 502, 'rbgate: upstream unreachable: ' + e.message);
  }

  const ct = up.headers.get('content-type') || 'application/json';
  res.status(up.status);
  res.setHeader('content-type', ct);
  res.setHeader('x-rbgate', notes.join(',') || 'pass');

  if (/text\/event-stream/.test(ct) && up.body) {
    // Stream through, watching for the usage chunk at the end
    res.setHeader('cache-control', 'no-cache');
    res.flushHeaders?.();
    const dec = new TextDecoder();
    let buf = '';
    let usage = null;
    let model = body?.model;
    let all = key ? [] : null;
    try {
      for await (const chunk of up.body) {
        res.write(chunk);
        const s = dec.decode(chunk, { stream: true });
        if (all) { all.push(s); if (all.length > 20000) all = null; }
        buf += s;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          const d = line.slice(5).trim();
          if (d === '[DONE]') continue;
          try { const j = JSON.parse(d); if (j.usage) usage = j.usage; if (j.model) model = j.model; } catch (_) {}
        }
      }
    } catch (_) { /* client went away */ }
    res.end();
    const u = usageOf(usage);
    record({ t: Date.now(), agent, model, status: up.status, ms: Date.now() - started, stream: true, notes, ...u });
    if (key && all && up.status === 200) dedupeSet(key, { status: 200, contentType: ct, body: all.join(''), usage: u });
    return;
  }

  const text = await up.text();
  res.end(text);
  let j = null;
  try { j = JSON.parse(text); } catch (_) {}
  if (isChat) {
    const u = usageOf(j?.usage);
    record({ t: Date.now(), agent, model: j?.model || body?.model, status: up.status, ms: Date.now() - started, notes, ...u, ...(up.status >= 400 ? { error: (j?.error?.message || text).slice(0, 300) } : {}) });
    if (key && up.status === 200) dedupeSet(key, { status: 200, contentType: ct, body: text, usage: u });
  }
});

// ---------- usage report ----------
function report(days = 7) {
  const rows = [];
  for (let i = 0; i < Math.min(days, 60); i++) {
    const d = day(new Date(Date.now() - i * 86400000));
    try { for (const l of fs.readFileSync(usageFile(d), 'utf8').split('\n')) if (l) rows.push({ ...JSON.parse(l), day: d }); } catch (_) {}
  }
  const agg = (keyFn) => {
    const m = {};
    for (const r of rows) {
      const k = keyFn(r);
      const a = (m[k] ||= { calls: 0, prompt: 0, completion: 0, cached: 0, cost: 0, localHits: 0, savedCost: 0, blocked: 0, errors: 0, maxPrompt: 0 });
      a.calls++;
      a.prompt += r.prompt || 0;
      a.completion += r.completion || 0;
      a.cached += r.cached || 0;
      a.cost += r.cost || 0;
      a.maxPrompt = Math.max(a.maxPrompt, r.prompt || 0);
      if (r.localCacheHit) { a.localHits++; a.savedCost += r.savedCost || 0; }
      if (r.blocked) a.blocked++;
      if (r.status >= 400 && !r.blocked) a.errors++;
    }
    for (const a of Object.values(m)) {
      a.avgPrompt = a.calls ? Math.round(a.prompt / a.calls) : 0;
      a.cacheRate = a.prompt ? +(a.cached / a.prompt).toFixed(3) : 0;
      a.cost = +a.cost.toFixed(4);
      a.savedCost = +a.savedCost.toFixed(4);
    }
    return m;
  };
  return {
    days,
    today: { day: spend.day, total: +spend.total.toFixed(4), byAgent: Object.fromEntries(Object.entries(spend.byAgent).map(([k, v]) => [k, +v.toFixed(4)])) },
    budgets: { perAgent: G.budgets, total: G.totalBudget },
    byAgent: agg((r) => r.agent),
    byModel: agg((r) => r.model || 'unknown'),
    byDay: agg((r) => r.day),
    byAgentModel: agg((r) => `${r.agent} · ${r.model || 'unknown'}`),
    recent: rows.sort((a, b) => b.t - a.t).slice(0, 50),
  };
}

module.exports = { router, report, debug: () => debugLog, settings: () => ({ upstream: G.upstream, budgets: G.budgets, totalBudget: G.totalBudget, stickyCache: G.stickyCache, autoCacheAnthropic: G.autoCacheAnthropic, dedupeTtlSec: G.dedupeTtlSec }) };
