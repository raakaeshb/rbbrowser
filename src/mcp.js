// MCP server: rbbrowser's tools as native agent tools (Streamable HTTP at /mcp).
// Browser tools drive a recorded rbbrowser session per agent and describe pages as a compact text map with [numbers].
const crypto = require('crypto');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { isInitializeRequest } = require('@modelcontextprotocol/sdk/types.js');
const { z } = require('zod');
const mgr = require('./sessions');
const scraper = require('./scraper');
const memory = require('./memory');
const monitor = require('./monitor');
const { render } = require('./render');
const gateway = require('./gateway');
const sandbox = require('./sandbox');

const SNAP_CHARS = parseInt(process.env.MCP_SNAPSHOT_CHARS || '6000', 10);
const agentSessions = new Map(); // agent -> rbbrowser session id

const text = (t) => ({ content: [{ type: 'text', text: String(t) }] });
const fail = (t) => ({ content: [{ type: 'text', text: 'Error: ' + t }], isError: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- page map ----------
// Numbers every visible interactive element (data-rbref) and lists headings/text in reading order.
const SNAPSHOT_JS = `(() => {
  document.querySelectorAll('[data-rbref]').forEach((e) => e.removeAttribute('data-rbref'));
  const INTER = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=option],[role=combobox],[role=switch],[role=textbox],[role=searchbox],[contenteditable=""],[contenteditable=true],[onclick]';
  const out = [];
  let n = 0;
  const clean = (s, max) => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, max);
  const visible = (el) => (el.checkVisibility ? el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length));
  const labelOf = (el) => {
    const id = el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
    return clean(el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) || (id && id.innerText) || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || el.innerText || el.value || el.getAttribute('name') || (el.querySelector && el.querySelector('img[alt]') && el.querySelector('img[alt]').alt) || '', 80);
  };
  const kindOf = (el) => {
    const r = el.getAttribute('role');
    if (r) return r;
    const t = el.tagName.toLowerCase();
    if (t === 'a') return 'link';
    if (t === 'input') { const ty = (el.getAttribute('type') || 'text').toLowerCase(); return ['checkbox', 'radio', 'submit', 'button', 'file', 'date', 'number', 'email', 'password', 'search', 'tel', 'range'].includes(ty) ? (ty === 'submit' ? 'button' : ty) : 'textbox'; }
    if (t === 'select') return 'select';
    if (t === 'textarea') return 'textbox';
    if (el.isContentEditable) return 'textbox';
    return t === 'summary' ? 'button' : 'button';
  };
  let buf = '';
  const flush = () => { const t = clean(buf, 300); if (t && t !== out[out.length - 1]) out.push(t); buf = ''; };
  const walk = (node) => {
    if (node.nodeType === 3) { buf += ' ' + node.nodeValue; return; }
    if (node.nodeType !== 1) return;
    const el = node;
    const tag = el.tagName;
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'svg', 'HEAD'].includes(tag)) return;
    if (!visible(el) && tag !== 'BODY' && tag !== 'OPTION') return;
    if (el.matches(INTER)) {
      flush();
      const ref = ++n;
      el.setAttribute('data-rbref', String(ref));
      const kind = kindOf(el);
      let line = '[' + ref + '] ' + kind + ' "' + labelOf(el) + '"';
      if (kind === 'select') { const o = el.options[el.selectedIndex]; line += ' = "' + clean(o && o.text, 40) + '" options: ' + Array.from(el.options).slice(0, 15).map((o) => clean(o.text, 25)).join(' | '); }
      else if (['textbox', 'search', 'email', 'number', 'tel', 'date', 'password', 'searchbox'].includes(kind)) { const v = kind === 'password' ? (el.value ? '•••' : '') : (el.value || el.innerText || ''); if (clean(v, 1)) line += ' value="' + clean(v, 60) + '"'; }
      if (kind === 'checkbox' || kind === 'radio' || el.getAttribute('aria-checked')) line += (el.checked || el.getAttribute('aria-checked') === 'true') ? ' [checked]' : ' [ ]';
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') line += ' (disabled)';
      if (el.getAttribute('aria-expanded')) line += el.getAttribute('aria-expanded') === 'true' ? ' (open)' : ' (closed)';
      out.push(line);
      if (['A', 'BUTTON', 'SELECT', 'TEXTAREA', 'INPUT', 'SUMMARY'].includes(tag) || el.getAttribute('role') === 'button' || el.getAttribute('role') === 'link') return;
    } else if (/^H[1-6]$/.test(tag)) {
      flush();
      const t = clean(el.innerText, 150);
      if (t) out.push('#'.repeat(+tag[1]) + ' ' + t);
      return;
    }
    const block = /^(P|DIV|LI|TR|TD|TH|SECTION|ARTICLE|MAIN|HEADER|FOOTER|NAV|ASIDE|FORM|TABLE|UL|OL|DL|DT|DD|BR|LABEL|FIGCAPTION|BLOCKQUOTE|PRE)$/.test(tag);
    if (block) flush();
    for (const c of el.childNodes) walk(c);
    if (block) flush();
  };
  walk(document.body || document.documentElement);
  flush();
  return { title: document.title, url: location.href, lines: out, refs: n };
})()`;

function focusLines(lines, query, maxChars) {
  let keep = lines;
  if (query) {
    const terms = String(query).toLowerCase().split(/\W+/).filter((t) => t.length > 1);
    const hit = new Set();
    lines.forEach((l, i) => { const L = l.toLowerCase(); if (terms.some((t) => L.includes(t))) for (let j = Math.max(0, i - 2); j <= Math.min(lines.length - 1, i + 2); j++) hit.add(j); });
    keep = lines.filter((_, i) => hit.has(i) || i < 3);
  }
  const outArr = [];
  let used = 0;
  let cut = false;
  for (const l of keep) { if (used + l.length + 1 > maxChars) { cut = true; break; } outArr.push(l); used += l.length + 1; }
  return { text: outArr.join('\n'), cut, shown: outArr.length, total: keep.length };
}

async function snapshot(rt, { query, maxChars } = {}) {
  const page = rt.currentPage;
  if (!page) return 'No page is open in this session.';
  await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
  let s;
  try { s = await page.evaluate(SNAPSHOT_JS); } catch (e) { await sleep(800); s = await page.evaluate(SNAPSHOT_JS); }
  const f = focusLines(s.lines, query, maxChars || SNAP_CHARS);
  let head = `Page: ${s.title || '(untitled)'}\nURL: ${s.url}\n`;
  if (rt.human) head += `⚠ This page needs a human (${rt.human.reason}). Call ask_human, don't retry.\n`;
  return head + '---\n' + f.text + (f.cut ? `\n… (page continues: ${f.total - f.shown} more lines. Use browser_snapshot with "query" to find something, or browser_scroll.)` : '');
}

// ---------- sessions per agent ----------
async function sessionFor(agent, args, create = true, key = agent) {
  const id = args.session_id || agentSessions.get(key);
  if (id && mgr.live.has(id)) return mgr.live.get(id);
  if (!create) throw new Error('no open browser session; call browser_open first');
  const opts = { keepAlive: true, timeout: Math.min(Math.max(parseInt(args.timeout_minutes || 30, 10), 5), 180) * 60, userMetadata: { agent, via: 'mcp' } };
  if (args.saved_login) {
    const ctx = Object.values(mgr.contexts).find((c) => c.name.toLowerCase() === String(args.saved_login).toLowerCase() || c.id === args.saved_login);
    if (!ctx) throw new Error(`no saved login named "${args.saved_login}". Saved logins: ${Object.values(mgr.contexts).map((c) => c.name).join(', ') || 'none'}`);
    opts.context = { id: ctx.id, persist: args.save_login_changes !== false };
  }
  const s = await mgr.create(opts);
  agentSessions.set(key, s.id);
  const rt = mgr.live.get(s.id);
  for (let i = 0; i < 40 && !rt.currentPage; i++) await sleep(100);
  return rt;
}
const loc = (rt, ref) => {
  if (!rt.currentPage) throw new Error('no page open');
  return rt.currentPage.locator(`[data-rbref="${parseInt(ref, 10)}"]`).first();
};
async function settle(rt) {
  const page = rt.currentPage;
  if (!page) return;
  await page.waitForLoadState('domcontentloaded', { timeout: 6000 }).catch(() => {});
  await sleep(600);
}
const S = z.string().optional().describe('Session id (optional; defaults to your current session)');

// ---------- server ----------
function buildServer(ctx) {
  const server = new McpServer({ name: 'rbbrowser', version: '1.0.0' }, { instructions: 'Real Chrome browser, web search, page/PDF reading, long-term memory, page monitors, PDF reports and a Python sandbox (python_run) on Rakesh\'s server. Prefer web_scrape/web_search for reading; use browser_* only to click or type. Never type passwords, OTPs or card numbers: use ask_human. Never buy, send or submit anything without Rakesh\'s explicit yes.' });
  const who = (a) => String((a && a.agent) || ctx.agent || 'mcp').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40) || 'mcp';
  const keyOf = (a) => who(a) + ':' + (ctx.sid || '');
  const sess = (a, create = false) => sessionFor(who(a), a, create, keyOf(a));
  const tool = (name, description, shape, fn) => server.registerTool(name, { description, inputSchema: shape }, async (args) => {
    try { return await fn(args || {}); } catch (e) { return fail(e.message); }
  });
  const agentArg = z.string().optional().describe('Your agent name, e.g. meera (labels your sessions and memory)');

  // browser
  tool('browser_open', 'Open a URL in your own real Chrome session (recorded; shared cookies; CAPTCHAs go to Rakesh). Returns a page map: elements are numbered [n] for browser_click/browser_type. Reuses your session if one is open.',
    { url: z.string().describe('URL to open'), saved_login: z.string().optional().describe('Name of a saved login to use, e.g. "amazon"'), save_login_changes: z.boolean().optional(), new_session: z.boolean().optional().describe('Start a fresh session'), session_id: S, agent: agentArg },
    async (a) => {
      const key = keyOf(a);
      if (a.new_session || a.saved_login) { const old = agentSessions.get(key); if (old && mgr.live.has(old)) await mgr.stop(old, 'COMPLETED', 'replaced by new session'); agentSessions.delete(key); }
      const rt = await sess(a, true);
      let url = String(a.url);
      if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
      await rt.currentPage.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((e) => { throw new Error('could not open page: ' + e.message.split('\n')[0]); });
      await settle(rt);
      return text(`Session: ${rt.id}\n` + (await snapshot(rt)));
    });
  tool('browser_snapshot', 'Get the current page map again (after waiting, scrolling or when unsure). Use "query" to list only parts about something.',
    { query: z.string().optional(), max_chars: z.number().optional(), session_id: S, agent: agentArg },
    async (a) => text(await snapshot(await sess(a), { query: a.query, maxChars: a.max_chars })));
  tool('browser_click', 'Click element [n] from the latest page map. Returns the updated page map.',
    { ref: z.number().describe('Element number from the page map'), double: z.boolean().optional(), session_id: S, agent: agentArg },
    async (a) => {
      const rt = await sess(a);
      await loc(rt, a.ref).click({ timeout: 10000, clickCount: a.double ? 2 : 1 }).catch((e) => { throw new Error(`could not click [${a.ref}]: ${e.message.split('\n')[0]}. Take a new browser_snapshot; numbers change when the page changes.`); });
      await settle(rt);
      return text(await snapshot(rt));
    });
  tool('browser_type', 'Type text into field [n] (replaces what is there). Set submit=true to press Enter afterwards. Never use for passwords, OTPs or card numbers.',
    { ref: z.number(), text: z.string(), submit: z.boolean().optional(), append: z.boolean().optional(), session_id: S, agent: agentArg },
    async (a) => {
      const rt = await sess(a);
      const l = loc(rt, a.ref);
      const type = await l.getAttribute('type').catch(() => null);
      if (type === 'password') return fail('this is a password field. Use ask_human so Rakesh can enter it himself.');
      if (a.append) await l.pressSequentially(a.text, { timeout: 10000 }); else await l.fill(a.text, { timeout: 10000 }).catch(async () => { await l.click({ timeout: 5000 }); await rt.currentPage.keyboard.type(a.text); });
      if (a.submit) await l.press('Enter').catch(() => rt.currentPage.keyboard.press('Enter'));
      await settle(rt);
      return text(await snapshot(rt));
    });
  tool('browser_select', 'Choose an option in dropdown [n] by its visible text or value.',
    { ref: z.number(), option: z.string(), session_id: S, agent: agentArg },
    async (a) => {
      const rt = await sess(a);
      const l = loc(rt, a.ref);
      await l.selectOption({ label: a.option }, { timeout: 8000 }).catch(() => l.selectOption(a.option, { timeout: 8000 }));
      await settle(rt);
      return text(await snapshot(rt));
    });
  tool('browser_press', 'Press a key on the page, e.g. Enter, Escape, Tab, ArrowDown.',
    { key: z.string(), session_id: S, agent: agentArg },
    async (a) => { const rt = await sess(a); await rt.currentPage.keyboard.press(a.key); await settle(rt); return text(await snapshot(rt)); });
  tool('browser_scroll', 'Scroll the page down or up to load more content.',
    { direction: z.enum(['down', 'up']).optional(), session_id: S, agent: agentArg },
    async (a) => { const rt = await sess(a); await rt.currentPage.mouse.wheel(0, a.direction === 'up' ? -1500 : 1500); await sleep(900); return text(await snapshot(rt)); });
  tool('browser_back', 'Go back to the previous page.', { session_id: S, agent: agentArg },
    async (a) => { const rt = await sess(a); await rt.currentPage.goBack({ timeout: 15000 }).catch(() => {}); await settle(rt); return text(await snapshot(rt)); });
  tool('browser_wait', 'Wait for text to appear on the page (or a number of seconds), then return the page map.',
    { text: z.string().optional(), seconds: z.number().optional(), session_id: S, agent: agentArg },
    async (a) => {
      const rt = await sess(a);
      if (a.text) await rt.currentPage.getByText(a.text, { exact: false }).first().waitFor({ timeout: 30000 }).catch(() => {});
      else await sleep(Math.min(Math.max(a.seconds || 2, 0.5), 30) * 1000);
      return text(await snapshot(rt));
    });
  tool('browser_screenshot', 'Picture of the current page (only useful for models that can see images).',
    { full_page: z.boolean().optional(), session_id: S, agent: agentArg },
    async (a) => {
      const rt = await sess(a);
      const buf = await rt.currentPage.screenshot({ type: 'jpeg', quality: 60, fullPage: !!a.full_page });
      return { content: [{ type: 'image', data: buf.toString('base64'), mimeType: 'image/jpeg' }] };
    });
  tool('browser_close', 'Close your browser session when done (it stays recorded for Rakesh).', { session_id: S, agent: agentArg },
    async (a) => {
      const key = keyOf(a);
      const id = a.session_id || agentSessions.get(key);
      if (!id || !mgr.live.has(id)) return text('No open session.');
      await mgr.stop(id, 'COMPLETED', 'closed via MCP');
      if (agentSessions.get(key) === id) agentSessions.delete(key);
      return text(`Closed session ${id}.`);
    });
  tool('ask_human', 'Ask Rakesh to do something in your browser session himself (CAPTCHA, login, password, OTP, approval). He gets a phone alert. Waits up to wait_minutes (default 5); if still pending, call again later.',
    { reason: z.string(), wait_minutes: z.number().optional(), session_id: S, agent: agentArg },
    async (a) => {
      const rt = await sess(a);
      mgr.requestHuman(rt.id, a.reason);
      const r = await mgr.waitHuman(rt.id, Math.min(Math.max(a.wait_minutes || 5, 1), 30) * 60);
      if (r.resolved) { await settle(rt); return text('Rakesh is done. Current page:\n' + (await snapshot(rt))); }
      return text(`Still waiting for Rakesh (${r.reason}). Do other work and call ask_human again later with the same session.`);
    });

  // reading, search, documents
  tool('web_scrape', 'Read a web page (or PDF link) as clean text without opening a browser session. Use "query" to get only the parts you need.',
    { url: z.string(), query: z.string().optional(), max_chars: z.number().optional() },
    async (a) => {
      const r = await scraper.scrape({ url: a.url, formats: ['markdown'], query: a.query, maxChars: a.max_chars || 8000 });
      const m = r.data.metadata || {};
      return text(`Title: ${m.title || ''}\nURL: ${m.url || a.url}${m.blocked ? `\n⚠ Blocked: ${m.blocked}. Try another source.` : ''}\n---\n${r.data.markdown || ''}`);
    });
  tool('web_search', 'Search the web (private search engine). Returns titles, links and snippets.',
    { query: z.string(), limit: z.number().optional(), news: z.boolean().optional(), time_range: z.enum(['day', 'week', 'month', 'year']).optional() },
    async (a) => {
      const r = await scraper.search({ query: a.query, limit: a.limit || 6, sources: [a.news ? 'news' : 'web'], timeRange: a.time_range });
      const items = r.data.news || r.data.web || [];
      return text(items.map((x, i) => `${i + 1}. ${x.title}\n   ${x.url}\n   ${(x.description || x.snippet || '').slice(0, 220)}${x.date ? ' (' + x.date + ')' : ''}`).join('\n') || 'No results.');
    });
  tool('doc_parse', 'Read a PDF/Word/Excel/PowerPoint/scan into clean text with tables. Give a URL, or a path of a file Rakesh sent (/workspace/media/...).',
    { url: z.string().optional(), path: z.string().optional(), query: z.string().optional(), max_chars: z.number().optional() },
    async (a) => {
      if (!a.url && !a.path) return fail('give url or path');
      const r = await scraper.parse({ url: a.url, path: a.path, query: a.query, maxChars: a.max_chars || 12000 });
      return text(r.data.markdown || '(no text found)');
    });

  // memory
  tool('memory_search', 'Search long-term memory by meaning (shared notes plus your private ones). Do this before re-researching.',
    { query: z.string(), limit: z.number().optional(), agent: agentArg },
    async (a) => {
      const res = await memory.search({ query: a.query, limit: a.limit || 5, agent: who(a) });
      return text(res.map((r) => `• ${r.title || 'Untitled'} (${Math.round(r.score * 100)}%, ${r.createdAt ? r.createdAt.slice(0, 10) : ''}, id ${r.docId})\n  ${r.text.slice(0, 700)}`).join('\n') || 'Nothing relevant in memory.');
    });
  tool('memory_save', 'Save a fact, conclusion or finding to long-term memory. Use private=true for personal details.',
    { text: z.string(), title: z.string().optional(), tags: z.array(z.string()).optional(), private: z.boolean().optional(), agent: agentArg },
    async (a) => { const r = await memory.add({ text: a.text, title: a.title, tags: a.tags, private: a.private, agent: who(a) }); return text(r.duplicate ? `Already in memory (${r.id}).` : `Saved (${r.id}, ${r.chunks} part(s), ${r.space}).`); });

  // monitors
  tool('monitor_add', 'Watch a page on a schedule and alert Rakesh when it changes (optionally only for keywords, or when a number crosses a level).',
    { url: z.string(), name: z.string().optional(), interval_minutes: z.number().optional(), keywords: z.array(z.string()).optional(), query: z.string().optional(),
      number_label: z.string().optional(), number_path: z.string().optional().describe('For JSON pages, e.g. chart.result.0.meta.regularMarketPrice'), below: z.number().optional(), above: z.number().optional(), agent: agentArg },
    async (a) => {
      const number = a.number_label || a.number_path || a.below !== undefined || a.above !== undefined ? { label: a.number_label, path: a.number_path, below: a.below, above: a.above } : undefined;
      const m = monitor.create({ url: a.url, name: a.name, intervalMin: a.interval_minutes || 60, keywords: a.keywords, query: a.query, number, agent: who(a) });
      return text(`Watching ${m.name} every ${m.intervalMin} min (id ${m.id}). First check is the baseline.`);
    });
  tool('monitor_changes', 'What changed on watched pages recently.',
    { hours: z.number().optional(), agent: agentArg },
    async (a) => {
      const since = Date.now() - (a.hours || 24) * 3600000;
      const ch = monitor.feed(since, a.agent ? who(a) : undefined);
      return text(ch.map((c) => `• ${c.name} (${new Date(c.t).toISOString().slice(0, 16)}): ${[...(c.matched.length ? c.matched : c.added)].slice(0, 3).join(' | ').slice(0, 300)}${c.value !== null && c.value !== undefined ? ' [value ' + c.value + ']' : ''}`).join('\n') || 'No changes.');
    });

  // token costs (from the OpenRouter token gateway)
  tool('token_usage', 'Real OpenRouter token use and cost (USD) from the token gateway: today, by model, by day, cache rate. Use for any "what did this cost" question instead of estimating.',
    { days: z.number().optional().describe('How many days back (default 7)') },
    async (a) => {
      const r = gateway.report(Math.min(Math.max(a.days || 7, 1), 60));
      const f = (o) => Object.entries(o || {}).sort((x, y) => (y[1].cost || 0) - (x[1].cost || 0)).map(([k, v]) => `  ${k}: $${(v.cost || 0).toFixed(4)}, ${v.calls} calls, ${Math.round((v.cacheRate || 0) * 100)}% cached, avg prompt ${v.avgPrompt || 0} tok${v.errors ? ', ' + v.errors + ' errors' : ''}`).join('\n');
      const budget = r.budgets && (r.budgets.total || Object.keys(r.budgets.perAgent || {}).length) ? `\nBudgets: ${JSON.stringify(r.budgets)}` : '';
      return text(`Today (${r.today.day}): $${(r.today.total || 0).toFixed(4)}\nBy model (last ${r.days} days):\n${f(r.byModel) || '  none'}\nBy day:\n${f(r.byDay) || '  none'}${budget}\nNote: agents share one OpenRouter route, so costs are not split per agent.`);
    });

  // reports
  tool('report_render', 'Make a polished PDF (or docx/png) from markdown with tables and ```chart JSON blocks. Returns the file path to send Rakesh.',
    { markdown: z.string(), title: z.string().optional(), subtitle: z.string().optional(), format: z.enum(['pdf', 'docx', 'png', 'html']).optional(), landscape: z.boolean().optional(), agent: agentArg },
    async (a) => {
      const r = await render({ markdown: a.markdown, title: a.title, subtitle: a.subtitle, format: a.format || 'pdf', landscape: a.landscape, author: who(a) }, scraper.getBrowser);
      return text(`Created ${r.format.toUpperCase()}${r.pages ? `, ${r.pages} page(s)` : ''}: ${r.path}`);
    });

  tool('python_run', 'Run Python code in a sealed sandbox (no internet, about 1 GB memory, up to 300 s). Has pandas, numpy, matplotlib, seaborn, scipy, statsmodels, openpyxl, xlrd, xlsxwriter, python-docx, pdfplumber, pillow. Pass files Rakesh sent (/workspace/media/...) or earlier outputs in "files"; they are copied into the working folder by file name. print() results; save charts, Excel or CSV files into the "out/" folder (open matplotlib figures are saved automatically). Returns the output and the paths of saved files to send Rakesh. Each run starts fresh: nothing is kept between runs except saved files.',
    { code: z.string().describe('Python 3.12 code'), files: z.array(z.string()).optional().describe('Input file paths, e.g. /workspace/media/inbound/sales.xlsx'), timeout: z.number().optional().describe('Seconds, default 60, max 300'), agent: agentArg },
    async (a) => {
      const r = await sandbox.run({ code: a.code, files: a.files, timeout: a.timeout });
      const out = text(sandbox.format(r));
      if (!r.success) out.isError = true;
      return out;
    });

  return server;
}

// ---------- HTTP wiring ----------
function mount(app, validKey, keyFrom) {
  const transports = {};
  const auth = (req, res, next) => (validKey(keyFrom(req)) ? next() : res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'invalid API key' }, id: null }));
  app.post('/mcp', auth, async (req, res) => {
    try {
      const sid = req.headers['mcp-session-id'];
      let t = sid && transports[sid];
      if (!t) {
        if (sid || !isInitializeRequest(req.body)) return res.status(400).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Unknown or missing MCP session. Re-initialize.' }, id: null });
        const ctx = { agent: req.headers['x-agent'] || req.body?.params?.clientInfo?.name };
        t = new StreamableHTTPServerTransport({ sessionIdGenerator: () => crypto.randomUUID(), onsessioninitialized: (id) => { transports[id] = t; ctx.sid = id; } });
        t.onclose = () => { if (t.sessionId) delete transports[t.sessionId]; };
        await buildServer(ctx).connect(t);
      }
      await t.handleRequest(req, res, req.body);
    } catch (e) {
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: e.message }, id: null });
    }
  });
  const other = async (req, res) => {
    const t = transports[req.headers['mcp-session-id']];
    if (!t) return res.status(400).send('Unknown MCP session');
    await t.handleRequest(req, res);
  };
  app.get('/mcp', auth, other);
  app.delete('/mcp', auth, other);
}

module.exports = { mount, _SNAPSHOT_JS: SNAPSHOT_JS };
