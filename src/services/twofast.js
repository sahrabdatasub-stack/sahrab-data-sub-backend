const client = require("./twofast/client");

module.exports = {
  submitA2C: client.submitA2C,
  checkA2CStatus: client.checkA2CStatus,
  TwoFastError: client.TwoFastError
};
