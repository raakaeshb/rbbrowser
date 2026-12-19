const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFile } = require('child_process');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');
const config = require('./config');
const mgr = require('./sessions');

// ---------- API key ----------
if (!config.apiKey) {
  const keyFile = path.join(config.dataDir, 'api_key.txt');
  if (fs.existsSync(keyFile)) config.apiKey = fs.readFileSync(keyFile, 'utf8').trim();
  else {
    config.apiKey = 'rbb_' + crypto.randomBytes(24).toString('base64url');
    fs.writeFileSync(keyFile, config.apiKey, { mode: 0o600 });
  }
  console.log(`[rbbrowser] No API_KEY set. Using key stored in ${keyFile}`);
}

function keyFrom(req) {
  const h = req.headers['x-api-key'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (h) return h;
  // Query-string keys only where a browser cannot send headers: the MP4 download link, the CDP connect URL the docs give agents, and the live view.
  const path = new URL(req.url, 'http://x').pathname;
  const queryOk = (req.method === 'GET' && /^\/v1\/sessions\/[\w-]+\/recording\.mp4$/.test(path)) ||
    (req.headers.upgrade === 'websocket' && /^\/v1\/(live|connect)\/[\w-]+$/.test(path));
  if (!queryOk) return '';
  return new URL(req.url, 'http://x').searchParams.get('apiKey') || '';
}


function validKey(k) {
  const a = Buffer.from(String(k));
  const b = Buffer.from(config.apiKey);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function wsBase(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${config.port}`;
  const proto = (req.headers['x-forwarded-proto'] || '').startsWith('https') ? 'wss' : 'ws';
  return `${proto}://${host}`;
}

const app = express();
app.use(express.json({ limit: '60mb' })); // documents can be sent as base64
app.use('/', express.static(path.join(__dirname, '..', 'public'), {
  setHeaders: (res, f) => { if (f.endsWith('.html')) res.setHeader('Cache-Control', 'no-store'); },
}));
app.get('/health', (_req, res) => res.json({ ok: true, running: mgr.runningCount(), max: config.maxSessions }));

// ---------- MCP server (agents' native tools) ----------
require('./mcp').mount(app, validKey, keyFrom);

// ---------- token gateway (OpenRouter proxy) ----------
const gateway = require('./gateway');
// The gateway forwards the caller's OpenRouter key in Authorization. The port is bound to 127.0.0.1, so /llm stays open on loopback.
app.use('/llm', gateway.router);

const api = express.Router();
api.use((req, res, next) => (validKey(keyFrom(req)) ? next() : res.status(401).json({ error: 'invalid API key' })));

const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => {
  res.status(e.status || 500).json({ error: e.message });
});

// Sessions
api.post('/sessions', wrap(async (req, res) => {
  const s = await mgr.create(req.body || {});
  res.status(201).json(mgr.publicView(s.id, wsBase(req)));
}));
api.get('/sessions', (req, res) => res.json(mgr.list(wsBase(req), req.query.status)));
api.get('/sessions/:id', (req, res) => {
  const s = mgr.publicView(req.params.id, wsBase(req));
  s ? res.json(s) : res.status(404).json({ error: 'not found' });
});
api.post('/sessions/:id/stop', wrap(async (req, res) => {
  if (!mgr.live.has(req.params.id)) return res.status(404).json({ error: 'not running' });
  await mgr.stop(req.params.id, 'COMPLETED', 'stopped via API');
  res.json(mgr.publicView(req.params.id, wsBase(req)));
}));
api.delete('/sessions/:id', wrap(async (req, res) => {
  const id = req.params.id;
  if (mgr.live.has(id)) await mgr.stop(id, 'COMPLETED', 'deleted');
  mgr.deleteSession(id) ? res.json({ deleted: true }) : res.status(404).json({ error: 'not found' });
}));
// Bulk delete every session that is no longer running
api.delete('/sessions', wrap(async (_req, res) => {
  const ids = Object.values(mgr.meta).filter((m) => !mgr.live.has(m.id)).map((m) => m.id);
  for (const id of ids) mgr.deleteSession(id);
  res.json({ deleted: ids.length });
}));
api.get('/sessions/:id/human', (req, res) => {
  const h = mgr.humanStatus(req.params.id);
  h ? res.json(h) : res.status(404).json({ error: 'not found' });
});
api.post('/sessions/:id/human/request', (req, res) => {
  const h = mgr.requestHuman(req.params.id, req.body?.reason);
  h ? res.json(h) : res.status(404).json({ error: 'not running' });
});
api.post('/sessions/:id/human/done', (req, res) => {
  mgr.resolveHuman(req.params.id) ? res.json({ resolved: true }) : res.status(404).json({ error: 'not running' });
});
api.post('/sessions/:id/human/wait', wrap(async (req, res) => {
  const t = Math.min(Math.max(parseInt(req.query.timeout || req.body?.timeout || '600', 10), 1), 1800);
  req.setTimeout((t + 30) * 1000);
  res.json(await mgr.waitHuman(req.params.id, t));
}));
api.get('/sessions/:id/logs', (req, res) => {
  if (!mgr.meta[req.params.id]) return res.status(404).json({ error: 'not found' });
  res.json(mgr.logs(req.params.id, req.query.type));
});
api.get('/sessions/:id/recording', (req, res) => {
  if (!mgr.meta[req.params.id]) return res.status(404).json({ error: 'not found' });
  res.json(mgr.recording(req.params.id));
});
api.get('/sessions/:id/frames/:n.jpg', (req, res) => {
  const n = parseInt(req.params.n, 10);
  if (!mgr.meta[req.params.id] || !Number.isInteger(n)) return res.status(404).end();
  const f = path.join(mgr.sessionDir(req.params.id), 'frames', `${n}.jpg`);
  fs.existsSync(f) ? res.sendFile(f) : res.status(404).end();
});
api.get('/sessions/:id/screenshot.jpg', (req, res) => {
  const rt = mgr.live.get(req.params.id);
  if (!rt?.lastFrame) return res.status(404).json({ error: 'no frame yet' });
  res.type('image/jpeg').send(rt.lastFrame);
});
// Replay as MP4 (needs ffmpeg). Built once after the session ends, then cached.
api.get('/sessions/:id/recording.mp4', wrap(async (req, res) => {
  const id = req.params.id;
  const m = mgr.meta[id];
  if (!m) return res.status(404).json({ error: 'not found' });
  if (m.status === 'RUNNING') return res.status(409).json({ error: 'session still running' });
  const dir = mgr.sessionDir(id);
  const out = path.join(dir, 'recording.mp4');
  if (!fs.existsSync(out)) {
    const frames = mgr.recording(id);
    if (!frames.length) return res.status(404).json({ error: 'no frames recorded' });
    const lines = [];
    for (let i = 0; i < frames.length; i++) {
      const next = frames[i + 1]?.t ?? frames[i].t + 1000;
      lines.push(`file 'frames/${frames[i].n}.jpg'`, `duration ${Math.min(Math.max((next - frames[i].t) / 1000, 0.04), 10).toFixed(3)}`);
    }
    lines.push(`file 'frames/${frames[frames.length - 1].n}.jpg'`);
    fs.writeFileSync(path.join(dir, 'concat.txt'), lines.join('\n'));
    await new Promise((resolve, reject) => execFile('ffmpeg', [
      '-y', '-f', 'concat', '-safe', '0', '-i', 'concat.txt',
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=10', '-c:v', 'libx264', '-preset', 'veryfast',
      '-pix_fmt', 'yuv420p', 'recording.mp4',
    ], { cwd: dir, timeout: 300000 }, (err, _o, stderr) => (err ? reject(new Error('ffmpeg failed: ' + String(stderr).slice(-300))) : resolve())));
  }
  res.sendFile(out);
}));

// Contexts (saved logins / cookies / localStorage)
api.post('/contexts', (req, res) => res.status(201).json(mgr.createContext(req.body?.name)));
api.get('/contexts', (_req, res) => res.json(Object.values(mgr.contexts)));
api.delete('/contexts/:id', wrap(async (req, res) => {
  mgr.deleteContext(req.params.id) ? res.json({ deleted: true }) : res.status(404).json({ error: 'not found' });
}));

api.get('/llm/usage', (req, res) => res.json(gateway.report(parseInt(req.query.days || '7', 10))));
api.get('/llm/settings', (_req, res) => res.json(gateway.settings()));
api.get('/llm/debug', (_req, res) => res.json(gateway.debug()));
const cookiejar = require('./cookiejar');
api.get('/cookiejar', (_req, res) => res.json(cookiejar.summary()));
api.delete('/cookiejar', (req, res) => res.json({ removed: cookiejar.clear(req.query.site) }));
app.use('/v1', api);

// ---------- Firecrawl-compatible API (v2) ----------
const scraper = require('./scraper');
const fc = express.Router();
fc.use((req, res, next) => (validKey(keyFrom(req)) ? next() : res.status(401).json({ success: false, error: 'invalid API key' })));
const fcWrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => {
  res.status(e.status || 500).json({ success: false, error: e.message });
});
const httpBase = (req) => wsBase(req).replace(/^ws/, 'http');
fc.post('/scrape', fcWrap(async (req, res) => res.json(await scraper.scrape(req.body || {}))));
fc.post('/parse', fcWrap(async (req, res) => { req.setTimeout(20 * 60 * 1000); res.json(await scraper.parse(req.body || {})); }));
fc.post('/map', fcWrap(async (req, res) => res.json(await scraper.map(req.body || {}))));
fc.post('/crawl', fcWrap(async (req, res) => {
  const r = scraper.startCrawl(req.body || {});
  res.json({ ...r, url: httpBase(req) + r.url });
}));
fc.get('/crawl/active', (_req, res) => res.json({ success: true, crawls: scraper.listCrawls().filter((c) => c.status === 'scraping') }));
fc.get('/crawl/:id', (req, res) => {
  const r = scraper.getCrawl(req.params.id, parseInt(req.query.skip || '0', 10), httpBase(req));
  r ? res.json(r) : res.status(404).json({ success: false, error: 'crawl not found' });
});
fc.get('/crawl/:id/errors', (req, res) => {
  const r = scraper.crawlErrors(req.params.id);
  r ? res.json(r) : res.status(404).json({ success: false, error: 'crawl not found' });
});
fc.delete('/crawl/:id', (req, res) => res.json({ success: scraper.cancelCrawl(req.params.id), status: 'cancelled' }));
fc.post('/extract', fcWrap(async (req, res) => res.json(scraper.startExtract(req.body || {}))));
fc.get('/extract/:id', (req, res) => {
  const r = scraper.getExtract(req.params.id);
  r ? res.json(r) : res.status(404).json({ success: false, error: 'extract job not found' });
});
fc.post('/search', fcWrap(async (req, res) => res.json(await scraper.search(req.body || {}))));
fc.get('/status', (_req, res) => res.json({ success: true, ...scraper.status() }));
// ---------- reports & documents ----------
const { render } = require('./render');
fc.post('/render', fcWrap(async (req, res) => { req.setTimeout(5 * 60 * 1000); res.json(await render(req.body || {}, scraper.getBrowser)); }));

// ---------- code sandbox ----------
const sandbox = require('./sandbox');
fc.post('/python', fcWrap(async (req, res) => { req.setTimeout(12 * 60 * 1000); res.json(await sandbox.run(req.body || {})); }));
fc.get('/python/status', (_req, res) => res.json({ success: true, ...sandbox.stats() }));

// ---------- long-term memory ----------
const memory = require('./memory');
fc.post('/memory', fcWrap(async (req, res) => {
  const b = req.body || {};
  let text = b.text;
  let title = b.title;
  let source = b.source || null;
  if (!text && b.url) {
    const d = (await scraper.scrape({ url: b.url, formats: ['markdown'], query: b.query })).data;
    text = d.markdown; title = title || d.metadata?.title; source = source || b.url;
  } else if (!text && b.path) {
    const d = (await scraper.parse({ path: b.path })).data;
    text = d.markdown; title = title || d.metadata?.filename; source = source || b.path;
  }
  res.status(201).json({ success: true, ...(await memory.add({ text, title, agent: b.agent, private: b.private, tags: b.tags, source })) });
}));
fc.post('/memory/search', fcWrap(async (req, res) => res.json({ success: true, results: await memory.search(req.body || {}) })));
fc.get('/memory/status', fcWrap(async (_req, res) => res.json({ success: true, ...(await memory.status()) })));
fc.get('/memory', fcWrap(async (req, res) => res.json({ success: true, memories: await memory.list({ agent: req.query.agent, spaces: req.query.space ? [req.query.space] : undefined, tags: req.query.tag ? [req.query.tag] : undefined, limit: req.query.limit, all: req.query.all === '1' }) })));
fc.get('/memory/:id', fcWrap(async (req, res) => { const m = await memory.get(req.params.id); m ? res.json({ success: true, memory: m }) : res.status(404).json({ success: false, error: 'memory not found' }); }));
fc.delete('/memory/:id', fcWrap(async (req, res) => res.json({ success: await memory.remove(req.params.id) })));

// ---------- change monitor ----------
const monitor = require('./monitor');
fc.post('/monitors', fcWrap(async (req, res) => res.status(201).json({ success: true, monitor: monitor.create(req.body || {}) })));
fc.get('/monitors', (req, res) => res.json({ success: true, monitors: monitor.list(req.query.agent) }));
fc.get('/monitors/changes', (req, res) => res.json({ success: true, changes: monitor.feed(parseInt(req.query.since || '0', 10), req.query.agent) }));
fc.get('/monitors/:id', (req, res) => { const m = monitor.get(req.params.id); m ? res.json({ success: true, monitor: m }) : res.status(404).json({ success: false, error: 'monitor not found' }); });
fc.patch('/monitors/:id', (req, res) => { const m = monitor.update(req.params.id, req.body || {}); m ? res.json({ success: true, monitor: m }) : res.status(404).json({ success: false, error: 'monitor not found' }); });
fc.delete('/monitors/:id', (req, res) => res.json({ success: monitor.remove(req.params.id) }));
fc.post('/monitors/:id/check', fcWrap(async (req, res) => { const m = await monitor.check(req.params.id, { manual: true }); m ? res.json({ success: true, monitor: monitor.get(req.params.id) }) : res.status(404).json({ success: false, error: 'monitor not found' }); }));
app.use('/v2', fc);

// ---------- WebSockets: CDP proxy for agents, live view for humans ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });

server.on('upgrade', (req, socket, head) => {
  const u = new URL(req.url, 'http://x');
  const connect = u.pathname.match(/^\/v1\/connect\/([\w-]+)$/);
  const live = u.pathname.match(/^\/v1\/live\/([\w-]+)$/);
  if ((!connect && !live) || !validKey(keyFrom(req))) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    return socket.destroy();
  }
  const id = (connect || live)[1];
  if (!mgr.live.has(id)) {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (client) => {
    if (live) return mgr.addViewer(id, client);

    const target = mgr.clientConnected(id);
    const upstream = new WebSocket(target, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
    const pending = [];
    let closed = false;
    const closeBoth = () => {
      if (closed) return;
      closed = true;
      try { client.close(); } catch (_) {}
      try { upstream.close(); } catch (_) {}
      mgr.clientDisconnected(id);
    };
    client.on('message', (data, isBinary) => {
      if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
      else pending.push([data, isBinary]);
    });
    upstream.on('open', () => { for (const [d, b] of pending) upstream.send(d, { binary: b }); pending.length = 0; });
    upstream.on('message', (data, isBinary) => { if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary }); });
    client.on('close', closeBoth);
    upstream.on('close', closeBoth);
    client.on('error', closeBoth);
    upstream.on('error', closeBoth);
  });
});

server.listen(config.port, config.host, () => {
  console.log(`[rbbrowser] listening on http://${config.host}:${config.port}  (chrome: ${config.chromePath})`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    console.log('[rbbrowser] shutting down…');
    await mgr.shutdown();
    await require('./scraper').shutdown();
    process.exit(0);
  });
}
