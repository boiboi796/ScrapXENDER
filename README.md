# ScrapXENDER

Find businesses by keyword, audit their websites for real problems (broken on phones, no HTTPS,
slow, no contact path, and more), find a public contact email, and write a short, specific email
that points out the problems and how to fix them. **Nothing is sent until you approve it.**

## Setup

```sh
npm install
npm run setup        # downloads the browser used for audits (once)
cp .env.example .env # optional
npm start
```

Open http://localhost:3000 (no login locally; the app only listens on this computer), then **Settings** (bottom of the sidebar) and fill in:

1. **SMTP**: use a mailbox on your own domain (set up SPF, DKIM and DMARC). Use *Test SMTP login*.
2. **Sender identity**: your name, business and address. These appear in every email footer.
3. **AI keys**: any of Groq, Google AI, OpenRouter, NVIDIA. Several are tried in order. OpenRouter defaults to its chat-compatible free-model router. Use *Test AI*.
4. **Search key**: Brave Search API, or Google Custom Search. With no key, put URLs in `backend/data/urls.txt` (one per line) to try the app.
5. **Message writer**: your instructions and message format, with a live preview.

Passwords and keys are encrypted on disk. `DRY_RUN=true` (in `.env`) logs emails instead of sending, so test with it first.

## How it works

1. **Discover**: type a niche or paste a website URL, then press *Find prospects*. A pasted URL is audited directly; URLs in `backend/data/urls.txt` keep their paths.
2. **Audit**: *Audit* (or *Audit all*) opens each site on a phone and a desktop screen, checks it, takes screenshots and looks for a public email. Checks include page titles/descriptions, canonical and noindex directives, Open Graph tags, structured-data JSON, headings, image alt text, layout, and broken resources. The audit does not consult `robots.txt`; it only opens the submitted site and its page resources. Private or internal network addresses are still blocked.
3. **Write**: open a prospect and press *Write email*. Edit it however you like.
4. **Approve, then send**: one email at a time. The app never emails the same address or site twice, honours opt-outs, and stops at your daily limit.

A **low** site score means **more** problems, which makes a better prospect. "Strong fit" = score 55 or below and a contact email found.

## Message format

In Settings, the format box uses:

- `{{domain}}` `{{site_name}}` `{{sender_name}}` `{{business_name}}` `{{issue_count}}` `{{score}}` `{{issues_list}}`: filled in exactly by the app. Every recorded audit finding is included in the draft; the word limit applies only to AI-written text.
- `[[an instruction]]`: a slot the AI writes, following the instruction inside.
- A first line starting with `Subject:` sets the subject.

The AI may only mention problems the audit actually found.

## Hosting it online

Needs a server that can run Chromium and keep a disk: a small VPS (2 GB RAM is comfortable) or a Docker host with a
persistent volume (Fly.io, Railway and similar). Vercel, Netlify and other serverless hosts will not work, and
run **one instance only** (data is kept in files).

1. Set these environment variables on the host: `NODE_ENV=production`, `ADMIN_PASSWORD` (12+ characters),
   `APP_SECRET` (a long random string), `SCRAPX_DATA_DIR=/data`. Add `TRUST_PROXY=2` if Cloudflare sits in front of your host.
2. Build and run the `Dockerfile`, with a persistent volume mounted at `/data` and HTTPS in front
   (most hosts do this for you; on a VPS use Caddy or nginx).
   Example on a VPS: `docker build -t scrapxender . && docker run -d --restart unless-stopped -p 3000:3000 -v scrapx-data:/data --env-file .env scrapxender`
3. Open your site, sign in, and fill in Settings. If a host cannot reach your SMTP server, check whether it blocks outbound mail ports.

What protects it: a login (signed, HttpOnly, 7-day session cookie), five wrong passwords per 15 minutes per IP, HTTPS enforced,
security headers, blocking of requests sent from other websites, and a guard that stops the audit browser from visiting
private or internal addresses. In production the server refuses to start without a strong `ADMIN_PASSWORD`.
Changing `ADMIN_PASSWORD` signs everyone out. This is a single-admin login, not a multi-user system.

## Project layout

```
backend/
  server.js        starts the app          app.js       routes and middleware
  auth.js          login and sessions      security.js  headers, https, cross-site checks
  Scrapper/        search, audit (Playwright), contact finder
  Agents/          llm.js (AI providers), emailWriter.js
  mailer/          transport.js (SMTP), queue.js (limits, safety checks), store.js (sent log, opt-outs)
  leads/           store.js, routes.js  (prospects and the pipeline)
  settings/        saved settings with encrypted secrets
  data/            created at runtime (git-ignored)
frontend/          index.html (dashboard), settings.html
test/              offline tests (whole flow, login and security, private-address guard):  npm test
```

## Notes

- Command line scan: `npm run scan -- "interior designers Lagos" 5`
- Only email public business addresses, identify yourself, and respect opt-outs (the NDPA in Nigeria, GDPR and CAN-SPAM all expect this).
- Audits check the homepage only, from the machine running the app, so load-time results depend on your connection.
