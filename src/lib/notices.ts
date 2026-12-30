const ERRORS: Record<string, string> = {
  invalid_credentials: "Incorrect email or password.",
  rate_limited: "Too many attempts. Please wait a few minutes and try again.",
  signup_closed:
    "Sign-up is locked to the studio owner on this deployment.",
  signup_failed:
    "Could not create your account. Check your email and use an 8+ character password.",
  unauthorized_studio:
    "Your account is not authorized to access this studio deployment.",
  demo_disabled: "Demo login is not enabled on this deployment.",
  demo_login_failed: "Could not start the demo session. Please try again.",
  invalid_settings: "Please check your studio settings and try again.",
  invalid_logo_url: "Studio logo URL must be a valid public https:// URL.",
  invalid_webhook_url: "CRM webhook URL must be a valid public https:// URL.",
  invalid_timezone: "Please choose a valid IANA timezone (e.g. America/Denver).",
};

const NOTICES: Record<string, string> = {
  signed_out: "You have been signed out.",
  settings_saved: "Studio settings and branding saved.",
};

export function resolveError(code: string | null): string | null {
  if (!code) return null;
  return ERRORS[code] ?? "Something went wrong. Please try again.";
}

export function resolveNotice(code: string | null): string | null {
  if (!code) return null;
  return NOTICES[code] ?? null;
}
