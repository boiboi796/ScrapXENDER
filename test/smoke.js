// npm test
// Runs the whole pipeline offline in a temporary data folder: search -> audit -> draft -> approve -> send.
// The search, the audit, the AI and the email sending are faked, so no keys, browser or network are needed.

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.SCRAPX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "scrapx-"));
process.env.DAILY_LIMIT = "5";
for (const k of ["DRY_RUN", "ADMIN_PASSWORD", "NODE_ENV", "GROQ_API_KEY"]) delete process.env[k]; // login off, local mode

const root = path.join(__dirname, "..", "backend");

// Fake AI: fills every [[n: ...]] slot of the template
require(path.join(root, "Agents/llm")).generate = async ({ prompt }) => {
  const n = (prompt.match(/\[\[\d+:/g) || []).length;
  return { provider: "fake-ai", text: JSON.stringify({ slots: Array.from({ length: n }, (_, i) => `Text ${i + 1}`) }) };
};
// Fake email sending
const sentMails = [];
require(path.join(root, "mailer/transport")).sendEmail = async (m) => { sentMails.push(m); return { messageId: "id-" + sentMails.length }; };

const app = require(path.join(root, "app"));
const scrapper = require(path.join(root, "Scrapper"));
scrapper.discover = async () => ["https://bakery-one.ng", "https://www.bakery-two.ng/menu"];
scrapper.auditUrl = async (url) => ({
  findings: {
    url, domain: new URL(url).hostname.replace(/^www\./, ""), reachable: true, score: 48, screenshots: {},
    mobile: { checks: { title: "Sweet Crumbs | Ibadan" } },
    contacts: { emails: ["info@" + new URL(url).hostname.replace(/^www\./, "")], primary: "info@" + new URL(url).hostname.replace(/^www\./, "") },
    issues: [{ id: "mobile-overflow", severity: "high", title: "Page scrolls sideways on phones", detail: "The page is 140px too wide." }],
  },
});

const server = app.listen(0, async () => {
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
  const ok = (name) => console.log("  ok  " + name);

  try {
    assert.equal((await call("GET", "/api/health")).data.status, "ok"); ok("health");
    assert.equal((await call("POST", "/api/search", {})).status, 400); ok("search needs a keyword");

    let r = await call("POST", "/api/search", { keyword: "bakeries", count: 2 });
    assert.equal(r.data.leads.length, 2); assert.equal(r.data.added, 2); ok("search saves leads");
    r = await call("POST", "/api/search", { keyword: "bakeries", count: 2 });
    assert.equal(r.data.added, 0); ok("same sites are not added twice");

    const [a, b] = r.data.leads;
    r = await call("POST", `/api/leads/${a.id}/audit`);
    assert.equal(r.data.status, "audited"); assert.equal(r.data.email, "info@bakery-one.ng"); assert.equal(r.data.fit.label, "Strong fit"); ok("audit");

    assert.equal((await call("POST", `/api/leads/${b.id}/send`)).status, 400); ok("cannot send before approval");

    r = await call("POST", `/api/leads/${a.id}/draft`);
    assert.equal(r.data.status, "drafted"); assert(r.data.draft.body.includes("Text 1") || r.data.draft.subject.includes("Text 1")); ok("draft");

    r = await call("PATCH", `/api/leads/${a.id}`, { email: "not-an-email", status: "approved" });
    assert.equal(r.status, 400); ok("approve needs a valid email");
    r = await call("PATCH", `/api/leads/${a.id}`, { email: "owner@bakery-one.ng", draft: { subject: "Hello", body: "Edited body" }, status: "approved" });
    assert.equal(r.data.status, "approved"); ok("approve");
    r = await call("PATCH", `/api/leads/${a.id}`, { draft: { body: "Edited again" } });
    assert.equal(r.data.status, "drafted"); ok("editing an approved draft needs re-approval");
    await call("PATCH", `/api/leads/${a.id}`, { status: "approved" });

    r = await call("POST", `/api/leads/${a.id}/send`);
    assert.equal(r.data.status, "sent"); assert.equal(sentMails.length, 1); assert.equal(sentMails[0].to, "owner@bakery-one.ng");
    assert.equal(sentMails[0].subject, "Hello"); ok("send");
    assert.equal((await call("POST", `/api/leads/${a.id}/send`)).status, 409); ok("cannot send twice");

    r = await call("GET", "/api/stats");
    assert.equal(r.data.sent, 1); assert.equal(r.data.mailer.sentToday, 1); assert.equal(r.data.audited, 1); ok("stats");

    await call("POST", `/api/leads/${b.id}/audit`);
    await call("POST", "/api/optout", { value: "info@bakery-two.ng" });
    r = await call("GET", `/api/leads/${b.id}`);
    assert.equal(r.data.status, "skipped"); ok("opt-out skips the lead");

    r = await call("PUT", "/api/settings", { "smtp.pass": "secret-pw", "sender.senderName": "Ada" });
    assert.equal(r.data.values["smtp.pass"], "********");
    assert(!fs.readFileSync(path.join(process.env.SCRAPX_DATA_DIR, "settings.json"), "utf8").includes("secret-pw")); ok("settings keep secrets encrypted");

    assert.equal((await call("GET", "/api/nope")).status, 404);
    assert.equal((await fetch(base + "/")).status, 200);
    assert.equal((await fetch(base + "/settings.html")).status, 200); ok("pages are served");

    console.log("\nALL SMOKE TESTS PASSED");
  } catch (e) {
    console.error("\nFAILED:", e.message);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});
