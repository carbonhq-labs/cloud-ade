const verificationText = code =>
  `Enter this code in Carbon within 10 minutes:\n\n${code}\n\nIf you did not request it, ignore this email.\n`;

export function accountMail({ code, invitation }) {
  return invitation ? {
    subject: "You are invited to join an organization in Carbon",
    text: `Open Carbon and sign in with this email address to review your invitation. The link expires in 24 hours.\n\n${invitation}\n\nIf you weren’t expecting this, ignore this email.\n`,
  } : { subject: "Verify your Carbon email", text: verificationText(code) };
}
