const authenticateToken = require("./auth");
const { CEO_EMAIL } = require("../config/ceo");

function requireCeo(req, res, next) {
  return authenticateToken(req, res, () => {
    if (
      req.user?.role !== "CEO" ||
      String(req.user.email || "").trim().toLowerCase() !== CEO_EMAIL
    ) {
      return res.status(403).json({
        success: false,
        message: "CEO access only."
      });
    }

    return next();
  });
}

module.exports = requireCeo;
