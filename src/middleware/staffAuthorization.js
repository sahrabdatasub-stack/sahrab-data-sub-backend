const { isStaffRole } = require("../services/staffPolicy");

function requireStaff(req, res, next) {
  if (!req.user || !isStaffRole(req.user.role)) {
    return res.status(403).json({
      success: false,
      message: "Staff access only."
    });
  }

  return next();
}

module.exports = {
  requireStaff
};
