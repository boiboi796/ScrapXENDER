// backend/mailer/queue.js
// Decides whether a lead may be emailed, then sends it. Enforces:
//   - only leads with status "approved" (human review first)
//   - valid email, not opted out
//   - one email per address and per website domain, ever
//   - a daily send cap
//   - a random delay between sends in a batch

const { sendEmail } = require("./transport");
const store = require("./store");

const DAILY_LIMIT = () => Number(process.env.DAILY_LIMIT || 15);
const MIN_DELAY_MS = () => Number(process.env.MIN_DELAY_SEC || 30) * 1000;
const MAX_DELAY_MS = () => Number(process.env.MAX_DELAY_SEC || 90) * 1000;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function domainOf(url) {
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// lead = { id, url, email, subject, body, status }
function check(lead) {
  const email = String(lead.email || "").trim().toLowerCase();
  const domain = domainOf(lead.url);

  if (lead.status !== "approved") return { ok: false, reason: "not approved" };
  if (!EMAIL_RE.test(email)) return { ok: false, reason: "invalid email" };
  if (!domain) return { ok: false, reason: "invalid site url" };
  if (!lead.subject || !lead.body) return { ok: false, reason: "missing subject or body" };
  if (store.isOptedOut({ email, domain })) return { ok: false, reason: "opted out" };
  if (store.hasSentToEmail(email)) return { ok: false, reason: "already emailed this address" };
  if (store.hasSentToDomain(domain)) return { ok: false, reason: "already emailed this site" };
  if (store.sentTodayCount() >= DAILY_LIMIT()) return { ok: false, reason: "daily limit reached", limitReached: true };

  return { ok: true, email, domain };
}

async function sendLead(lead) {
  const c = check(lead);
  if (!c.ok) return { ok: false, reason: c.reason, limitReached: !!c.limitReached };

  try {
    const info = await sendEmail({ to: c.email, subject: lead.subject, body: lead.body });
    if (!info.dryRun) {
      store.logSend({
        leadId: lead.id,
        url: lead.url,
        domain: c.domain,
        email: c.email,
        subject: lead.subject,
        messageId: info.messageId,
      });
    }
    return { ok: true, messageId: info.messageId, dryRun: !!info.dryRun };
  } catch (err) {
    return { ok: false, reason: `send failed: ${err.message}` };
  }
}

// Sends leads one by one. Stops early when the daily cap is hit.
// onResult(lead, result) lets the caller update lead status in its own storage.
async function sendBatch(leads, onResult = () => {}) {
  const results = [];
  for (let i = 0; i < leads.length; i++) {
    const lead = leads[i];
    const result = await sendLead(lead);
    results.push({ id: lead.id, ...result });
    onResult(lead, result);

    if (result.limitReached) break;
    const more = i < leads.length - 1;
    if (result.ok && more && process.env.DRY_RUN !== "true") {
      await sleep(MIN_DELAY_MS() + Math.random() * (MAX_DELAY_MS() - MIN_DELAY_MS()));
    }
  }
  return results;
}

function stats() {
  return { sentToday: store.sentTodayCount(), dailyLimit: DAILY_LIMIT(), totalSent: store.listSent().length };
}

module.exports = { check, sendLead, sendBatch, stats };
