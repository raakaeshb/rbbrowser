// Code sandbox client: hands Python jobs to the sealed runner container through a shared folder.
// The runner has no network and runs code as an unprivileged user with time/memory limits.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const X = {
  dir: process.env.SANDBOX_DIR || '',                    // shared volume, e.g. /sandbox
  reportsDir: process.env.REPORTS_DIR || '',
  reportsPrefix: (process.env.REPORTS_SANDBOX_PREFIX || '/workspace/reports').replace(/\/$/, ''),
  mediaDir: process.env.MEDIA_DIR || '',
  mediaPrefixes: (process.env.MEDIA_PREFIXES || '/workspace/media,/root/.openclaw/workspace/media').split(',').map((x) => x.trim().replace(/\/$/, '')).filter(Boolean),
  maxTimeout: parseInt(process.env.SANDBOX_MAX_TIMEOUT || '300', 10),
  maxInputBytes: parseInt(process.env.SANDBOX_MAX_INPUT_MB || '200', 10) * 1024 * 1024,
  maxOutputBytes: parseInt(process.env.SANDBOX_MAX_OUTPUT_MB || '200', 10) * 1024 * 1024,
  queueWaitSec: parseInt(process.env.SANDBOX_QUEUE_WAIT_SEC || '300', 10),
};
const httpErr = (status, msg) => Object.assign(new Error(msg), { status });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stats = { runs: 0, failures: 0, timeouts: 0, last: null };

function enabled() { return !!X.dir && fs.existsSync(X.dir); }

// Map a path the agent knows (/workspace/media/..., /workspace/reports/..., or the host form) to a file we can read.
function resolveInput(p) {
  const s = String(p || '').trim();
  const tryMap = (prefixes, base) => {
    if (!base) return null;
    for (const pre of prefixes) {
      if (s === pre || s.startsWith(pre + '/')) {
        const full = path.resolve(base, '.' + s.slice(pre.length));
        if (full.startsWith(path.resolve(base) + path.sep)) return full;
      }
    }
    return null;
  };
  const reportPrefixes = [X.reportsPrefix, '/workspace/reports', '/root/.openclaw/workspace/reports'];
  const full = tryMap(X.mediaPrefixes, X.mediaDir) || tryMap(reportPrefixes, X.reportsDir);
  if (!full) throw httpErr(403, `file "${s}" must be a file Rakesh sent (/workspace/media/...) or a report/output (${X.reportsPrefix}/...)`);
  let st;
  try { st = fs.statSync(full); } catch { throw httpErr(404, `file not found: ${s}`); }
  if (!st.isFile()) throw httpErr(400, `not a file: ${s}`);
  return { full, size: st.size };
}

function safeName(n) {
  const b = path.basename(String(n)).replace(/[^\w.\- ()]/g, '_').replace(/^\.+/, '');
  return b || 'file';
}

async function run(opts = {}) {
  if (!enabled()) throw httpErr(501, 'code sandbox is not enabled on this server');
  const code = String(opts.code || '');
  if (!code.trim()) throw httpErr(400, 'send "code" (Python)');
  if (code.length > 200000) throw httpErr(400, 'code is too long (200k characters max)');
  const timeout = Math.max(1, Math.min(parseInt(opts.timeout || 60, 10) || 60, X.maxTimeout));
  const files = Array.isArray(opts.files) ? opts.files : (opts.files ? [opts.files] : []);
  if (files.length > 20) throw httpErr(400, 'at most 20 input files');

  const id = new Date().toISOString().slice(0, 10).replace(/-/g, '') + '-' + crypto.randomBytes(4).toString('hex');
  const stagingRoot = path.join(X.dir, 'staging');
  fs.mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
  fs.chmodSync(stagingRoot, 0o700); // the sandbox user must never see queued jobs
  const staging = path.join(stagingRoot, id);
  fs.mkdirSync(path.join(staging, 'in'), { recursive: true });
  const inputs = [];
  try {
    let total = 0;
    for (const f of files) {
      const { full, size } = resolveInput(f);
      total += size;
      if (total > X.maxInputBytes) throw httpErr(400, `input files are too large (${Math.round(X.maxInputBytes / 2 ** 20)} MB max in total)`);
      let name = safeName(full);
      while (inputs.includes(name)) name = '_' + name;
      fs.copyFileSync(full, path.join(staging, 'in', name));
      inputs.push(name);
    }
    fs.writeFileSync(path.join(staging, 'main.py'), code);
    fs.writeFileSync(path.join(staging, 'job.json'), JSON.stringify({ timeout }));
    fs.mkdirSync(path.join(X.dir, 'queue'), { recursive: true });
    fs.renameSync(staging, path.join(X.dir, 'queue', id));
  } catch (e) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw e;
  }

  // Wait for the result (queue wait + run time).
  const resultFile = path.join(X.dir, 'done', id, 'result.json');
  const deadline = Date.now() + (timeout + X.queueWaitSec + 30) * 1000;
  let res = null;
  while (Date.now() < deadline) {
    if (fs.existsSync(resultFile)) { try { res = JSON.parse(fs.readFileSync(resultFile, 'utf8')); break; } catch { /* half-written */ } }
    await sleep(250);
  }
  if (!res) {
    fs.rmSync(path.join(X.dir, 'queue', id), { recursive: true, force: true });
    stats.failures++;
    throw httpErr(504, 'the sandbox did not answer in time (is the rbbrowser-sandbox container running?)');
  }
  if (res.error) { stats.failures++; fs.rmSync(path.join(X.dir, 'done', id), { recursive: true, force: true }); throw httpErr(500, res.error); }

  // Move output files into the reports folder the agents can read.
  const out = [];
  if (res.files && res.files.length) {
    const destRel = path.join('sandbox', id);
    const dest = path.join(X.reportsDir, destRel);
    let total = 0;
    for (const f of res.files) {
      total += f.bytes || 0;
      if (total > X.maxOutputBytes) { out.push({ name: f.name, skipped: 'output limit reached' }); continue; }
      const src = path.join(X.dir, 'done', id, 'out', f.name);
      const target = path.resolve(dest, f.name);
      if (!target.startsWith(path.resolve(dest) + path.sep)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(src, target);
      out.push({ name: f.name, bytes: f.bytes, path: `${X.reportsPrefix}/${destRel}/${f.name}` });
    }
  }
  fs.rmSync(path.join(X.dir, 'done', id), { recursive: true, force: true });

  stats.runs++;
  if (res.timed_out) stats.timeouts++;
  if (res.exit_code !== 0) stats.failures++;
  stats.last = new Date().toISOString();
  return {
    success: res.exit_code === 0 && !res.timed_out,
    id, exit_code: res.exit_code, timed_out: !!res.timed_out, memory_limit_hit: !!res.memory_hit, seconds: res.seconds,
    stdout: res.stdout || '', stderr: res.stderr || '', inputs, files: out,
    limits: { timeout_sec: timeout, network: 'none' },
  };
}

// Plain-text summary for agents.
function format(r) {
  const lines = [];
  lines.push(r.success ? `Ran OK in ${r.seconds}s.` : r.timed_out ? `Stopped: hit the ${r.limits.timeout_sec}s time limit.` : r.memory_limit_hit ? `Stopped: ran out of memory (about 1 GB limit). Process data in chunks.` : `Failed with exit code ${r.exit_code} after ${r.seconds}s.`);
  if (r.inputs.length) lines.push(`Input files (in the working folder): ${r.inputs.join(', ')}`);
  if (r.stdout.trim()) lines.push('--- output ---\n' + r.stdout.trimEnd());
  if (r.stderr.trim()) lines.push('--- errors/warnings ---\n' + r.stderr.trimEnd());
  if (r.files.length) lines.push('--- files saved ---\n' + r.files.map((f) => f.path ? `${f.path} (${f.bytes} bytes)` : `${f.name}: ${f.skipped}`).join('\n'));
  return lines.join('\n');
}

module.exports = { run, format, enabled, stats: () => ({ enabled: enabled(), ...stats }) };
