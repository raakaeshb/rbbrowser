// Final check: price monitor via Yahoo JSON path; cleans up.
const B = 'http://127.0.0.1:3900';
const H = { authorization: 'Bearer ' + process.env.KEY, 'content-type': 'application/json' };
const call = async (p, body, method) => { const r = await fetch(B + p, { method: method || (body ? 'POST' : 'GET'), headers: H, body: body ? JSON.stringify(body) : undefined }); return r.json().catch(() => ({ status: r.status })); };
(async () => {
  const m = await call('/v2/monitors', { name: 'livetest INFY', agent: 'livetest', intervalMin: 30, url: 'https://query1.finance.yahoo.com/v8/finance/chart/INFY.NS?range=1d&interval=1d', number: { label: 'INFY', path: 'chart.result.0.meta.regularMarketPrice', below: 1100 } });
  await new Promise((r) => setTimeout(r, 15000));
  const c = await call(`/v2/monitors/${m.monitor.id}/check`, {});
  console.log('price monitor ->', JSON.stringify({ lastValue: c.monitor?.lastValue, conditionMet: c.monitor?.conditionMet, lastError: c.monitor?.lastError, error: c.error }));
  await call('/v2/monitors/' + m.monitor.id, null, 'DELETE');
  console.log('status ->', JSON.stringify(await call('/v2/status')), JSON.stringify(await call('/v2/memory/status')));
  console.log('=== done');
})().catch((e) => { console.error('TEST FAILED', e); process.exit(1); });
