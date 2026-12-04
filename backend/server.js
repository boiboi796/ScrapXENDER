// backend/server.js
require("dotenv").config();
const auth = require("./auth");
auth.assertConfigured(); // in production, refuses to start without a strong ADMIN_PASSWORD

const app = require("./app");
const scrapper = require("./Scrapper");

const port = process.env.PORT || 3000;
// Login on  -> reachable from the network (you are hosting it).
// Login off -> this computer only, so nobody else on your Wi-Fi can open it.
const host = process.env.HOST || (auth.enabled() ? "0.0.0.0" : "127.0.0.1");

const server = app.listen(port, host, () => {
  console.log(`ScrapXENDER is running at http://localhost:${port}`);
  console.log(auth.enabled()
    ? "Login is ON."
    : "Login is OFF (local mode, this computer only). Set ADMIN_PASSWORD to turn it on before hosting online.");
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") console.error(`Port ${port} is already in use. Stop the other app, or set PORT to a different number.`);
  else console.error(error);
  process.exit(1);
});

// Close the audit browser when the server stops
async function shutdown() {
  server.close();
  await scrapper.closeBrowser().catch(() => {});
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
