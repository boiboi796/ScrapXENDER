const assert = require("assert");
const { searchSites, cleanManualUrls, cleanOrigins, parseDirectUrl } = require("../backend/Scrapper/search");
const { discover } = require("../backend/Scrapper");

async function main() {
  const direct = "https://wix.to/84emzbS#:~:text=Student";
  assert.equal(parseDirectUrl(direct), "https://wix.to/84emzbS");
  assert.equal(parseDirectUrl("phone repair Lagos"), null);
  assert.deepEqual(await searchSites(direct), ["https://wix.to/84emzbS"]);
  assert.deepEqual(await discover(direct, { industry: "Healthcare", region: "Nigeria" }), ["https://wix.to/84emzbS"]);

  const manual = cleanManualUrls([
    "https://wix.to/84emzbS#:~:text=Student",
    "https://wix.to/31ZLHQK",
    "https://example.com/contact?source=manual#section",
    "https://www.google.com/search?q=phone",
  ]);
  assert.deepEqual(manual, [
    "https://wix.to/84emzbS",
    "https://wix.to/31ZLHQK",
    "https://example.com/contact?source=manual",
  ]);
  assert.deepEqual(cleanOrigins(["https://wix.to/84emzbS", "https://wix.to/31ZLHQK"]), [
    "https://wix.to/84emzbS",
    "https://wix.to/31ZLHQK",
  ]);
  console.log("  ok  direct and manual URLs preserve their page paths");

  const originalFetch = global.fetch;
  const originalKey = process.env.GOOGLE_CSE_KEY;
  const originalId = process.env.GOOGLE_CSE_ID;
  const originalBraveKey = process.env.BRAVE_API_KEY;

  process.env.GOOGLE_CSE_KEY = "test-key";
  process.env.GOOGLE_CSE_ID = "test-engine";
  delete process.env.BRAVE_API_KEY;
  global.fetch = async () => ({
    ok: false,
    status: 403,
    text: async () => JSON.stringify({
      error: { message: "Custom Search API has not been used in project" },
    }),
  });

  try {
    await assert.rejects(
      searchSites("test", 1),
      /Google CSE HTTP 403: Custom Search API has not been used in project/,
    );
    console.log("  ok  Google CSE errors include Google's diagnostic message");
  } finally {
    global.fetch = originalFetch;
    for (const [name, value] of [
      ["GOOGLE_CSE_KEY", originalKey],
      ["GOOGLE_CSE_ID", originalId],
      ["BRAVE_API_KEY", originalBraveKey],
    ]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

main().catch((err) => {
  console.error("\nFAILED:", err.message);
  process.exitCode = 1;
});
