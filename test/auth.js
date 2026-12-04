// Tests login, session cookies, rate limiting, HTTPS and cross-site protection (hosted settings).
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.SCRAPX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "scrapx-auth-"));
process.env.NODE_ENV = "production";
process.env.ADMIN_PASSWORD = "correct horse battery staple";
process.env.AUTH_FAIL_DELAY_MS = "0";
const app = require("../backend/app");

const server = app.listen(0, async () => {
  const base = `http://127.0.0.1:${server.address().port}`;
  const HTTPS = { "x-forwarded-proto": "https" }; // what a host's proxy adds
  const call = (method, url, { headers = {}, body, ip } = {}) =>
    fetch(base + url, {
      method, redirect: "manual",
      headers: { "Content-Type": "application/json", ...HTTPS, ...(ip ? { "x-forwarded-for": ip } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
  const ok = (name) => console.log("  ok  " + name);

  try {
    // signed out
    assert.equal((await call("GET", "/api/health")).status, 200); ok("health check is public");
    assert.equal((await call("GET", "/api/leads")).status, 401);
    assert.equal((await call("GET", "/api/settings")).status, 401);
    assert.equal((await call("GET", "/api/stats")).status, 401);
    assert.equal((await call("GET", "/screenshots/anything.jpg")).status, 302); ok("API and screenshots need a session");
    let r = await call("GET", "/");
    assert.equal(r.status, 302); assert.equal(r.headers.get("location"), "/login.html"); ok("dashboard redirects to login");
    assert.equal((await call("GET", "/settings.html")).status, 302); ok("settings page redirects to login");
    assert.equal((await call("GET", "/login.html")).status, 200); ok("login page is public");
    assert.equal((await call("GET", "/api/nope")).status, 401); ok("unknown API paths reveal nothing");

    // https
    r = await fetch(base + "/", { redirect: "manual" });
    assert.equal(r.status, 308); assert(r.headers.get("location").startsWith("https://")); ok("plain http is redirected to https");
    assert.equal((await fetch(base + "/api/health")).status, 200);

    // headers
    r = await call("GET", "/login.html");
    assert(r.headers.get("content-security-policy").includes("frame-ancestors 'none'"));
    assert.equal(r.headers.get("x-frame-options"), "DENY");
    assert(r.headers.get("strict-transport-security"));
    assert.equal(r.headers.get("x-powered-by"), null); ok("security headers");

    // wrong password, limiter (per IP)
    for (let i = 0; i < 5; i++) assert.equal((await call("POST", "/api/auth/login", { body: { password: "nope" }, ip: "9.9.9.9" })).status, 401);
    r = await call("POST", "/api/auth/login", { body: { password: "correct horse battery staple" }, ip: "9.9.9.9" });
    assert.equal(r.status, 429); assert(r.headers.get("retry-after")); ok("locked out after 5 wrong passwords, even with the right one");
    r = await call("POST", "/api/auth/login", { body: { password: "nope" }, ip: "8.8.8.8" });
    assert.equal(r.status, 401); ok("other IPs are not locked out");

    // correct login
    r = await call("POST", "/api/auth/login", { body: { password: "correct horse battery staple" }, ip: "7.7.7.7" });
    assert.equal(r.status, 200);
    const setCookie = r.headers.get("set-cookie");
    assert(/HttpOnly/i.test(setCookie) && /Secure/i.test(setCookie) && /SameSite=Lax/i.test(setCookie)); ok("cookie is HttpOnly, Secure, SameSite");
    const cookie = setCookie.split(";")[0];

    // signed in
    assert.equal((await call("GET", "/api/stats", { headers: { cookie } })).status, 200);
    assert.equal((await call("GET", "/", { headers: { cookie } })).status, 200); ok("session cookie opens the app");
    r = await call("GET", "/api/auth/me", { headers: { cookie } });
    assert.deepEqual(await r.json(), { authEnabled: true, authenticated: true });

    // forged / tampered / expired cookies
    const [v, exp, nonce, sig] = decodeURIComponent(cookie.split("=")[1]).split(".");
    const bad = (val) => ({ cookie: `scrapx_session=${encodeURIComponent(val)}` });
    assert.equal((await call("GET", "/api/stats", { headers: bad(`${v}.${Number(exp) + 99999999}.${nonce}.${sig}`) })).status, 401);
    assert.equal((await call("GET", "/api/stats", { headers: bad(`${v}.${exp}.${nonce}.${"A".repeat(sig.length)}`) })).status, 401);
    assert.equal((await call("GET", "/api/stats", { headers: bad("garbage") })).status, 401); ok("forged and tampered cookies are rejected");
    const crypto = require("crypto");
    const secret = crypto.createHash("sha256").update(`scrapx-session:${process.env.ADMIN_PASSWORD}:`).digest();
    const expired = `v1.${Date.now() - 1000}.abc`;
    const expiredToken = `${expired}.${crypto.createHmac("sha256", secret).update(expired).digest("base64url")}`;
    assert.equal((await call("GET", "/api/stats", { headers: bad(expiredToken) })).status, 401); ok("expired sessions are rejected");

    // cross-site writes
    r = await call("PUT", "/api/settings", { headers: { cookie, origin: "https://evil.example" }, body: { "sender.senderName": "Hacked" } });
    assert.equal(r.status, 403);
    r = await call("PUT", "/api/settings", { headers: { cookie, origin: base }, body: { "sender.senderName": "Real Owner" } });
    assert.equal(r.status, 200); ok("writes from other websites are blocked");

    // logout
    r = await call("POST", "/api/auth/logout", { headers: { cookie } });
    assert.equal(r.status, 200); assert(/scrapx_session=;/.test(r.headers.get("set-cookie"))); ok("logout clears the cookie");

    console.log("\nAUTH TESTS PASSED");
  } catch (e) {
    console.error("\nFAILED:", e.message);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});
