// backend/Scrapper/robots.js
// Returns false if a site's robots.txt forbids crawling the homepage for all bots ("*").
// If robots.txt is missing or unreachable, we treat the site as allowed.

async function isAllowed(origin, pathName = "/") {
  try {
    const res = await fetch(`${origin}/robots.txt`, { signal: AbortSignal.timeout(8000), redirect: "manual" });
    if (res.status >= 300 && res.status < 400) return true; // Do not follow unchecked robots.txt redirects.
    if (!res.ok) return true;
    const text = await res.text();
    if (/^\s*<(!doctype|html)/i.test(text)) return true; // some sites return an HTML page here

    let agents = [];
    let inRules = false;
    const rules = []; // { allow: bool, path: string } for the "*" group

    for (const raw of text.split(/\r?\n/)) {
      const line = raw.split("#")[0].trim();
      if (!line) continue;
      const i = line.indexOf(":");
      if (i < 0) continue;
      const key = line.slice(0, i).trim().toLowerCase();
      const val = line.slice(i + 1).trim();

      if (key === "user-agent") {
        if (inRules) { agents = []; inRules = false; }
        agents.push(val.toLowerCase());
      } else if (key === "allow" || key === "disallow") {
        inRules = true;
        if (agents.includes("*") && val) rules.push({ allow: key === "allow", path: val });
      }
    }

    // Longest matching rule wins; Allow wins ties.
    let best = null;
    for (const r of rules) {
      if (pathName.startsWith(r.path.replace(/\*.*$/, "").replace(/\$$/, ""))) {
        if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
      }
    }
    return best ? best.allow : true;
  } catch {
    return true;
  }
}

module.exports = { isAllowed };
