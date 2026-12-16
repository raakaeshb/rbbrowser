// Diagnose token dashboard: usage report + recent gateway requests.
const B = 'http://127.0.0.1:3900/v1';
const H = { authorization: 'Bearer ' + process.env.KEY };
const g = async (p) => (await fetch(B + p, { headers: H })).json();
(async () => {
  const u = await g('/llm/usage?days=3');
  console.log('usage ->', JSON.stringify(u).slice(0, 1500));
  const d = await g('/llm/debug');
  console.log('debug count ->', d.length);
  for (const x of d.slice(0, 8)) console.log('req ->', x.t, x.path, x.agent, 'model', x.body?.model);
  const h = await (await fetch('http://127.0.0.1:3900/health')).json().catch(() => ({}));
  console.log('health ->', JSON.stringify(h));
  console.log('=== done');
})().catch((e) => { console.error('TEST FAILED', e); process.exit(1); });
