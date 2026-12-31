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
  /** Keyed HMAC fingerprint of `galleries.clientAccessTokenHash` (revokes Client sessions on link rotation) */
  cv?: string;
  /** Keyed HMAC fingerprint of `galleries.galleryPasswordHash` (revokes sessions on password add/change) */
  pv?: string;
  /** Keyed HMAC fingerprint of `galleries.downloadPinHash` (revokes `pinVerified` on PIN add/change) */
  dv?: string;
  /** Epoch seconds when this session expires */
  exp: number;
};

export type GalleryCredentialVersions = {
  clientVersion: string;
  passwordVersion: string | null;
  pinVersion: string | null;
};

export type GallerySessionPolicyCheck = {
  privacyMode: "standard" | "password" | "private";
  clientVersion?: string;
  passwordVersion?: string | null;
  pinVersion?: string | null;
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

async function credentialFingerprint(
  secret: string,
  domain: "cv" | "pv" | "dv",
  hashValue: string,
): Promise<string> {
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
    new TextEncoder().encode(`gsv1:${domain}:${hashValue}`),
  );
  return [...new Uint8Array(sig)]
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Derive non-sensitive keyed HMAC fingerprints from a gallery's stored credential hashes.
 * Used to immediately revoke stateless gallery cookies whenever the Client Link is rotated,
 * the gallery password is added/changed, or the download PIN is added/changed.
 */
export async function computeGalleryCredentialVersions(
  gallery: {
    clientAccessTokenHash: string;
    galleryPasswordHash?: string | null;
    downloadPinHash?: string | null;
  },
  secret: string,
): Promise<GalleryCredentialVersions> {
  const [clientVersion, passwordVersion, pinVersion] = await Promise.all([
    credentialFingerprint(secret, "cv", gallery.clientAccessTokenHash),
    gallery.galleryPasswordHash
      ? credentialFingerprint(secret, "pv", gallery.galleryPasswordHash)
      : Promise.resolve(null),
    gallery.downloadPinHash
      ? credentialFingerprint(secret, "dv", gallery.downloadPinHash)
      : Promise.resolve(null),
  ]);
  return { clientVersion, passwordVersion, pinVersion };
}

/**
 * Enforce credential-version revocation against a verified gallery session token.
 * - Client sessions are revoked if the Client Link was rotated (`cv` mismatch) or a
 *   gallery password was added/changed (`pv` mismatch).
 * - Guest sessions on password-protected galleries are revoked if the gallery password
 *   was added/changed or privacy escalated from `standard` -> `password`.
 * - Guest `pinVerified` is stripped if the download PIN was added/changed (`dv` mismatch).
 */
export function validateGallerySessionForPolicy(
  session: GallerySessionPayload | null,
  policy: GallerySessionPolicyCheck,
): GallerySessionPayload | null {
  if (!session) return null;

  if (session.role === "client") {
    if (policy.clientVersion && session.cv !== policy.clientVersion) {
      return null;
    }
    if (policy.passwordVersion && session.pv !== policy.passwordVersion) {
      return null;
    }
    return session;
  }

  if (policy.privacyMode === "password") {
    if (!policy.passwordVersion || session.pv !== policy.passwordVersion) {
      return null;
    }
  }

  if (session.pinVerified && policy.pinVersion && session.dv !== policy.pinVersion) {
    return { ...session, pinVerified: false, dv: undefined };
  }

  return session;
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
