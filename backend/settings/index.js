// backend/settings/index.js
// App settings saved from the UI (SMTP, sender identity, API keys, message writer rules).
//  - Secrets (passwords, API keys) are encrypted on disk with AES-256-GCM.
//  - Values are copied into process.env so mailer/ and Agents/llm.js keep working unchanged.
//  - Anything not set in the UI falls back to your .env file.
// Encryption key: APP_SECRET in .env if set, otherwise a random key file at backend/data/.secret.key

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const { DATA_DIR } = require("../paths");
const FILE = path.join(DATA_DIR, "settings.json");
const KEY_FILE = path.join(DATA_DIR, ".secret.key");
const MASK = "********";

// settings key -> env var (and whether it is secret)
const FIELDS = {
  "smtp.host": { env: "SMTP_HOST" },
  "smtp.port": { env: "SMTP_PORT" },
  "smtp.secure": { env: "SMTP_SECURE" },
  "smtp.user": { env: "SMTP_USER" },
  "smtp.pass": { env: "SMTP_PASS", secret: true },

  "sender.fromName": { env: "FROM_NAME" },
  "sender.fromEmail": { env: "FROM_EMAIL" },
  "sender.replyTo": { env: "REPLY_TO" },
  "sender.optOutEmail": { env: "OPT_OUT_EMAIL" },
  "sender.senderName": { env: "SENDER_NAME" },
  "sender.businessName": { env: "BUSINESS_NAME" },
  "sender.businessAddress": { env: "BUSINESS_ADDRESS" },

  "limits.dailyLimit": { env: "DAILY_LIMIT" },
  "limits.minDelaySec": { env: "MIN_DELAY_SEC" },
  "limits.maxDelaySec": { env: "MAX_DELAY_SEC" },

  "keys.groq": { env: "GROQ_API_KEY", secret: true },
  "keys.google": { env: "GOOGLE_API_KEY", secret: true },
  "keys.openrouter": { env: "OPENROUTER_API_KEY", secret: true },
  "keys.nvidia": { env: "NVIDIA_API_KEY", secret: true },

  "search.braveKey": { env: "BRAVE_API_KEY", secret: true },
  "search.googleCseKey": { env: "GOOGLE_CSE_KEY", secret: true },
  "search.googleCseId": { env: "GOOGLE_CSE_ID" },
};

// The message writer's rules. Not secret, not env-backed.
const DEFAULT_WRITER = {
  "writer.instructions":
    "Write like a friendly, helpful person, not a salesperson. " +
    "Introduce me as {{sender_name}} from {{business_name}} in one short line. " +
    "Be specific and kind about the problems; never insult the website. " +
    "Offer to send a free short report with fixes. Keep it short.",
  "writer.format":
    "Subject: [[a short, specific subject mentioning {{domain}}, under 8 words, no clickbait]]\n\n" +
    "Hi [[the business name if clear from the site name, otherwise 'there']],\n\n" +
    "[[one friendly sentence on why you are writing: you looked at {{domain}} on a phone and on a computer]]\n\n" +
    "Here is what I noticed:\n" +
    "[[a bullet list (use '- ') of the issues, one plain-language line each, no technical jargon]]\n\n" +
    "[[two sentences on how these can be fixed, based on the suggested fixes]]\n\n" +
    "[[a soft call to action: offer a free short report or a quick chat, no pressure]]\n\n" +
    "Best regards,\n{{sender_name}}",
  "writer.maxWords": "120",
  "writer.maxIssues": "3",
  "writer.language": "English",
};

const ORIGINAL_ENV = {};
for (const f of Object.values(FIELDS)) ORIGINAL_ENV[f.env] = process.env[f.env];

let values = {};

// ---------- encryption ----------
function getKey() {
  if (process.env.APP_SECRET) return crypto.createHash("sha256").update(process.env.APP_SECRET).digest();
  if (!fs.existsSync(KEY_FILE)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(KEY_FILE, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
  }
  return Buffer.from(fs.readFileSync(KEY_FILE, "utf8").trim(), "hex");
}

function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", getKey(), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return "enc:" + [iv, c.getAuthTag(), enc].map((b) => b.toString("base64")).join(":");
}

function decrypt(stored) {
  try {
    const [iv, tag, enc] = stored.slice(4).split(":").map((s) => Buffer.from(s, "base64"));
    const d = crypto.createDecipheriv("aes-256-gcm", getKey(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
  } catch {
    return ""; // key changed or file damaged: treat as not set
  }
}

// ---------- persistence ----------
function load() {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch {}
  values = {};
  for (const [k, v] of Object.entries(raw)) {
    values[k] = FIELDS[k]?.secret && typeof v === "string" && v.startsWith("enc:") ? decrypt(v) : v;
  }
}

function save() {
  const out = {};
  for (const [k, v] of Object.entries(values)) out[k] = FIELDS[k]?.secret && v ? encrypt(String(v)) : v;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2));
  fs.renameSync(tmp, FILE);
}

// Copy UI values into process.env (or restore the .env value when a UI value is cleared).
function apply() {
  for (const [key, f] of Object.entries(FIELDS)) {
    const v = values[key];
    if (v !== undefined && v !== "") process.env[f.env] = String(v);
    else if (ORIGINAL_ENV[f.env] === undefined) delete process.env[f.env];
    else process.env[f.env] = ORIGINAL_ENV[f.env];
  }
  try { require("../mailer/transport").reset(); } catch {} // make the mailer re-read SMTP settings
}

// ---------- public API ----------
function init() {
  load();
  apply();
}

function isKnown(key) {
  return key in FIELDS || key in DEFAULT_WRITER;
}

function get(key) {
  if (values[key] !== undefined && values[key] !== "") return values[key];
  if (key in DEFAULT_WRITER) return DEFAULT_WRITER[key];
  return FIELDS[key] ? process.env[FIELDS[key].env] || "" : "";
}

// For the UI: secrets are never returned, only a mask when one is set.
function getAll() {
  const out = {};
  for (const key of [...Object.keys(FIELDS), ...Object.keys(DEFAULT_WRITER)]) {
    const v = get(key);
    out[key] = FIELDS[key]?.secret ? (v ? MASK : "") : v;
  }
  return out;
}

// patch: { key: value }. Secret left blank/masked = unchanged. null = clear.
function update(patch) {
  for (const [key, val] of Object.entries(patch || {})) {
    if (!isKnown(key)) continue;
    if (val === null) { delete values[key]; continue; }
    if (FIELDS[key]?.secret && (val === "" || val === MASK || val === undefined)) continue;
    values[key] = String(val).trim();
  }
  save();
  apply();
  return getAll();
}

function writerDefaults() {
  return { ...DEFAULT_WRITER };
}

module.exports = { init, get, getAll, update, writerDefaults, MASK };