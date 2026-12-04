// backend/settings/routes.js
// app.use("/api", require("./settings/routes"));
//
//   GET  /api/settings              current values (secrets are masked)
//   PUT  /api/settings              save changes
//   POST /api/settings/test-smtp    check SMTP login ({ "send": true } also emails your From address)
//   POST /api/settings/test-ai      check the AI keys
//   POST /api/writer/preview        write a sample email ({ findings?, writer? })
//
// Every route here needs a signed-in session when ADMIN_PASSWORD is set (see auth.js).

const express = require("express");
const guard = require("../guard");
const settings = require("./index");
const { generateEmail, SAMPLE_FINDINGS } = require("../Agents/emailWriter");
const { generate } = require("../Agents/llm");
const transport = require("../mailer/transport");

const router = express.Router();

const wrap = (fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

router.get("/settings", guard, wrap(async () => ({ values: settings.getAll(), writerDefaults: settings.writerDefaults() })));

router.put("/settings", guard, wrap(async (req) => ({ values: settings.update(req.body) })));

router.post("/settings/test-smtp", guard, wrap(async (req) => {
  await transport.verify();
  if (req.body && req.body.send) {
    const to = settings.get("sender.fromEmail");
    if (!to) throw new Error("Set a From email first");
    await transport.sendEmail({ to, subject: "Mailer test", body: "If you can read this, your SMTP settings work." });
    return { ok: true, message: `SMTP login OK. Test email sent to ${to}` };
  }
  return { ok: true, message: "SMTP login OK" };
}));

router.post("/settings/test-ai", guard, wrap(async () => {
  const r = await generate({ prompt: "Reply with exactly: it works", maxTokens: 256 });
  return { ok: true, message: `AI works (provider: ${r.provider})` };
}));

router.post("/writer/preview", guard, wrap(async (req) => {
  const { findings, writer } = req.body || {};
  return generateEmail(findings || SAMPLE_FINDINGS, writer || {});
}));

module.exports = router;