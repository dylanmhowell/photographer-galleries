import { resolveAppBrand, type AppBrandEnv, type ResolvedAppBrand } from "./app-brand";

export type AppEnv = AppBrandEnv & {
  DATABASE_URL: string;
  NEON_AUTH_BASE_URL: string;
  NEON_AUTH_COOKIE_SECRET: string;
  /** Dedicated 32+ char key for signing client/guest gallery cookies & encrypting secrets. */
  GALLERY_SESSION_SECRET: string;
  APP_URL: string;
  /** Single-owner mode by default (false); set "true" to allow multiple studio signups. */
  ALLOW_SIGNUP?: string;
  /** Optional shared demo login on /login. */
  DEMO_LOGIN_ENABLED?: string;
  DEMO_EMAIL?: string;
  DEMO_PASSWORD?: string;
  DEMO_STUDIO_NAME?: string;
  /** Optional R2 S3-compatible credentials for direct presigned browser/CLI uploads & storage-class transitions. */
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_BUCKET_NAME?: string;
  /** Optional Resend email delivery (private gallery OTPs + archive notices). */
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  EMAIL_REPLY_TO?: string;
  /** Optional default photographer-crm integration env overrides. */
  CRM_WEBHOOK_URL?: string;
  CRM_WEBHOOK_SECRET?: string;
  CRON_SECRET?: string;
  RENEWAL_WEBHOOK_SECRET?: string;
};

export function isMultiStudioSignupEnabled(
  env: Pick<AppEnv, "ALLOW_SIGNUP">,
): boolean {
  const raw = env.ALLOW_SIGNUP?.trim().toLowerCase();
  return raw === "true" || raw === "1";
}

export function isDemoLoginEnabled(
  env: Pick<AppEnv, "DEMO_LOGIN_ENABLED" | "DEMO_EMAIL" | "DEMO_PASSWORD">,
): boolean {
  const toggle = env.DEMO_LOGIN_ENABLED?.trim().toLowerCase();
  if (toggle === "false" || toggle === "0") {
    return false;
  }
  const email = env.DEMO_EMAIL?.trim();
  const password = env.DEMO_PASSWORD;
  return Boolean(email && email.includes("@") && password && password.length >= 8);
}

export function isDemoUserEmail(
  email: string | null | undefined,
  env: Pick<AppEnv, "DEMO_LOGIN_ENABLED" | "DEMO_EMAIL" | "DEMO_PASSWORD">,
): boolean {
  if (!email || !isDemoLoginEnabled(env)) return false;
  return email.trim().toLowerCase() === env.DEMO_EMAIL!.trim().toLowerCase();
}

function processEnv(): Record<string, string | undefined> {
  try {
    return typeof process !== "undefined"
      ? (process.env as Record<string, string | undefined>)
      : {};
  } catch {
    return {};
  }
}

function mergeEnvSources(
  runtimeEnv?: Partial<AppEnv> | Record<string, unknown>,
): Record<string, string | undefined> {
  // On Cloudflare Workers, `cloudflare:workers` env holds authoritative runtime secrets
  // and bindings — never let build-time `.env.local` leak into `--mode demo` builds.
  // In local `astro dev`, `cloudflare:workers` only exposes declared bindings unless
  // secrets are bound, so fall through to Vite/Node `.env*` when `DATABASE_URL` isn't
  // present on `runtimeEnv`.
  const hasRuntimeSecrets = Boolean(
    runtimeEnv &&
      typeof runtimeEnv.DATABASE_URL === "string" &&
      runtimeEnv.DATABASE_URL.length > 0,
  );
  const isViteDev = Boolean(
    (import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV,
  );
  const hasWorkerBindings = Boolean(
    runtimeEnv &&
      ("ASSETS" in runtimeEnv ||
        "SESSION" in runtimeEnv ||
        "GALLERIES_BUCKET" in runtimeEnv),
  );
  if (runtimeEnv && (hasRuntimeSecrets || (!isViteDev && hasWorkerBindings))) {
    return { ...runtimeEnv } as Record<string, string | undefined>;
  }
  return {
    ...(import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env,
    ...processEnv(),
    ...(runtimeEnv as Record<string, string | undefined> | undefined),
  };
}

export function readAppBrand(
  runtimeEnv?: Partial<AppEnv> | Record<string, unknown>,
): ResolvedAppBrand {
  return resolveAppBrand(mergeEnvSources(runtimeEnv));
}

export function readEnv(
  runtimeEnv?: Partial<AppEnv> | Record<string, unknown>,
): AppEnv {
  const merged = mergeEnvSources(runtimeEnv);

  const databaseUrl = merged.DATABASE_URL;
  const authBaseUrl = merged.NEON_AUTH_BASE_URL;
  const cookieSecret = merged.NEON_AUTH_COOKIE_SECRET;
  const gallerySessionSecret =
    merged.GALLERY_SESSION_SECRET && merged.GALLERY_SESSION_SECRET.length >= 32
      ? merged.GALLERY_SESSION_SECRET
      : cookieSecret;
  const appUrl = merged.APP_URL ?? merged.PUBLIC_APP_URL;

  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  if (!authBaseUrl) throw new Error("NEON_AUTH_BASE_URL is required");
  if (!cookieSecret || cookieSecret.length < 32) {
    throw new Error("NEON_AUTH_COOKIE_SECRET is required (32+ chars)");
  }
  if (!appUrl) throw new Error("APP_URL (or PUBLIC_APP_URL) is required");

  return {
    DATABASE_URL: databaseUrl,
    NEON_AUTH_BASE_URL: authBaseUrl,
    NEON_AUTH_COOKIE_SECRET: cookieSecret,
    GALLERY_SESSION_SECRET: gallerySessionSecret!,
    APP_URL: appUrl,
    ALLOW_SIGNUP: merged.ALLOW_SIGNUP,
    APP_NAME: merged.APP_NAME,
    APP_LOGO_URL: merged.APP_LOGO_URL,
    APP_FAVICON_URL: merged.APP_FAVICON_URL,
    APP_FAVICON_ICO_URL: merged.APP_FAVICON_ICO_URL,
    APP_APPLE_TOUCH_ICON_URL: merged.APP_APPLE_TOUCH_ICON_URL,
    DEMO_LOGIN_ENABLED: merged.DEMO_LOGIN_ENABLED,
    DEMO_EMAIL: merged.DEMO_EMAIL,
    DEMO_PASSWORD: merged.DEMO_PASSWORD,
    DEMO_STUDIO_NAME: merged.DEMO_STUDIO_NAME,
    R2_ACCOUNT_ID: merged.R2_ACCOUNT_ID,
    R2_ACCESS_KEY_ID: merged.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: merged.R2_SECRET_ACCESS_KEY,
    R2_BUCKET_NAME: merged.R2_BUCKET_NAME,
    RESEND_API_KEY: merged.RESEND_API_KEY,
    EMAIL_FROM:
      merged.EMAIL_FROM ?? "Photographer Galleries <onboarding@resend.dev>",
    EMAIL_REPLY_TO: merged.EMAIL_REPLY_TO,
    CRM_WEBHOOK_URL: merged.CRM_WEBHOOK_URL,
    CRM_WEBHOOK_SECRET: merged.CRM_WEBHOOK_SECRET,
    CRON_SECRET: merged.CRON_SECRET,
    RENEWAL_WEBHOOK_SECRET: merged.RENEWAL_WEBHOOK_SECRET,
  };
}
