// backend/mailer/store.js
// Tiny JSON-file store: who we've emailed and who opted out.
// Fine for one server process. If you later move leads into SQLite, move these two tables there too.

const fs = require("fs");
const path = require("path");

const { DATA_DIR } = require("../paths");

const FILE = process.env.MAILER_DB || path.join(DATA_DIR, "mailer.json");

function load() {
  try {
    const db = JSON.parse(fs.readFileSync(FILE, "utf8"));
    return { sent: db.sent || [], optOuts: db.optOuts || [] };
  } catch {
    return { sent: [], optOuts: [] };
  }
}

function save(db) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, FILE);
}

const norm = (s) => String(s || "").trim().toLowerCase();

function isOptedOut({ email, domain }) {
  const { optOuts } = load();
  return optOuts.includes(norm(email)) || optOuts.includes(norm(domain));
}

// Pass an email address OR a bare domain (example.com).
function addOptOut(emailOrDomain) {
  const db = load();
  const v = norm(emailOrDomain);
  if (v && !db.optOuts.includes(v)) {
    db.optOuts.push(v);
    save(db);
  }
}

function hasSentToEmail(email) {
  return load().sent.some((s) => s.email === norm(email));
}

function hasSentToDomain(domain) {
  return load().sent.some((s) => s.domain === norm(domain));
}

function sentTodayCount() {
  const today = new Date().toISOString().slice(0, 10);
  return load().sent.filter((s) => s.sentAt.startsWith(today)).length;
}

function logSend({ leadId, url, domain, email, subject, messageId }) {
  const db = load();
  db.sent.push({
    leadId: leadId ?? null,
    url,
    domain: norm(domain),
    email: norm(email),
    subject,
    messageId,
    sentAt: new Date().toISOString(),
  });
  save(db);
}

function listSent() {
  return load().sent;
}

module.exports = { isOptedOut, addOptOut, hasSentToEmail, hasSentToDomain, sentTodayCount, logSend, listSent };
