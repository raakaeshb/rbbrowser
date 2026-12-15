// npm i playwright-core
// RBB_URL=http://rbbrowser:3900 RBB_API_KEY=... node node-playwright.js
const { chromium } = require('playwright-core');

const BASE = process.env.RBB_URL || 'http://localhost:3900';
const KEY = process.env.RBB_API_KEY;
const H = { 'x-api-key': KEY, 'content-type': 'application/json' };

(async () => {
  const session = await (await fetch(`${BASE}/v1/sessions`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ timeout: 600, userMetadata: { agent: 'kabir' } }),
  })).json();

  const browser = await chromium.connectOverCDP(`${session.connectUrl}?apiKey=${KEY}`);
  const context = browser.contexts()[0];
  const page = context.pages()[0] || await context.newPage();

  await page.goto('https://news.ycombinator.com');
  console.log(await page.title());

  await browser.close(); // disconnecting ends the session (unless keepAlive: true)
  console.log('Replay & logs in the dashboard:', `${BASE}/`);
})();

// Puppeteer works the same way:
//   const browser = await puppeteer.connect({ browserWSEndpoint: `${session.connectUrl}?apiKey=${KEY}` });
