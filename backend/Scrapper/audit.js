// backend/Scrapper/audit.js
// One URL in -> findings JSON + mobile/desktop screenshots out.
// Test it alone:  node backend/Scrapper/audit.js https://example.com

const fs = require("fs");
const path = require("path");
const { findContacts } = require("./contacts");
const { assertPublicUrl } = require("./safeurl");
const { isAllowed } = require("./robots");
const { DATA_DIR } = require("../paths");

const SHOT_DIR = path.join(DATA_DIR, "screenshots");
const FIND_DIR = path.join(DATA_DIR, "findings");

const MOBILE = { width: 375, height: 667 };
const DESKTOP = { width: 1280, height: 800 };
const WEIGHT = { high: 20, medium: 10, low: 4 };

// Runs inside the browser page. Must be self-contained.
// targetWidth is the screen width we are testing (375 or 1280). We can not trust window.innerWidth:
// in phone emulation Chrome widens the layout to fit overflowing content, which hides the problem.
function pageChecks(targetWidth) {
  const vw = targetWidth || window.innerWidth;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const label = (el) =>
    el.tagName.toLowerCase() +
    (el.id ? "#" + el.id : "") +
    (typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "");

  const overflowX = document.documentElement.scrollWidth - vw;
  const offenders = [];
  if (overflowX > 1) {
    for (const el of document.body.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > vw + 1 && visible(el)) {
        offenders.push(label(el));
        if (offenders.length >= 3) break;
      }
    }
  }

  const imgs = [...document.images];
  const images = {
    total: imgs.length,
    missingAlt: imgs.filter((i) => !i.hasAttribute("alt")).length,
    broken: imgs.filter((i) => i.src && i.complete && i.naturalWidth === 0).length,
    oversized: imgs.filter((i) => i.clientWidth > 0 && i.naturalWidth > i.clientWidth * 2.5 && i.naturalWidth > 1500).length,
  };

  let textTotal = 0, textTiny = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const n = walker.currentNode;
    if (n.textContent.trim().length < 15) continue;
    const p = n.parentElement;
    if (!p || ["SCRIPT", "STYLE", "NOSCRIPT"].includes(p.tagName) || !visible(p)) continue;
    textTotal++;
    if (parseFloat(getComputedStyle(p).fontSize) < 12) textTiny++;
  }

  const targets = [...document.querySelectorAll('button, input[type=submit], input[type=button], [role=button], nav a, header a, footer a')].filter(visible);
  const smallTargets = targets.filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width < 24 || r.height < 24;
  }).length;

  const bodyText = document.body.innerText || "";
  const years = [...bodyText.matchAll(/(?:©|copyright)\s*(?:20\d{2}\s*[-–]\s*)?(20\d{2})/gi)].map((m) => +m[1]);

  const anchors = [...document.querySelectorAll("a")];
  return {
    viewportMeta: !!document.querySelector('meta[name="viewport"]'),
    overflowX, offenders, images,
    text: { total: textTotal, tiny: textTiny },
    tapTargets: { total: targets.length, small: smallTargets },
    title: document.title.trim(),
    description: (document.querySelector('meta[name="description"]') || {}).content || "",
    contactPath: {
      form: !!document.querySelector("form"),
      tel: !!document.querySelector('a[href^="tel:"]'),
      mailto: !!document.querySelector('a[href^="mailto:"]'),
      whatsapp: !!document.querySelector('a[href*="wa.me"], a[href*="whatsapp.com"]'),
      contactLink: anchors.some((a) => /contact|get in touch|quote|book|call us/i.test(a.textContent + " " + a.getAttribute("href"))),
    },
    copyrightYear: years.length ? Math.max(...years) : null,
  };
}

function slug(host) {
  return host.replace(/^www\./, "").replace(/[^a-z0-9.-]/gi, "_");
}

function firstPartyFailures(findings) {
  const hosts = new Set();
  for (const url of [findings.url, findings.finalUrl]) {
    try { hosts.add(new URL(url).hostname.toLowerCase().replace(/^www\./, "")); } catch {}
  }
  return (findings.mobile?.badResponses || []).filter((entry) => {
    const split = entry.indexOf(" ");
    if (split < 0) return false;
    try {
      const host = new URL(entry.slice(split + 1)).hostname.toLowerCase().replace(/^www\./, "");
      return hosts.has(host);
    } catch {
      return false;
    }
  });
}

async function newPage(browser, viewport, mobile, ignoreHTTPSErrors = false) {
  const log = { consoleErrors: [], failedRequests: [], badResponses: [], insecureRequests: [], robotsBlocked: [] };
  const context = await browser.newContext({
    viewport,
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: 1,
    ignoreHTTPSErrors,
  });
  // A site must not be able to send our browser to localhost or the host’s private network (e.g. via a redirect)
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = request.url();
    if (process.env.ALLOW_PRIVATE_URLS !== "true") {
      try {
        await assertPublicUrl(url);
      } catch {
        await route.abort("blockedbyclient");
        return;
      }
    }
    if (request.isNavigationRequest()) {
      const target = new URL(url);
      if (!(await isAllowed(target.origin, target.pathname + target.search))) {
        log.robotsBlocked.push(url);
        await route.abort("blockedbyclient");
        return;
      }
    }
    await route.continue();
  });
  const page = await context.newPage();

  page.on("console", (m) => { if (m.type() === "error") log.consoleErrors.push(m.text().slice(0, 160)); });
  page.on("pageerror", (e) => log.consoleErrors.push(String(e.message).slice(0, 160)));
  page.on("requestfailed", (r) => log.failedRequests.push(r.url()));
  page.on("response", (r) => {
    const u = r.url();
    if (r.status() >= 400 && !/favicon/i.test(u)) log.badResponses.push(`${r.status()} ${u}`);
  });
  page.on("request", (r) => { if (r.url().startsWith("http://")) log.insecureRequests.push(r.url()); });

  return { context, page, log };
}

function buildIssues(f) {
  const issues = [];
  const add = (id, severity, title, detail) => issues.push({ id, severity, title, detail });
  const m = f.mobile;

  if (f.certError) {
    add("invalid-cert", "high", "Browsers show a security warning", "The site’s SSL certificate is invalid or expired, so visitors see a full-page “Your connection is not private” warning before they can reach the site.");
  }
  if (f.finalUrl.startsWith("http://")) {
    add("no-https", "high", "Site is not served over HTTPS", "Browsers show a 'Not secure' warning to visitors, which hurts trust and Google ranking.");
  } else if (m.insecureRequests.length) {
    add("mixed-content", "medium", "Insecure (http) resources on an https page", `${m.insecureRequests.length} resource(s) load over http, e.g. ${m.insecureRequests[0]}`);
  }
  if (!m.checks.viewportMeta) {
    add("no-viewport", "high", "No mobile viewport tag", "Without it, phones show a shrunken desktop page that visitors must pinch and zoom.");
  }
  if (m.checks.viewportMeta && m.checks.overflowX > 1) {
    add("mobile-overflow", "high", "Page scrolls sideways on phones", `On a ${MOBILE.width}px-wide phone the page is ${m.checks.overflowX}px too wide${m.checks.offenders.length ? " (elements: " + m.checks.offenders.join(", ") + ")" : ""}.`);
  }
  if (f.desktop.checks.overflowX > 1) {
    add("desktop-overflow", "medium", "Page scrolls sideways on desktop", `The page is ${f.desktop.checks.overflowX}px wider than a ${DESKTOP.width}px screen.`);
  }
  if (m.checks.images.broken > 0) {
    add("broken-images", "high", "Broken images", `${m.checks.images.broken} image(s) fail to display.`);
  }
  const bad = firstPartyFailures(f);
  if (bad.length) {
    add("failed-requests", "medium", "Website resources failing to load", `${bad.length} request(s) from the audited website return errors, e.g. ${bad[0]}`);
  }
  if (m.consoleErrors.length >= 3) {
    add("console-errors", "low", "JavaScript errors on load", `${m.consoleErrors.length} errors in the browser console, e.g. "${m.consoleErrors[0]}"`);
  }
  if (m.loadMs > 5000) {
    add("slow-load", "medium", "Slow page load", `The homepage took about ${(m.loadMs / 1000).toFixed(1)} seconds to load (measured from our location).`);
  }
  if (m.checks.images.oversized > 0) {
    add("oversized-images", "medium", "Oversized images", `${m.checks.images.oversized} image(s) are far larger than they display, slowing the page down.`);
  }
  if (m.checks.text.tiny >= 3 && m.checks.text.tiny / Math.max(1, m.checks.text.total) > 0.2) {
    add("tiny-text", "medium", "Text too small on phones", `${m.checks.text.tiny} text blocks use a font smaller than 12px on mobile.`);
  }
  if (m.checks.tapTargets.small >= 3) {
    add("small-tap-targets", "low", "Buttons and links too small to tap", `${m.checks.tapTargets.small} of ${m.checks.tapTargets.total} buttons/menu links are under 24px on mobile.`);
  }
  if (m.checks.images.missingAlt >= 3) {
    add("missing-alt", "low", "Images missing alt text", `${m.checks.images.missingAlt} of ${m.checks.images.total} images have no alt text (accessibility and SEO).`);
  }
  if (!m.checks.title || !m.checks.description) {
    add("seo-basics", "low", "Missing page title or meta description", `${!m.checks.title ? "No page title. " : ""}${!m.checks.description ? "No meta description." : ""}`.trim());
  }
  const c = m.checks.contactPath;
  if (!c.form && !c.tel && !c.mailto && !c.whatsapp && !c.contactLink) {
    add("no-contact-path", "medium", "No obvious way to contact the business", "No contact form, phone link, email link or WhatsApp button found on the homepage.");
  }
  const year = new Date().getFullYear();
  if (m.checks.copyrightYear && m.checks.copyrightYear <= year - 3) {
    add("outdated-footer", "low", "Footer copyright year looks outdated", `The footer says ${m.checks.copyrightYear}, which makes the site look unmaintained.`);
  }
  return issues;
}

async function auditSite(browser, rawUrl, opts = {}) {
  const pageUrl = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
  pageUrl.hash = "";
  const targetUrl = pageUrl.href;
  const origin = pageUrl.origin;
  const host = pageUrl.hostname;
  let name = slug(host);
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.mkdirSync(FIND_DIR, { recursive: true });

  const findings = {
    url: targetUrl, domain: host.replace(/^www\./, ""), checkedAt: new Date().toISOString(),
    reachable: false, finalUrl: targetUrl, issues: [], score: null, contacts: null, screenshots: {},
    certError: opts.certError || null, warnings: [],
  };

  // ---- Mobile pass ----
  const mob = await newPage(browser, MOBILE, true, !!opts.ignoreCert);
  try {
    const t0 = Date.now();
    const res = await mob.page.goto(targetUrl, { waitUntil: "load", timeout: 30000 });
    const loadMs = Date.now() - t0;
    await mob.page.waitForTimeout(1500);

    findings.reachable = !!res && res.status() < 400;
    findings.status = res ? res.status() : null;
    const finalUrl = new URL(mob.page.url());
    finalUrl.hash = "";
    findings.finalUrl = finalUrl.href;
    const finalHost = finalUrl.hostname;
    findings.domain = finalHost.replace(/^www\./, "");
    name = slug(finalHost);
    if (!findings.reachable) {
      findings.error = `Homepage returned HTTP ${findings.status}`;
      return findings;
    }

    const checks = await mob.page.evaluate(pageChecks, MOBILE.width);
    const mobilePng = path.join(SHOT_DIR, `${name}-mobile.jpg`);
    await mob.page.screenshot({ path: mobilePng, type: "jpeg", quality: 70 });
    findings.screenshots.mobile = mobilePng;

    findings.mobile = { checks, loadMs, ...mob.log };
    findings.mobile.badResponses = [...new Set(mob.log.badResponses)];
    findings.mobile.insecureRequests = [...new Set(mob.log.insecureRequests)];
  } catch (err) {
    if (mob.log.robotsBlocked.length) {
      findings.blockedByRobots = true;
      findings.error = "The destination's robots.txt asks crawlers not to visit this page.";
      return findings;
    }
    // Certificate problem: audit again ignoring it, and report it as a finding
    if (!opts.ignoreCert && /ERR_CERT|ERR_SSL|SSL_ERROR|certificate/i.test(err.message)) {
      return auditSite(browser, rawUrl, { ignoreCert: true, certError: err.message.split("\n")[0] });
    }
    findings.error = `Could not load site: ${err.message.split("\n")[0]}`;
    return findings;
  } finally {
    await mob.context.close();
  }

  // ---- Desktop pass (+ contact search) ----
  const desk = await newPage(browser, DESKTOP, false, !!opts.ignoreCert);
  try {
    await desk.page.goto(targetUrl, { waitUntil: "load", timeout: 30000 });
    await desk.page.waitForTimeout(1000);
    const checks = await desk.page.evaluate(pageChecks, DESKTOP.width);
    const deskPng = path.join(SHOT_DIR, `${name}-desktop.jpg`);
    await desk.page.screenshot({ path: deskPng, type: "jpeg", quality: 70 });
    findings.screenshots.desktop = deskPng;
    findings.desktop = { checks };

    findings.contacts = await findContacts(desk.page, new URL(desk.page.url()).origin);
  } catch (err) {
    findings.desktop = findings.desktop || { checks: { overflowX: 0 } };
    findings.desktop.error = `Desktop checks did not complete: ${err.message.split("\n")[0]}`;
    findings.warnings.push(findings.desktop.error);
    findings.contacts = findings.contacts || { emails: [], primary: null, source: null };
  } finally {
    await desk.context.close();
  }

  findings.issues = buildIssues(findings);
  findings.score = Math.max(0, 100 - findings.issues.reduce((n, i) => n + WEIGHT[i.severity], 0));

  fs.writeFileSync(path.join(FIND_DIR, `${name}.json`), JSON.stringify(findings, null, 2));
  return findings;
}

module.exports = { auditSite, buildIssues };

if (require.main === module) {
  const url = process.argv[2];
  if (!url) { console.error("Usage: node backend/Scrapper/audit.js https://example.com"); process.exit(1); }
  (async () => {
    const { chromium } = require("playwright");
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
    try {
      const f = await auditSite(browser, url);
      console.log(JSON.stringify(f, null, 2));
    } finally {
      await browser.close();
    }
  })();
}
