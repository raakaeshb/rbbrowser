// SSRF guard: refuse to fetch URLs that resolve to private, loopback, link-local or otherwise internal addresses.
const dns = require('dns').promises;
const net = require('net');

const httpErr = (status, msg) => Object.assign(new Error(msg), { status });

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||   // carrier-grade NAT
      (a === 169 && b === 254) ||              // link-local, incl. cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || b === 0));
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l.startsWith('::ffff:')) return isPrivateIp(l.slice(7));  // IPv4-mapped
    return l === '::' || l === '::1' || l.startsWith('fc') || l.startsWith('fd') ||
      /^fe[89ab]/.test(l);
  }
  return true; // unknown format: refuse
}

// Throws 403 if the URL is not http(s) or any resolved address is internal.
async function assertPublicUrl(u) {
  const url = new URL(u);
  if (!/^https?:$/.test(url.protocol)) throw httpErr(400, 'only http(s) urls are supported');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host || /^localhost$|\.localhost$|\.internal$|\.local$/i.test(host)) {
    throw httpErr(403, 'blocked: internal host');
  }
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (!addrs.length) throw httpErr(502, 'host did not resolve');
  for (const a of addrs) {
    if (isPrivateIp(a.address)) throw httpErr(403, 'blocked: private or internal address');
  }
  return url;
}

module.exports = { assertPublicUrl, isPrivateIp };
