// backend/mailer/transport.js
// Builds and sends one plain-text email over SMTP. Nothing here decides WHETHER to send; queue.js does that.

const nodemailer = require("nodemailer");

let transporter;

function getTransporter() {
  if (!transporter) {
    const port = Number(process.env.SMTP_PORT || 587);
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === "true" : port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
  }
  return transporter;
}

function optOutAddress() {
  return process.env.OPT_OUT_EMAIL || process.env.FROM_EMAIL;
}

// Real identity + a clear way out. Required by NDPA / GDPR / CAN-SPAM style rules.
function footer() {
  const lines = [
    "--",
    [process.env.SENDER_NAME, process.env.BUSINESS_NAME].filter(Boolean).join(", "),
    process.env.BUSINESS_ADDRESS,
    'Not interested? Just reply "unsubscribe" and I will not contact you again.',
  ];
  return lines.filter(Boolean).join("\n");
}

function buildMessage({ to, subject, body }) {
  return {
    from: `"${process.env.FROM_NAME || process.env.SENDER_NAME || ""}" <${process.env.FROM_EMAIL}>`,
    to,
    replyTo: process.env.REPLY_TO || process.env.FROM_EMAIL,
    subject,
    text: `${body.trim()}\n\n${footer()}`,
    headers: {
      "List-Unsubscribe": `<mailto:${optOutAddress()}?subject=unsubscribe>`,
    },
  };
}

// Called when settings change, so the next send uses the new SMTP details.
function reset() {
  transporter = undefined;
}

// Check SMTP login works without sending anything.
async function verify() {
  return getTransporter().verify();
}

async function sendEmail({ to, subject, body }) {
  const msg = buildMessage({ to, subject, body });

  if (process.env.DRY_RUN === "true") {
    console.log("[mailer:DRY_RUN] would send:\n", JSON.stringify(msg, null, 2));
    return { messageId: "dry-run", dryRun: true };
  }

  const info = await getTransporter().sendMail(msg);
  return { messageId: info.messageId, accepted: info.accepted };
}

module.exports = { sendEmail, verify, buildMessage, reset };