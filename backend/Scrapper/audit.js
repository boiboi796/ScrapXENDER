// backend/Scrapper/audit.js
// One URL in -> findings JSON + mobile/desktop screenshots out.
// Test it alone:  node backend/Scrapper/audit.js https://example.com

const fs = require("fs");
const path = require("path");
const { findContacts } = require("./contacts");
const { assertPublicUrl } = require("./safeurl");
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
  const missingAltSources = imgs.filter((i) => !i.hasAttribute("alt")).map((i) => i.currentSrc || i.src || "(image without a source)");
  const brokenSources = imgs.filter((i) => i.src && i.complete && i.naturalWidth === 0).map((i) => i.currentSrc || i.src);
  const oversizedSources = imgs.filter((i) => i.clientWidth > 0 && i.naturalWidth > i.clientWidth * 2.5 && i.naturalWidth > 1500).map((i) => i.currentSrc || i.src);
  const images = {
    total: imgs.length,
    missingAlt: missingAltSources.length,
    missingAltSources,
    broken: brokenSources.length,
    brokenSources,
    oversized: oversizedSources.length,
    oversizedSources,
  };

  let textTotal = 0, textTiny = 0;
  const tinyTextBlocks = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const n = walker.currentNode;
    if (n.textContent.trim().length < 15) continue;
    const p = n.parentElement;
    if (!p || ["SCRIPT", "STYLE", "NOSCRIPT"].includes(p.tagName) || !visible(p)) continue;
    textTotal++;
    const fontSize = parseFloat(getComputedStyle(p).fontSize);
    if (fontSize < 12) {
      textTiny++;
      tinyTextBlocks.push(`${label(p)} (${fontSize}px)`);
    }
  }

  const targets = [...document.querySelectorAll('button, input[type=submit], input[type=button], [role=button], a[href]')].filter(visible);
  const smallTargetLabels = targets.filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width < 24 || r.height < 24;
  }).map((el) => `${label(el)} (${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}px)`);

  const bodyText = document.body.innerText || "";
  const years = [...bodyText.matchAll(/(?:©|copyright)\s*(?:20\d{2}\s*[-–]\s*)?(20\d{2})/gi)].map((m) => +m[1]);

  const anchors = [...document.querySelectorAll("a")];
  const linkName = (a) => a.textContent.trim() || a.getAttribute("aria-label") || a.querySelector("img[alt]")?.alt || "";
  const emptyLinks = anchors.filter((a) => !linkName(a)).map((a) => a.href || "(no href)");
  const unsafeNewTabLinks = anchors.filter((a) =>
    a.target.toLowerCase() === "_blank" && !a.relList.contains("noopener") && !a.relList.contains("noreferrer")
  ).map((a) => a.href || "(no href)");
  const unlabeledControls = [...document.querySelectorAll(
    'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]), select, textarea'
  )].filter((el) =>
    !el.labels?.length && !el.getAttribute("aria-label") && !el.getAttribute("aria-labelledby")
  ).map((el) => label(el) + (!el.id && el.name ? `[name=${el.name}]` : ""));
  const h1s = [...document.querySelectorAll("h1")];
  const headingSkips = [];
  let previousHeadingLevel = 0;
  for (const heading of document.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
    const level = Number(heading.tagName.slice(1));
    if (previousHeadingLevel && level > previousHeadingLevel + 1) {
      headingSkips.push(`h${previousHeadingLevel} to h${level} (${label(heading)})`);
    }
    previousHeadingLevel = level;
  }
  const title = document.title.trim();
  const description = (document.querySelector('meta[name="description"]') || {}).content || "";
  const canonicalLinks = [...document.querySelectorAll('link[rel~="canonical"]')];
  const canonicalHrefs = canonicalLinks.map((link) => link.getAttribute("href") || "");
  const canonicalTargets = canonicalHrefs.map((href) => {
    try { return href ? new URL(href, location.href).href : ""; } catch { return ""; }
  });
  const robotsDirectives = [...document.querySelectorAll('meta[name="robots"], meta[name="googlebot"]')]
    .map((meta) => `${meta.name}: ${meta.content.trim()}`)
    .filter((directive) => !directive.endsWith(":"));
  const ogTags = {
    title: !!document.querySelector('meta[property="og:title"]')?.content?.trim(),
    description: !!document.querySelector('meta[property="og:description"]')?.content?.trim(),
    image: !!document.querySelector('meta[property="og:image"]')?.content?.trim(),
  };
  const structuredDataErrors = [...document.querySelectorAll('script[type="application/ld+json"]')]
    .map((script, index) => {
      try { JSON.parse(script.textContent); return null; }
      catch { return `JSON-LD block ${index + 1} is not valid JSON`; }
    })
    .filter(Boolean);

  return {
    viewportMeta: !!document.querySelector('meta[name="viewport"]'),
    overflowX, offenders, images,
    text: { total: textTotal, tiny: textTiny, tinyBlocks: tinyTextBlocks },
    tapTargets: { total: targets.length, small: smallTargetLabels.length, smallLabels: smallTargetLabels },
    title, titleLength: title.length,
    description, descriptionLength: description.trim().length,
    canonicalHrefs, canonicalTargets,
    robotsDirectives,
    ogTags,
    structuredDataErrors,
    language: document.documentElement.getAttribute("lang") || "",
    h1Count: h1s.length,
    headingSkips,
    unlabeledControls,
    emptyLinks,
    unsafeNewTabLinks,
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
  const responses = [
    ...(findings.mobile?.badResponses || []),
    ...(findings.mobile?.failedRequests || []).map((url) => `Failed ${url}`),
    ...(findings.desktop?.badResponses || []),
    ...(findings.desktop?.failedRequests || []).map((url) => `Failed ${url}`),
  ];
  return [...new Set(responses)].filter((entry) => {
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
  const log = { consoleErrors: [], failedRequests: [], badResponses: [], insecureRequests: [] };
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
  const insecureRequests = [...new Set([
    ...(m.insecureRequests || []),
    ...(f.desktop?.insecureRequests || []),
  ])];
  const consoleErrors = [...new Set([
    ...(m.consoleErrors || []),
    ...(f.desktop?.consoleErrors || []),
  ])];

  if (f.certError) {
    add("invalid-cert", "high", "Browsers show a security warning", "The site’s SSL certificate is invalid or expired, so visitors see a full-page “Your connection is not private” warning before they can reach the site.");
  }
  if (f.finalUrl.startsWith("http://")) {
    add("no-https", "high", "Site is not served over HTTPS", "Browsers show a 'Not secure' warning to visitors, which hurts trust and Google ranking.");
  } else if (insecureRequests.length) {
    add("mixed-content", "medium", "Insecure (http) resources on an https page", `${insecureRequests.length} resource(s) load over http: ${insecureRequests.join(", ")}`);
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
    add("broken-images", "high", "Broken images", `${m.checks.images.broken} image(s) fail to display: ${(m.checks.images.brokenSources || []).join(", ")}`);
  }
  const bad = firstPartyFailures(f);
  if (bad.length) {
    add("failed-requests", "medium", "Website resources failing to load", `${bad.length} request(s) from the audited website failed: ${bad.join("; ")}`);
  }
  if (consoleErrors.length > 0) {
    add("console-errors", "low", "JavaScript errors on load", `${consoleErrors.length} browser console error(s): ${consoleErrors.join("; ")}`);
  }
  if (m.loadMs > 5000) {
    add("slow-load", "medium", "Slow page load", `The homepage took about ${(m.loadMs / 1000).toFixed(1)} seconds to load (measured from our location).`);
  }
  if (m.checks.images.oversized > 0) {
    add("oversized-images", "medium", "Oversized images", `${m.checks.images.oversized} image(s) are far larger than they display: ${(m.checks.images.oversizedSources || []).join(", ")}`);
  }
  if (m.checks.text.tiny > 0) {
    add("tiny-text", "low", "Text too small on phones", `${m.checks.text.tiny} text block(s) use a font smaller than 12px on mobile: ${(m.checks.text.tinyBlocks || []).join(", ")}`);
  }
  if (m.checks.tapTargets.small > 0) {
    add("small-tap-targets", "low", "Buttons and links too small to tap", `${m.checks.tapTargets.small} of ${m.checks.tapTargets.total} interactive elements are under 24px: ${(m.checks.tapTargets.smallLabels || []).join(", ")}`);
  }
  if (m.checks.images.missingAlt > 0) {
    add("missing-alt", "low", "Images missing alt text", `${m.checks.images.missingAlt} of ${m.checks.images.total} images have no alt attribute: ${(m.checks.images.missingAltSources || []).join(", ")}`);
  }
  if (!m.checks.title || !m.checks.description) {
    add("seo-basics", "low", "Missing page title or meta description", `${!m.checks.title ? "No page title. " : ""}${!m.checks.description ? "No meta description." : ""}`.trim());
  }
  if (m.checks.title && (m.checks.titleLength < 10 || m.checks.titleLength > 60)) {
    add("title-length", "low", "Page title length may need adjustment", `The title is ${m.checks.titleLength} characters; a common search-result target is 10–60 characters.`);
  }
  if (m.checks.description && (m.checks.descriptionLength < 50 || m.checks.descriptionLength > 160)) {
    add("description-length", "low", "Meta description length may need adjustment", `The description is ${m.checks.descriptionLength} characters; a common search-result target is 50–160 characters.`);
  }
  const canonicalHrefs = m.checks.canonicalHrefs || [];
  const canonicalTargets = m.checks.canonicalTargets || [];
  if (!canonicalHrefs.length) {
    add("missing-canonical", "low", "No canonical URL is declared", "Consider adding a canonical link to identify the preferred URL when the page is reachable through multiple URL variants.");
  } else if (canonicalHrefs.length > 1) {
    add("multiple-canonicals", "low", "Multiple canonical URLs are declared", `Found ${canonicalHrefs.length} canonical links: ${canonicalHrefs.join(", ")}`);
  } else if (!canonicalHrefs[0].trim() || !canonicalTargets[0]) {
    add("invalid-canonical", "low", "Canonical URL is empty or invalid", `The canonical href could not be resolved: "${canonicalHrefs[0]}"`);
  } else if (new URL(canonicalTargets[0]).origin !== new URL(f.finalUrl).origin) {
    add("external-canonical", "low", "Canonical URL points to another host", `The page canonicalizes to ${canonicalTargets[0]} instead of its own host.`);
  }
  const directives = [...(m.checks.robotsDirectives || []), f.xRobotsTag || ""].filter(Boolean);
  const noIndex = directives.filter((directive) => /\b(?:noindex|none)\b/i.test(directive));
  if (noIndex.length) {
    add("noindex-directive", "medium", "Search engines are told not to index this page", `No-index directive found: ${noIndex.join("; ")}. Confirm this is intentional for a public homepage.`);
  }
  const ogTags = m.checks.ogTags || {};
  const missingOgTags = ["title", "description", "image"].filter((key) => !ogTags[key]);
  if (missingOgTags.length) {
    add("incomplete-social-preview", "low", "Social sharing preview tags are missing", `Missing Open Graph tags: ${missingOgTags.join(", ")}.`);
  }
  if ((m.checks.structuredDataErrors || []).length) {
    add("invalid-structured-data", "low", "Structured data contains invalid JSON", m.checks.structuredDataErrors.join("; "));
  }
  if (!m.checks.language) {
    add("missing-language", "low", "Page language is not declared", "The HTML element has no lang attribute, which can make language selection harder for assistive technology and browsers.");
  }
  if (m.checks.h1Count === 0) {
    add("missing-h1", "low", "Page has no main heading", "No H1 heading was found to identify the page’s main topic.");
  } else if (m.checks.h1Count > 1) {
    add("multiple-h1", "low", "Page has multiple main headings", `Found ${m.checks.h1Count} H1 headings; check whether the page has one clear main topic.`);
  }
  if ((m.checks.headingSkips || []).length) {
    add("heading-order", "low", "Heading levels skip a step", `Heading order jumps: ${m.checks.headingSkips.join(", ")}`);
  }
  if ((m.checks.unlabeledControls || []).length) {
    add("unlabeled-controls", "low", "Form controls lack accessible labels", `Controls without an associated label: ${m.checks.unlabeledControls.join(", ")}`);
  }
  if ((m.checks.emptyLinks || []).length) {
    add("empty-links", "low", "Links have no accessible name", `Links without visible text or an accessible name: ${m.checks.emptyLinks.join(", ")}`);
  }
  if ((m.checks.unsafeNewTabLinks || []).length) {
    add("unsafe-new-tab-links", "low", "New-tab links lack a safety relation", `Links opening a new tab without rel="noopener" or "noreferrer": ${m.checks.unsafeNewTabLinks.join(", ")}`);
  }
  const c = m.checks.contactPath;
  if (!c.form && !c.tel && !c.mailto && !c.whatsapp && !c.contactLink) {
    add("no-contact-path", "medium", "No obvious way to contact the business", "No contact form, phone link, email link or WhatsApp button found on the homepage.");
  }
  const year = new Date().getFullYear();
  if (m.checks.copyrightYear && m.checks.copyrightYear < year) {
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
    const res = await mob.page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 20000 });
    const loadMs = Date.now() - t0;

    findings.reachable = !!res && res.status() < 400;
    findings.status = res ? res.status() : null;
    const responseHeaders = res && typeof res.headers === "function" ? res.headers() : {};
    findings.xRobotsTag = responseHeaders["x-robots-tag"] || "";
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
    await desk.page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 20000 });
    const checks = await desk.page.evaluate(pageChecks, DESKTOP.width);
    const deskPng = path.join(SHOT_DIR, `${name}-desktop.jpg`);
    await desk.page.screenshot({ path: deskPng, type: "jpeg", quality: 70 });
    findings.screenshots.desktop = deskPng;
    findings.desktop = { checks, ...desk.log };
    for (const key of ["consoleErrors", "failedRequests", "badResponses", "insecureRequests"]) {
      findings.desktop[key] = [...new Set(findings.desktop[key])];
    }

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
