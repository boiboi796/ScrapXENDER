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
        images: { total: 0, missingAlt: 0, broken: 0, oversized: 0 },
        text: { total: 0, tiny: 0 },
        tapTargets: { total: 0, small: 0 },
        title: "Example",
        description: "Example site",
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

async function auditBrowserUrl() {
  const navigated = [];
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
    newContext: async () => ({
      route: async () => {},
      newPage: async () => {
        let currentUrl = "";
        return {
          on: () => {},
          goto: async (url) => {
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

  try {
    const result = await auditSite(browser, "https://example.com/contact?source=test#section");
    assert.equal(result.url, "https://example.com/contact?source=test");
    assert.equal(navigated.length, 2);
    assert(navigated.every((url) => url === "https://example.com/contact?source=test"));
    console.log("  ok  mobile and desktop audits use the pasted page URL");

    const shortLink = await auditSite(browser, "https://wix.to/84emzbS");
    assert.equal(shortLink.domain, "shop.example");
    assert.equal(shortLink.finalUrl, "https://shop.example/repairs");
    console.log("  ok  redirected audit reports the destination site");
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

auditBrowserUrl().catch((err) => {
  console.error("\nFAILED:", err.message);
  process.exitCode = 1;
});
