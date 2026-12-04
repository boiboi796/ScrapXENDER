// backend/auth.js
// One admin password -> signed session cookie.
//   ADMIN_PASSWORD set   -> login required for the dashboard, settings, screenshots and every API call.
//   ADMIN_PASSWORD unset -> login is OFF (fine on your own computer; server.js then listens on 127.0.0.1 only).
// In production (NODE_ENV=production) the server refuses to start without a strong ADMIN_PASSWORD.
//
// The session cookie is HMAC-signed and holds no data, so nothing is stored on the server.
// Changing ADMIN_PASSWORD (or SESSION_SECRET) signs everyone out.

const crypto = require("crypto");
const express = require("express");

const COOKIE = "scrapx_session";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // stay signed in for 7 days
const MAX_FAILS = 5;                        // wrong passwords allowed...
const WINDOW_MS = 15 * 60 * 1000;           // ...per 15 minutes, per IP

const password = () => process.env.ADMIN_PASSWORD || "";
const enabled = () => !!password();
const production = () => process.env.NODE_ENV === "production";

const sha = (s) => crypto.createHash("sha256").update(String(s)).digest();
const secret = () => sha(`scrapx-session:${password()}:${process.env.SESSION_SECRET || ""}`);
const sign = (payload) => crypto.createHmac("sha256", secret()).update(payload).digest("base64url");

function createToken() {
  const payload = `v1.${Date.now() + MAX_AGE_MS}.${crypto.randomBytes(8).toString("hex")}`;
  return `${payload}.${sign(payload)}`;
}

function validToken(token) {
  if (typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") return false;
  const given = Buffer.from(parts[3]);
  const expected = Buffer.from(sign(parts.slice(0, 3).join(".")));
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return false;
  return Number(parts[1]) > Date.now();
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return "";
}

const cookieOptions = (req) => ({
  httpOnly: true,                              // scripts on the page can not read it
  sameSite: "lax",                             // not sent with cross-site POST/PATCH/DELETE
  secure: req.secure || production(),          // HTTPS only when hosted
  path: "/",
  maxAge: MAX_AGE_MS,
});

// ---- wrong-password limiter (per IP, in memory) ----
const fails = new Map();
function lockedFor(ip) {
  const e = fails.get(ip);
  if (!e) return 0;
  if (e.resetAt <= Date.now()) { fails.delete(ip); return 0; }
  return e.count >= MAX_FAILS ? Math.ceil((e.resetAt - Date.now()) / 1000) : 0;
}
function recordFail(ip) {
  const now = Date.now();
  const e = fails.get(ip);
  if (!e || e.resetAt <= now) fails.set(ip, { count: 1, resetAt: now + WINDOW_MS });
  else e.count++;
  if (fails.size > 5000) for (const [k, v] of fails) if (v.resetAt <= now) fails.delete(k);
}

// ---- middleware ----
function attach(req, res, next) {
  req.authenticated = !enabled() || validToken(readCookie(req, COOKIE));
  next();
}

// Everything after this line needs a session. Pages redirect to the login page, the API answers 401.
function gate(req, res, next) {
  if (req.authenticated) return next();
  if (req.path.startsWith("/api/") || !["GET", "HEAD"].includes(req.method)) return res.status(401).json({ error: "Not signed in" });
  res.redirect("/login.html");
}

const router = express.Router();

router.post("/login", async (req, res) => {
  if (!enabled()) return res.json({ ok: true });
  const wait = lockedFor(req.ip);
  if (wait) {
    res.set("Retry-After", String(wait));
    return res.status(429).json({ error: `Too many wrong passwords. Try again in ${Math.ceil(wait / 60)} minute(s).` });
  }
  const given = String(req.body?.password ?? "");
  if (!crypto.timingSafeEqual(sha(given), sha(password()))) {
    recordFail(req.ip);
    console.warn(`[auth] wrong password from ${req.ip}`);
    await new Promise((r) => setTimeout(r, Number(process.env.AUTH_FAIL_DELAY_MS ?? 400))); // slows guessing down
    return res.status(401).json({ error: "Wrong password" });
  }
  fails.delete(req.ip);
  res.cookie(COOKIE, createToken(), cookieOptions(req));
  res.json({ ok: true });
});

router.post("/logout", (req, res) => {
  res.clearCookie(COOKIE, cookieOptions(req));
  res.json({ ok: true });
});

router.get("/me", (req, res) => res.json({ authEnabled: enabled(), authenticated: req.authenticated }));

// Called by server.js before listening.
function assertConfigured() {
  const pw = password();
  if (production() && pw.length < 12) {
    console.error("NODE_ENV=production needs ADMIN_PASSWORD (at least 12 characters). Set it in your host's environment variables.");
    process.exit(1);
  }
  if (pw && pw.length < 12) console.warn("[auth] ADMIN_PASSWORD is short. Use at least 12 characters before you host this online.");
}

module.exports = { attach, gate, router, enabled, assertConfigured };
