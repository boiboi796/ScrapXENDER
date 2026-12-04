// backend/leads/routes.js  (mounted at /api)
//   POST   /api/search            { keyword, industry, region, count } -> finds sites, saves them as leads
//   GET    /api/leads             all leads (light version)
//   GET    /api/leads/:id         one lead with full audit findings
//   POST   /api/leads/:id/audit   audit the site (takes 10-40s)
//   POST   /api/leads/:id/draft   write the email with the AI
//   PATCH  /api/leads/:id         { email?, draft?: {subject, body}, status?: approved|drafted|audited|skipped }
//   POST   /api/leads/:id/send    send an APPROVED draft
//   DELETE /api/leads/:id
//   GET    /api/stats             dashboard numbers
//   GET    /api/activity          recent activity
//   POST   /api/optout            { value: email-or-domain }

const path = require("path");
const express = require("express");
const guard = require("../guard");
const store = require("./store");
const scrapper = require("../Scrapper");
const { generateEmail } = require("../Agents/emailWriter");
const mailer = require("../mailer");

const router = express.Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const httpError = (status, message) => Object.assign(new Error(message), { status });
const wrap = (fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
};
const need = (id) => {
  const lead = store.get(id);
  if (!lead) throw httpError(404, "Lead not found");
  return lead;
};
const notSent = (lead) => {
  if (lead.status === "sent") throw httpError(409, "This email has already been sent");
};

// How good a prospect is. A LOW site score means MORE problems, which is a better lead for an agency.
function fitOf(l) {
  if (l.score == null) return null;
  if (!l.email) return { label: "No contact", tone: "low" };
  if (l.score <= 55) return { label: "Strong fit", tone: "good" };
  if (l.score <= 80) return { label: "Review", tone: "warn" };
  return { label: "Low fit", tone: "low" };
}

function view(lead, full = false) {
  const { findings, ...rest } = lead;
  return { ...rest, fit: fitOf(lead), ...(full ? { findings } : {}) };
}

const shotUrls = (shots = {}) =>
  Object.fromEntries(Object.entries(shots).map(([k, p]) => [k, "/screenshots/" + path.basename(p)]));

function siteTitle(f) {
  const t = (f.mobile?.checks?.title || "").split(/[|\-\u2013\u2014:\u00b7]/).map((s) => s.trim()).find(Boolean) || "";
  return t.length >= 3 && t.length <= 40 ? t : null;
}

router.post("/search", guard, wrap(async (req) => {
  const { keyword, industry, region } = req.body || {};
  const count = Math.min(Math.max(parseInt(req.body?.count) || 30, 1), 100);
  if (!keyword || !String(keyword).trim()) throw httpError(400, "Add a keyword to search for");

  const urls = await scrapper.discover(String(keyword).trim(), { industry, region, count });
  const { leads, added } = store.addMany(urls, {
    keyword: String(keyword).trim(),
    industry: industry && !/^any\b/i.test(industry) ? industry : "New prospect",
    region: region && !/^any\b/i.test(region) ? region : "",
  });
  store.log(`${String(keyword).trim()} search completed`, `${added} new websites discovered`);
  return { sites: urls, added, leads: leads.map((l) => view(l)) };
}));

router.get("/leads", guard, wrap(async () => ({
  leads: [...store.list()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((l) => view(l)),
})));

router.get("/leads/:id", guard, wrap(async (req) => view(need(req.params.id), true)));

router.post("/leads/:id/audit", guard, wrap(async (req) => {
  const lead = need(req.params.id);
  notSent(lead);
  if (lead.status === "auditing") throw httpError(409, "An audit is already running for this site");

  store.update(lead.id, { status: "auditing", error: null });
  try {
    const r = await scrapper.auditUrl(lead.url);
    if (r.blocked) return view(store.update(lead.id, { status: "blocked", error: r.reason || "This site\u2019s robots.txt asks bots not to visit, so we skipped it." }));

    const f = r.findings;
    if (!f.reachable) return view(store.update(lead.id, { status: "unreachable", error: f.error || "The site could not be reached." }));

    const updated = store.update(lead.id, {
      status: f.issues.length ? "audited" : "no-issues",
      url: f.finalUrl || f.url,
      domain: f.domain,
      name: siteTitle(f) || lead.name,
      score: f.score,
      issueCount: f.issues.length,
      issues: f.issues.map(({ id, severity, title }) => ({ id, severity, title })),
      contacts: f.contacts?.emails || [],
      email: lead.email || f.contacts?.primary || "",
      screenshots: shotUrls(f.screenshots),
      findings: f,
      auditedAt: new Date().toISOString(),
      draft: undefined,
      error: null,
    });
    store.log(`${updated.name} audit finished`, `${f.score} score \u00b7 ${f.issues.length} issues`);
    return view(updated);
  } catch (err) {
    store.update(lead.id, { status: "failed", error: err.message });
    throw err;
  }
}));

router.post("/leads/:id/draft", guard, wrap(async (req) => {
  const lead = need(req.params.id);
  notSent(lead);
  if (!lead.findings?.issues?.length) throw httpError(400, "Audit this site first. There are no issues recorded to write about.");

  const d = await generateEmail(lead.findings);
  const updated = store.update(lead.id, {
    draft: { subject: d.subject, body: d.body, provider: d.provider, generatedAt: new Date().toISOString() },
    status: "drafted",
  });
  store.log(`Draft written for ${lead.name}`, `via ${d.provider}`);
  return view(updated);
}));

router.patch("/leads/:id", guard, wrap(async (req) => {
  const lead = need(req.params.id);
  notSent(lead);
  const b = req.body || {};
  const patch = {};

  if (typeof b.email === "string") patch.email = b.email.trim();
  if (b.draft) {
    patch.draft = {
      ...lead.draft,
      subject: String(b.draft.subject ?? lead.draft?.subject ?? "").trim(),
      body: String(b.draft.body ?? lead.draft?.body ?? "").trim(),
    };
  }

  if (b.status) {
    if (!["approved", "drafted", "audited", "skipped"].includes(b.status)) throw httpError(400, "Unknown status");
    if (b.status === "approved") {
      const email = patch.email ?? lead.email;
      const draft = patch.draft || lead.draft;
      if (!draft?.subject || !draft?.body) throw httpError(400, "Write the email before approving it");
      if (!EMAIL_RE.test(email || "")) throw httpError(400, "Add a valid contact email before approving");
    }
    patch.status = b.status;
  } else if (lead.status === "approved" && (patch.draft || patch.email !== undefined)) {
    patch.status = "drafted"; // any edit after approval needs approving again
  }

  return view(store.update(lead.id, patch));
}));

router.post("/leads/:id/send", guard, wrap(async (req) => {
  const lead = need(req.params.id);
  notSent(lead);
  if (lead.status !== "approved") throw httpError(400, "Approve the draft before sending");

  const result = await mailer.sendLead({
    id: lead.id, url: lead.url, email: lead.email,
    subject: lead.draft.subject, body: lead.draft.body, status: lead.status,
  });
  if (!result.ok) throw httpError(result.limitReached ? 429 : 409, `Not sent: ${result.reason}`);
  if (result.dryRun) return { ...view(lead), dryRun: true };

  const updated = store.update(lead.id, { status: "sent", sentAt: new Date().toISOString() });
  store.log(`Email sent to ${lead.name}`, lead.email);
  return view(updated);
}));

router.delete("/leads/:id", guard, wrap(async (req) => {
  need(req.params.id);
  store.remove(req.params.id);
  return { ok: true };
}));

router.get("/stats", guard, wrap(async () => {
  const leads = store.list();
  return {
    discovered: leads.length,
    audited: leads.filter((l) => l.findings).length,
    contacts: leads.filter((l) => l.email).length,
    outreachReady: leads.filter((l) => ["drafted", "approved"].includes(l.status)).length,
    sent: leads.filter((l) => l.status === "sent").length,
    mailer: mailer.stats(),
  };
}));

router.get("/activity", guard, wrap(async () => ({ activity: store.recentActivity() })));

router.post("/optout", guard, wrap(async (req) => {
  const value = String(req.body?.value || "").trim().toLowerCase();
  if (!value) throw httpError(400, "Give an email address or a domain");
  mailer.addOptOut(value);
  // Stop any unsent lead for that address or site
  for (const l of store.list()) {
    if (l.status !== "sent" && (l.email?.toLowerCase() === value || l.domain === value)) store.update(l.id, { status: "skipped" });
  }
  return { ok: true };
}));

module.exports = router;
