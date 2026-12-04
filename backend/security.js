// backend/security.js
// Headers and request checks for hosting this online.

// The dashboard uses React + Babel from unpkg and Google Fonts, hence the allowances below.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://unpkg.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

function headers(req, res, next) {
  res.set({
    "Content-Security-Policy": CSP,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  });
  if (req.secure) res.set("Strict-Transport-Security", "max-age=15552000");
  if (req.path.startsWith("/api/")) res.set("Cache-Control", "no-store"); // never cache prospect data or settings
  next();
}

// In production, send plain-http visitors to https. The health check stays reachable over http.
function httpsOnly(req, res, next) {
  if (process.env.NODE_ENV !== "production" || req.secure || req.path === "/api/health") return next();
  if (req.method === "GET" || req.method === "HEAD") return res.redirect(308, `https://${req.get("host")}${req.originalUrl}`);
  res.status(403).json({ error: "HTTPS required" });
}

// Blocks changes sent from another website while you are signed in (on top of the SameSite cookie).
function sameOrigin(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origin = req.get("origin");
  if (!origin) return next(); // curl and other non-browser tools do not send one
  let host;
  try { host = new URL(origin).host; } catch { return res.status(403).json({ error: "Cross-site request blocked" }); }
  const allowed = [req.get("host"), req.get("x-forwarded-host")].filter(Boolean);
  if (!allowed.includes(host)) return res.status(403).json({ error: "Cross-site request blocked" });
  next();
}

module.exports = { headers, httpsOnly, sameOrigin };
