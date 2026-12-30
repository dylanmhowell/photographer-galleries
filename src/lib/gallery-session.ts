import { timingSafeEqual } from "./security";

/**
 * Signed stateless gallery session tokens for the Client and Guest tiers.
 *
 * Stored in an `HttpOnly`, `SameSite=Lax` cookie scoped to a specific gallery id so:
 * - Client links (`/g/<slug>/client/<token>`) verify once, set this cookie, and redirect
 *   to the clean `/g/<slug>` URL (preventing accidental sharing of Client privileges).
 * - Private/Boudoir galleries require a verified `"client"` session on every media request.
 */

export type GallerySessionRole = "client" | "guest";

export type GallerySessionPayload = {
  /** Gallery database id */
  gid: string;
  role: GallerySessionRole;
  /** Optional visitor row id for Favorites persistence & activity counts */
  vid?: string;
  /** Optional normalized visitor email */
  email?: string;
  /** Whether the guest has entered the full-res download PIN for this gallery */
  pinVerified?: boolean;
  /** Epoch seconds when this session expires */
  exp: number;
};

const COOKIE_PREFIX = "pg_gs_";

export function gallerySessionCookieName(galleryId: string): string {
  const safe = galleryId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32);
  return `${COOKIE_PREFIX}${safe}`;
}

async function signPayload(payloadB64: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payloadB64),
  );
  return Buffer.from(new Uint8Array(sig)).toString("base64url");
}

export async function createGallerySessionToken(
  payload: Omit<GallerySessionPayload, "exp">,
  secret: string,
  ttlSeconds = 60 * 60 * 24 * 14,
): Promise<string> {
  const full: GallerySessionPayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const payloadB64 = Buffer.from(JSON.stringify(full), "utf8").toString(
    "base64url",
  );
  const signature = await signPayload(payloadB64, secret);
  return `${payloadB64}.${signature}`;
}

export async function verifyGallerySessionToken(
  token: string | null | undefined,
  expectedGalleryId: string,
  secret: string,
): Promise<GallerySessionPayload | null> {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;

  const payloadB64 = token.slice(0, dot);
  const providedSig = token.slice(dot + 1);
  const expectedSig = await signPayload(payloadB64, secret);
  if (!(await timingSafeEqual(providedSig, expectedSig))) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8"),
    ) as GallerySessionPayload;
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.gid !== expectedGalleryId) return null;
    if (parsed.role !== "client" && parsed.role !== "guest") return null;
    if (typeof parsed.exp !== "number" || parsed.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Determine whether a verified session (or admin) can view a gallery's photos
 * under its configured privacy mode (`standard` | `password` | `private`).
 */
export function canAccessGalleryMedia(opts: {
  isAdmin: boolean;
  galleryStatus: "draft" | "active" | "archived";
  privacyMode: "standard" | "password" | "private";
  requireGuestEmail: boolean;
  session: GallerySessionPayload | null;
}): boolean {
  if (opts.isAdmin) return true;
  if (opts.galleryStatus !== "active") return false;

  if (opts.privacyMode === "private") {
    return opts.session?.role === "client";
  }

  if (opts.privacyMode === "password") {
    return opts.session?.role === "client" || opts.session?.role === "guest";
  }

  // Standard mode: if email gate is off, link holders can view immediately.
  if (!opts.requireGuestEmail) return true;
  return opts.session?.role === "client" || opts.session?.role === "guest";
}
