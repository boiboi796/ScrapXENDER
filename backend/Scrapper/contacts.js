// backend/Scrapper/contacts.js
// Finds PUBLIC business email addresses on a site (mailto links and emails shown in page text).
// Looks at the current page first, then the Contact page if nothing was found.

const JUNK = /\.(png|jpe?g|gif|svg|webp|css|js)$|sentry|wixpress|example\.|yourdomain|domain\.com|email@|user@|name@|noreply|no-reply/i;
const ROLE = /^(info|contact|hello|hi|sales|enquir|inquir|support|admin|office|team|bookings?|orders?)/i;
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

function clean(list) {
  return [...new Set(list.map((e) => e.toLowerCase().replace(/^mailto:/, "").split("?")[0].trim()))].filter(
    (e) => !JUNK.test(e) && /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(e)
  );
}

async function extract(page) {
  return page.evaluate(() => {
    const mailtos = [...document.querySelectorAll('a[href^="mailto:"]')].map((a) => a.getAttribute("href"));
    return { mailtos, text: document.body ? document.body.innerText : "" };
  });
}

function rank(emails, siteHost) {
  const host = siteHost.replace(/^www\./, "");
  const score = (e) => {
    const [local, domain] = e.split("@");
    let s = 0;
    if (domain === host || domain.endsWith("." + host) || host.endsWith("." + domain)) s += 10; // same-domain email
    if (ROLE.test(local)) s += 3; // role address (info@, contact@) rather than a person
    return s;
  };
  return [...emails].sort((a, b) => score(b) - score(a));
}

async function findContacts(page, origin) {
  const host = new URL(origin).hostname;
  let source = "mailto";
  let { mailtos, text } = await extract(page);
  let emails = clean(mailtos);

  if (!emails.length) {
    emails = clean(text.match(EMAIL_RE) || []);
    source = "page-text";
  }

  if (!emails.length) {
    const href = await page.evaluate((origin) => {
      const links = [...document.querySelectorAll("a[href]")];
      const hit = links.find((a) => /contact|get in touch|reach us/i.test(a.textContent + " " + a.getAttribute("href")));
      try { return hit ? new URL(hit.getAttribute("href"), location.href).href : null; } catch { return null; }
    }, origin);

    if (href && href.startsWith(origin)) {
      try {
        await page.goto(href, { waitUntil: "domcontentloaded", timeout: 20000 });
        ({ mailtos, text } = await extract(page));
        emails = clean([...mailtos, ...(text.match(EMAIL_RE) || [])]);
        source = "contact-page";
      } catch {}
    }
  }

  const ranked = rank(emails, host);
  return { emails: ranked.slice(0, 5), primary: ranked[0] || null, source: ranked.length ? source : null };
}

module.exports = { findContacts };
