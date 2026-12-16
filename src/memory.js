// Long-term memory: store text/pages/documents as embeddings in Qdrant and search them by meaning.
// Embeddings come from a local Text Embeddings Inference server (BAAI/bge-small-en-v1.5, 384 dims, CPU).
const crypto = require('crypto');

const M = {
  qdrant: (process.env.QDRANT_URL || '').replace(/\/$/, ''),
  tei: (process.env.EMBED_URL || '').replace(/\/$/, ''),
  // "ollama" (default, e.g. nomic-embed-text) or "tei" (Hugging Face Text Embeddings Inference)
  kind: process.env.EMBED_KIND || 'ollama',
  model: process.env.EMBED_MODEL || 'nomic-embed-text',
  dims: parseInt(process.env.EMBED_DIMS || '768', 10),
  docPrefix: process.env.EMBED_DOC_PREFIX ?? 'search_document: ',
  queryPrefix: process.env.EMBED_QUERY_PREFIX ?? 'search_query: ',
  chunkChars: parseInt(process.env.MEMORY_CHUNK_CHARS || '1000', 10),
  maxChars: parseInt(process.env.MEMORY_MAX_CHARS || '400000', 10),
  // Below this similarity a hit is noise (nomic-embed-text: related 0.6-0.8, unrelated 0.4-0.5)
  minScore: parseFloat(process.env.MEMORY_MIN_SCORE || '0.5'),
};
const httpErr = (status, msg) => Object.assign(new Error(msg), { status });
M.collection = process.env.MEMORY_COLLECTION || `rb_memory_${M.dims}`;
const ready = () => !!(M.qdrant && M.tei);

async function q(method, p, body) {
  const r = await fetch(M.qdrant + p, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) })
    .catch((e) => { throw httpErr(503, 'memory database not reachable (it may still be starting): ' + e.message); });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(httpErr(r.status === 404 ? 404 : 502, 'memory database error: ' + (j.status?.error || r.status)), { qstatus: r.status });
  return j.result;
}

async function embed(texts, isQuery = false) {
  const inputs = texts.map((t) => (isQuery ? M.queryPrefix : M.docPrefix) + String(t).slice(0, 2000));
  const out = [];
  for (let i = 0; i < inputs.length; i += 16) {
    const batch = inputs.slice(i, i + 16);
    const [url, body] = M.kind === 'tei'
      ? [M.tei + '/embed', { inputs: batch, normalize: true, truncate: true }]
      : [M.tei + '/api/embed', { model: M.model, input: batch, truncate: true, keep_alive: '30m' }];
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(180000) })
      .catch((e) => { throw httpErr(503, 'embedding model not reachable (it may still be loading): ' + e.message); });
    if (!r.ok) throw httpErr(r.status === 404 ? 503 : 502, 'embedding error: ' + (await r.text()).slice(0, 200));
    const j = await r.json();
    out.push(...(M.kind === 'tei' ? j : j.embeddings));
  }
  return out;
}

let ensured = false;
async function ensure() {
  if (ensured) return;
  try { await q('GET', `/collections/${M.collection}`); } catch (e) {
    if (e.qstatus !== 404) throw e;
    await q('PUT', `/collections/${M.collection}`, { vectors: { size: M.dims, distance: 'Cosine' } });
  }
  for (const [field, schema] of [['space', 'keyword'], ['docId', 'keyword'], ['agent', 'keyword'], ['tags', 'keyword'], ['hash', 'keyword'], ['chunk', 'integer']]) {
    await q('PUT', `/collections/${M.collection}/index?wait=true`, { field_name: field, field_schema: schema }).catch(() => {});
  }
  ensured = true;
}

// Split into ~chunkChars pieces on paragraph boundaries, carrying the nearest heading for context
function chunk(text) {
  const size = M.chunkChars;
  const paras = String(text).split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const out = [];
  let cur = '';
  let heading = '';
  const push = () => { if (cur.trim()) out.push((heading && !cur.startsWith(heading) ? heading + '\n' : '') + cur.trim()); cur = ''; };
  for (let p of paras) {
    if (/^#{1,6}\s/.test(p)) { push(); heading = p.split('\n')[0]; }
    while (p.length > size * 1.5) { // very long paragraph: hard split on sentence ends
      const cut = Math.max(p.lastIndexOf('. ', size), p.lastIndexOf('\n', size), size * 0.6);
      if (cur && cur !== heading) push();
      cur = p.slice(0, cut + 1);
      push();
      p = p.slice(cut + 1).trim();
    }
    if (cur.length + p.length + 2 > size) push();
    cur += (cur ? '\n\n' : '') + p;
  }
  push();
  return out;
}

const spaceFor = (agent, priv) => (priv && agent ? `agent:${String(agent).toLowerCase()}` : 'shared');
const uuidFrom = (s) => { const h = crypto.createHash('sha256').update(s).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`; };

async function add({ text, title, agent, private: priv, tags, source }) {
  if (!ready()) throw httpErr(501, 'memory not configured (QDRANT_URL / EMBED_URL)');
  text = String(text || '').trim();
  if (!text) throw httpErr(400, 'nothing to remember: send "text", "url" or "path"');
  if (text.length > M.maxChars) text = text.slice(0, M.maxChars);
  await ensure();
  const space = spaceFor(agent, priv);
  const hash = crypto.createHash('sha256').update(space + '\n' + text).digest('hex').slice(0, 32);
  // Same text already stored in this space: return it instead of duplicating
  const dup = await q('POST', `/collections/${M.collection}/points/scroll`, { filter: { must: [{ key: 'hash', match: { value: hash } }] }, limit: 1, with_payload: true, with_vector: false });
  if (dup.points?.length) return { id: dup.points[0].payload.docId, chunks: null, duplicate: true, space };

  const docId = 'mem_' + crypto.randomBytes(8).toString('base64url');
  const pieces = chunk(text);
  const vectors = await embed(pieces);
  const createdAt = new Date().toISOString();
  const tagList = Array.isArray(tags) ? tags.map((t) => String(t).toLowerCase().slice(0, 40)).slice(0, 20) : [];
  const points = pieces.map((p, i) => ({
    id: uuidFrom(docId + ':' + i),
    vector: vectors[i],
    payload: { docId, chunk: i, chunks: pieces.length, text: p, title: title ? String(title).slice(0, 200) : null, agent: agent ? String(agent).toLowerCase() : null, space, tags: tagList, source: source || null, hash, createdAt },
  }));
  for (let i = 0; i < points.length; i += 64) await q('PUT', `/collections/${M.collection}/points?wait=true`, { points: points.slice(i, i + 64) });
  return { id: docId, chunks: pieces.length, space, chars: text.length };
}

function filterFor({ agent, spaces, tags, all }) {
  if (all) { const must = []; if (Array.isArray(tags) && tags.length) must.push({ key: 'tags', match: { any: tags.map((t) => String(t).toLowerCase()) } }); if (agent) must.push({ key: 'agent', match: { value: String(agent).toLowerCase() } }); return { must }; }
  const sp = Array.isArray(spaces) && spaces.length ? spaces : ['shared', ...(agent ? [`agent:${String(agent).toLowerCase()}`] : [])];
  const must = [{ key: 'space', match: { any: sp } }];
  if (Array.isArray(tags) && tags.length) must.push({ key: 'tags', match: { any: tags.map((t) => String(t).toLowerCase()) } });
  return { must };
}

async function search({ query, limit = 5, agent, spaces, tags, minScore, all }) {
  if (!ready()) throw httpErr(501, 'memory not configured');
  if (!String(query || '').trim()) throw httpErr(400, 'query is required');
  await ensure();
  const [vector] = await embed([query], true);
  const lim = Math.min(Math.max(parseInt(limit, 10) || 5, 1), 25);
  const res = await q('POST', `/collections/${M.collection}/points/search`, {
    vector, limit: lim * 3, with_payload: true, filter: filterFor({ agent, spaces, tags, all }),
    score_threshold: minScore !== undefined && minScore !== null ? +minScore : M.minScore,
  });
  // at most 2 chunks per document, so one long document can't crowd out everything else
  const perDoc = {};
  const results = [];
  for (const h of res || []) {
    const d = h.payload.docId;
    if ((perDoc[d] = (perDoc[d] || 0) + 1) > 2) continue;
    results.push({ score: +h.score.toFixed(3), text: h.payload.text, docId: d, title: h.payload.title, source: h.payload.source, agent: h.payload.agent, space: h.payload.space, tags: h.payload.tags, createdAt: h.payload.createdAt, chunk: `${h.payload.chunk + 1}/${h.payload.chunks}` });
    if (results.length >= lim) break;
  }
  return results;
}

async function list({ agent, spaces, tags, limit = 50, all }) {
  if (!ready()) throw httpErr(501, 'memory not configured');
  await ensure();
  const f = filterFor({ agent, spaces, tags, all });
  f.must.push({ key: 'chunk', match: { value: 0 } });
  const r = await q('POST', `/collections/${M.collection}/points/scroll`, { filter: f, limit: Math.min(parseInt(limit, 10) || 50, 500), with_payload: true, with_vector: false });
  return (r.points || []).map((p) => ({ id: p.payload.docId, title: p.payload.title, preview: p.payload.text.slice(0, 160), chunks: p.payload.chunks, agent: p.payload.agent, space: p.payload.space, tags: p.payload.tags, source: p.payload.source, createdAt: p.payload.createdAt }))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

async function get(docId) {
  if (!ready()) throw httpErr(501, 'memory not configured');
  await ensure();
  const r = await q('POST', `/collections/${M.collection}/points/scroll`, { filter: { must: [{ key: 'docId', match: { value: docId } }] }, limit: 1000, with_payload: true, with_vector: false });
  const pts = (r.points || []).sort((a, b) => a.payload.chunk - b.payload.chunk);
  if (!pts.length) return null;
  const p = pts[0].payload;
  return { id: docId, title: p.title, agent: p.agent, space: p.space, tags: p.tags, source: p.source, createdAt: p.createdAt, chunks: pts.length, text: pts.map((x) => x.payload.text).join('\n\n') };
}

async function remove(docId) {
  if (!ready()) throw httpErr(501, 'memory not configured');
  await ensure();
  await q('POST', `/collections/${M.collection}/points/delete?wait=true`, { filter: { must: [{ key: 'docId', match: { value: docId } }] } });
  return true;
}

async function status() {
  if (!ready()) return { enabled: false };
  try {
    await ensure();
    const c = await q('POST', `/collections/${M.collection}/points/count`, { exact: true });
    let emb = 'loading';
    if (M.kind === 'tei') { const r = await fetch(M.tei + '/health', { signal: AbortSignal.timeout(5000) }).catch(() => null); emb = r && r.ok ? 'ready' : 'loading'; }
    else { const r = await fetch(M.tei + '/api/tags', { signal: AbortSignal.timeout(5000) }).then((x) => x.json()).catch(() => null); emb = r?.models?.some((m) => m.name.startsWith(M.model)) ? 'ready' : 'downloading model'; }
    return { enabled: true, model: M.model, chunks: c.count, embeddings: emb };
  } catch (e) { return { enabled: true, error: e.message }; }
}

module.exports = { add, search, list, get, remove, status, _chunk: chunk };
