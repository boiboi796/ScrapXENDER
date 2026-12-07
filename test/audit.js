const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "scrapx-audit-"));
process.env.SCRAPX_DATA_DIR = dataDir;
const { auditSite, buildIssues } = require("../backend/Scrapper/audit");

function findings(badResponses = []) {
  return {
    url: "https://www.example.com",
    finalUrl: "https://example.com/",
    mobile: {
      loadMs: 1000,
      badResponses,
      consoleErrors: [],
      insecureRequests: [],
      checks: {
        viewportMeta: true,
        overflowX: 0,
        offenders: [],
        images: { total: 0, missingAlt: 0, missingAltSources: [], broken: 0, brokenSources: [], oversized: 0, oversizedSources: [] },
        text: { total: 0, tiny: 0, tinyBlocks: [] },
        tapTargets: { total: 0, small: 0, smallLabels: [] },
        title: "Example",
        titleLength: 20,
        description: "Example site",
        descriptionLength: 120,
        canonicalHrefs: ["https://example.com/"],
        canonicalTargets: ["https://example.com/"],
        robotsDirectives: [],
        ogTags: { title: true, description: true, image: true },
        structuredDataErrors: [],
        language: "en",
        h1Count: 1,
        headingSkips: [],
        unlabeledControls: [],
        emptyLinks: [],
        unsafeNewTabLinks: [],
        contactPath: { form: true, tel: false, mailto: false, whatsapp: false, contactLink: false },
        copyrightYear: null,
      },
    },
    desktop: { checks: { overflowX: 0 } },
    certError: null,
  };
}

assert(!buildIssues(findings(["404 https://analytics.example.net/pixel"])).some((issue) => issue.id === "failed-requests"));
const issues = buildIssues(findings(["404 https://www.example.com/missing.js"]));
assert(issues.some((issue) => issue.id === "failed-requests" && issue.detail.includes("1 request(s)")));
console.log("  ok  failed third-party resources do not lower the site score");
console.log("  ok  failed first-party resources are reported");

const singleFindings = findings();
singleFindings.mobile.consoleErrors = ["one JavaScript error"];
singleFindings.mobile.checks.images.missingAlt = 1;
singleFindings.mobile.checks.images.missingAltSources = ["/assets/logo.png"];
singleFindings.mobile.checks.text.tiny = 1;
singleFindings.mobile.checks.text.tinyBlocks = ["p.notice (11px)"];
singleFindings.mobile.checks.tapTargets.small = 1;
singleFindings.mobile.checks.tapTargets.smallLabels = ["a.contact (18x20px)"];
singleFindings.mobile.checks.language = "";
singleFindings.mobile.checks.h1Count = 0;
singleFindings.mobile.checks.unlabeledControls = ["input#email"];
singleFindings.mobile.checks.emptyLinks = ["/"];
singleFindings.mobile.checks.unsafeNewTabLinks = ["https://example.net"];
const singleIssueIds = buildIssues(singleFindings).map((issue) => issue.id);
for (const id of ["console-errors", "missing-alt", "tiny-text", "small-tap-targets", "missing-language", "missing-h1", "unlabeled-controls", "empty-links", "unsafe-new-tab-links"])
  assert(singleIssueIds.includes(id), `${id} should be reported when only one instance is found`);
console.log("  ok  single minor findings are reported with element details");

const seoFindings = findings();
seoFindings.mobile.checks.titleLength = 5;
seoFindings.mobile.checks.descriptionLength = 20;
seoFindings.mobile.checks.canonicalHrefs = [];
seoFindings.mobile.checks.canonicalTargets = [];
seoFindings.mobile.checks.robotsDirectives = ["robots: noindex, nofollow"];
seoFindings.xRobotsTag = "googlebot: noindex";
seoFindings.mobile.checks.ogTags = { title: true, description: false, image: false };
seoFindings.mobile.checks.structuredDataErrors = ["JSON-LD block 1 is not valid JSON"];
const seoIssueIds = buildIssues(seoFindings).map((issue) => issue.id);
for (const id of ["title-length", "description-length", "missing-canonical", "noindex-directive", "incomplete-social-preview", "invalid-structured-data"])
  assert(seoIssueIds.includes(id), `${id} should be reported`);
  const noindexIssue = buildIssues(seoFindings).find((issue) => issue.id === "noindex-directive");
  assert(noindexIssue.detail.includes("googlebot: noindex"), "X-Robots-Tag noindex must be reported");
console.log("  ok  technical SEO metadata and indexability issues are reported");

async function auditBrowserUrl() {
  const navigated = [];
  const blocked = [];
  const originalFetch = global.fetch;
  const originalAllowPrivate = process.env.ALLOW_PRIVATE_URLS;
  const { chromium } = require("playwright");
  const originalLaunch = chromium.launch;
  let scrapper;
  global.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => "User-agent: *\nDisallow: /",
  });
  const checks = {
    viewportMeta: true, overflowX: 0, offenders: [],
    images: { total: 0, missingAlt: 0, broken: 0, oversized: 0 },
    text: { total: 0, tiny: 0 },
    tapTargets: { total: 0, small: 0 },
    title: "Example", description: "Example site",
    contactPath: { form: true, tel: false, mailto: true, whatsapp: false, contactLink: false },
    copyrightYear: null,
  };
  const browser = {
    close: async () => {},
    newContext: async () => ({
      route: async (_pattern, handler) => { browserRoute = handler; },
      newPage: async () => {
        let currentUrl = "";
        return {
          on: () => {},
          goto: async (url) => {
            await browserRoute({
              request: () => ({ url: () => url, isNavigationRequest: () => true }),
              continue: async () => {},
              abort: async () => { blocked.push(url); },
            });
            currentUrl = new URL(url).hostname === "wix.to" ? "https://shop.example/repairs" : url;
            navigated.push(url);
            return { status: () => 200 };
          },
          waitForTimeout: async () => {},
          evaluate: async (_fn, ...args) => args.length ? checks : { mailtos: ["mailto:owner@example.com"], text: "" },
          screenshot: async () => {},
          url: () => currentUrl,
        };
      },
      close: async () => {},
    }),
  };
  let browserRoute;

  try {
    const result = await auditSite(browser, "https://example.com/contact?source=test#section");
    assert.equal(blocked.length, 0, "robots.txt must not block browser navigation");
    assert.equal(result.url, "https://example.com/contact?source=test");
    assert.equal(navigated.length, 2);
    assert(navigated.every((url) => url === "https://example.com/contact?source=test"));
    console.log("  ok  mobile and desktop audits use the pasted page URL");

    const shortLink = await auditSite(browser, "https://wix.to/84emzbS");
    assert.equal(shortLink.domain, "shop.example");
    assert.equal(shortLink.finalUrl, "https://shop.example/repairs");
    console.log("  ok  redirected audit reports the destination site");
    assert.equal(blocked.length, 0);

    process.env.ALLOW_PRIVATE_URLS = "true";
    chromium.launch = async () => browser;
    scrapper = require("../backend/Scrapper");
    const before = navigated.length;
    const queuedAudit = await scrapper.auditUrl("https://example.com/contact?source=test");
    assert(!queuedAudit.blocked, "robots.txt must not block a queued audit");
    assert(queuedAudit.findings.reachable);
    assert.equal(navigated.length, before + 2);
    console.log("  ok  queued audits are not blocked by robots.txt");
  } finally {
    if (scrapper) await scrapper.closeBrowser();
    chromium.launch = originalLaunch;
    if (originalAllowPrivate === undefined) delete process.env.ALLOW_PRIVATE_URLS;
    else process.env.ALLOW_PRIVATE_URLS = originalAllowPrivate;
    global.fetch = originalFetch;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

auditBrowserUrl().catch((err) => {
  console.error("\nFAILED:", err.message);
  process.exitCode = 1;
});
