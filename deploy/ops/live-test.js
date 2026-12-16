// Live test of memory, render, monitor and search; cleans up what it creates. Runs in rbbrowser's network namespace.
const B = 'http://127.0.0.1:3900';
const H = { authorization: 'Bearer ' + process.env.KEY, 'content-type': 'application/json' };
const call = async (p, body, method) => { const r = await fetch(B + p, { method: method || (body ? 'POST' : 'GET'), headers: H, body: body ? JSON.stringify(body) : undefined }); return r.json().catch(() => ({ status: r.status })); };
const log = (...a) => console.log(...a);
(async () => {
  log('=== live test', new Date().toISOString());
  for (let i = 0; i < 18; i++) { const s = await call('/v2/memory/status').catch((e) => ({ error: e.message })); log('memory status:', JSON.stringify(s)); if (s.embeddings === 'ready') break; await new Promise((r) => setTimeout(r, 10000)); }
  const notes = [
    ['T+1 impact', 'After India moved to T+1 settlement, failed trades and reconciliation breaks dropped sharply.'],
    ['Culture desk', 'Valmiki writes a Sunday column about Telugu cinema and books.'],
    ['Server', 'The VPS has 16 GB RAM and runs the agents in Docker sandboxes.'],
  ];
  const ids = [];
  for (const [title, text] of notes) { const r = await call('/v2/memory', { text, title, agent: 'livetest', tags: ['livetest'] }); log('add', title, '->', r.id || JSON.stringify(r)); if (r.id) ids.push(r.id); }
  for (const q of ['did settlement failures go down?', 'who covers movies?', 'how much memory does the server have']) {
    const r = await call('/v2/memory/search', { query: q, tags: ['livetest'], limit: 3 });
    log(`search "${q}":`, (r.results || []).map((x) => `${x.title} (${x.score})`).join(' | ') || JSON.stringify(r));
  }
  for (const id of ids) await call('/v2/memory/' + id, null, 'DELETE');
  log('test memories deleted');
  const md = '## Live test\n\n| Item | Value |\n|---|---|\n| A | 1 |\n\n```chart\n{"type":"bar","labels":["a","b"],"series":[{"name":"x","values":[3,5]}]}\n```';
  for (const format of ['pdf', 'docx']) { const r = await call('/v2/render', { markdown: md, title: 'rbbrowser live test', format }); log('render', format, '->', JSON.stringify({ success: r.success, pages: r.pages, bytes: r.bytes, path: r.path, error: r.error })); }
  const m = await call('/v2/monitors', { name: 'livetest INFY', url: 'https://www.google.com/finance/quote/INFY:NSE', agent: 'livetest', intervalMin: 60, query: 'INFY price', number: { label: 'INFY' } });
  log('monitor created:', m.monitor?.id || JSON.stringify(m));
  await new Promise((r) => setTimeout(r, 20000));
  const c = await call(`/v2/monitors/${m.monitor.id}/check`, {});
  log('monitor check:', JSON.stringify({ checks: c.monitor?.checks, lastValue: c.monitor?.lastValue, lastError: c.monitor?.lastError, snippet: (c.monitor?.snapshot || '').slice(0, 150), error: c.error }));
  await call('/v2/monitors/' + m.monitor.id, null, 'DELETE');
  const s = await call('/v2/search', { query: 'SEBI T+1 settlement', limit: 3 });
  log('search:', (s.data?.web || []).map((x) => x.title).join(' | ') || JSON.stringify(s), s.warning || '');
  log('=== done');
})().catch((e) => { console.error('TEST FAILED', e); process.exit(1); });
