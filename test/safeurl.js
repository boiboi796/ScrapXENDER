// Tests that the audit browser can not be sent to private or internal addresses.
const assert = require("assert");
delete process.env.ALLOW_PRIVATE_URLS;
const { assertPublicUrl, isPrivateHostname } = require("../backend/Scrapper/safeurl");

(async () => {
  for (const h of ["localhost", "foo.localhost", "127.0.0.1", "10.0.0.5", "172.16.3.4", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "[::1]", "::ffff:127.0.0.1", "fd12::1", "fe80::1", "printer.local", "db.internal"])
    assert(isPrivateHostname(h), h + " should be private");
  for (const h of ["example.com", "8.8.8.8", "172.32.0.1", "11.0.0.1", "2001:4860:4860::8888"])
    assert(!isPrivateHostname(h), h + " should be public");
  console.log("  ok  private and public hostnames are told apart");

  for (const u of ["http://127.0.0.1:3000", "http://169.254.169.254/latest/meta-data", "http://localhost", "http://[::1]/", "http://10.1.2.3"])
    await assert.rejects(assertPublicUrl(u), (e) => e.code === "PRIVATE", u);
  console.log("  ok  private URLs are refused");

  await assert.rejects(assertPublicUrl("http://this-domain-does-not-exist.invalid"), (e) => e.code === "DNS");
  console.log("  ok  unresolvable domains are reported as unreachable");

  await assertPublicUrl("http://8.8.8.8");
  process.env.ALLOW_PRIVATE_URLS = "true";
  await assertPublicUrl("http://127.0.0.1");
  console.log("  ok  public IPs pass, and ALLOW_PRIVATE_URLS switches the guard off");
  console.log("\nSAFEURL TESTS PASSED");
})().catch((e) => { console.error("\nFAILED:", e.message); process.exit(1); });
