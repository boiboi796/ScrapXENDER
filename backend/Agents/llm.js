// backend/Agents/llm.js
// One function, generate(), that tries several free LLM providers in order.
// All four providers expose an OpenAI-compatible chat endpoint, so one code path covers them.
// Needs Node 18+ (built-in fetch). Load .env first (e.g. require("dotenv").config() in server.js).

const PROVIDERS = [
    {
        name: "groq",
        url: "https://api.groq.com/openai/v1/chat/completions",
        key: () => process.env.GROQ_API_KEY,
        model: () => process.env.GROQ_MODEL || "openai/gpt-oss-120b",
    },
    {
        name: "google",
        url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        key: () => process.env.GOOGLE_API_KEY,
        model: () => process.env.GOOGLE_MODEL || "gemini-4-carbon",
    },
    {
        name: "openrouter",
        url: "https://openrouter.ai/api/v1/chat/completions",
        key: () => process.env.OPENROUTER_API_KEY,
        model: () => process.env.OPENROUTER_MODEL || "openrouter/free",
    },
    {
        name: "nvidia",
        url: "https://integrate.api.nvidia.com/v1/chat/completions",
        key: () => process.env.NVIDIA_API_KEY,
        model: () => process.env.NVIDIA_MODEL || "nvidia/nemotron-3-ultra-550b-a55b",
    },
];

async function callProvider(p, messages, { temperature, maxTokens, timeoutMs }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(p.url, {
            method: "POST",
            signal: controller.signal,
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${p.key()}`,
            },
            body: JSON.stringify({
                model: p.model(),
                messages,
                temperature,
                max_tokens: maxTokens,
            }),
        });
        if (!res.ok) {
            const body = await res.text();
            throw new Error(`HTTP ${res.status}: ${body.slice(0, 200)}`);
        }
        const data = await res.json();
        const choice = data.choices?.[0];
        const content = choice?.message?.content;
        const text = (typeof content === "string"
            ? content
            : Array.isArray(content)
                ? content.map((part) => typeof part?.text === "string" ? part.text : "").join("")
                : "").trim();
        if (!text) {
            const detail = data.error?.message
                || choice?.message?.refusal
                || (choice?.finish_reason ? `finish_reason=${choice.finish_reason}` : "")
                || `response fields=${Object.keys(data).join(",") || "none"}`;
            throw new Error(`Empty response (${detail})`);
        }
        return text;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * generate({ system, prompt }) -> { text, provider }
 * Tries each provider that has a key set, in order, until one works.
 */
async function generate({
    system = "",
    prompt,
    temperature = 0.4,
    maxTokens = 600,
    timeoutMs = 30000,
    only, // optional: force one provider, e.g. only: "groq" (useful for testing)
} = {}) {
    const messages = [];
    if (system) messages.push({ role: "system", content: system });
    messages.push({ role: "user", content: prompt });

    const candidates = PROVIDERS.filter((p) => p.key() && (!only || p.name === only));
    if (candidates.length === 0) {
        throw new Error("No LLM API keys found. Set GROQ_API_KEY, GOOGLE_API_KEY, OPENROUTER_API_KEY or NVIDIA_API_KEY in .env");
    }

    const errors = [];
    for (const p of candidates) {
        try {
            const text = await callProvider(p, messages, { temperature, maxTokens, timeoutMs });
            return { text, provider: p.name };
        } catch (err) {
            errors.push(`${p.name}: ${err.message}`);
            console.warn(`[llm] ${p.name} failed, trying next. ${err.message}`);
        }
    }
    throw new Error("All LLM providers failed:\n" + errors.join("\n"));
}

// Quick test: node backend/Agents/llm.js
if (require.main === module) {
    require("dotenv").config();
    generate({ prompt: "Reply with exactly: it works" })
        .then((r) => console.log(r))
        .catch((e) => console.error(e.message));
}

module.exports = { generate };
