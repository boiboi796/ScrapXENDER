// backend/paths.js
// One place for where runtime data lives (settings, leads, screenshots, sent log).
// Override with SCRAPX_DATA_DIR in .env to keep data outside the project folder.
const path = require("path");

const DATA_DIR = process.env.SCRAPX_DATA_DIR || path.join(__dirname, "data");

module.exports = { DATA_DIR };
