// backend/Scrapper/index.js
// The scrapper's public face:
//   discover(keyword, { industry, region, count })  -> list of site URLs
//   auditUrl(url)                                   -> { blocked } or { findings }
//   closeBrowser()
// Command line:  node backend/Scrapper/index.js "interior designers Lagos" 5

const { searchSites, parseDirectUrl, isWixShortLink } = require("./search");
const { isAllowed } = require("./robots");
const { auditSite } = require("./audit");
const { assertPublicUrl } = require("./safeurl");

let browserPromise = null;

// The browser starts on first use, so the server boots even before Playwright is installed.
function getBrowser() {
  if (!browserPromise) {
    const { chromium } = require("playwright");
    browserPromise = chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ["--disable-dev-shm-usage"] }).catch((err) => {
      browserPromise = null;
      if (/Executable doesn.t exist/i.test(err.message)) {
        throw new Error("The Playwright browser is not installed. Run: npx playwright install chromium");
      }
      throw err;
    });
  }
  return browserPromise;
}

async function closeBrowser() {
  if (!browserPromise) return;
  const browser = await browserPromise.catch(() => null);
  browserPromise = null;
  if (browser) await browser.close();
}

// One audit at a time: each one opens two browser contexts and we do not want to hammer sites.
let chain = Promise.resolve();
function queued(fn) {
  const run = chain.then(fn);
  chain = run.catch(() => {});
  return run;
}

async function resolveWixShortLink(url) {
  let current = url;
  for (let redirects = 0; redirects < 6; redirects++) {
    const parsed = new URL(current);
    if (!isWixShortLink(parsed.hostname)) return { url: current };

    await assertPublicUrl(current);
    if (!(await isAllowed(parsed.origin, parsed.pathname + parsed.search))) return { blocked: true };

    const res = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(8000) });
    const location = res.headers.get("location");
    if (res.status < 300 || res.status >= 400 || !location) {
      if (res.body) await res.body.cancel();
      return { url: current };
    }

    const next = new URL(location, current);
    next.hash = "";
    if (res.body) await res.body.cancel();
    await assertPublicUrl(next.href);
    if (!(await isAllowed(next.origin, next.pathname + next.search))) return { blocked: true };
    current = next.href;
  }
  throw new Error("Wix short link redirected too many times.");
}

function auditUrl(url) {
  return queued(async () => {
    const target = new URL(url);
    target.hash = "";
    let targetUrl = target.href;
    try {
      await assertPublicUrl(targetUrl); // never visit private or internal addresses
    } catch (err) {
      if (err.code === "PRIVATE") return { blocked: true, reason: err.message };
      if (err.code === "DNS") return { findings: { url: targetUrl, reachable: false, error: err.message, issues: [] } };
      throw err;
    }
    if (isWixShortLink(target.hostname)) {
      const resolution = await resolveWixShortLink(targetUrl);
      if (resolution.blocked) return { blocked: true, reason: "The short link or its destination disallows crawling in robots.txt." };
      targetUrl = resolution.url;
    }
    const finalTarget = new URL(targetUrl);
    if (!(await isAllowed(finalTarget.origin, finalTarget.pathname + finalTarget.search))) {
      return { blocked: true, reason: "This site's robots.txt asks crawlers not to visit this page." };
    }
    const browser = await getBrowser();
    const findings = await auditSite(browser, targetUrl);
    if (findings.blockedByRobots) return { blocked: true, reason: findings.error };
    return { findings };
  });
}

const isAny = (v) => !v || /^any\b/i.test(v);

async function discover(keyword, { industry, region, count = 30 } = {}) {
  if (parseDirectUrl(keyword)) return searchSites(keyword, 1);
  const query = [keyword, isAny(industry) ? "" : industry, isAny(region) ? "" : region].filter(Boolean).join(" ").trim();
  const urls = await searchSites(query, count * 2); // ask for extra: some results get filtered out
  return urls.slice(0, count);
}

module.exports = { discover, auditUrl, closeBrowser };

if (require.main === module) {
  require("dotenv").config();
  const [keyword, count] = [process.argv[2], Number(process.argv[3]) || 5];
  if (!keyword) {
    console.error("Usage: node backend/Scrapper/index.js \"keyword\" [count]");
    process.exit(1);
  }
  (async () => {
    const urls = await discover(keyword, { count });
    console.log(`Found ${urls.length} sites`);
    for (const url of urls) {
      const r = await auditUrl(url);
      if (r.blocked) console.log(`${url}  blocked by robots.txt`);
      else if (!r.findings.reachable) console.log(`${url}  unreachable: ${r.findings.error}`);
      else console.log(`${url}  score ${r.findings.score}, ${r.findings.issues.length} issues, email: ${r.findings.contacts?.primary || "none"}`);
    }
  })().catch((e) => console.error(e.message)).finally(closeBrowser);
}
