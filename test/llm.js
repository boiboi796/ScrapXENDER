const assert = require("assert");
const { generate } = require("../backend/Agents/llm");

async function main() {
  const originalFetch = global.fetch;
  const originalKey = process.env.OPENROUTER_API_KEY;
  const originalModel = process.env.OPENROUTER_MODEL;

  process.env.OPENROUTER_API_KEY = "test-key";
  delete process.env.OPENROUTER_MODEL;
  for (const key of ["GROQ_API_KEY", "GOOGLE_API_KEY", "NVIDIA_API_KEY"]) delete process.env[key];

  let request;
  global.fetch = async (url, options) => {
    request = { url, body: JSON.parse(options.body) };
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: "it works" } }] }),
    };
  };

  try {
    const result = await generate({ prompt: "test", only: "openrouter" });
    assert.equal(result.text, "it works");
    assert.equal(result.provider, "openrouter");
    assert.equal(request.url, "https://openrouter.ai/api/v1/chat/completions");
    assert.equal(request.body.model, "openrouter/free");
    console.log("  ok  OpenRouter uses a chat-compatible default model");

    global.fetch = async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: "" }, finish_reason: "length" }] }),
    });
    await assert.rejects(
      generate({ prompt: "test", only: "openrouter" }),
      /Empty response \(finish_reason=length\)/,
    );
    console.log("  ok  empty provider responses include their finish reason");
  } finally {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalKey;
    if (originalModel === undefined) delete process.env.OPENROUTER_MODEL;
    else process.env.OPENROUTER_MODEL = originalModel;
  }
}

main().catch((err) => {
  console.error("\nFAILED:", err.message);
  process.exitCode = 1;
});
