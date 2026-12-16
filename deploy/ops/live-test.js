// Monitor-focused live test: show page structure and try monitor variants; cleans up.
const B = 'http://127.0.0.1:3900';
const H = { authorization: 'Bearer ' + process.env.KEY, 'content-type': 'application/json' };
const call = async (p, body, method) => { const r = await fetch(B + p, { method: method || (body ? 'POST' : 'GET'), headers: H, body: body ? JSON.stringify(body) : undefined }); return r.json().catch(() => ({ status: r.status })); };
(async () => {
  const pg = await call('/v2/scrape', { url: 'https://www.google.com/finance/quote/INFY:NSE', maxChars: 900 });
  console.log('engine:', pg.data?.metadata?.engine, '\n--- first 900 chars:\n' + (pg.data?.markdown || JSON.stringify(pg)));
  const y = await call('/v2/scrape', { url: 'https://query1.finance.yahoo.com/v8/finance/chart/INFY.NS?range=1d&interval=1d', maxChars: 400 });
  console.log('--- yahoo:', (y.data?.markdown || JSON.stringify(y)).slice(0, 400));
  for (const v of [
    { name: 'v1 gf label', url: 'https://www.google.com/finance/quote/INFY:NSE', number: { label: 'Infosys' } },
    { name: 'v2 yahoo regularMarketPrice', url: 'https://query1.finance.yahoo.com/v8/finance/chart/INFY.NS?range=1d&interval=1d', number: { pattern: '"regularMarketPrice":\\s*([\\d.]+)' } },
  ]) {
    const m = await call('/v2/monitors', { ...v, agent: 'livetest', intervalMin: 60 });
    await new Promise((r) => setTimeout(r, 15000));
    const c = await call(`/v2/monitors/${m.monitor.id}/check`, {});
    console.log(v.name, '->', JSON.stringify({ lastValue: c.monitor?.lastValue, lastError: c.monitor?.lastError, error: c.error }));
    await call('/v2/monitors/' + m.monitor.id, null, 'DELETE');
  }
  console.log('=== done');
})().catch((e) => { console.error('TEST FAILED', e); process.exit(1); });
