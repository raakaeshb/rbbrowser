// Firecrawl-style tools (scrape, map, crawl, extract, search) on top of a shared headless Chrome.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { chromium } = require('playwright-core');
const TurndownService = require('turndown');
const { gfm } = require('turndown-plugin-gfm');
const config = require('./config');
const { DETECT_CHALLENGE } = require('./detect');
const { assertPublicUrl } = require('./netguard');
const cookiejar = require('./cookiejar');

const READABILITY_SRC = fs.readFileSync(require.resolve('@mozilla/readability/Readability.js'), 'utf8');
const CRAWL_DIR = path.join(config.dataDir, 'crawls');
fs.mkdirSync(CRAWL_DIR, { recursive: true });

const S = {
  concurrency: parseInt(process.env.SCRAPE_CONCURRENCY || '3', 10),
  crawlMaxPages: parseInt(process.env.CRAWL_MAX_PAGES || '500', 10),
  llmBase: (process.env.LLM_BASE_URL || '').replace(/\/$/, ''),
  llmKey: process.env.LLM_API_KEY || '',
  llmModel: process.env.LLM_MODEL || '',
  searxng: (process.env.SEARXNG_URL || '').replace(/\/$/, ''),
  docling: (process.env.DOCLING_URL || '').replace(/\/$/, ''),
  parseTimeoutSec: parseInt(process.env.PARSE_TIMEOUT_SEC || '900', 10),
  // OpenClaw's media folder, mounted read-only: agents pass the path they see in their sandbox
  mediaDir: process.env.MEDIA_DIR || '',
  mediaPrefixes: (process.env.MEDIA_PREFIXES || '/workspace/media,/root/.openclaw/workspace/media').split(',').map((x) => x.trim().replace(/\/$/, '')).filter(Boolean),
  userAgentNote: 'rbbrowser',
};

const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
td.use(gfm);
td.remove(['script', 'style', 'noscript', 'iframe', 'svg', 'canvas', 'template']);

const httpErr = (status, msg) => Object.assign(new Error(msg), { status });

// ---------- shared browser + simple semaphore ----------
let browserP = null;
function getBrowser() {
  if (!browserP) {
    const args = ['--disable-dev-shm-usage', '--no-first-run'];
    if (config.noSandbox || (process.getuid && process.getuid() === 0)) args.push('--no-sandbox');
    browserP = chromium.launch({ executablePath: config.chromePath, headless: true, args }).then((b) => {
      b.on('disconnected', () => { browserP = null; });
      return b;
    }).catch((e) => { browserP = null; throw e; });
  }
  return browserP;
}
let active = 0;
const waiters = [];
async function withSlot(fn) {
  if (active >= S.concurrency) await new Promise((r) => waiters.push(r));
  active++;
  try { return await fn(); } finally { active--; const w = waiters.shift(); if (w) w(); }
}

function normFormats(formats) {
  const list = Array.isArray(formats) && formats.length ? formats : ['markdown'];
  const out = {};
  for (const f of list) {
    if (typeof f === 'string') out[f] = {};
    else if (f && f.type) out[f.type] = f;
  }
  return out;
}

function checkUrl(u) {
  let url;
  try { url = new URL(u); } catch (_) { throw httpErr(400, 'invalid url'); }
  if (!/^https?:$/.test(url.protocol)) throw httpErr(400, 'only http(s) urls are supported');
  return url.toString();
}

// ---------- lightweight engine: plain HTTP request, no browser (bot checks rarely trigger on it) ----------
const FETCH_UA = 'Mozilla/5.0 (compatible; rbcrawl/1.0; +https://github.com/raakaeshb/rbbrowser)';
const CHALLENGE_HTML = /cf-challenge|challenge-platform|cf_chl_|g-recaptcha|h-captcha|turnstile|px-captcha|captcha-delivery|Just a moment\.\.\.|Attention Required|Enable JavaScript and cookies to continue|verify you are (a )?human|Access denied/i;
const tdMain = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
tdMain.use(gfm);
tdMain.remove(['script', 'style', 'noscript', 'iframe', 'svg', 'canvas', 'template', 'nav', 'header', 'footer', 'aside', 'form', 'button']);
const decodeEnt = (t) => String(t || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
async function fetchScrape(url, opts, formats) {
  const timeout = Math.min(Math.max(parseInt(opts.timeout || 30000, 10), 1000), 120000);
  // SSRF guard: check every hop (including redirects) before connecting.
  let cur = url;
  let r;
  for (let hop = 0; hop < 5; hop++) {
    await assertPublicUrl(cur);
    r = await fetch(cur, {
      headers: { 'user-agent': FETCH_UA, accept: 'text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.8', 'accept-language': 'en-IN,en;q=0.9', ...(opts.headers || {}) },
      redirect: 'manual', signal: AbortSignal.timeout(timeout),
    });
    const loc = r.headers.get('location');
    if ([301, 302, 303, 307, 308].includes(r.status) && loc) { cur = new URL(loc, cur).toString(); continue; }
    break;
  }
  if (r.status >= 300 && r.status < 400) throw httpErr(502, 'too many redirects');
  url = cur;
  const ct = (r.headers.get('content-type') || '').split(';')[0];
  if (S.docling && /pdf|officedocument|msword|ms-excel|ms-powerpoint/.test(ct)) {
    const d = await parseDoc({ url, formats: Object.keys(formats).filter((f) => TO_FORMAT[f]) });
    d.metadata.statusCode = r.status; d.metadata.engine = 'fetch+docling';
    return { ok: true, data: d };
  }
  // Decode with the page's declared charset (header or <meta>), UTF-8 if none
  const buf = Buffer.from(await r.arrayBuffer());
  const head = buf.subarray(0, 4096).toString('latin1');
  let charset = ((r.headers.get('content-type') || '').match(/charset=([\w-]+)/i) || head.match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1] || 'utf-8';
  let html;
  try { html = new TextDecoder(charset.toLowerCase()).decode(buf); } catch (_) { html = buf.toString('utf8'); }
  const finalUrl = r.url || url;
  if (/json/.test(ct) || /^\s*[[{]/.test(html.slice(0, 50)) && !/<html/i.test(html.slice(0, 500))) {
    let pretty = html;
    try { pretty = JSON.stringify(JSON.parse(html), null, 1); } catch (_) {}
    if (pretty !== html || /json/.test(ct)) {
      const data = { markdown: pretty, metadata: { title: finalUrl, url: finalUrl, sourceURL: url, statusCode: r.status, contentType: ct, engine: 'fetch', json: true } };
      data._linkTitles = {};
      return { ok: r.ok, blocked: false, data };
    }
  }
  const blocked = CHALLENGE_HTML.test(html.slice(0, 200000)) || [401, 403, 429, 503].includes(r.status);
  const title = decodeEnt((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]);
  const meta = (name) => decodeEnt((html.match(new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]+content=["']([^"']*)`, 'i')) || [])[1]) || undefined;
  let body = (html.match(/<body[^>]*>([\s\S]*)<\/body>/i) || [, html])[1];
  if (opts.onlyMainContent !== false) {
    const main = body.match(/<main[\s\S]*?<\/main>/i) || body.match(/<article[\s\S]*?<\/article>/i);
    if (main && main[0].length > 500) body = main[0];
  }
  // make relative links absolute before converting
  body = body.replace(/(href|src)=["'](?!https?:|data:|mailto:|tel:|#|javascript:)([^"']+)["']/gi, (m, a, v) => { try { return `${a}="${new URL(v, finalUrl)}"`; } catch (_) { return m; } });
  const markdown = tdMain.turndown(body).replace(/\n{3,}/g, '\n\n').trim();
  const textLen = markdown.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[#*_|`>\-\s]/g, '').length;
  const links = [...new Set([...html.matchAll(/href=["']([^"'#]+)["']/gi)].map((m) => { try { return new URL(decodeEnt(m[1]), finalUrl).toString(); } catch (_) { return null; } }).filter((u) => u && /^https?:/.test(u)))];
  const data = {};
  if (formats.markdown || formats.json || formats.summary) data.markdown = markdown;
  if (formats.html) data.html = body;
  if (formats.rawHtml) data.rawHtml = html;
  if (formats.links) data.links = links;
  if (formats.json) data.json = await llmJson(markdown, formats.json.prompt, formats.json.schema, url);
  if (formats.summary) data.summary = await llmText(`Summarize this web page in 3-6 sentences.\n\nURL: ${url}\n\n${markdown.slice(0, 60000)}`);
  if (!formats.markdown) delete data.markdown;
  data.metadata = { title, description: meta('description') || meta('og:description'), url: finalUrl, sourceURL: url, statusCode: r.status, contentType: ct, engine: 'fetch' };
  data._linkTitles = {};
  return { ok: r.ok && !blocked && textLen >= (opts.minChars || 600), blocked, data };
}

// ---------- scrape ----------
async function scrape(opts) {
  const url = checkUrl(opts.url);
  const formats = normFormats(opts.formats);
  const onlyMain = opts.onlyMainContent !== false;
  const timeout = Math.min(Math.max(parseInt(opts.timeout || 60000, 10), 1000), 300000);
  const waitFor = Math.min(Math.max(parseInt(opts.waitFor || 0, 10), 0), 60000);

  // engine: "auto" (default) tries a plain request first and uses the browser only if needed; "fetch" or "browser" force one
  const engine = opts.engine || (opts.actions || formats.screenshot || opts.mobile || opts.waitFor ? 'browser' : 'auto');
  if (engine !== 'browser' && !(S.docling && DOC_EXT.test(new URL(url).pathname))) {
    try {
      const f = await fetchScrape(url, opts, formats);
      if (f.ok || engine === 'fetch') {
        if (f.blocked) { f.data.metadata.blocked = 'bot check on plain request'; f.data.warning = 'Blocked for plain requests. Retry with engine "browser"; if that is blocked too, ask the human.'; }
        return f.data;
      }
    } catch (e) {
      if (engine === 'fetch') throw httpErr(502, 'fetch failed: ' + e.message);
    }
  }
  if (S.docling && (DOC_EXT.test(new URL(url).pathname) || opts.parsePDF === 'force')) {
    const d = await parseDoc({ url, formats: Object.keys(formats).filter((f) => TO_FORMAT[f]) });
    d.metadata.statusCode = 200;
    return d;
  }
  return withSlot(async () => {
    const browser = await getBrowser();
    const ctx = await browser.newContext({
      viewport: formats.screenshot?.viewport || (opts.mobile ? { width: 390, height: 844 } : { width: 1366, height: 900 }),
      isMobile: !!opts.mobile,
      extraHTTPHeaders: opts.headers && typeof opts.headers === 'object' ? opts.headers : undefined,
      ignoreHTTPSErrors: !!opts.skipTlsVerification,
    });
    try {
      if (opts.shareCookies !== false) { const jarCookies = cookiejar.all(); if (jarCookies.length) await ctx.addCookies(jarCookies).catch(() => {}); }
      const page = await ctx.newPage();
      if (!formats.screenshot) await page.route('**/*', (r) => (['media', 'font'].includes(r.request().resourceType()) ? r.abort() : r.continue()));
      // SSRF guard for the browser engine: every request (page, redirect, subresource) must resolve to a public address.
      await page.route('**/*', async (r) => {
        const u = r.request().url();
        if (/^(data|blob|about):/.test(u)) return r.fallback();
        try { await assertPublicUrl(u); } catch (_) { return r.abort('blockedbyclient'); }
        return r.fallback();  // hand back to the media/font filter above
      });
      let res;
      try {
        res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
        await page.waitForLoadState('networkidle', { timeout: Math.min(8000, timeout) }).catch(() => {});
      } catch (e) {
        if (/Download is starting/i.test(e.message) && S.docling) {
          await ctx.close().catch(() => {});
          const d = await parseDoc({ url, formats: Object.keys(formats).filter((f) => TO_FORMAT[f]) });
          d.metadata.statusCode = 200;
          return d;
        }
        throw httpErr(408, 'page load failed: ' + e.message.split('\n')[0]);
      }
      if (waitFor) await page.waitForTimeout(waitFor);
      for (const a of Array.isArray(opts.actions) ? opts.actions.slice(0, 50) : []) await runAction(page, a);
      const challenge = await page.evaluate(DETECT_CHALLENGE).catch(() => null);

      const rawHtml = formats.rawHtml ? await page.content() : null;
      const extracted = await page.evaluate(({ readability, onlyMain, includeTags, excludeTags }) => {
        const meta = {};
        const m = (sel) => document.querySelector(sel)?.getAttribute('content') || undefined;
        meta.title = document.title || m('meta[property="og:title"]');
        meta.description = m('meta[name="description"]') || m('meta[property="og:description"]');
        meta.language = document.documentElement.lang || undefined;
        meta.keywords = m('meta[name="keywords"]');
        meta.ogTitle = m('meta[property="og:title"]');
        meta.ogDescription = m('meta[property="og:description"]');
        meta.ogImage = m('meta[property="og:image"]');
        meta.url = location.href;

        const links = [...new Set([...document.querySelectorAll('a[href]')].map((a) => a.href).filter((h) => /^https?:/.test(h)))];
        const linkTitles = {};
        for (const a of document.querySelectorAll('a[href]')) if (/^https?:/.test(a.href) && !linkTitles[a.href]) linkTitles[a.href] = (a.textContent || '').trim().slice(0, 200);
        const images = [...new Set([...document.querySelectorAll('img[src]')].map((i) => i.src).filter((s) => /^https?:/.test(s)))];

        const doc = document.cloneNode(true);
        // absolutise links and images in the copy
        doc.querySelectorAll('a[href]').forEach((a, i) => { const orig = document.querySelectorAll('a[href]')[i]; if (orig) a.setAttribute('href', orig.href); });
        doc.querySelectorAll('img[src]').forEach((im, i) => { const orig = document.querySelectorAll('img[src]')[i]; if (orig) im.setAttribute('src', orig.src); });
        doc.querySelectorAll('script,style,noscript,iframe,svg,canvas,template,link,meta').forEach((n) => n.remove());
        doc.querySelectorAll('img[src^="data:"]').forEach((n) => n.remove());
        if (Array.isArray(excludeTags)) for (const s of excludeTags) { try { doc.querySelectorAll(s).forEach((n) => n.remove()); } catch (_) {} }
        let html;
        if (Array.isArray(includeTags) && includeTags.length) {
          const parts = [];
          for (const s of includeTags) { try { doc.querySelectorAll(s).forEach((n) => parts.push(n.outerHTML)); } catch (_) {} }
          html = parts.join('\n');
        } else if (onlyMain) {
          let article = null;
          try {
            // eslint-disable-next-line no-new-func
            const Readability = new Function(readability + '; return Readability;')();
            article = new Readability(doc.cloneNode(true), { charThreshold: 200 }).parse();
          } catch (_) {}
          if (article && article.content && article.textContent && article.textContent.trim().length > 200) html = article.content;
          else {
            doc.querySelectorAll('header,nav,footer,aside,[role=navigation],[role=banner],[role=contentinfo],form').forEach((n) => n.remove());
            html = (doc.querySelector('main') || doc.body || doc.documentElement).innerHTML;
          }
        } else {
          html = (doc.body || doc.documentElement).innerHTML;
        }
        return { meta, links, linkTitles, images, html };
      }, { readability: READABILITY_SRC, onlyMain, includeTags: opts.includeTags, excludeTags: opts.excludeTags });

      const data = {};
      let markdown = null;
      if (formats.markdown || formats.json || formats.summary) markdown = td.turndown(extracted.html || '').replace(/\n{3,}/g, '\n\n').trim();
      if (formats.markdown) data.markdown = markdown;
      if (formats.html) data.html = extracted.html;
      if (formats.rawHtml) data.rawHtml = rawHtml;
      if (formats.links) data.links = extracted.links;
      if (formats.images) data.images = extracted.images;
      if (formats.screenshot) {
        const buf = await page.screenshot({ fullPage: !!formats.screenshot.fullPage || opts.formats?.includes?.('screenshot@fullPage'), type: 'png' });
        data.screenshot = 'data:image/png;base64,' + buf.toString('base64');
      }
      if (formats.json) data.json = await llmJson(markdown, formats.json.prompt, formats.json.schema, url);
      if (formats.summary) data.summary = await llmText(`Summarize this web page in 3-6 sentences.\n\nURL: ${url}\n\n${markdown.slice(0, 60000)}`);

      data.metadata = {
        engine: 'browser',
        ...Object.fromEntries(Object.entries(extracted.meta).filter(([, v]) => v !== undefined)),
        sourceURL: opts.url,
        statusCode: res ? res.status() : null,
        contentType: res ? (res.headers()['content-type'] || '').split(';')[0] : null,
      };
      if (res && res.status() >= 400) data.metadata.error = `HTTP ${res.status()}`;
      if (challenge || (res && [403, 429].includes(res.status()))) {
        data.metadata.blocked = challenge || `HTTP ${res.status()}`;
        data.warning = 'This site showed a CAPTCHA/bot check. Do not retry in a loop. Open a browser session (/v1/sessions) on this URL and ask the human for help (POST /v1/sessions/{id}/human/request), or skip the site.';
      }
      data._linkTitles = extracted.linkTitles;
      if (opts.shareCookies !== false && !challenge) cookiejar.absorb(await ctx.cookies().catch(() => []));
      return data;
    } finally {
      await ctx.close().catch(() => {});
    }
  });
}

async function runAction(page, a) {
  switch (a?.type) {
    case 'wait': if (a.selector) await page.waitForSelector(a.selector, { timeout: 30000 }); else await page.waitForTimeout(Math.min(a.milliseconds || 1000, 30000)); break;
    case 'click': await page.click(a.selector, { timeout: 15000 }); break;
    case 'write': await page.keyboard.type(String(a.text || '')); break;
    case 'press': await page.keyboard.press(a.key); break;
    case 'scroll': await page.mouse.wheel(0, (a.direction === 'up' ? -1 : 1) * 2000); break;
    case 'executeJavascript': await page.evaluate(String(a.script || '')); break;
  }
}

// ---------- keep tool output small: maxChars cap + query-focused section picking ----------
const STOP = new Set('the a an and or of to in on for with by from at is are was were be been this that these those it its as what which who how why when where do does did can could should would will about into than then there their them they you your our we i me my not no yes more most less over under per vs'.split(' '));
const terms = (t) => String(t || '').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+.%-]*/gu)?.filter((w) => w.length > 1 && !STOP.has(w)) || [];
function focusText(md, { maxChars, query } = {}) {
  md = String(md || '');
  const total = md.length;
  let limit = parseInt(maxChars || 0, 10) || 0;
  if (query && !limit) limit = 6000;
  if (!limit || total <= limit && !query) return { text: md, meta: null };
  // split into blocks, remembering the heading each block sits under
  const blocks = [];
  let heading = '';
  for (const raw of md.split(/\n{2,}/)) {
    const b = raw.trim();
    if (!b) continue;
    if (/^#{1,6}\s/.test(b)) heading = b.split('\n')[0];
    blocks.push({ i: blocks.length, text: b, heading });
  }
  let picked;
  if (query) {
    const q = [...new Set(terms(query))];
    const df = {};
    for (const b of blocks) for (const t of new Set(terms(b.text + ' ' + b.heading))) df[t] = (df[t] || 0) + 1;
    for (const b of blocks) {
      const words = terms(b.text + ' ' + b.heading);
      const tf = {};
      for (const w of words) tf[w] = (tf[w] || 0) + 1;
      b.score = q.reduce((sc, t) => sc + (tf[t] ? (1 + Math.log(tf[t])) * Math.log(1 + blocks.length / (df[t] || 1)) : 0), 0) / Math.sqrt(10 + words.length);
      if (/^\|/.test(b.text) && b.score > 0) b.score *= 1.3; // tables usually hold the numbers
    }
    const ranked = blocks.filter((b) => b.score > 0).sort((a, b) => b.score - a.score);
    picked = [];
    let used = 0;
    for (const b of ranked) {
      const cost = b.text.length + 2 + (b.heading && !picked.some((p) => p.heading === b.heading) ? b.heading.length + 2 : 0);
      if (used + cost > limit) { if (used > limit * 0.6) break; else continue; }
      picked.push(b);
      used += cost;
    }
    // keep the block right after each match too (labels are often followed by their value)
    const have = new Set(picked.map((b) => b.i));
    for (const b of [...picked]) {
      const nb = blocks[b.i + 1];
      if (nb && !have.has(nb.i) && used + nb.text.length + 2 <= limit) { picked.push(nb); have.add(nb.i); used += nb.text.length + 2; }
    }
    picked.sort((a, b) => a.i - b.i);
  } else {
    picked = [];
    let used = 0;
    for (const b of blocks) {
      if (used + b.text.length + 2 > limit) {
        const room = limit - used - 2;
        if (room > 200) picked.push({ ...b, text: b.text.slice(0, room).replace(/\s+\S*$/, '') + ' …' });
        break;
      }
      picked.push(b);
      used += b.text.length + 2;
    }
  }
  const out = [];
  let lastI = -1;
  let lastHeading = null;
  for (const b of picked) {
    if (lastI >= 0 && b.i !== lastI + 1) out.push('…');
    if (query && b.heading && b.heading !== lastHeading && b.text !== b.heading) out.push(b.heading);
    out.push(b.text);
    lastI = b.i;
    lastHeading = b.heading;
  }
  let text = out.join('\n\n');
  if (!picked.length) text = query ? `(nothing on this page matched "${query}")` : md.slice(0, limit);
  if (!query && picked.length < blocks.length) text += '\n\n…';
  return { text, meta: { totalChars: total, returnedChars: text.length, truncated: text.length < total, ...(query ? { focusQuery: query, sectionsKept: picked.length, sectionsTotal: blocks.length } : {}) } };
}
function applyFocus(d, opts) {
  if (!opts || (!opts.maxChars && !opts.query && !opts.focus)) return d;
  const query = opts.query || opts.focus;
  for (const f of ['markdown', 'text']) {
    if (typeof d[f] === 'string') {
      const r = focusText(d[f], { maxChars: opts.maxChars, query });
      d[f] = r.text;
      if (r.meta) d.metadata = { ...(d.metadata || {}), ...r.meta };
    }
  }
  const cap = parseInt(opts.maxChars || 0, 10);
  if (cap) for (const f of ['html', 'rawHtml']) if (typeof d[f] === 'string' && d[f].length > cap) d[f] = d[f].slice(0, cap);
  if (cap && Array.isArray(d.links) && d.links.length > 200) d.links = d.links.slice(0, 200);
  return d;
}

const publicDoc = (d) => { const { _linkTitles, ...rest } = d; return rest; };

// ---------- LLM (any OpenAI-compatible endpoint, e.g. Moonshot/Kimi) ----------
function llmReady() { return S.llmBase && S.llmKey && S.llmModel; }
async function llmCall(messages, json) {
  if (!llmReady()) throw httpErr(501, 'LLM not configured: set LLM_BASE_URL, LLM_API_KEY and LLM_MODEL to use json/summary/extract');
  const r = await fetch(`${S.llmBase}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${S.llmKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: S.llmModel, messages, temperature: 0, ...(json ? { response_format: { type: 'json_object' } } : {}) }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw httpErr(502, 'LLM error: ' + (j.error?.message || r.status));
  return j.choices?.[0]?.message?.content || '';
}
async function llmText(prompt) { return llmCall([{ role: 'user', content: prompt }], false); }
async function llmJson(markdown, prompt, schema, url) {
  const sys = 'You extract structured data from web pages. Reply with a single JSON object only.' + (schema ? ' It must match this JSON schema: ' + JSON.stringify(schema) : '');
  const out = await llmCall([
    { role: 'system', content: sys },
    { role: 'user', content: `${prompt || 'Extract the key information from this page.'}\n\nPage (${url}):\n${String(markdown || '').slice(0, 60000)}` },
  ], true);
  try { return JSON.parse(out.replace(/^```(json)?|```$/g, '').trim()); } catch (_) { return { raw: out }; }
}

// ---------- robots.txt + sitemaps ----------
const robotsCache = new Map();
async function robotsFor(origin) {
  if (robotsCache.has(origin)) return robotsCache.get(origin);
  let rules = { disallow: [], allow: [], sitemaps: [] };
  try {
    const r = await fetch(origin + '/robots.txt', { signal: AbortSignal.timeout(8000) });
    if (r.ok) {
      let applies = false;
      for (const raw of (await r.text()).split('\n')) {
        const line = raw.split('#')[0].trim();
        const [k, ...rest] = line.split(':');
        const v = rest.join(':').trim();
        const key = (k || '').toLowerCase();
        if (key === 'user-agent') applies = v === '*';
        else if (key === 'sitemap' && v) rules.sitemaps.push(v);
        else if (applies && key === 'disallow' && v) rules.disallow.push(v);
        else if (applies && key === 'allow' && v) rules.allow.push(v);
      }
    }
  } catch (_) {}
  robotsCache.set(origin, rules);
  return rules;
}
function robotsAllowed(rules, url) {
  const p = new URL(url).pathname;
  const match = (pat) => { const re = new RegExp('^' + pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$')); return re.test(p); };
  const dis = rules.disallow.filter(match).sort((a, b) => b.length - a.length)[0];
  const al = rules.allow.filter(match).sort((a, b) => b.length - a.length)[0];
  return !dis || (al && al.length >= dis.length);
}
async function sitemapUrls(origin, max = 5000) {
  const rules = await robotsFor(origin);
  const queue = rules.sitemaps.length ? [...rules.sitemaps] : [origin + '/sitemap.xml'];
  const seen = new Set();
  const urls = [];
  while (queue.length && seen.size < 20 && urls.length < max) {
    const sm = queue.shift();
    if (seen.has(sm)) continue;
    seen.add(sm);
    try {
      const r = await fetch(sm, { signal: AbortSignal.timeout(10000) });
      if (!r.ok) continue;
      const xml = await r.text();
      const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, '&'));
      if (/<sitemapindex/i.test(xml)) queue.push(...locs);
      else urls.push(...locs);
    } catch (_) {}
  }
  return urls.slice(0, max);
}

function cleanUrl(u, ignoreQuery) {
  const x = new URL(u);
  x.hash = '';
  if (ignoreQuery) x.search = '';
  return x.toString();
}
function sameSite(u, base, includeSubdomains) {
  const h = new URL(u).hostname.replace(/^www\./, '');
  const b = new URL(base).hostname.replace(/^www\./, '');
  return h === b || (includeSubdomains && h.endsWith('.' + b));
}

// ---------- map ----------
async function map(opts) {
  const url = checkUrl(opts.url);
  const limit = Math.min(parseInt(opts.limit || 5000, 10), 100000);
  const includeSubdomains = opts.includeSubdomains !== false;
  const ignoreQuery = opts.ignoreQueryParameters !== false;
  const sitemapMode = opts.sitemap || 'include';
  const origin = new URL(url).origin;
  const found = new Map();
  const add = (u, title) => {
    try {
      if (!/^https?:/.test(u) || !sameSite(u, url, includeSubdomains)) return;
      const c = cleanUrl(u, ignoreQuery);
      if (!found.has(c)) found.set(c, { url: c, ...(title ? { title } : {}) });
      else if (title && !found.get(c).title) found.get(c).title = title;
    } catch (_) {}
  };
  if (sitemapMode !== 'skip') for (const u of await sitemapUrls(origin)) add(u);
  if (sitemapMode !== 'only') {
    add(url);
    try {
      const d = await scrape({ url, formats: ['links'], timeout: opts.timeout || 45000 });
      for (const l of d.links || []) add(l, d._linkTitles?.[l]);
    } catch (_) {}
  }
  let links = [...found.values()];
  if (opts.search) {
    const terms = String(opts.search).toLowerCase().split(/\s+/).filter(Boolean);
    const score = (l) => terms.reduce((s, t) => s + (l.url.toLowerCase().includes(t) ? 2 : 0) + ((l.title || '').toLowerCase().includes(t) ? 1 : 0), 0);
    links = links.map((l) => [score(l), l]).sort((a, b) => b[0] - a[0]).map(([, l]) => l);
  }
  return { success: true, links: links.slice(0, limit) };
}

// ---------- crawl (async job) ----------
const crawls = new Map();
function crawlMetaFile(id) { return path.join(CRAWL_DIR, id + '.json'); }
function crawlDataFile(id) { return path.join(CRAWL_DIR, id + '.ndjson'); }
function saveCrawl(job) {
  const { queue, seen, cancelled, ...meta } = job;
  fs.writeFileSync(crawlMetaFile(job.id), JSON.stringify(meta));
}

function startCrawl(opts) {
  const url = checkUrl(opts.url);
  const id = crypto.randomUUID();
  const job = {
    id, url, status: 'scraping', total: 0, completed: 0, creditsUsed: 0,
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    options: {
      limit: Math.min(parseInt(opts.limit || 100, 10), S.crawlMaxPages),
      maxDiscoveryDepth: opts.maxDiscoveryDepth ?? opts.maxDepth ?? 10,
      includePaths: opts.includePaths || [], excludePaths: opts.excludePaths || [],
      crawlEntireDomain: !!opts.crawlEntireDomain, allowSubdomains: !!opts.allowSubdomains,
      ignoreQueryParameters: !!opts.ignoreQueryParameters, regexOnFullURL: !!opts.regexOnFullURL,
      sitemap: opts.sitemap || 'include', delay: Math.min(parseFloat(opts.delay || 0), 30),
      maxConcurrency: Math.min(Math.max(parseInt(opts.maxConcurrency || 2, 10), 1), S.concurrency),
      scrapeOptions: opts.scrapeOptions || {},
    },
    errors: [], robotsBlocked: [],
  };
  fs.writeFileSync(crawlDataFile(id), '');
  crawls.set(id, job);
  saveCrawl(job);
  runCrawl(job).catch((e) => { job.status = 'failed'; job.error = e.message; saveCrawl(job); });
  return { success: true, id, url: `/v2/crawl/${id}` };
}

async function runCrawl(job) {
  const o = job.options;
  const start = new URL(job.url);
  const basePath = start.pathname.replace(/[^/]*$/, '');
  const rules = await robotsFor(start.origin);
  const inc = o.includePaths.map((p) => new RegExp(p));
  const exc = o.excludePaths.map((p) => new RegExp(p));
  const allowed = (u) => {
    const x = new URL(u);
    if (!sameSite(u, job.url, o.allowSubdomains)) return false;
    if (!o.crawlEntireDomain && !x.pathname.startsWith(basePath)) return false;
    const target = o.regexOnFullURL ? u : x.pathname;
    if (inc.length && !inc.some((r) => r.test(target))) return false;
    if (exc.some((r) => r.test(target))) return false;
    if (/\.(jpg|jpeg|png|gif|webp|svg|ico|css|js|zip|gz|mp4|mp3|woff2?|ttf|exe|dmg)(\?|$)/i.test(x.pathname)) return false;
    return true;
  };
  job.seen = new Set();
  job.queue = [];
  const enqueue = (u, depth) => {
    let c;
    try { c = cleanUrl(u, o.ignoreQueryParameters); } catch (_) { return; }
    if (job.seen.has(c) || job.seen.size >= o.limit * 5 || !allowed(c)) return;
    job.seen.add(c);
    job.queue.push({ url: c, depth });
  };
  if (o.sitemap !== 'only') enqueue(job.url, 0);
  if (o.sitemap !== 'skip') for (const u of await sitemapUrls(start.origin, o.limit * 5)) enqueue(u, 0);

  const out = fs.createWriteStream(crawlDataFile(job.id), { flags: 'a' });
  const worker = async () => {
    while (!job.cancelled && job.completed < o.limit) {
      const item = job.queue.shift();
      if (!item) {
        if (job.inFlight > 0) { await new Promise((r) => setTimeout(r, 300)); continue; }
        return;
      }
      if (!robotsAllowed(rules, item.url)) { job.robotsBlocked.push(item.url); continue; }
      job.inFlight = (job.inFlight || 0) + 1;
      job.total = Math.min(job.completed + job.queue.length + job.inFlight, o.limit);
      try {
        const so = o.scrapeOptions;
        const fm = normFormats(so.formats);
        const base = Array.isArray(so.formats) && so.formats.length ? so.formats : ['markdown'];
        const d = await scrape({ ...so, url: item.url, formats: fm.links ? base : [...base, 'links'] });
        if (item.depth < o.maxDiscoveryDepth) for (const l of d.links || []) enqueue(l, item.depth + 1);
        if (!fm.links) delete d.links;
        if (job.completed < o.limit) {
          job.completed++;
          job.creditsUsed++;
          out.write(JSON.stringify(applyFocus(publicDoc(d), so)) + '\n');
        }
      } catch (e) {
        job.errors.push({ url: item.url, error: e.message });
      } finally {
        job.inFlight--;
      }
      job.total = Math.min(job.completed + job.queue.length + job.inFlight, o.limit);
      if (o.delay) await new Promise((r) => setTimeout(r, o.delay * 1000));
    }
  };
  await Promise.all(Array.from({ length: o.maxConcurrency }, worker));
  await new Promise((r) => out.end(r));
  job.total = job.completed;
  job.status = job.cancelled ? 'cancelled' : 'completed';
  job.completedAt = new Date().toISOString();
  delete job.queue; delete job.seen;
  saveCrawl(job);
}

function getCrawl(id, skip = 0, base = '') {
  let job = crawls.get(id);
  if (!job) {
    try { job = JSON.parse(fs.readFileSync(crawlMetaFile(id), 'utf8')); } catch (_) { return null; }
  }
  let docs = [];
  try { docs = fs.readFileSync(crawlDataFile(id), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (_) {}
  // keep responses under ~10 MB by paging
  const page = [];
  let size = 0;
  let i = skip;
  for (; i < docs.length; i++) {
    const s = JSON.stringify(docs[i]).length;
    if (page.length && size + s > 10 * 1024 * 1024) break;
    page.push(docs[i]);
    size += s;
  }
  return {
    success: true, status: job.status, total: job.total, completed: job.completed, creditsUsed: job.creditsUsed,
    expiresAt: job.expiresAt, next: i < docs.length ? `${base}/v2/crawl/${id}?skip=${i}` : null, data: page,
    ...(job.error ? { error: job.error } : {}),
  };
}
function crawlErrors(id) {
  const job = crawls.get(id) || (() => { try { return JSON.parse(fs.readFileSync(crawlMetaFile(id), 'utf8')); } catch (_) { return null; } })();
  if (!job) return null;
  return { errors: job.errors || [], robotsBlocked: job.robotsBlocked || [] };
}
function cancelCrawl(id) {
  const job = crawls.get(id);
  if (!job || job.status !== 'scraping') return false;
  job.cancelled = true;
  return true;
}
function listCrawls() {
  return fs.readdirSync(CRAWL_DIR).filter((f) => f.endsWith('.json')).map((f) => {
    try { const j = crawls.get(f.slice(0, -5)) || JSON.parse(fs.readFileSync(path.join(CRAWL_DIR, f), 'utf8')); return { id: j.id, url: j.url, status: j.status, completed: j.completed, createdAt: j.createdAt }; } catch (_) { return null; }
  }).filter(Boolean).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}
function cleanupCrawls() {
  for (const f of fs.readdirSync(CRAWL_DIR)) {
    const p = path.join(CRAWL_DIR, f);
    try { if (Date.now() - fs.statSync(p).mtimeMs > config.retentionDays * 86400000) fs.rmSync(p, { force: true }); } catch (_) {}
  }
}
setInterval(cleanupCrawls, 3600 * 1000).unref();

// ---------- extract (async job) ----------
const extracts = new Map();
function startExtract(opts) {
  if (!llmReady()) throw httpErr(501, 'LLM not configured: set LLM_BASE_URL, LLM_API_KEY and LLM_MODEL');
  const urls = (Array.isArray(opts.urls) ? opts.urls : []).slice(0, 25);
  if (!urls.length) throw httpErr(400, 'urls is required');
  const id = crypto.randomUUID();
  const job = { id, status: 'processing', data: null, expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString() };
  extracts.set(id, job);
  (async () => {
    const pages = [];
    for (const u of urls) {
      let targets = [u];
      if (/\/\*$/.test(u)) targets = (await map({ url: u.replace(/\/\*$/, '/'), limit: 10 })).links.map((l) => l.url);
      for (const t of targets) {
        try { pages.push({ url: t, markdown: (await scrape({ url: t, formats: ['markdown'] })).markdown }); } catch (e) { pages.push({ url: t, error: e.message }); }
      }
    }
    const per = Math.floor(60000 / Math.max(pages.length, 1));
    const combined = pages.map((p) => `## ${p.url}\n${p.markdown ? p.markdown.slice(0, per) : '(failed: ' + p.error + ')'}`).join('\n\n');
    job.data = await llmJson(combined, opts.prompt, opts.schema, urls.join(', '));
    job.sources = pages.map((p) => p.url);
    job.status = 'completed';
  })().catch((e) => { job.status = 'failed'; job.error = e.message; });
  return { success: true, id };
}
function getExtract(id) {
  const j = extracts.get(id);
  return j ? { success: j.status !== 'failed', status: j.status, data: j.data, expiresAt: j.expiresAt, ...(j.error ? { error: j.error } : {}) } : null;
}

// ---------- documents (self-hosted Docling: PDF, Word, Excel, PowerPoint, images, HTML) ----------
const DOC_EXT = /\.(pdf|docx|pptx|xlsx|png|jpe?g|tiff?|bmp)(\?|#|$)/i;
const TO_FORMAT = { markdown: 'md', html: 'html', text: 'text', json: 'json' };
async function doclingFetch(pathname, init = {}) {
  const r = await fetch(S.docling + pathname, { ...init, signal: AbortSignal.timeout(60000) });
  const body = await r.json().catch(() => ({}));
  return { r, body };
}
async function parseDoc(opts) {
  if (!S.docling) throw httpErr(501, 'document parsing not configured: set DOCLING_URL');
  const formats = (Array.isArray(opts.formats) && opts.formats.length ? opts.formats : ['markdown']).map((f) => (typeof f === 'string' ? f : f.type)).filter((f) => TO_FORMAT[f]);
  if (!formats.length) formats.push('markdown');
  const options = {
    to_formats: formats.map((f) => TO_FORMAT[f]),
    do_ocr: opts.ocr !== false,
    force_ocr: !!opts.forceOcr,
    table_mode: opts.tableMode === 'fast' ? 'fast' : 'accurate',
    image_export_mode: 'placeholder',
    abort_on_error: false,
    ...(Array.isArray(opts.ocrLang) ? { ocr_lang: opts.ocrLang } : {}),
  };
  let label;
  let sourceA; let sourceB;
  if (opts.url) {
    label = checkUrl(opts.url);
    sourceA = { http_sources: [{ url: label }] };
    sourceB = { sources: [{ kind: 'http', url: label }] };
  } else if (opts.path) {
    // Read a file from OpenClaw's media folder (read-only mount), whatever its permissions
    if (!S.mediaDir) throw httpErr(501, 'reading files by path is not enabled (MEDIA_DIR not set)');
    const raw = String(opts.path).replace(/\\/g, '/');
    const prefix = S.mediaPrefixes.find((p) => raw === p || raw.startsWith(p + '/'));
    const rel = prefix ? raw.slice(prefix.length) : raw;
    const full = path.resolve(S.mediaDir, '.' + (rel.startsWith('/') ? rel : '/' + rel));
    if (!full.startsWith(path.resolve(S.mediaDir) + path.sep)) throw httpErr(403, 'path must be inside the media folder (e.g. /workspace/media/inbound/...)');
    let st;
    try { st = fs.statSync(full); } catch (_) { throw httpErr(404, 'file not found: ' + raw); }
    if (!st.isFile()) throw httpErr(400, 'not a file: ' + raw);
    if (st.size > 50 * 1024 * 1024) throw httpErr(413, 'file larger than 50 MB');
    const filename = path.basename(full).replace(/[^\w.\- ]/g, '_');
    label = filename;
    const b64 = fs.readFileSync(full).toString('base64');
    sourceA = { file_sources: [{ base64_string: b64, filename }] };
    sourceB = { sources: [{ kind: 'file', base64_string: b64, filename }] };
  } else if (opts.file) {
    const filename = String(opts.filename || 'document.pdf').replace(/[^\w.\- ]/g, '_');
    label = filename;
    const b64 = String(opts.file).replace(/^data:[^,]*,/, '');
    sourceA = { file_sources: [{ base64_string: b64, filename }] };
    sourceB = { sources: [{ kind: 'file', base64_string: b64, filename }] };
  } else throw httpErr(400, 'send "url", "path" (a file under /workspace/media/...) or "file" (base64) with "filename"');

  const post = (src) => doclingFetch('/v1/convert/source/async', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ options, ...src }) });
  let { r, body } = await post(sourceA).catch((e) => { throw httpErr(503, 'document reader not reachable (it may still be starting): ' + e.message); });
  if (r.status === 422) ({ r, body } = await post(sourceB));
  if (!r.ok || !body.task_id) throw httpErr(502, 'document reader error: ' + (body.detail ? JSON.stringify(body.detail).slice(0, 300) : r.status));
  const id = body.task_id;
  const deadline = Date.now() + S.parseTimeoutSec * 1000;
  let status = body.task_status;
  while (!['success', 'failure'].includes(status)) {
    if (Date.now() > deadline) throw httpErr(504, 'document took too long to process');
    await new Promise((res) => setTimeout(res, 2000));
    const p = await doclingFetch(`/v1/status/poll/${id}`);
    status = p.body.task_status;
  }
  const res = await doclingFetch(`/v1/result/${id}`);
  const doc = res.body.document || {};
  if (status === 'failure' || res.body.status === 'failure') throw httpErr(422, 'could not read document: ' + JSON.stringify(res.body.errors || []).slice(0, 300));
  const data = {};
  if (formats.includes('markdown')) data.markdown = doc.md_content || '';
  if (formats.includes('html')) data.html = doc.html_content || '';
  if (formats.includes('text')) data.text = doc.text_content || '';
  if (formats.includes('json')) data.document = doc.json_content || null;
  data.metadata = {
    ...(opts.url ? { sourceURL: opts.url, url: opts.url } : { filename: label, ...(opts.path ? { path: opts.path } : {}) }),
    title: doc.filename || label,
    status: res.body.status,
    processingTime: res.body.processing_time,
    ...(res.body.errors && res.body.errors.length ? { errors: res.body.errors } : {}),
  };
  return data;
}

// ---------- search (self-hosted SearXNG) ----------
const TBS = { 'qdr:h': 'day', 'qdr:d': 'day', 'qdr:w': 'week', 'qdr:m': 'month', 'qdr:y': 'year' };
async function searx(q, { category, timeRange, lang, pageno }) {
  const u = new URL(S.searxng + '/search');
  u.searchParams.set('q', q);
  u.searchParams.set('format', 'json');
  if (category) u.searchParams.set('categories', category);
  if (timeRange) u.searchParams.set('time_range', timeRange);
  if (lang) u.searchParams.set('language', lang);
  if (pageno) u.searchParams.set('pageno', String(pageno));
  const r = await fetch(u, { signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw httpErr(502, 'search backend error ' + r.status);
  return r.json();
}
async function search(opts) {
  if (!S.searxng) throw httpErr(501, 'search not configured: set SEARXNG_URL to a SearXNG instance with JSON output enabled');
  const q = String(opts.query || '').trim();
  if (!q) throw httpErr(400, 'query is required');
  const limit = Math.min(Math.max(parseInt(opts.limit || 5, 10), 1), 50);
  const timeRange = TBS[opts.tbs] || (['day', 'week', 'month', 'year'].includes(opts.timeRange) ? opts.timeRange : undefined);
  const lang = opts.lang || opts.location?.languages?.[0];
  const sources = (Array.isArray(opts.sources) && opts.sources.length ? opts.sources : ['web']).map((x) => (typeof x === 'string' ? x : x.type));
  const data = {};
  const unresponsive = new Set();
  for (const src of sources) {
    const category = src === 'news' ? 'news' : src === 'images' ? 'images' : 'general';
    const seen = new Set();
    const items = [];
    for (let page = 1; page <= 3 && items.length < limit; page++) {
      const j = await searx(q, { category, timeRange, lang, pageno: page });
      (j.unresponsive_engines || []).forEach((e) => unresponsive.add(Array.isArray(e) ? e[0] : e));
      const before = items.length;
      for (const x of j.results || []) {
        if (!x.url || seen.has(x.url)) continue;
        seen.add(x.url);
        if (src === 'images') items.push({ url: x.img_src || x.url, title: x.title, imageUrl: x.img_src, sourceUrl: x.url });
        else if (src === 'news') items.push({ url: x.url, title: x.title, snippet: x.content, date: x.publishedDate || null });
        else items.push({ url: x.url, title: x.title, description: x.content, engines: x.engines });
        if (items.length >= limit) break;
      }
      if (items.length === before) break;
    }
    data[src] = items;
  }
  if (data.web && opts.scrapeOptions && Object.keys(opts.scrapeOptions).length) {
    await Promise.all(data.web.map(async (w) => { try { Object.assign(w, applyFocus(publicDoc(await scrape({ ...opts.scrapeOptions, url: w.url })), { maxChars: 4000, query: q, ...opts.scrapeOptions })); } catch (e) { w.error = e.message; } }));
  }
  const out = { success: true, data };
  if (unresponsive.size) out.warning = 'Some search engines did not answer: ' + [...unresponsive].join(', ');
  return out;
}

async function shutdown() { try { if (browserP) await (await browserP).close(); } catch (_) {} }

module.exports = {
  getBrowser,
  scrape: async (o) => ({ success: true, data: applyFocus(publicDoc(await scrape(o)), o) }),
  parse: async (o) => ({ success: true, data: applyFocus(await parseDoc(o), o) }),
  focusText,
  map, startCrawl, getCrawl, crawlErrors, cancelCrawl, listCrawls, startExtract, getExtract, search, shutdown,
  status: () => ({ llm: !!llmReady(), search: !!S.searxng, documents: !!S.docling, concurrency: S.concurrency, crawlMaxPages: S.crawlMaxPages }),
};
