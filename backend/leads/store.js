// backend/leads/store.js
// Every prospect the app has found, and where it is in the pipeline. Saved to backend/data/leads.json.
// status: discovered -> auditing -> audited | no-issues | unreachable | blocked | failed
//         audited -> drafted -> approved -> sent   (or skipped at any point before sent)

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { DATA_DIR } = require("../paths");

const FILE = path.join(DATA_DIR, "leads.json");
let db = null;

function load() {
  if (db) return db;
  try {
    db = JSON.parse(fs.readFileSync(FILE, "utf8"));
  } catch {
    db = {};
  }
  db.leads = db.leads || [];
  db.activity = db.activity || [];
  return db;
}

function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, FILE);
}

const domainOf = (url) => new URL(url).hostname.replace(/^www\./, "").toLowerCase();
const nameOf = (domain) => domain.split(".")[0].replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

const list = () => load().leads;
const get = (id) => load().leads.find((l) => l.id === id) || null;

// Adds new sites; sites we already know (same domain) are returned unchanged.
function addMany(urls, { keyword, industry, region } = {}) {
  const { leads } = load();
  const result = [];
  let added = 0;
  for (const url of urls) {
    let domain;
    try { domain = domainOf(url); } catch { continue; }
    const isWixShortLink = domain === "wix.to";
    let lead = leads.find((l) => l.domain === domain && (!isWixShortLink || l.url === url));
    if (!lead) {
      lead = {
        id: crypto.randomUUID(), url, domain, name: nameOf(domain), industry: industry || "New prospect",
        region: region || "", keyword: keyword || "", status: "discovered", createdAt: new Date().toISOString(),
      };
      leads.push(lead);
      added++;
    }
    result.push(lead);
  }
  save();
  return { leads: result, added };
}

function update(id, patch) {
  const lead = get(id);
  if (!lead) return null;
  Object.assign(lead, patch, { updatedAt: new Date().toISOString() });
  save();
  return lead;
}

function remove(id) {
  const d = load();
  const before = d.leads.length;
  d.leads = d.leads.filter((l) => l.id !== id);
  if (d.leads.length !== before) save();
  return d.leads.length !== before;
}

function log(text, meta = "") {
  const d = load();
  d.activity.unshift({ text, meta, at: new Date().toISOString() });
  d.activity = d.activity.slice(0, 50);
  save();
}

const recentActivity = (n = 8) => load().activity.slice(0, n);

module.exports = { list, get, addMany, update, remove, log, recentActivity };
