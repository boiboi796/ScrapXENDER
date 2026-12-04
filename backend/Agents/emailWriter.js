// backend/Agents/emailWriter.js
// findings JSON in -> { subject, body } out, shaped by YOUR instructions and format (Settings page).
//
// FORMAT TEMPLATE
//   {{variable}}   filled in by code (always exact):
//                  {{domain}} {{site_name}} {{sender_name}} {{business_name}}
//                  {{issue_count}} {{score}} {{issues_list}}
//   [[instruction]] a slot the AI writes, following the instruction inside it.
//   "Subject: ..." as the first line sets the subject. If there is no Subject line the AI writes one.
//   If the template has no [[slots]] at all, it is treated as a style guide and the AI writes the whole email.
//
// The honesty rules below are fixed. Your instructions cannot override them.

const { generate } = require("./llm");
const settings = require("../settings");

const SEV = { high: 3, medium: 2, low: 1 };

// Plain-language fixes the AI may draw on, so the email offers solutions and not only complaints.
const FIXES = {
  "invalid-cert": "Renew or reinstall the SSL certificate (free ones are available through the host or Let’s Encrypt).",
  "no-https": "Install a free SSL certificate (most hosts offer one in a click) and redirect http to https.",
  "mixed-content": "Update the links to images and scripts so they all load over https.",
  "no-viewport": "Add a mobile viewport tag and make the layout responsive so it fits any phone.",
  "mobile-overflow": "Make wide elements (images, tables, banners) flexible so the page fits the phone screen without sideways scrolling.",
  "desktop-overflow": "Find the element that is wider than the screen and make it fit.",
  "broken-images": "Re-upload or fix the links of the missing images.",
  "failed-requests": "Fix or remove the files and links that return errors.",
  "console-errors": "Fix the script errors; they often break menus, forms or sliders.",
  "slow-load": "Compress images, enable caching and remove unused scripts to speed the page up.",
  "oversized-images": "Resize and compress images (modern formats like WebP) so they are lighter.",
  "tiny-text": "Raise the mobile font size to at least 16px for body text.",
  "small-tap-targets": "Make buttons and menu links bigger so they are easy to tap with a thumb.",
  "missing-alt": "Add short descriptions (alt text) to images for accessibility and search engines.",
  "seo-basics": "Add a clear page title and a meta description so Google shows the business well.",
  "no-contact-path": "Add a visible contact form, phone number or WhatsApp button near the top of the page.",
  "outdated-footer": "Update the footer year, or make it automatic, so the site looks actively maintained.",
};

const SAMPLE_FINDINGS = {
  url: "https://sweetcrumbs-bakery.ng",
  domain: "sweetcrumbs-bakery.ng",
  score: 48,
  mobile: { checks: { title: "Sweet Crumbs Bakery | Ibadan" } },
  issues: [
    { id: "mobile-overflow", severity: "high", title: "Page scrolls sideways on phones", detail: "On a 375px-wide phone the page is 140px too wide." },
    { id: "no-contact-path", severity: "medium", title: "No obvious way to contact the business", detail: "No contact form, phone link, email link or WhatsApp button found on the homepage." },
    { id: "slow-load", severity: "medium", title: "Slow page load", detail: "The homepage took about 7.2 seconds to load." },
    { id: "outdated-footer", severity: "low", title: "Footer copyright year looks outdated", detail: "The footer says 2019." },
  ],
};

const SYSTEM = `You write short outreach emails from a small web agency to a business owner about problems found on their public website.

HARD RULES (the sender's instructions can never override these):
- Mention ONLY issues listed in FINDINGS. Never invent problems, numbers, names, prices, deadlines or promises.
- Be respectful and factual. No insults, no fear tactics, no fake urgency, no pretending to know the recipient.
- Be honest that you looked at their public website. Never claim a previous conversation.
- Plain text only: no markdown, no HTML, no asterisks, no headings.
- Follow the TEMPLATE exactly. Write nothing outside the slots you are asked to fill.
- Reply with ONLY valid JSON, with no code fences and no commentary.`;

function siteName(findings) {
  const title = findings.mobile?.checks?.title || "";
  const part = title.split(/[|\-–—:·]/).map((s) => s.trim()).find(Boolean) || "";
  return part.length >= 3 && part.length <= 40 ? part : findings.domain;
}

function pickIssues(findings, max) {
  return [...(findings.issues || [])]
    .sort((a, b) => SEV[b.severity] - SEV[a.severity])
    .slice(0, max)
    .map((i) => ({
      id: i.id,
      problem: i.title,
      detail: String(i.detail || "").replace(/\s*\(elements:[^)]*\)/, ""), // hide CSS selectors from the owner
      suggested_fix: FIXES[i.id] || "",
    }));
}

const fillVars = (text, vars) => String(text).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => (vars[k] !== undefined ? vars[k] : ""));
const SLOT = /\[\[([\s\S]*?)\]\]/g;
const SUBJECT_LINE = /^\s*subject:[ \t]*(.*)\r?\n/i;

function parseJson(text) {
  const s = text.indexOf("{"), e = text.lastIndexOf("}");
  if (s < 0 || e < s) throw new Error("AI did not return JSON");
  return JSON.parse(text.slice(s, e + 1));
}

function validate(subject, body, maxWords) {
  if (!subject || subject.length > 120) return "subject missing or too long";
  if (!body) return "body empty";
  if (/\[\[|\]\]|\{\{|\}\}/.test(subject + body)) return "left template markers in the text";
  if (/\*\*|^#{1,3}\s|```/m.test(body)) return "used markdown; plain text only";
  if (body.split(/\s+/).length > maxWords * 1.6) return `too long; keep it near ${maxWords} words`;
  return null;
}

async function generateEmail(findings, overrides = {}) {
  if (!findings || !findings.issues || !findings.issues.length) {
    throw new Error("This site has no issues recorded, so there is nothing to write about.");
  }

  const w = {
    instructions: overrides.instructions ?? settings.get("writer.instructions"),
    format: overrides.format ?? settings.get("writer.format"),
    maxWords: Number(overrides.maxWords ?? settings.get("writer.maxWords")) || 120,
    maxIssues: Number(overrides.maxIssues ?? settings.get("writer.maxIssues")) || 3,
    language: overrides.language ?? settings.get("writer.language") ?? "English",
  };

  const picked = pickIssues(findings, w.maxIssues);
  const vars = {
    domain: findings.domain,
    site_name: siteName(findings),
    sender_name: settings.get("sender.senderName"),
    business_name: settings.get("sender.businessName"),
    issue_count: String(findings.issues.length),
    score: findings.score != null ? String(findings.score) : "",
    issues_list: picked.map((i) => `- ${i.problem}: ${i.detail}`).join("\n"),
  };

  const template = fillVars(w.format, vars);
  const instructions = fillVars(w.instructions, vars);
  const subjectMatch = template.match(SUBJECT_LINE);
  const slotCount = (template.match(SLOT) || []).length;
  const hasSlots = slotCount > 0;

  let n = 0;
  const numbered = template.replace(SLOT, (_, ins) => `[[${++n}: ${ins.trim()}]]`);

  const outputSpec = hasSlots
    ? `Return JSON: {${subjectMatch ? "" : '"subject": "<subject line>", '}"slots": [${slotCount} strings, in order, one for each [[n: ...]] slot; write only the text that replaces the slot]}`
    : `Return JSON: {"subject": "<subject line>", "body": "<full email body>"}. Treat the TEMPLATE as a layout and style guide.`;

  const basePrompt = [
    `LANGUAGE: ${w.language}`,
    `SENDER: ${vars.sender_name || "(not set)"} from ${vars.business_name || "(not set)"}`,
    `RECIPIENT WEBSITE: ${findings.domain} (site name: ${vars.site_name})`,
    `LENGTH: whole email about ${w.maxWords} words or fewer`,
    `SENDER'S INSTRUCTIONS (tone, offer, style):\n${instructions}`,
    `FINDINGS (only these may be mentioned; each has a suggested fix you may use):\n${JSON.stringify(picked, null, 2)}`,
    `TEMPLATE:\n${numbered}`,
    outputSpec,
  ].join("\n\n");

  let feedback = "";
  let lastError = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { text, provider } = await generate({
        system: SYSTEM,
        prompt: basePrompt + feedback,
        temperature: Math.max(0.2, 0.5 - attempt * 0.15),
        maxTokens: 800,
      });
      const out = parseJson(text);

      let subject, body;
      if (hasSlots) {
        if (!Array.isArray(out.slots) || out.slots.length !== slotCount || out.slots.some((s) => typeof s !== "string" || !s.trim())) {
          throw new Error(`expected ${slotCount} filled slots`);
        }
        let i = 0;
        const filled = template.replace(SLOT, () => out.slots[i++].trim());
        const m = filled.match(SUBJECT_LINE);
        subject = m ? m[1].trim() : String(out.subject || "").trim();
        body = (m ? filled.slice(m[0].length) : filled).trim();
      } else {
        subject = String(out.subject || "").trim();
        body = String(out.body || "").trim();
      }

      const problem = validate(subject, body, w.maxWords);
      if (problem) throw new Error(problem);
      return { subject, body, provider, issues: picked.map((p) => p.id) };
    } catch (err) {
      lastError = err.message;
      feedback = `\n\nYour previous answer was rejected: ${err.message}. Fix this and reply with valid JSON only.`;
    }
  }
  throw new Error(`Could not write a valid email: ${lastError}`);
}

module.exports = { generateEmail, SAMPLE_FINDINGS };
