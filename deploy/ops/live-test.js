// Live check: MCP tools over Streamable HTTP (raw JSON-RPC).
const U = 'http://127.0.0.1:3900/mcp';
let sid, id = 0;
const rpc = async (method, params, notify) => {
  const h = { authorization: 'Bearer ' + process.env.KEY, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  if (sid) h['mcp-session-id'] = sid;
  const body = notify ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id: ++id, method, params };
  const r = await fetch(U, { method: 'POST', headers: h, body: JSON.stringify(body) });
  sid = sid || r.headers.get('mcp-session-id');
  if (notify) return r.status;
  const t = await r.text();
  const d = t.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).pop() || t;
  return JSON.parse(d);
};
const tool = async (name, args) => { const r = await rpc('tools/call', { name, arguments: args }); return (r.result?.content || []).map((c) => c.text || '[' + c.type + ']').join('') || JSON.stringify(r.error); };
(async () => {
  const i = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'livetest', version: '1' } });
  console.log('server ->', i.result?.serverInfo?.name, 'session', !!sid);
  await rpc('notifications/initialized', {}, true);
  const l = await rpc('tools/list', {});
  console.log('tools ->', l.result.tools.length, l.result.tools.map((t) => t.name).join(','));
  const o = await tool('browser_open', { url: 'https://example.com', agent: 'livetest' });
  console.log('open ->', o.slice(0, 260).replace(/\n/g, ' / '));
  const ref = (o.match(/\[(\d+)\] link/) || [])[1];
  if (ref) console.log('click ->', (await tool('browser_click', { ref: +ref, agent: 'livetest' })).slice(0, 160).replace(/\n/g, ' / '));
  console.log('close ->', await tool('browser_close', { agent: 'livetest' }));
  console.log('search ->', (await tool('web_search', { query: 'NSE clearing settlement holiday', limit: 2 })).slice(0, 200).replace(/\n/g, ' / '));
  console.log('memory ->', (await tool('memory_search', { query: 'flight prices', agent: 'livetest' })).slice(0, 120).replace(/\n/g, ' / '));
  console.log('=== done');
})().catch((e) => { console.error('TEST FAILED', e); process.exit(1); });
