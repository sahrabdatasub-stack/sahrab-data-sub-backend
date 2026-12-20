const nodemailer = require("nodemailer");

const emailUser = () => process.env.EMAIL_USER;
const emailPass = () => process.env.EMAIL_PASS;

const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: emailUser(),
    pass: emailPass()
  }
});

async function sendOTPEmail(toEmail, otp) {
  const user = emailUser();
  const pass = emailPass();
  if (!user || !pass) {
    const error = new Error("Email delivery is not configured.");
    error.code = "OTP_DELIVERY_UNAVAILABLE";
    throw error;
  }

  await transporter.sendMail({
    from: `"Sahrab Data Sub" <${user}>`,
    to: toEmail,
    subject: "Sahrab OTP Code",
    text: `Your Sahrab OTP is: ${otp}. It expires in 5 minutes. Do not share it.`,
    html: `<h2>Your Sahrab OTP is: ${otp}</h2><p>It expires in 5 minutes. Do not share it.</p>`
  });
}

module.exports = { sendOTPEmail, transporter };
