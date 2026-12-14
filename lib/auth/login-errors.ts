export const SUPPORT_EMAIL = "courses@digitalskillx.com";

export function normalizeLoginEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Plain, friendly login errors. Never reveal whether an account exists. */
export function studentFacingLoginError(message: string): string {
  const normalized = message.trim().toLowerCase();
  if (
    normalized.includes("invalid login credentials") ||
    normalized.includes("user not found") ||
    normalized.includes("email not found") ||
    normalized.includes("invalid email or password")
  ) {
    return "That email and password did not match. Check you are using the same email you paid with, or tap Forgot password to set a new one.";
  }
  if (normalized.includes("email not confirmed")) {
    return "Your email is not confirmed yet. Tap Forgot password and we will send you a fresh link.";
  }
  if (normalized.includes("already logged in on") || normalized.includes("device limit")) {
    return message;
  }
  if (normalized.includes("suspended")) {
    return `This account has been suspended. Contact ${SUPPORT_EMAIL} for help.`;
  }
  return `Something went wrong while logging you in. Please try again. If it keeps happening, contact ${SUPPORT_EMAIL}.`;
}

export function deviceLimitError(activeCount: number, maxDevices: number): string {
  return `You are already logged in on ${activeCount} device${activeCount === 1 ? "" : "s"}, and the limit is ${maxDevices}. Log out on a device you no longer use, then try again. Still stuck? Contact ${SUPPORT_EMAIL} and we will help you.`;
}
