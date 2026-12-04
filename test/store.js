const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "scrapx-store-"));
process.env.SCRAPX_DATA_DIR = dataDir;
const store = require("../backend/leads/store");

try {
  const links = ["https://wix.to/84emzbS", "https://wix.to/31ZLHQK"];
  const result = store.addMany(links);
  assert.equal(result.added, 2);
  assert.deepEqual(result.leads.map((lead) => lead.url), links);
  assert.equal(store.addMany([links[0]]).added, 0);

  const sites = store.addMany(["https://example.com/contact", "https://www.example.com/about"]);
  assert.equal(sites.added, 1);
  assert.equal(sites.leads[0].domain, "example.com");
  console.log("  ok  distinct short links stay distinct while normal domains deduplicate");
} finally {
  fs.rmSync(dataDir, { recursive: true, force: true });
}
