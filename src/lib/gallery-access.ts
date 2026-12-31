import type { APIContext, AstroCookies, AstroGlobal } from "astro";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db";
import { galleries, galleryVisitors, type Gallery, type Photo } from "../db/schema";
import {
  canAccessGalleryMedia,
  computeGalleryCredentialVersions,
  gallerySessionCookieName,
  validateGallerySessionForPolicy,
  verifyGallerySessionToken,
  type GallerySessionPayload,
  type GallerySessionRole,
} from "./gallery-session";
import { createId } from "./id";
import { requirePhotographer } from "./request";
import { sha256Hex, timingSafeEqual } from "./security";

export type EffectiveViewerRole = "admin" | "client" | "guest";

export const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const OTP_MAX_ATTEMPTS = 5;
export const GALLERY_SESSION_TTL_SECONDS = 60 * 60 * 24 * 14; // 14 days
export const CLIENT_PREAUTH_TTL_SECONDS = 60 * 15; // 15 minutes

const PREAUTH_COOKIE_PREFIX = "pg_cpa_";
const IMAGE_EXTENSION_RE =
  /\.(?:jpe?g|png|webp|heic|heif|tiff?|dng|cr2|cr3|nef|arw|raf|orf|rw2)$/i;

export function normalizeEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.length > 254) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return null;
  return trimmed;
}

/** Verify a raw Client Link token against the stored SHA-256 hash in constant time. */
export async function verifyClientAccessToken(
  rawToken: string | null | undefined,
  expectedHash: string | null | undefined,
): Promise<boolean> {
  if (!rawToken || !expectedHash) return false;
  const trimmed = rawToken.trim();
  if (trimmed.length < 16 || trimmed.length > 256) return false;
  const actualHash = await sha256Hex(trimmed);
  return timingSafeEqual(actualHash, expectedHash);
}

/** Cryptographically random 6-digit numeric OTP without modulo bias. */
export function generateOtpCode(): string {
  const maxUnbiased = 4_294_000_000; // largest multiple of 1_000_000 <= 2^32
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    const val = buf[0]!;
    if (val < maxUnbiased) {
      return String(val % 1_000_000).padStart(6, "0");
    }
  }
}

export async function hashOtpCode(
  galleryId: string,
  email: string,
  code: string,
): Promise<string> {
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedCode = code.trim();
  return sha256Hex(`otp:v1:${galleryId}:${normalizedEmail}:${normalizedCode}`);
}

export type OtpEvaluationResult =
  | { ok: true }
  | {
      ok: false;
      reason: "consumed" | "expired" | "too_many_attempts" | "mismatch";
    };

export async function evaluateOtpAttempt(opts: {
  storedHash: string;
  providedHash: string;
  attempts: number;
  expiresAt: Date;
  consumedAt: Date | null;
  now?: Date;
  maxAttempts?: number;
}): Promise<OtpEvaluationResult> {
  const now = opts.now ?? new Date();
  const maxAttempts = opts.maxAttempts ?? OTP_MAX_ATTEMPTS;

  if (opts.consumedAt) {
    return { ok: false, reason: "consumed" };
  }
  if (opts.expiresAt.getTime() <= now.getTime()) {
    return { ok: false, reason: "expired" };
  }
  if (opts.attempts >= maxAttempts) {
    return { ok: false, reason: "too_many_attempts" };
  }

  const matched = await timingSafeEqual(opts.storedHash, opts.providedHash);
  if (!matched) {
    return { ok: false, reason: "mismatch" };
  }

  return { ok: true };
}

/**
 * Determine if a given role is permitted to access a photo.
 * - `admin`: sees all photos
 * - `client`: sees all photos except those hidden by the photographer
 * - `guest`: sees only photos hidden by neither photographer nor client
 */
export function canRoleViewPhoto(
  photo: Pick<Photo, "hiddenByPhotographer" | "hiddenByClient">,
  role: EffectiveViewerRole,
): boolean {
  if (role === "admin") return true;
  if (photo.hiddenByPhotographer) return false;
  if (role === "client") return true;
  return !photo.hiddenByClient;
}

export function filterPhotosForRole<
  T extends Pick<Photo, "hiddenByPhotographer" | "hiddenByClient">,
>(photoList: T[], role: EffectiveViewerRole): T[] {
  return photoList.filter((photo) => canRoleViewPhoto(photo, role));
}

/**
 * Format favorite filenames for pasting into Adobe Lightroom Classic's
 * Library Filter -> Text -> Filename -> Contains field (`IMG_001, IMG_002, ...`).
 */
export function formatLightroomFilenames(filenames: string[]): string {
  const seen = new Set<string>();
  const cleaned: string[] = [];

  for (const raw of filenames) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    // Strip path segments if any and drop common raster/RAW extensions so RAWs match in Lightroom.
    const base = trimmed.split(/[\\/]/).pop()?.trim() ?? trimmed;
    const withoutExt = base.replace(IMAGE_EXTENSION_RE, "").trim() || base;
    if (!seen.has(withoutExt)) {
      seen.add(withoutExt);
      cleaned.push(withoutExt);
    }
  }

  return cleaned.join(", ");
}

export function formatCentsAsAnnualPrice(cents: number | null | undefined): string | null {
  if (typeof cents !== "number" || !Number.isFinite(cents) || cents <= 0) {
    return null;
  }
  const dollars = cents / 100;
  const formatted = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(dollars);
  return `${formatted}/year`;
}

export function clientPreAuthCookieName(galleryId: string): string {
  const safe = galleryId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32);
  return `${PREAUTH_COOKIE_PREFIX}${safe}`;
}

export type GalleryPreviewMode = "guest" | "client" | null;

export const PREVIEW_GUEST_COOKIE_PREFIX = "pg_preview_guest_";
const PREVIEW_GUEST_COOKIE_NAME_RE = /^pg_preview_guest_[a-zA-Z0-9_-]{1,64}$/;

export function previewGuestCookieName(galleryId: string): string {
  return `${PREVIEW_GUEST_COOKIE_PREFIX}${galleryId}`;
}

export function parseGalleryPreviewMode(
  raw: string | null | undefined,
): GalleryPreviewMode {
  const value = raw?.trim().toLowerCase();
  if (value === "1" || value === "guest") return "guest";
  if (value === "client") return "client";
  return null;
}

/**
 * Extract valid gallery preview-mode cookie names from a raw `Cookie` header
 * so studio `/app` routes can clear any lingering preview cookies automatically.
 */
export function extractPreviewGuestCookieNames(
  cookieHeader: string | null | undefined,
): string[] {
  if (!cookieHeader) return [];
  const seen = new Set<string>();
  const names: string[] = [];
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    if (
      name.startsWith(PREVIEW_GUEST_COOKIE_PREFIX) &&
      PREVIEW_GUEST_COOKIE_NAME_RE.test(name) &&
      !seen.has(name)
    ) {
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

/**
 * Returns true when a request's `Referer` is a same-origin studio admin page
 * (`/app` or `/app/...`). Used so photographer dashboard/editor thumbnails
 * are never downgraded by a lingering gallery preview cookie.
 */
export function isAdminAppReferer(
  refererHeader: string | null | undefined,
  expectedOrigin: string,
): boolean {
  if (!refererHeader || !expectedOrigin) return false;
  try {
    const refUrl = new URL(refererHeader);
    if (refUrl.origin !== expectedOrigin) return false;
    return refUrl.pathname === "/app" || refUrl.pathname.startsWith("/app/");
  } catch {
    return false;
  }
}

/**
 * Resolve the effective gallery preview mode for a `/media/...` request.
 * Studio admin pages (`/app`, `/app/...`) never downgrade an authenticated studio
 * owner into preview mode, even if a preview cookie is still present (e.g. from
 * browser back-button bfcache or a preview open in another tab).
 */
export function resolveEffectiveMediaPreviewMode(opts: {
  isStudioOwner: boolean;
  rawPreviewCookie: string | null | undefined;
  refererHeader: string | null | undefined;
  requestOrigin: string;
}): {
  previewMode: GalleryPreviewMode;
  bypassedPreviewForAdminApp: boolean;
} {
  if (!opts.isStudioOwner) {
    return { previewMode: null, bypassedPreviewForAdminApp: false };
  }
  const parsed = parseGalleryPreviewMode(opts.rawPreviewCookie);
  if (!parsed) {
    return { previewMode: null, bypassedPreviewForAdminApp: false };
  }
  if (isAdminAppReferer(opts.refererHeader, opts.requestOrigin)) {
    return { previewMode: null, bypassedPreviewForAdminApp: true };
  }
  return { previewMode: parsed, bypassedPreviewForAdminApp: false };
}

async function signPreAuth(payloadB64: string, secret: string): Promise<string> {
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
    new TextEncoder().encode(`preauth:${payloadB64}`),
  );
  return Buffer.from(new Uint8Array(sig)).toString("base64url");
}

export async function createClientPreAuthToken(
  galleryId: string,
  secret: string,
  ttlSeconds = CLIENT_PREAUTH_TTL_SECONDS,
): Promise<string> {
  const payload = {
    gid: galleryId,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = await signPreAuth(payloadB64, secret);
  return `${payloadB64}.${sig}`;
}

export async function verifyClientPreAuthToken(
  token: string | null | undefined,
  expectedGalleryId: string,
  secret: string,
): Promise<boolean> {
  if (!token) return false;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return false;
  const payloadB64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = await signPreAuth(payloadB64, secret);
  if (!(await timingSafeEqual(sig, expectedSig))) return false;
  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8"),
    ) as { gid?: string; exp?: number };
    return (
      parsed.gid === expectedGalleryId &&
      typeof parsed.exp === "number" &&
      parsed.exp > Math.floor(Date.now() / 1000)
    );
  } catch {
    return false;
  }
}

export function setGallerySessionCookie(
  cookies: AstroCookies,
  galleryId: string,
  token: string,
  isHttps: boolean,
): void {
  cookies.set(gallerySessionCookieName(galleryId), token, {
    path: "/",
    httpOnly: true,
    secure: isHttps,
    sameSite: "lax",
    maxAge: GALLERY_SESSION_TTL_SECONDS,
  });
}

export function clearGallerySessionCookie(
  cookies: AstroCookies,
  galleryId: string,
): void {
  cookies.delete(gallerySessionCookieName(galleryId), { path: "/" });
}

export function fallbackClientVisitorEmail(galleryId: string): string {
  return `client+${galleryId}@client.local`;
}

export function isSyntheticVisitorEmail(email: string): boolean {
  return email.endsWith("@client.local");
}

/**
 * Returns true if an email address is reserved for the gallery's primary client
 * (either matching `galleries.clientEmail` or an existing `role = "client"` visitor row).
 * Unauthenticated / guest callers must not bind to the primary client's visitor record.
 */
export function isEmailReservedForClient(opts: {
  submittedEmail: string;
  galleryClientEmail?: string | null;
  existingVisitorRole?: GallerySessionRole | null;
}): boolean {
  if (opts.existingVisitorRole === "client") return true;
  const normalizedSubmitted = normalizeEmail(opts.submittedEmail);
  const normalizedClient = normalizeEmail(opts.galleryClientEmail);
  return Boolean(
    normalizedSubmitted &&
      normalizedClient &&
      normalizedSubmitted === normalizedClient,
  );
}

/**
 * Insert or update a `gallery_visitors` row for a Client or Guest.
 * Upgrades `guest` -> `client` when a client authenticates, and never downgrades `client` -> `guest`.
 * Only updates an existing visitor's display name when `allowNameUpdate` is true or no name is set yet.
 */
export async function upsertGalleryVisitor(
  db: Db,
  opts: {
    galleryId: string;
    email: string;
    name?: string | null;
    role: GallerySessionRole;
    allowNameUpdate?: boolean;
  },
) {
  const normalized = opts.email.trim().toLowerCase();
  const cleanName = opts.name?.trim().slice(0, 120) || null;
  const now = new Date();

  const existing = await db.query.galleryVisitors.findFirst({
    where: and(
      eq(galleryVisitors.galleryId, opts.galleryId),
      eq(galleryVisitors.email, normalized),
    ),
  });

  if (existing) {
    const nextRole: GallerySessionRole =
      existing.role === "client" || opts.role === "client" ? "client" : "guest";
    const shouldUpdateName =
      Boolean(cleanName) &&
      (opts.allowNameUpdate !== false || !existing.name);
    const [updated] = await db
      .update(galleryVisitors)
      .set({
        role: nextRole,
        name: shouldUpdateName ? cleanName : existing.name,
        viewCount: sql`${galleryVisitors.viewCount} + 1`,
        lastViewedAt: now,
      })
      .where(eq(galleryVisitors.id, existing.id))
      .returning();
    return updated ?? existing;
  }

  const [created] = await db
    .insert(galleryVisitors)
    .values({
      id: createId(),
      galleryId: opts.galleryId,
      email: normalized,
      name: cleanName,
      role: opts.role,
      viewCount: 1,
      firstViewedAt: now,
      lastViewedAt: now,
    })
    .returning();

  return created!;
}

/**
 * Defense-in-depth check: verify a `gallery_visitors` row may be used by the current
 * effective viewer role. Prevents a `guest` session from ever reading or mutating
 * a `client` visitor record (e.g. from pre-existing cookies).
 */
export function isVisitorAccessibleToRole(
  visitorRole: GallerySessionRole,
  effectiveRole: EffectiveViewerRole | null,
): boolean {
  if (!effectiveRole) return false;
  if (effectiveRole === "admin" || effectiveRole === "client") return true;
  return visitorRole !== "client";
}

export type ResolvedGalleryViewer = {
  isAdmin: boolean;
  isStudioOwner: boolean;
  previewMode: GalleryPreviewMode;
  previewAsGuest: boolean;
  previewAsClient: boolean;
  adminEmail: string | null;
  adminName: string | null;
  session: GallerySessionPayload | null;
  canAccess: boolean;
  effectiveRole: EffectiveViewerRole | null;
};

/** Resolve Admin ownership and/or signed Client/Guest cookie for a gallery request. */
export async function resolveGalleryViewer(
  context: APIContext | AstroGlobal,
  gallery: Pick<
    Gallery,
    | "id"
    | "studioId"
    | "status"
    | "privacyMode"
    | "requireGuestEmail"
    | "clientAccessTokenHash"
    | "galleryPasswordHash"
    | "downloadPinHash"
  >,
  sessionSecret: string,
): Promise<ResolvedGalleryViewer> {
  let isAdmin = false;
  let isStudioOwner = false;
  let previewMode: GalleryPreviewMode = null;
  let adminEmail: string | null = null;
  let adminName: string | null = null;

  try {
    const auth = await requirePhotographer(context);
    if (auth.studio && auth.studio.id === gallery.studioId) {
      isStudioOwner = true;
      adminEmail = auth.user?.email ?? auth.studio.contactEmail ?? null;
      adminName = auth.studio.photographerName ?? auth.user?.name ?? auth.studio.name;
    }
  } catch {
    isStudioOwner = false;
  }

  const previewCookie = context.cookies.get(
    previewGuestCookieName(gallery.id),
  )?.value;
  previewMode = isStudioOwner ? parseGalleryPreviewMode(previewCookie) : null;
  const previewAsGuest = previewMode === "guest";
  const previewAsClient = previewMode === "client";
  isAdmin = isStudioOwner && previewMode === null;

  const cookieToken = context.cookies.get(
    gallerySessionCookieName(gallery.id),
  )?.value;
  const rawSession = await verifyGallerySessionToken(
    cookieToken,
    gallery.id,
    sessionSecret,
  );
  let session = rawSession;
  if (rawSession) {
    const versions = await computeGalleryCredentialVersions(
      gallery,
      sessionSecret,
    );
    session = validateGallerySessionForPolicy(rawSession, {
      privacyMode: gallery.privacyMode,
      ...versions,
    });
  }

  const canAccess = previewAsClient
    ? gallery.status !== "archived"
    : canAccessGalleryMedia({
        isAdmin,
        galleryStatus: gallery.status,
        privacyMode: gallery.privacyMode,
        requireGuestEmail: gallery.requireGuestEmail,
        session,
      });

  let effectiveRole: EffectiveViewerRole | null = null;
  if (isAdmin) {
    effectiveRole = "admin";
  } else if (previewAsClient && canAccess) {
    effectiveRole = "client";
  } else if (canAccess) {
    effectiveRole = session?.role === "client" ? "client" : "guest";
  }

  return {
    isAdmin,
    isStudioOwner,
    previewMode,
    previewAsGuest,
    previewAsClient,
    adminEmail,
    adminName,
    session,
    canAccess,
    effectiveRole,
  };
}

export async function findGalleryBySlug(db: Db, slug: string) {
  return db.query.galleries.findFirst({
    where: eq(galleries.slug, slug),
    with: {
      studio: true,
    },
  });
}
