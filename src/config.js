const path = require('path');
const fs = require('fs');

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  // Chromium inside the official Playwright Docker image
  try {
    const root = '/ms-playwright';
    for (const d of fs.readdirSync(root).filter((n) => /^chromium-\d+$/.test(n)).sort().reverse()) {
      for (const sub of ['chrome-linux64', 'chrome-linux']) {
        const p = path.join(root, d, sub, 'chrome');
        if (fs.existsSync(p)) return p;
      }
    }
  } catch (_) {}
  // Playwright-managed Chromium (installed in the Docker image)
  try {
    const { chromium } = require('playwright-core');
    const p = chromium.executablePath();
    if (p && fs.existsSync(p)) return p;
  } catch (_) {}
  return null;
}

const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));

const config = {
  port: parseInt(process.env.PORT || '3900', 10),
  host: process.env.HOST || '0.0.0.0',
  apiKey: process.env.API_KEY || '',
  dataDir,
  chromePath: findChrome(),
  maxSessions: parseInt(process.env.MAX_SESSIONS || '5', 10),
  defaultTimeoutSec: parseInt(process.env.DEFAULT_TIMEOUT_SEC || '1800', 10),
  maxTimeoutSec: parseInt(process.env.MAX_TIMEOUT_SEC || '21600', 10),
  disconnectGraceSec: parseInt(process.env.DISCONNECT_GRACE_SEC || '15', 10),
  retentionDays: parseFloat(process.env.RETENTION_DAYS || '7'),
  screencastQuality: parseInt(process.env.SCREENCAST_QUALITY || '55', 10),
  maxLogLines: parseInt(process.env.MAX_LOG_LINES || '50000', 10),
  humanWaitSec: parseInt(process.env.HUMAN_WAIT_SEC || '3600', 10),
  notifyBatchSec: parseInt(process.env.NOTIFY_BATCH_SEC || '45', 10),
  ntfyServer: (process.env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/$/, ''),
  ntfyTopic: process.env.NTFY_TOPIC || '',
  notifyWebhook: process.env.NOTIFY_WEBHOOK || '',
  dashboardUrl: (process.env.DASHBOARD_URL || 'http://localhost:3900').replace(/\/$/, ''),
  noSandbox: process.env.CHROME_NO_SANDBOX === '1',
  // Base URL agents use for connectUrl, e.g. ws://rbbrowser:3900 inside Docker
  publicWsBase: process.env.PUBLIC_WS_BASE || '',
};

for (const d of ['sessions', 'contexts', 'tmp']) {
  fs.mkdirSync(path.join(dataDir, d), { recursive: true });
}

module.exports = config;
