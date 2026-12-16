// Web change monitor: watch pages on a schedule, diff them, alert on changes that match simple rules.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const scraper = require('./scraper');

const DIR = path.join(config.dataDir, 'monitors');
const FILE = path.join(DIR, 'monitors.json');
fs.mkdirSync(DIR, { recursive: true });
let monitors = {};
try { monitors = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (_) { monitors = {}; }
const save = () => { fs.writeFileSync(FILE + '.tmp', JSON.stringify(monitors, null, 2)); fs.renameSync(FILE + '.tmp', FILE); };
const mdir = (id) => path.join(DIR, id);
const httpErr = (status, msg) => Object.assign(new Error(msg), { status });

const MIN_INTERVAL = parseInt(process.env.MONITOR_MIN_INTERVAL_MIN || '15', 10);
const CONCURRENCY = parseInt(process.env.MONITOR_CONCURRENCY || '2', 10);
const MAX_MONITORS = parseInt(process.env.MONITOR_MAX || '200', 10);

// ---------- text helpers ----------
const norm = (l) => l.replace(/\s+/g, ' ').trim();
function linesOf(text, ignore) {
  let re = null;
  if (ignore) { try { re = new RegExp(ignore, 'i'); } catch (_) {} }
  return String(text || '').split('\n').map(norm).filter((l) => l && l !== '…' && !(re && re.test(l)));
}
function diff(oldLines, newLines) {
  const count = (arr) => arr.reduce((m, l) => m.set(l, (m.get(l) || 0) + 1), new Map());
  const o = count(oldLines);
  const n = count(newLines);
  const added = [];
  const removed = [];
  const seenN = new Map();
  for (const l of newLines) { const k = (seenN.get(l) || 0) + 1; seenN.set(l, k); if (k > (o.get(l) || 0)) added.push(l); }
  const seenO = new Map();
  for (const l of oldLines) { const k = (seenO.get(l) || 0) + 1; seenO.set(l, k); if (k > (n.get(l) || 0)) removed.push(l); }
  return { added, removed };
}
const toNum = (s) => { const v = parseFloat(String(s).replace(/[,\s₹$]/g, '')); return Number.isFinite(v) ? v : null; };
function readNumber(text, rule) {
  const t = String(text || '');
  if (rule.path) { // JSON pages: dot path like chart.result.0.meta.regularMarketPrice
    try {
      let v = JSON.parse(t);
      for (const k of String(rule.path).split('.')) v = v == null ? undefined : v[k];
      return toNum(v);
    } catch (_) { return null; }
  }
  if (rule.pattern) {
    try { const m = t.match(new RegExp(rule.pattern, 'i')); if (m) return toNum(m[1] ?? m[0]); } catch (_) {}
    return null;
  }
  let from = 0;
  if (rule.label) { const i = t.toLowerCase().indexOf(String(rule.label).toLowerCase()); if (i < 0) return null; from = i + rule.label.length; }
  const m = t.slice(from, from + (rule.label ? 200 : t.length)).match(/-?\d[\d,]*(?:\.\d+)?/);
  return m ? toNum(m[0]) : null;
}

// ---------- notifications ----------
async function notify(title, body, click) {
  const jobs = [];
  if (config.ntfyTopic) {
    jobs.push(fetch(`${config.ntfyServer}/${encodeURIComponent(config.ntfyTopic)}`, {
      method: 'POST', headers: { Title: title, Tags: 'eyes', ...(click ? { Click: click } : {}) }, body: body.slice(0, 3500), signal: AbortSignal.timeout(10000),
    }));
  }
  if (config.notifyWebhook) {
    jobs.push(fetch(config.notifyWebhook, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'monitor_change', title, text: body, link: click }), signal: AbortSignal.timeout(10000),
    }));
  }
  await Promise.allSettled(jobs);
}

// ---------- CRUD ----------
function clean(m) { const { running, ...rest } = m; return rest; }
function create(body) {
  if (Object.keys(monitors).length >= MAX_MONITORS) throw httpErr(429, `limit of ${MAX_MONITORS} monitors reached`);
  let url;
  try { url = new URL(body.url).toString(); } catch (_) { throw httpErr(400, 'valid url is required'); }
  if (!/^https?:/.test(url)) throw httpErr(400, 'only http(s) urls');
  const id = 'mon_' + crypto.randomBytes(6).toString('base64url');
  const m = {
    id, url,
    name: String(body.name || new URL(url).hostname).slice(0, 80),
    agent: String(body.agent || 'unknown').slice(0, 40),
    intervalMin: Math.max(parseInt(body.intervalMin || body.interval || 60, 10) || 60, MIN_INTERVAL),
    query: body.query ? String(body.query).slice(0, 300) : null,         // only watch the part of the page about this
    engine: ['auto', 'fetch', 'browser'].includes(body.engine) ? body.engine : 'auto',
    ignore: body.ignore ? String(body.ignore).slice(0, 300) : null,     // regex for noisy lines (times, counters)
    keywords: Array.isArray(body.keywords) ? body.keywords.map(String).filter(Boolean).slice(0, 20) : [],
    number: body.number && typeof body.number === 'object' ? { label: body.number.label || null, path: body.number.path || null, pattern: body.number.pattern || null, below: toNum(body.number.below), above: toNum(body.number.above) } : null,
    notify: body.notify === false ? false : true,
    paused: false,
    createdAt: new Date().toISOString(), lastCheck: null, lastChange: null, lastError: null, failures: 0, checks: 0, changes: 0,
    lastValue: null, conditionMet: false,
  };
  fs.mkdirSync(mdir(id), { recursive: true });
  monitors[id] = m;
  save();
  check(id, { initial: true }).catch(() => {});
  return clean(m);
}
function update(id, body) {
  const m = monitors[id];
  if (!m) return null;
  for (const k of ['name', 'query', 'engine', 'ignore', 'agent']) if (k in body) m[k] = body[k];
  if ('intervalMin' in body) m.intervalMin = Math.max(parseInt(body.intervalMin, 10) || 60, MIN_INTERVAL);
  if ('keywords' in body) m.keywords = Array.isArray(body.keywords) ? body.keywords.map(String) : [];
  if ('number' in body) m.number = body.number ? { label: body.number.label || null, path: body.number.path || null, pattern: body.number.pattern || null, below: toNum(body.number.below), above: toNum(body.number.above) } : null;
  if ('paused' in body) m.paused = !!body.paused;
  if ('notify' in body) m.notify = !!body.notify;
  save();
  return clean(m);
}
function remove(id) {
  if (!monitors[id]) return false;
  delete monitors[id];
  fs.rmSync(mdir(id), { recursive: true, force: true });
  save();
  return true;
}
function list(agent) { return Object.values(monitors).filter((m) => !agent || m.agent === agent).map(clean).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)); }
function changesOf(id, limit = 20) {
  try {
    return fs.readFileSync(path.join(mdir(id), 'changes.ndjson'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).slice(-limit).reverse();
  } catch (_) { return []; }
}
function get(id) {
  const m = monitors[id];
  if (!m) return null;
  let snapshot = '';
  try { snapshot = fs.readFileSync(path.join(mdir(id), 'last.md'), 'utf8'); } catch (_) {}
  return { ...clean(m), snapshot: snapshot.slice(0, 20000), recentChanges: changesOf(id, 20) };
}
// All changes across monitors since a time (for agents that poll instead of waiting for alerts)
function feed(sinceMs = 0, agent) {
  const out = [];
  for (const m of Object.values(monitors)) {
    if (agent && m.agent !== agent) continue;
    for (const c of changesOf(m.id, 50)) if (c.t > sinceMs) out.push({ monitorId: m.id, name: m.name, url: m.url, agent: m.agent, ...c });
  }
  return out.sort((a, b) => b.t - a.t).slice(0, 200);
}

// ---------- checking ----------
async function check(id, { initial = false, manual = false } = {}) {
  const m = monitors[id];
  if (!m || m.running) return m && clean(m);
  m.running = true;
  const t = Date.now();
  try {
    const r = await scraper.scrape({ url: m.url, formats: ['markdown'], engine: m.engine, query: m.query || undefined, maxChars: m.query ? 8000 : 30000 });
    const d = r.data || {};
    if (d.metadata?.blocked) throw new Error('blocked: ' + d.metadata.blocked);
    if (d.metadata?.statusCode >= 400) throw new Error('HTTP ' + d.metadata.statusCode);
    const text = d.markdown || '';
    const snapFile = path.join(mdir(m.id), 'last.md');
    let prev = null;
    try { prev = fs.readFileSync(snapFile, 'utf8'); } catch (_) {}
    fs.writeFileSync(snapFile, text);
    m.checks++;
    m.lastCheck = new Date(t).toISOString();
    m.failures = 0;
    m.lastError = null;

    // number rule. With a threshold (below/above): alert only when the value crosses into it.
    // Without a threshold: alert whenever the number changes.
    let numberMsg = null;
    const hasThreshold = !!(m.number && (m.number.below !== null || m.number.above !== null));
    if (m.number) {
      const v = readNumber(text, m.number);
      const label = m.number.label || 'Value';
      if (hasThreshold) {
        const met = v !== null && ((m.number.below !== null && v < m.number.below) || (m.number.above !== null && v > m.number.above));
        if (met && !m.conditionMet) numberMsg = `${label} is now ${v} (${m.number.below !== null && v < m.number.below ? 'below ' + m.number.below : 'above ' + m.number.above})`;
        m.conditionMet = met;
      } else if (v !== null && m.lastValue !== null && v !== m.lastValue) {
        numberMsg = `${label}: ${m.lastValue} → ${v}`;
      }
      if (v !== null) m.lastValue = v;
    }

    if (prev === null) { save(); return clean(m); } // first snapshot is the baseline
    const { added, removed } = diff(linesOf(prev, m.ignore), linesOf(text, m.ignore));
    if (!added.length && !removed.length && !numberMsg) { save(); return clean(m); }

    const kw = m.keywords.map((k) => k.toLowerCase());
    const matched = kw.length ? added.filter((l) => kw.some((k) => l.toLowerCase().includes(k))) : added;
    const record = { t, added: added.slice(0, 50), removed: removed.slice(0, 50), matched: matched.slice(0, 20), value: m.lastValue, alert: false };
    const shouldAlert = hasThreshold ? !!numberMsg : (!!numberMsg || (kw.length ? matched.length > 0 : added.length + removed.length > 0));
    if (added.length || removed.length || numberMsg) {
      m.changes++;
      m.lastChange = new Date(t).toISOString();
      record.alert = !!(shouldAlert && m.notify);
      fs.appendFileSync(path.join(mdir(m.id), 'changes.ndjson'), JSON.stringify(record) + '\n');
      if (record.alert) {
        const lines = (matched.length ? matched : added).slice(0, 5).map((l) => '• ' + l.slice(0, 160));
        const body = [numberMsg, ...lines, removed.length && !lines.length ? `${removed.length} line(s) removed` : null, m.url].filter(Boolean).join('\n');
        notify(`👀 ${m.name} changed`, body, `${config.dashboardUrl}/monitors.html#${m.id}`).catch(() => {});
      }
    }
    save();
    return clean(m);
  } catch (e) {
    m.failures++;
    m.lastError = e.message.slice(0, 300);
    m.lastCheck = new Date(t).toISOString();
    if (m.failures === 3 && m.notify) notify(`⚠ ${m.name}: monitor failing`, `${m.lastError}\n${m.url}\nIt keeps retrying; it may need another source.`).catch(() => {});
    save();
    if (manual) throw httpErr(502, m.lastError);
    return clean(m);
  } finally {
    m.running = false;
  }
}

// ---------- scheduler ----------
let active = 0;
setInterval(() => {
  const now = Date.now();
  const due = Object.values(monitors)
    .filter((m) => !m.paused && !m.running)
    .filter((m) => {
      const backoff = Math.min(m.failures, 4); // failing monitors slow down: x2, x4, x8, x16
      const every = m.intervalMin * 60000 * Math.pow(2, backoff);
      return !m.lastCheck || now - new Date(m.lastCheck).getTime() >= every;
    })
    .sort((a, b) => (a.lastCheck || '') < (b.lastCheck || '') ? -1 : 1);
  for (const m of due) {
    if (active >= CONCURRENCY) break;
    active++;
    check(m.id).finally(() => { active--; });
  }
}, 30000).unref();

module.exports = { create, update, remove, list, get, check, feed, _diff: diff, _readNumber: readNumber };
