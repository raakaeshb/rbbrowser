const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { chromium } = require('playwright-core');
const config = require('./config');

const { DETECT_CHALLENGE } = require('./detect');
const cookiejar = require('./cookiejar');

const SESSIONS_FILE = path.join(config.dataDir, 'sessions.json');
const CONTEXTS_FILE = path.join(config.dataDir, 'contexts.json');

function newId(prefix) {
  return prefix + '_' + crypto.randomBytes(9).toString('base64url');
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return fallback; }
}

function writeJsonAtomic(file, obj) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

class Manager extends EventEmitter {
  constructor() {
    super();
    this.meta = readJson(SESSIONS_FILE, {});      // id -> persisted metadata
    this.contexts = readJson(CONTEXTS_FILE, {});  // id -> context metadata
    this.live = new Map();                         // id -> runtime state
    // Crash recovery: anything left RUNNING did not shut down cleanly
    for (const m of Object.values(this.meta)) {
      if (m.status === 'RUNNING') { m.status = 'ERROR'; m.error = 'server restarted'; m.endedAt = m.endedAt || new Date().toISOString(); }
    }
    for (const c of Object.values(this.contexts)) c.inUseBy = null;
    fs.rmSync(path.join(config.dataDir, 'tmp'), { recursive: true, force: true });
    fs.mkdirSync(path.join(config.dataDir, 'tmp'), { recursive: true });
    this.saveMeta();
    this.saveContexts();
    setInterval(() => this.cleanupOld(), 60 * 60 * 1000).unref();
  }

  saveMeta() { writeJsonAtomic(SESSIONS_FILE, this.meta); }
  saveContexts() { writeJsonAtomic(CONTEXTS_FILE, this.contexts); }

  sessionDir(id) { return path.join(config.dataDir, 'sessions', id); }
  contextDir(id) { return path.join(config.dataDir, 'contexts', id); }

  runningCount() { return this.live.size; }

  // ---------- contexts (saved logins) ----------
  createContext(name) {
    const id = newId('ctx');
    fs.mkdirSync(this.contextDir(id), { recursive: true });
    this.contexts[id] = { id, name: name || id, createdAt: new Date().toISOString(), lastUsedAt: null, inUseBy: null };
    this.saveContexts();
    return this.contexts[id];
  }

  deleteContext(id) {
    const c = this.contexts[id];
    if (!c) return false;
    if (c.inUseBy) throw Object.assign(new Error('context is in use by session ' + c.inUseBy), { status: 409 });
    fs.rmSync(this.contextDir(id), { recursive: true, force: true });
    delete this.contexts[id];
    this.saveContexts();
    return true;
  }

  // ---------- sessions ----------
  async create(opts = {}) {
    if (!config.chromePath) throw Object.assign(new Error('No Chrome/Chromium found. Set CHROME_PATH.'), { status: 500 });
    if (this.live.size >= config.maxSessions) {
      throw Object.assign(new Error(`concurrency limit reached (${config.maxSessions})`), { status: 429 });
    }
    const id = newId('ses');
    const timeoutSec = Math.min(Math.max(parseInt(opts.timeout || config.defaultTimeoutSec, 10), 30), config.maxTimeoutSec);
    const width = Math.min(Math.max(parseInt(opts.viewport?.width || 1280, 10), 320), 3840);
    const height = Math.min(Math.max(parseInt(opts.viewport?.height || 800, 10), 240), 2160);
    const keepAlive = !!opts.keepAlive;
    const record = opts.recordSession !== false;
    const dir = this.sessionDir(id);
    fs.mkdirSync(path.join(dir, 'frames'), { recursive: true });

    // Pick the Chrome profile: a saved context, or a throwaway one
    let userDataDir;
    let contextId = null;
    let persist = false;
    if (opts.context?.id) {
      const c = this.contexts[opts.context.id];
      if (!c) throw Object.assign(new Error('unknown context ' + opts.context.id), { status: 404 });
      contextId = c.id;
      persist = opts.context.persist !== false;
      if (persist) {
        if (c.inUseBy) throw Object.assign(new Error('context is in use by session ' + c.inUseBy), { status: 409 });
        c.inUseBy = id;
        userDataDir = this.contextDir(c.id);
      } else {
        userDataDir = path.join(config.dataDir, 'tmp', id);
        fs.cpSync(this.contextDir(c.id), userDataDir, {
          recursive: true,
          filter: (src) => !/Singleton(Lock|Socket|Cookie)$/.test(src),
        });
      }
      c.lastUsedAt = new Date().toISOString();
      this.saveContexts();
    } else {
      userDataDir = path.join(config.dataDir, 'tmp', id);
      fs.mkdirSync(userDataDir, { recursive: true });
    }
    // Remove stale Chrome locks left by an unclean shutdown
    for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
      try { fs.rmSync(path.join(userDataDir, f), { force: true }); } catch (_) {}
    }

    const args = [
      '--headless=new',
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      `--user-data-dir=${userDataDir}`,
      `--window-size=${width},${height}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-dev-shm-usage',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--password-store=basic',
      '--use-mock-keychain',
    ];
    if (config.noSandbox || (process.getuid && process.getuid() === 0)) args.push('--no-sandbox');
    if (opts.proxy?.server) args.push(`--proxy-server=${opts.proxy.server}`);
    if (Array.isArray(opts.extraArgs)) args.push(...opts.extraArgs.filter((a) => typeof a === 'string' && a.startsWith('--')));
    args.push('about:blank');

    const proc = spawn(config.chromePath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('Chrome did not start in time')), 20000);
      proc.stderr.on('data', (d) => {
        buf += d.toString();
        const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
        if (m) { clearTimeout(timer); resolve(m[1]); }
      });
      proc.on('exit', (code) => { clearTimeout(timer); reject(new Error('Chrome exited early: ' + code + '\n' + buf.slice(-800))); });
    }).catch((e) => {
      try { proc.kill('SIGKILL'); } catch (_) {}
      if (contextId && persist) { this.contexts[contextId].inUseBy = null; this.saveContexts(); }
      throw e;
    });

    const now = new Date();
    const m = {
      id,
      status: 'RUNNING',
      createdAt: now.toISOString(),
      endedAt: null,
      expiresAt: new Date(now.getTime() + timeoutSec * 1000).toISOString(),
      timeoutSec,
      keepAlive,
      recorded: record,
      viewport: { width, height },
      contextId,
      persistContext: persist,
      userMetadata: opts.userMetadata || null,
      frames: 0,
      logLines: 0,
      error: null,
    };
    this.meta[id] = m;
    this.saveMeta();

    const rt = {
      id, proc, wsUrl, userDataDir, persist, contextId,
      clients: 0, everConnected: false, graceTimer: null,
      viewers: new Set(),
      frameLog: fs.createWriteStream(path.join(dir, 'frames.ndjson'), { flags: 'a' }),
      log: fs.createWriteStream(path.join(dir, 'logs.ndjson'), { flags: 'a' }),
      lastFrame: null, lastMeta: null, frameNo: 0,
      human: null, humanWaiters: [],
      shareCookies: opts.shareCookies !== false && !contextId, bcdp: null,
      browser: null, currentPage: null, cdp: null, pages: [],
      closing: false,
    };
    this.live.set(id, rt);
    rt.timeoutTimer = setTimeout(() => this.stop(id, 'TIMED_OUT'), timeoutSec * 1000);
    proc.on('exit', () => { if (!rt.closing) this.stop(id, 'ERROR', 'browser process exited'); });

    try {
      await this.attachObserver(rt, record);
    } catch (e) {
      this.writeLog(rt, { type: 'system', level: 'error', text: 'observer failed: ' + e.message });
    }
    // Shared cookie jar: start with every site check/login already cleared by a human
    if (rt.shareCookies && rt.browser) {
      try {
        rt.bcdp = await rt.browser.newBrowserCDPSession();
        const cookies = cookiejar.all();
        if (cookies.length) await rt.bcdp.send('Storage.setCookies', { cookies });
        this.writeLog(rt, { type: 'system', text: `shared cookies loaded: ${cookies.length}` });
        rt.harvestTimer = setInterval(() => this.harvest(rt), 30000);
      } catch (e) { this.writeLog(rt, { type: 'system', level: 'warn', text: 'cookie jar load failed: ' + e.message }); }
    }
    this.writeLog(rt, { type: 'system', text: 'session started' });
    return this.publicView(id);
  }

  writeLog(rt, entry) {
    const m = this.meta[rt.id];
    if (!m || m.logLines >= config.maxLogLines) return;
    m.logLines++;
    const line = JSON.stringify({ t: Date.now(), ...entry });
    rt.log.write(line + '\n');
    for (const v of rt.viewers) {
      try { v.send(JSON.stringify({ type: 'log', entry: JSON.parse(line) })); } catch (_) {}
    }
  }

  // The server keeps its own CDP connection to watch pages, record frames and collect logs
  async attachObserver(rt, record) {
    const browser = await chromium.connectOverCDP(rt.wsUrl);
    rt.browser = browser;
    const ctx = browser.contexts()[0];
    const watchPage = (page) => {
      rt.pages.push(page);
      page.on('console', (msg) => msg.text().startsWith('--playwright--') ? null : this.writeLog(rt, { type: 'console', level: msg.type(), text: msg.text().slice(0, 4000), url: page.url() }));
      page.on('pageerror', (err) => this.writeLog(rt, { type: 'console', level: 'error', text: String(err).slice(0, 4000), url: page.url() }));
      page.on('request', (req) => this.writeLog(rt, { type: 'network', phase: 'request', method: req.method(), url: req.url().slice(0, 2000), resourceType: req.resourceType() }));
      page.on('response', (res) => this.writeLog(rt, { type: 'network', phase: 'response', status: res.status(), url: res.url().slice(0, 2000) }));
      page.on('requestfailed', (req) => this.writeLog(rt, { type: 'network', phase: 'failed', url: req.url().slice(0, 2000), error: req.failure()?.errorText }));
      page.on('framenavigated', (f) => { if (f === page.mainFrame()) this.writeLog(rt, { type: 'navigation', url: f.url() }); });
      page.on('load', () => setTimeout(() => this.checkHuman(rt, page), 1500));
      page.on('response', (res) => {
        if (res.request().isNavigationRequest() && res.frame() === page.mainFrame() && [403, 429].includes(res.status())) {
          setTimeout(() => this.checkHuman(rt, page, `site blocked the request (HTTP ${res.status()})`), 1500);
        }
      });
      page.on('close', () => {
        rt.pages = rt.pages.filter((p) => p !== page);
        if (rt.currentPage === page) {
          const next = rt.pages[rt.pages.length - 1];
          if (next) this.focusPage(rt, next, record).catch(() => {});
          else rt.currentPage = null;
        }
      });
      this.focusPage(rt, page, record).catch(() => {});
    };
    ctx.pages().forEach(watchPage);
    ctx.on('page', watchPage);
  }

  // Screencast the most recently opened page (what a human would be looking at)
  async focusPage(rt, page, record) {
    if (rt.closing) return;
    if (rt.cdp) { try { await rt.cdp.send('Page.stopScreencast'); await rt.cdp.detach(); } catch (_) {} }
    rt.currentPage = page;
    const cdp = await page.context().newCDPSession(page);
    rt.cdp = cdp;
    const m = this.meta[rt.id];
    cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
      cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
      if (rt.closing) return;
      const buf = Buffer.from(data, 'base64');
      rt.lastFrame = buf;
      rt.lastMeta = { w: metadata.deviceWidth, h: metadata.deviceHeight, url: page.url() };
      if (record) {
        const n = rt.frameNo++;
        fs.writeFile(path.join(this.sessionDir(rt.id), 'frames', `${n}.jpg`), buf, () => {});
        rt.frameLog.write(JSON.stringify({ n, t: Date.now() }) + '\n');
        m.frames = rt.frameNo;
      }
      const msg = JSON.stringify({ type: 'frame', data, meta: rt.lastMeta });
      for (const v of rt.viewers) { try { v.send(msg); } catch (_) {} }
    });
    await cdp.send('Page.startScreencast', {
      format: 'jpeg', quality: config.screencastQuality,
      maxWidth: this.meta[rt.id].viewport.width, maxHeight: this.meta[rt.id].viewport.height,
      everyNthFrame: 1,
    });
  }

  // ---------- live view input (take over the browser, e.g. to log in) ----------
  async input(id, msg) {
    const rt = this.live.get(id);
    const page = rt?.currentPage;
    if (!page) return;
    switch (msg.type) {
      case 'click': await page.mouse.click(msg.x, msg.y, { button: msg.button || 'left', clickCount: msg.clickCount || 1 }); break;
      case 'move': await page.mouse.move(msg.x, msg.y, { steps: msg.steps || 1 }); break;
      case 'down': await page.mouse.move(msg.x, msg.y); await page.mouse.down({ button: msg.button || 'left' }); break;
      case 'up': await page.mouse.move(msg.x, msg.y); await page.mouse.up({ button: msg.button || 'left' }); break;
      case 'wheel': await page.mouse.wheel(msg.dx || 0, msg.dy || 0); break;
      case 'key': await page.keyboard.press(msg.key); break;
      case 'type': await page.keyboard.type(String(msg.text || '').slice(0, 5000)); break;
      case 'goto': {
        let url = String(msg.url || '');
        if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
        await page.goto(url, { timeout: 30000 }).catch(() => {});
        break;
      }
      case 'back': await page.goBack().catch(() => {}); break;
      case 'reload': await page.reload().catch(() => {}); break;
    }
  }

  addViewer(id, ws) {
    const rt = this.live.get(id);
    if (!rt) { ws.close(4004, 'not running'); return; }
    rt.viewers.add(ws);
    if (rt.lastFrame) ws.send(JSON.stringify({ type: 'frame', data: rt.lastFrame.toString('base64'), meta: rt.lastMeta }));
    if (rt.human) ws.send(JSON.stringify({ type: 'human', human: rt.human }));
    ws.on('message', (raw) => {
      let msg; try { msg = JSON.parse(raw); } catch (_) { return; }
      this.input(id, msg).catch((e) => this.writeLog(rt, { type: 'system', level: 'warn', text: 'live input failed: ' + e.message }));
    });
    ws.on('close', () => rt.viewers.delete(ws));
  }

  // ---------- agent CDP connections ----------
  // ---------- human-in-the-loop (CAPTCHAs, logins) ----------
  async checkHuman(rt, page, fallbackReason = null) {
    if (rt.closing || page.isClosed()) return;
    let reason = null;
    try { reason = await page.evaluate(DETECT_CHALLENGE); } catch (_) { return; }
    reason = reason || fallbackReason;
    if (reason && !rt.human) this.setHuman(rt, { reason, url: page.url(), source: 'auto' });
    else if (!reason && rt.human && rt.human.source === 'auto' && page === rt.currentPage) this.clearHuman(rt, 'challenge no longer visible');
  }

  setHuman(rt, info) {
    rt.human = { ...info, since: new Date().toISOString() };
    const m = this.meta[rt.id];
    m.humanNeeded = rt.human;
    m.humanCount = (m.humanCount || 0) + 1;
    // give the human time: push the session timeout back by HUMAN_WAIT_SEC
    const extra = config.humanWaitSec * 1000;
    const newExpiry = Math.max(new Date(m.expiresAt).getTime(), Date.now() + extra);
    m.expiresAt = new Date(newExpiry).toISOString();
    clearTimeout(rt.timeoutTimer);
    rt.timeoutTimer = setTimeout(() => this.stop(rt.id, 'TIMED_OUT'), newExpiry - Date.now());
    this.saveMeta();
    this.writeLog(rt, { type: 'system', level: 'warn', text: 'human help needed: ' + info.reason + ' @ ' + (info.url || '') });
    for (const v of rt.viewers) { try { v.send(JSON.stringify({ type: 'human', human: rt.human })); } catch (_) {} }
    this.queueNotify(rt);
  }

  async harvest(rt) {
    if (!rt.shareCookies || !rt.bcdp) return 0;
    try {
      const { cookies } = await rt.bcdp.send('Storage.getCookies');
      const n = cookiejar.absorb(cookies);
      if (n) this.writeLog(rt, { type: 'system', text: `shared cookies saved: ${n}` });
      return n;
    } catch (_) { return 0; }
  }

  clearHuman(rt, by) {
    if (!rt.human) return;
    this.harvest(rt).then(() => cookiejar.save());
    rt.human = null;
    const m = this.meta[rt.id];
    m.humanNeeded = null;
    this.saveMeta();
    this.writeLog(rt, { type: 'system', text: 'human help resolved (' + by + ')' });
    for (const v of rt.viewers) { try { v.send(JSON.stringify({ type: 'human', human: null })); } catch (_) {} }
    for (const w of rt.humanWaiters.splice(0)) w({ resolved: true, by });
  }

  // Several CAPTCHAs within a short window become one alert ("3 sites need you")
  queueNotify(rt) {
    rt.humanNotified = false;
    if (this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      const waiting = [...this.live.values()].filter((r) => r.human && !r.humanNotified);
      if (!waiting.length) return;
      waiting.forEach((r) => { r.humanNotified = true; });
      const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (_) { return ''; } };
      const items = waiting.map((r) => `${host(r.human.url) || r.human.reason} (${this.meta[r.id].userMetadata?.agent || 'agent'})`);
      const info = waiting.length === 1 ? waiting[0].human
        : { reason: `${waiting.length} sites need you: ${items.join(', ')}`, url: '' };
      this.notify(waiting[0], info, waiting.length).catch((e) => this.writeLog(waiting[0], { type: 'system', level: 'warn', text: 'notification failed: ' + e.message }));
    }, config.notifyBatchSec * 1000);
  }

  async notify(rt, info, count = 1) {
    const m = this.meta[rt.id];
    const agent = m.userMetadata?.agent || 'An agent';
    let host = '';
    try { host = new URL(info.url).hostname; } catch (_) {}
    const text = count > 1 ? `${info.reason}. Open the rbbrowser dashboard and clear them one after another.` : `${agent} needs you: ${info.reason}${host ? ' on ' + host : ''}. Open the rbbrowser dashboard, solve it, tap Done.`;
    const link = count > 1 ? `${config.dashboardUrl}/#next` : `${config.dashboardUrl}/#${rt.id}`;
    const jobs = [];
    if (config.ntfyTopic) {
      jobs.push(['ntfy', fetch(`${config.ntfyServer}/${encodeURIComponent(config.ntfyTopic)}`, {
        method: 'POST',
        headers: { Title: 'rbbrowser: help needed', Priority: 'high', Tags: 'robot', Click: link },
        body: text,
        signal: AbortSignal.timeout(10000),
      })]);
    }
    if (config.notifyWebhook) {
      jobs.push(['webhook', fetch(config.notifyWebhook, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ event: 'human_needed', sessionId: rt.id, agent, reason: info.reason, url: info.url, dashboard: link, text }),
        signal: AbortSignal.timeout(10000),
      })]);
    }
    const results = await Promise.allSettled(jobs.map((j) => j[1]));
    results.forEach((r, i) => {
      if (r.status === 'rejected' || !r.value.ok) {
        this.writeLog(rt, { type: 'system', level: 'warn', text: `${jobs[i][0]} notification failed: ${r.reason?.message || 'HTTP ' + r.value.status}` });
      } else this.writeLog(rt, { type: 'system', text: `${jobs[i][0]} notification sent` });
    });
  }

  humanStatus(id) {
    const rt = this.live.get(id);
    if (!rt) return this.meta[id] ? { running: false, needed: false } : null;
    return { running: true, needed: !!rt.human, ...(rt.human || {}) };
  }

  // Agent asks for help explicitly (e.g. a login it must not do itself)
  requestHuman(id, reason) {
    const rt = this.live.get(id);
    if (!rt) return null;
    if (!rt.human) this.setHuman(rt, { reason: String(reason || 'agent asked for help').slice(0, 300), url: rt.currentPage?.url() || '', source: 'agent' });
    return this.humanStatus(id);
  }

  resolveHuman(id) {
    const rt = this.live.get(id);
    if (!rt) return false;
    this.clearHuman(rt, 'marked done');
    return true;
  }

  // Long-poll: resolves when the human is done, the session ends, or the wait times out
  waitHuman(id, timeoutSec) {
    const rt = this.live.get(id);
    if (!rt) return Promise.resolve({ resolved: false, reason: 'session not running' });
    if (!rt.human) return Promise.resolve({ resolved: true, by: 'nothing pending' });
    return new Promise((resolve) => {
      const t = setTimeout(() => { rt.humanWaiters = rt.humanWaiters.filter((w) => w !== done); resolve({ resolved: false, reason: 'timeout', ...this.humanStatus(id) }); }, timeoutSec * 1000);
      const done = (r) => { clearTimeout(t); resolve(r); };
      rt.humanWaiters.push(done);
    });
  }

  clientConnected(id) {
    const rt = this.live.get(id);
    if (!rt) return null;
    rt.clients++;
    rt.everConnected = true;
    if (rt.graceTimer) { clearTimeout(rt.graceTimer); rt.graceTimer = null; }
    this.writeLog(rt, { type: 'system', text: 'client connected' });
    return rt.wsUrl;
  }

  clientDisconnected(id) {
    const rt = this.live.get(id);
    if (!rt) return;
    rt.clients = Math.max(0, rt.clients - 1);
    this.writeLog(rt, { type: 'system', text: 'client disconnected' });
    if (rt.clients === 0 && !this.meta[id].keepAlive) {
      rt.graceTimer = setTimeout(() => this.stop(id, 'COMPLETED'), config.disconnectGraceSec * 1000);
    }
  }

  async stop(id, status = 'COMPLETED', error = null) {
    const rt = this.live.get(id);
    if (!rt || rt.closing) return;
    rt.closing = true;
    clearTimeout(rt.timeoutTimer);
    if (rt.graceTimer) clearTimeout(rt.graceTimer);
    if (rt.harvestTimer) clearInterval(rt.harvestTimer);
    await this.harvest(rt);
    cookiejar.save();
    this.writeLog(rt, { type: 'system', text: 'session ended: ' + status + (error ? ' (' + error + ')' : '') });
    try { if (rt.cdp) await rt.cdp.send('Page.stopScreencast'); } catch (_) {}
    // Ask Chrome to quit cleanly (Browser.close) so cookies/localStorage are flushed to the saved context
    const exited = new Promise((r) => {
      if (rt.proc.exitCode !== null) return r();
      const t = setTimeout(() => { try { rt.proc.kill('SIGKILL'); } catch (_) {} r(); }, 8000);
      rt.proc.once('exit', () => { clearTimeout(t); r(); });
    });
    try {
      if (rt.browser && rt.proc.exitCode === null) {
        const bcdp = await rt.browser.newBrowserCDPSession();
        bcdp.send('Browser.close').catch(() => {});
      } else rt.proc.kill('SIGTERM');
    } catch (_) { try { rt.proc.kill('SIGTERM'); } catch (_) {} }
    await exited;
    for (const w of rt.humanWaiters.splice(0)) w({ resolved: false, reason: 'session ended' });
    if (this.meta[id]) this.meta[id].humanNeeded = null;
    for (const v of rt.viewers) { try { v.send(JSON.stringify({ type: 'ended', status })); v.close(); } catch (_) {} }
    rt.frameLog.end();
    rt.log.end();
    if (!rt.persist) fs.rmSync(rt.userDataDir, { recursive: true, force: true });
    if (rt.contextId && this.contexts[rt.contextId]?.inUseBy === id) {
      this.contexts[rt.contextId].inUseBy = null;
      this.saveContexts();
    }
    const m = this.meta[id];
    m.status = status;
    m.error = error;
    m.endedAt = new Date().toISOString();
    this.live.delete(id);
    this.saveMeta();
  }

  publicView(id, base) {
    const m = this.meta[id];
    if (!m) return null;
    const wsBase = config.publicWsBase || base || `ws://localhost:${config.port}`;
    return {
      ...m,
      connectUrl: m.status === 'RUNNING' ? `${wsBase}/v1/connect/${id}` : null,
      durationSec: Math.round(((m.endedAt ? new Date(m.endedAt) : new Date()) - new Date(m.createdAt)) / 1000),
    };
  }

  list(base, status) {
    return Object.keys(this.meta)
      .map((id) => this.publicView(id, base))
      .filter((s) => !status || s.status === status)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  readNdjson(file) {
    try {
      return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    } catch (_) { return []; }
  }

  logs(id, type) {
    const all = this.readNdjson(path.join(this.sessionDir(id), 'logs.ndjson'));
    return type ? all.filter((e) => e.type === type) : all;
  }

  recording(id) {
    return this.readNdjson(path.join(this.sessionDir(id), 'frames.ndjson'));
  }

  deleteSession(id) {
    if (this.live.has(id)) throw Object.assign(new Error('stop the session first'), { status: 409 });
    if (!this.meta[id]) return false;
    fs.rmSync(this.sessionDir(id), { recursive: true, force: true });
    delete this.meta[id];
    this.saveMeta();
    return true;
  }

  cleanupOld() {
    const cutoff = Date.now() - config.retentionDays * 86400000;
    for (const m of Object.values(this.meta)) {
      if (m.status !== 'RUNNING' && m.endedAt && new Date(m.endedAt).getTime() < cutoff) this.deleteSession(m.id);
    }
  }

  async shutdown() {
    await Promise.all([...this.live.keys()].map((id) => this.stop(id, 'COMPLETED', 'server shutdown')));
  }
}

module.exports = new Manager();
