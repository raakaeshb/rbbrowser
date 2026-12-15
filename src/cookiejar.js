// Shared cookie jar: once a human clears a site's check (or logs in) in any session,
// the cookies the site issued are kept and handed to later sessions and scrapes, like a normal browser profile.
const fs = require('fs');
const path = require('path');
const config = require('./config');

const FILE = path.join(config.dataDir, 'cookiejar.json');
let jar = {}; // key -> cookie (CDP / Playwright shape)
try { jar = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (_) { jar = {}; }

const keyOf = (c) => `${c.name}|${c.domain}|${c.path || '/'}`;
const now = () => Date.now() / 1000;
let dirty = false;

function prune() {
  for (const [k, c] of Object.entries(jar)) if (c.expires && c.expires > 0 && c.expires < now()) { delete jar[k]; dirty = true; }
}
function save() {
  if (!dirty) return;
  prune();
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(jar));
  fs.renameSync(tmp, FILE);
  dirty = false;
}
setInterval(save, 15000).unref();

// Only persistent cookies (session cookies die with the browser anyway) and never partitioned ones
function absorb(cookies) {
  let n = 0;
  for (const c of cookies || []) {
    if (!c || !c.name || !c.domain) continue;
    if (!(c.expires > now())) continue;
    const k = keyOf(c);
    const prev = jar[k];
    if (prev && prev.value === c.value && prev.expires === c.expires) continue;
    jar[k] = {
      name: c.name, value: c.value, domain: c.domain, path: c.path || '/',
      expires: c.expires, httpOnly: !!c.httpOnly, secure: !!c.secure,
      sameSite: ['Strict', 'Lax', 'None'].includes(c.sameSite) ? c.sameSite : 'Lax',
      savedAt: Math.round(now()),
    };
    n++;
  }
  if (n) dirty = true;
  return n;
}

function all() { prune(); return Object.values(jar).map(({ savedAt, ...c }) => c); }

function summary() {
  prune();
  const sites = {};
  for (const c of Object.values(jar)) {
    const d = c.domain.replace(/^\./, '');
    const s = (sites[d] ||= { site: d, cookies: 0, expiresLast: 0, savedAt: 0 });
    s.cookies++;
    s.expiresLast = Math.max(s.expiresLast, c.expires);
    s.savedAt = Math.max(s.savedAt, c.savedAt || 0);
  }
  return Object.values(sites).sort((a, b) => b.savedAt - a.savedAt).map((s) => ({
    ...s, expiresLast: new Date(s.expiresLast * 1000).toISOString(), savedAt: new Date(s.savedAt * 1000).toISOString(),
  }));
}

function clear(site) {
  const before = Object.keys(jar).length;
  if (!site) jar = {};
  else {
    const s = String(site).replace(/^\./, '');
    for (const [k, c] of Object.entries(jar)) { const d = c.domain.replace(/^\./, ''); if (d === s || d.endsWith('.' + s)) delete jar[k]; }
  }
  dirty = true;
  save();
  return before - Object.keys(jar).length;
}

module.exports = { absorb, all, summary, clear, save };
