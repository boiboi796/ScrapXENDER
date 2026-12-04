// backend/guard.js
// Per-route safety net. The app already blocks signed-out requests (auth.gate); this makes sure
// a route can never be reached without a session even if it is mounted in the wrong place.
module.exports = function guard(req, res, next) {
  if (req.authenticated) return next();
  res.status(401).json({ error: "Not signed in" });
};
