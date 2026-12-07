const assert = require("assert");
const { generateEmail } = require("../backend/Agents/emailWriter");

async function main() {
  const keys = ["GROQ_API_KEY", "GOOGLE_API_KEY", "OPENROUTER_API_KEY", "NVIDIA_API_KEY"];
  const originalKeys = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const originalFetch = global.fetch;
  for (const key of keys) delete process.env[key];
  process.env.GROQ_API_KEY = "test-key";

  const issues = Array.from({ length: 5 }, (_, i) => ({
    id: i === 0 ? "missing-alt" : `minor-${i}`,
    severity: "low",
    title: `Minor finding ${i + 1}`,
    detail: `Specific detail ${i + 1}`,
  }));
  let prompt = "";
  let systemPrompt = "";
  global.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    prompt = request.messages.find((message) => message.role === "user").content;
    systemPrompt = request.messages.find((message) => message.role === "system").content;
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: JSON.stringify({ slots: ["Website—review", "Hello—there."] }) } }] }),
    };
  };

  try {
    const result = await generateEmail(
      { domain: "example.com", score: 80, issues },
      {
        instructions: "Be concise.",
        format: "Subject: [[short subject]]\n\n[[brief greeting]]",
        maxWords: 8,
        maxIssues: 1,
        language: "English",
      }
    );

    for (const issue of issues) {
      assert(result.body.includes(issue.title), `${issue.title} should be included in the draft`);
      assert(result.body.includes(issue.detail), `${issue.detail} should be included in the draft`);
      assert(prompt.includes(issue.title), `${issue.title} should be included in the complete findings sent to the writer`);
    }
    assert.equal(result.issues.length, issues.length, "the legacy issue limit must not truncate findings");
    assert(result.body.split(/\s+/).length > 8, "the word limit must not truncate the findings list");
    assert.equal(result.subject, "Website-review", "em dashes in the subject should become hyphens");
    assert(!/[—]/.test(result.body), "em dashes in the email body should become hyphens");
    assert(!result.body.includes("[low]"), "client-facing findings should not expose internal severity labels");
    assert(result.body.includes("Website findings and suggested next steps:"), "the findings should have a client-friendly heading");
    assert(systemPrompt.includes("Use everyday language, short sentences"), "the writer should be instructed to use clear language");
    assert(systemPrompt.includes("Do not repeat or summarize individual findings or fixes"), "the writer should not duplicate the findings list");
    assert(systemPrompt.includes("Never use an em dash"), "the writer should be instructed not to use em dashes");
    console.log("  ok  email drafts include every finding regardless of issue and word limits");
  } finally {
    global.fetch = originalFetch;
    for (const key of keys) {
      if (originalKeys[key] === undefined) delete process.env[key];
      else process.env[key] = originalKeys[key];
    }
  }
}

main().catch((err) => {
  console.error("\nFAILED:", err.message);
  process.exitCode = 1;
});
