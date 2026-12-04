// backend/Scrapper/search.js
// keyword in -> list of site homepages (origins) out.
// Providers: Brave Search API (BRAVE_API_KEY) or Google Programmable Search (GOOGLE_CSE_KEY + GOOGLE_CSE_ID).
// With no keys, falls back to backend/data/urls.txt (one URL per line) so you can test without any API.

const fs = require("fs");
const path = require("path");
const { DATA_DIR } = require("../paths");
const { isPrivateHostname } = require("./safeurl");

const SKIP_HOSTS = [
  "facebook.", "instagram.", "twitter.", "linkedin.", "youtube.", "tiktok.", "pinterest.", "reddit.",
  "wikipedia.", "google.", "amazon.", "jumia.", "olx.", "jiji.", "konga.", "yelp.", "tripadvisor.", "medium.",
  "github.", "quora.", "whatsapp.", "blogspot.", "wordpress.com",
];
const SKIP_EXACT = ["x.com", "wa.me"];

function skipHost(host) {
  return (
    SKIP_EXACT.includes(host) ||
    SKIP_HOSTS.some((s) => host.includes(s)) ||
    /\.(gov|edu)(\.[a-z]{2})?$/.test(host)
  );
}

function parseDirectUrl(value) {
  const input = String(value || "").trim();
  if (!input || /\s/.test(input)) return null;
  const hasScheme = /^https?:\/\//i.test(input);
  if (!hasScheme && !/^(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(input)) return null;
  try {
    const url = new URL(hasScheme ? input : `https://${input}`);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function isWixShortLink(hostname) {
  return hostname.toLowerCase().replace(/^www\./, "") === "wix.to";
}

function cleanOrigins(urls) {
  const seen = new Set();
  const out = [];
  for (const u of urls) {
    try {
      const parsed = new URL(u);
      if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) continue;
      const { origin, hostname } = parsed;
      const host = hostname.replace(/^www\./, "").toLowerCase();
      if (skipHost(host) || isPrivateHostname(host)) continue;
      if (isWixShortLink(host)) {
        parsed.hash = "";
        if (seen.has(parsed.href)) continue;
        seen.add(parsed.href);
        out.push(parsed.href);
      } else {
        if (seen.has(host)) continue;
        seen.add(host);
        out.push(origin);
      }
    } catch {}
  }
  return out;
}

function cleanManualUrls(urls) {
  const seen = new Set();
  const out = [];
  for (const value of urls) {
    try {
      const url = new URL(value);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) continue;
      const host = url.hostname.replace(/^www\./, "").toLowerCase();
      if (skipHost(host) || isPrivateHostname(host)) continue;
      url.hash = "";
      if (seen.has(url.href)) continue;
      seen.add(url.href);
      out.push(url.href);
    } catch {}
  }
  return out;
}

async function brave(query, want) {
  const urls = [];
  for (let offset = 0; offset < 5 && urls.length < want; offset++) {
    const res = await fetch(
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=20&offset=${offset}`,
      { headers: { Accept: "application/json", "X-Subscription-Token": process.env.BRAVE_API_KEY } }
    );
    if (!res.ok) throw new Error(`Brave search HTTP ${res.status}`);
    const data = await res.json();
    const results = data.web?.results || [];
    if (!results.length) break;
    urls.push(...results.map((r) => r.url));
  }
  return urls;
}

async function googleCse(query, want) {
  const urls = [];
  for (let start = 1; start <= 91 && urls.length < want; start += 10) {
    const res = await fetch(
      `https://www.googleapis.com/customsearch/v1?key=${process.env.GOOGLE_CSE_KEY}&cx=${process.env.GOOGLE_CSE_ID}&q=${encodeURIComponent(query)}&num=10&start=${start}`
    );
    if (!res.ok) {
      const body = await res.text();
      let detail = body;
      try {
        detail = JSON.parse(body).error?.message || body;
      } catch {}
      throw new Error(`Google CSE HTTP ${res.status}: ${detail.slice(0, 200)}`);
    }
    const data = await res.json();
    if (!data.items?.length) break;
    urls.push(...data.items.map((i) => i.link));
  }
  return urls;
}

function fromFile() {
  const file = path.join(DATA_DIR, "urls.txt");
  if (!fs.existsSync(file)) {
    throw new Error("No search API key set and backend/data/urls.txt not found. Add BRAVE_API_KEY (or Google CSE keys), or create urls.txt with one URL per line.");
  }
  return fs.readFileSync(file, "utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

async function searchSites(keyword, want = 30) {
  const directUrl = parseDirectUrl(keyword);
  if (directUrl) return [directUrl];

  let raw;
  if (process.env.BRAVE_API_KEY) raw = await brave(keyword, want);
  else if (process.env.GOOGLE_CSE_KEY && process.env.GOOGLE_CSE_ID) raw = await googleCse(keyword, want);
  else return cleanManualUrls(fromFile());
  return cleanOrigins(raw);
}

module.exports = { searchSites, cleanOrigins, cleanManualUrls, parseDirectUrl, isWixShortLink };
