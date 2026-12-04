// backend/Scrapper/safeurl.js
// When this runs on a server, the audit browser must never be pointed at the server's own network
// (localhost, private ranges, cloud metadata at 169.254.169.254). Set ALLOW_PRIVATE_URLS=true to switch
// this off, for example when testing against a site on your own computer.

const dns = require("dns").promises;
const net = require("net");

function privateV4(ip) {
  const [a, b] = ip.split(".").map(Number);
  const c = Number(ip.split(".")[2]);
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 2 || b === 168)) || (a === 198 && (b === 18 || b === 19 || b === 51)) ||
    (a === 203 && b === 0 && c === 113) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

function privateV6(ip) {
  const x = ip.toLowerCase();
  if (x === "::" || x === "::1" || /^f[cd]/.test(x) || /^fe[89ab]/.test(x)) return true;
  const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return privateV4(mapped[1]);
  const mappedHex = x.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const high = parseInt(mappedHex[1], 16), low = parseInt(mappedHex[2], 16);
    return privateV4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return false;
}

const isPrivateIp = (ip) => (net.isIPv4(ip) ? privateV4(ip) : net.isIPv6(ip) ? privateV6(ip) : false);

function isPrivateHostname(hostname) {
  const h = String(hostname).replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || /\.(localhost|local|internal|lan)$/.test(h)) return true;
  return isPrivateIp(h);
}

// Throws an Error with .code = "PRIVATE" (never visit) or "DNS" (domain does not resolve).
async function assertPublicUrl(url) {
  const parsed = new URL(url);
  const { hostname } = parsed;
  const fail = (code, message) => Object.assign(new Error(message), { code });

  if (!["http:", "https:"].includes(parsed.protocol)) throw fail("URL", "Only HTTP and HTTPS websites can be audited.");
  if (process.env.ALLOW_PRIVATE_URLS === "true") return;
  if (isPrivateHostname(hostname)) throw fail("PRIVATE", "Skipped: this address points to a private network.");
  if (net.isIP(hostname.replace(/^\[|\]$/g, ""))) return;

  let addresses;
  try {
    addresses = await dns.lookup(hostname, { all: true });
  } catch {
    throw fail("DNS", "The site\u2019s domain does not resolve (DNS lookup failed).");
  }
  if (addresses.some((a) => isPrivateIp(a.address))) throw fail("PRIVATE", "Skipped: this domain points to a private network.");
}

module.exports = { assertPublicUrl, isPrivateHostname, isPrivateIp };
