// Report & document generator: markdown (or HTML) -> polished PDF, Word, PNG or HTML, with charts and letterhead.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { marked } = require('marked');
const HTMLtoDOCX = require('html-to-docx');
const config = require('./config');

const R = {
  dir: process.env.REPORTS_DIR || path.join(config.dataDir, 'reports'),
  sandboxPrefix: (process.env.REPORTS_SANDBOX_PREFIX || '/workspace/reports').replace(/\/$/, ''),
  brand: process.env.REPORT_BRAND || 'rbclaw',
  tagline: process.env.REPORT_TAGLINE || '',
  tz: process.env.REPORT_TZ || 'Asia/Kolkata',
};
fs.mkdirSync(R.dir, { recursive: true });
const CHART_JS = fs.readFileSync(path.join(__dirname, '..', 'node_modules', 'chart.js', 'dist', 'chart.umd.min.js'), 'utf8');
const httpErr = (status, msg) => Object.assign(new Error(msg), { status });
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const PALETTE = ['#2f6fdf', '#e8743b', '#19a979', '#945ecf', '#ed4a7b', '#13a4b4', '#6c8893', '#bf399e'];

// Simple chart spec -> Chart.js config. A full Chart.js config (with "data") is passed through.
function chartConfig(spec) {
  if (spec.data && spec.type) return { ...spec, options: { animation: false, responsive: false, ...(spec.options || {}) } };
  const type = spec.type || 'bar';
  const series = spec.series || (spec.values ? [{ name: spec.name || '', values: spec.values }] : []);
  const pie = ['pie', 'doughnut'].includes(type);
  return {
    type,
    data: {
      labels: spec.labels || [],
      datasets: series.map((s, i) => ({
        label: s.name || '', data: s.values || [],
        backgroundColor: pie ? PALETTE : PALETTE[i % PALETTE.length] + (type === 'line' ? '33' : 'cc'),
        borderColor: pie ? '#fff' : PALETTE[i % PALETTE.length], borderWidth: type === 'line' ? 2 : 1, fill: type === 'line' && !!spec.fill, tension: 0.25, pointRadius: type === 'line' ? 2 : undefined,
      })),
    },
    options: {
      animation: false, responsive: false,
      plugins: { title: { display: !!spec.title, text: spec.title, font: { size: 14, weight: '600' } }, legend: { display: pie || series.length > 1, position: 'bottom' } },
      scales: pie ? {} : { y: { beginAtZero: spec.beginAtZero !== false, title: { display: !!spec.yLabel, text: spec.yLabel } }, x: { title: { display: !!spec.xLabel, text: spec.xLabel } } },
      ...(spec.horizontal ? { indexAxis: 'y' } : {}),
    },
  };
}

function bodyHtml(opts) {
  let html = opts.html ? String(opts.html) : marked.parse(String(opts.markdown || ''), { gfm: true });
  // ```chart {json}``` blocks -> canvases
  let n = 0;
  html = html.replace(/<pre><code class="language-chart">([\s\S]*?)<\/code><\/pre>/g, (m, code) => {
    const raw = code.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    let spec;
    try { spec = JSON.parse(raw); } catch (e) { throw httpErr(400, `chart ${n + 1}: invalid JSON (${e.message})`); }
    const cfg = chartConfig(spec);
    const w = spec.width || 720; const h = spec.height || (['pie', 'doughnut'].includes(cfg.type) ? 340 : 320);
    return `<figure class="chart"><canvas id="chart${n++}" width="${w}" height="${h}" data-cfg="${esc(JSON.stringify(cfg))}"></canvas>${spec.caption ? `<figcaption>${esc(spec.caption)}</figcaption>` : ''}</figure>`;
  });
  return html;
}

function pageHtml(opts, body) {
  const date = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: R.tz }).format(new Date());
  const lh = opts.letterhead === false ? null : { name: opts.letterhead?.name || R.brand, tagline: opts.letterhead?.tagline ?? R.tagline };
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(opts.title || 'Report')}</title><style>
  @page { size: ${opts.pageSize || 'A4'} ${opts.landscape ? 'landscape' : 'portrait'}; margin: 18mm 16mm 20mm; }
  * { box-sizing: border-box; }
  body { font-family: "Inter", "Noto Sans", "DejaVu Sans", "Liberation Sans", Arial, sans-serif; color: #1d2430; font-size: 10.5pt; line-height: 1.5; margin: 0; }
  .lh { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #2f6fdf; padding-bottom: 6px; margin-bottom: 18px; }
  .lh .brand { font-weight: 700; font-size: 15pt; color: #2f6fdf; letter-spacing: .3px; } .lh .tag { color: #6b7686; font-size: 9pt; }
  .lh .date { color: #6b7686; font-size: 9pt; text-align: right; }
  h1.title { font-size: 20pt; margin: 0 0 4px; line-height: 1.2; } .subtitle { color: #586273; font-size: 11pt; margin: 0 0 16px; }
  .meta { color: #6b7686; font-size: 9pt; margin-bottom: 14px; }
  h1 { font-size: 16pt; margin: 18px 0 8px; } h2 { font-size: 13pt; margin: 16px 0 6px; color: #23324a; border-bottom: 1px solid #e3e7ee; padding-bottom: 3px; }
  h3 { font-size: 11.5pt; margin: 12px 0 4px; } p { margin: 6px 0; }
  h1, h2, h3 { break-after: avoid; }
  table { border-collapse: collapse; width: 100%; margin: 10px 0; font-size: 9.5pt; break-inside: auto; }
  th { background: #eef3fb; color: #23324a; text-align: left; font-weight: 600; }
  th, td { border: 1px solid #d9dfe8; padding: 5px 7px; vertical-align: top; } tr { break-inside: avoid; }
  tbody tr:nth-child(even) td { background: #f8fafd; }
  td:not(:first-child), th:not(:first-child) { text-align: ${opts.numbersRight === false ? 'left' : 'right'}; }
  code { font-family: "DejaVu Sans Mono", monospace; font-size: 9pt; background: #f2f4f8; padding: 1px 4px; border-radius: 3px; }
  pre { background: #f2f4f8; padding: 8px 10px; border-radius: 4px; overflow: hidden; white-space: pre-wrap; font-size: 8.5pt; }
  blockquote { border-left: 3px solid #2f6fdf; margin: 8px 0; padding: 4px 12px; color: #3f4a5c; background: #f5f8fd; }
  figure.chart { margin: 12px 0; text-align: center; break-inside: avoid; } figure canvas, figure img { max-width: 100%; height: auto; }
  figcaption { color: #6b7686; font-size: 9pt; margin-top: 4px; }
  .err { color: #c0392b; } img { max-width: 100%; } hr { border: 0; border-top: 1px solid #e3e7ee; margin: 14px 0; }
  a { color: #2f6fdf; text-decoration: none; }
  </style></head><body>
  ${lh ? `<div class="lh"><div><div class="brand">${esc(lh.name)}</div>${lh.tagline ? `<div class="tag">${esc(lh.tagline)}</div>` : ''}</div><div class="date">${esc(date)}${opts.author ? `<br>${esc(opts.author)}` : ''}</div></div>` : ''}
  ${opts.title ? `<h1 class="title">${esc(opts.title)}</h1>` : ''}${opts.subtitle ? `<p class="subtitle">${esc(opts.subtitle)}</p>` : ''}
  ${body}
  </body></html>`;
}

function outName(opts, ext) {
  const base = String(opts.filename || opts.title || 'report').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 80) || 'report';
  const stamp = new Intl.DateTimeFormat('en-CA', { timeZone: R.tz }).format(new Date()); // YYYY-MM-DD in India time
  return `${base}-${stamp}-${crypto.randomBytes(2).toString('hex')}.${ext}`;
}

async function render(opts, getBrowser) {
  const format = String(opts.format || 'pdf').toLowerCase();
  if (!['pdf', 'docx', 'png', 'html'].includes(format)) throw httpErr(400, 'format must be pdf, docx, png or html');
  if (!opts.markdown && !opts.html) throw httpErr(400, 'send "markdown" (or "html")');
  if (String(opts.markdown || opts.html).length > 3_000_000) throw httpErr(413, 'document too large');
  const html = pageHtml(opts, bodyHtml(opts));
  const browser = await getBrowser();
  const ctx = await browser.newContext({ viewport: { width: opts.landscape ? 1300 : 900, height: 1200 }, deviceScaleFactor: format === 'png' ? 2 : 1, javaScriptEnabled: true });
  let buf;
  let pages = null;
  try {
    const page = await ctx.newPage();
    // no outside requests unless asked (keeps rendering fast and private)
    await page.route(/^https?:\/\//, (r) => (opts.allowRemoteImages ? r.continue() : r.abort()));
    await page.setContent(html, { waitUntil: 'load' });
    // draw charts, then freeze them into images (Word and PNG need plain images)
    await page.addScriptTag({ content: CHART_JS });
    const chartErrors = await page.evaluate(() => {
      const errs = [];
      document.querySelectorAll('canvas[data-cfg]').forEach((c) => {
        try {
          // eslint-disable-next-line no-new, no-undef
          new Chart(c.getContext('2d'), JSON.parse(c.dataset.cfg));
        } catch (e) { errs.push(e.message); }
      });
      document.querySelectorAll('canvas[data-cfg]').forEach((c) => {
        const img = document.createElement('img');
        img.src = c.toDataURL('image/png');
        img.width = c.width; img.height = c.height;
        c.replaceWith(img);
      });
      return errs;
    });
    if (chartErrors.length) throw httpErr(400, 'chart error: ' + chartErrors.join('; '));
    if (format === 'pdf') {
      const footer = `<div style="width:100%;font-size:7.5pt;color:#8a94a6;padding:0 16mm;display:flex;justify-content:space-between;font-family:sans-serif"><span>${esc(opts.footer ?? (opts.title || ''))}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`;
      buf = await page.pdf({ preferCSSPageSize: true, printBackground: true, displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: footer });
      pages = (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length || null;
    } else if (format === 'png') {
      buf = await page.screenshot({ fullPage: true, type: 'png' });
    } else {
      const finalHtml = '<!DOCTYPE html>' + (await page.evaluate(() => document.documentElement.outerHTML));
      if (format === 'html') buf = Buffer.from(finalHtml);
      else {
        const inner = await page.evaluate(() => document.body.innerHTML);
        buf = await HTMLtoDOCX(`<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>${inner}</body></html>`, null, {
          title: opts.title || 'Report', creator: opts.author || R.brand, orientation: opts.landscape ? 'landscape' : 'portrait',
          table: { row: { cantSplit: true } }, footer: true, pageNumber: true, font: 'Calibri', fontSize: 21,
        });
      }
    }
  } finally {
    await ctx.close().catch(() => {});
  }
  const name = outName(opts, format);
  const out = { success: true, format, bytes: buf.length, ...(pages ? { pages } : {}) };
  if (opts.save !== false) {
    fs.writeFileSync(path.join(R.dir, name), buf, { mode: 0o644 });
    out.path = `${R.sandboxPrefix}/${name}`;
    out.filename = name;
  }
  if (opts.inline || opts.save === false) out.base64 = buf.toString('base64');
  return out;
}

module.exports = { render, _chartConfig: chartConfig };
