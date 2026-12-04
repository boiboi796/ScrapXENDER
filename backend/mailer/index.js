// backend/mailer/index.js
// Import from here: const mailer = require("./mailer");

const { verify, sendEmail } = require("./transport");
const { sendLead, sendBatch, check, stats } = require("./queue");
const { addOptOut, isOptedOut, listSent } = require("./store");

module.exports = { verify, sendEmail, sendLead, sendBatch, check, stats, addOptOut, isOptedOut, listSent };

// Test your SMTP setup:  node backend/mailer/index.js you@example.com
// With one argument it checks the SMTP login, then sends a test email to that address.
if (require.main === module) {
  require("dotenv").config();
  const to = process.argv[2];

  (async () => {
    await verify();
    console.log("SMTP login OK");
    if (to) {
      const info = await sendEmail({
        to,
        subject: "Mailer test",
        body: "If you can read this, your mailer works.",
      });
      console.log("Test email sent:", info);
    }
  })().catch((e) => {
    console.error("Mailer test failed:", e.message);
    process.exit(1);
  });
}
