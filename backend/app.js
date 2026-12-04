// backend/app.js
// Builds the Express app (no listening here, so tests can use it). server.js starts it.
const path = require("node:path");
const express = require("express");

const settings = require("./settings");
settings.init(); // load saved settings (SMTP, keys, writer rules) before anything uses them

const { DATA_DIR } = require("./paths");
const auth = require("./auth");
const security = require("./security");

const app = express();
const frontendDir = path.join(__dirname, "..", "frontend");

// Behind a host's proxy (Render, Railway, Fly, nginx, Caddy...) we need this to see the real IP and https.
const trust = process.env.TRUST_PROXY ?? (process.env.NODE_ENV === "production" ? "1" : "");
if (trust) app.set("trust proxy", /^\d+$/.test(trust) ? Number(trust) : trust === "true" ? true : trust);
app.disable("x-powered-by");

app.use(security.headers);
app.use(security.httpsOnly);

app.get("/api/health", (request, response) => {
  response.json({ status: "ok" });
});

app.use(express.json({ limit: "1mb" }));
app.use(security.sameOrigin);
app.use(auth.attach);

// Public: the login endpoints and the login page. Everything below needs a session.
app.use("/api/auth", auth.router);
app.get("/login.html", (request, response) => response.sendFile(path.join(frontendDir, "login.html")));
app.use(auth.gate);

app.use("/api", require("./settings/routes"));
app.use("/api", require("./leads/routes"));

app.use("/api", (request, response) => {
  response.status(404).json({ error: "Not found" });
});

// Audit screenshots, shown in the dashboard as evidence
app.use("/screenshots", express.static(path.join(DATA_DIR, "screenshots"), { maxAge: "1h" }));

// frontend/index.html at "/" and frontend/settings.html at "/settings.html"
app.use(express.static(frontendDir));

app.use((request, response) => {
  response.status(404).type("text/plain").send("Not found");
});

// Bad JSON bodies and other errors
app.use((error, request, response, next) => {
  const status = error.status || 500;
  response.status(status).json({ error: status === 400 ? "Invalid request body" : "Server error" });
});

module.exports = app;
