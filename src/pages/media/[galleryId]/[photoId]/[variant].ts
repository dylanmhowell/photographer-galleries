import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { galleries, photos } from "../../../../db/schema";
import {
  computeAnalyticsSessionKey,
  recordPhotoDownloadEvent,
} from "../../../../lib/analytics";
import { hasAuthSessionCookie } from "../../../../lib/auth";
import { runInBackground } from "../../../../lib/background";
import {
  previewGuestCookieName,
  resolveEffectiveMediaPreviewMode,
} from "../../../../lib/gallery-access";
import { recordVisitorDownload } from "../../../../lib/gallery-download";
import {
  canAccessGalleryMedia,
  computeGalleryCredentialVersions,
  gallerySessionCookieName,
  validateGallerySessionForPolicy,
  verifyGallerySessionToken,
} from "../../../../lib/gallery-session";
import { etagMatches, formatStrongEtag } from "../../../../lib/http-etag";
import {
  buildPrivateMediaCacheControl,
  checkMediaRateLimit,
  getCachedAdminStudioId,
  getCachedGalleryMediaBundle,
  type CachedGalleryMediaBundle,
  type CachedPhotoMediaMeta,
} from "../../../../lib/media-cache";
import {
  photoObjectKey,
  photoVariantContentType,
  type PhotoVariant,
} from "../../../../lib/r2";
import { getAppContext, requirePhotographer } from "../../../../lib/request";
import { getClientIp, sha256Hex } from "../../../../lib/security";

const VALID_VARIANTS = new Set<PhotoVariant>(["thumb", "web", "full"]);

/**
 * Private-by-default R2 media proxy.
 * Enforces rate limits, cached gallery/photo authorization, and conditional ETag (`304`)
 * before streaming bytes from R2.
 */
async function handleMediaRequest(
  context: Parameters<APIRoute>[0],
  method: "GET" | "HEAD",
): Promise<Response> {
  const galleryId = context.params.galleryId?.trim();
  const photoId = context.params.photoId?.trim();
  const rawVariant = context.params.variant?.trim() as PhotoVariant | undefined;

  if (!galleryId || !photoId || !rawVariant || !VALID_VARIANTS.has(rawVariant)) {
    return new Response("Not found", { status: 404 });
  }

  const { db, env, bucket, kv } = await getAppContext(context);
  if (!bucket) {
    return new Response("Media bucket unavailable", { status: 503 });
  }

  const isDownload = context.url.searchParams.get("download") === "1";
  const ip = getClientIp(context.request);
  const rate = await checkMediaRateLimit({
    kv,
    galleryId,
    ip,
    variant: rawVariant,
    isDownload,
  });
  if (!rate.allowed) {
    return new Response("Too many requests", {
      status: 429,
      headers: {
        "Cache-Control": "private, no-store",
        "Retry-After": String(rate.retryAfterSeconds),
      },
    });
  }

  const bundle = await getCachedGalleryMediaBundle(
    galleryId,
    kv,
    async (): Promise<CachedGalleryMediaBundle | null> => {
      const gallery = await db.query.galleries.findFirst({
        where: eq(galleries.id, galleryId),
        columns: {
          id: true,
          studioId: true,
          status: true,
          privacyMode: true,
          requireGuestEmail: true,
          allowWebDownload: true,
          allowFullResDownload: true,
          clientAccessTokenHash: true,
          galleryPasswordHash: true,
          downloadPinHash: true,
        },
      });
      if (!gallery) return null;

      const [photoRows, versions] = await Promise.all([
        db
          .select({
            id: photos.id,
            r2KeyPrefix: photos.r2KeyPrefix,
            mimeType: photos.mimeType,
            filename: photos.filename,
            hiddenByPhotographer: photos.hiddenByPhotographer,
            hiddenByClient: photos.hiddenByClient,
          })
          .from(photos)
          .where(eq(photos.galleryId, gallery.id)),
        computeGalleryCredentialVersions(gallery, env.GALLERY_SESSION_SECRET),
      ]);

      const photosById: Record<string, CachedPhotoMediaMeta> = {};
      for (const row of photoRows) {
        photosById[row.id] = row;
      }

      return {
        policy: {
          id: gallery.id,
          studioId: gallery.studioId,
          status: gallery.status,
          privacyMode: gallery.privacyMode,
          requireGuestEmail: gallery.requireGuestEmail,
          allowWebDownload: gallery.allowWebDownload,
          allowFullResDownload: gallery.allowFullResDownload,
          hasDownloadPin: Boolean(gallery.downloadPinHash),
          ...versions,
        },
        photosById,
      };
    },
  );

  if (!bundle) {
    return new Response("Not found", { status: 404 });
  }

  const { policy } = bundle;

  // Check Admin ownership (cached per auth cookie hash in-isolate to avoid hitting Neon Auth per thumb).
  let isAdmin = false;
  let isStudioOwner = false;
  const rawCookieHeader = context.request.headers.get("cookie") ?? "";
  const maybeAdminRequest =
    Boolean(import.meta.env.DEV) || hasAuthSessionCookie(rawCookieHeader);

  if (maybeAdminRequest) {
    const adminCacheKey = rawCookieHeader
      ? await sha256Hex(`admin:${rawCookieHeader}`)
      : "dev-bypass";
    const ownerStudioId = await getCachedAdminStudioId(
      adminCacheKey,
      async () => {
        try {
          const auth = await requirePhotographer(context);
          return auth.studio?.id ?? null;
        } catch {
          return null;
        }
      },
    );
    if (ownerStudioId && ownerStudioId === policy.studioId) {
      isStudioOwner = true;
      isAdmin = true;
    }
  }

  // During guest or client preview on `/g/<slug>`, the owning photographer sees
  // the gallery as that role. Never downgrade requests originating from `/app`
  // studio pages so dashboard/editor thumbnails don't break if preview mode is
  // still active in another tab or after browser back navigation.
  const { previewMode, bypassedPreviewForAdminApp } =
    resolveEffectiveMediaPreviewMode({
      isStudioOwner,
      rawPreviewCookie: context.cookies.get(
        previewGuestCookieName(policy.id),
      )?.value,
      refererHeader: context.request.headers.get("referer"),
      requestOrigin: context.url.origin,
    });
  const previewAsClient = previewMode === "client";
  isAdmin = isStudioOwner && previewMode === null;

  const cookieToken = context.cookies.get(
    gallerySessionCookieName(policy.id),
  )?.value;
  const rawSession = await verifyGallerySessionToken(
    cookieToken,
    policy.id,
    env.GALLERY_SESSION_SECRET,
  );
  const session = validateGallerySessionForPolicy(rawSession, policy);

  const allowed = previewAsClient
    ? policy.status !== "archived"
    : canAccessGalleryMedia({
        isAdmin,
        galleryStatus: policy.status,
        privacyMode: policy.privacyMode,
        requireGuestEmail: policy.requireGuestEmail,
        session,
      });
  if (!allowed) {
    return new Response("Unauthorized", {
      status: 401,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const photo = bundle.photosById[photoId];
  if (!photo) {
    return new Response("Not found", { status: 404 });
  }

  const isClientRole = previewAsClient || session?.role === "client";

  // Enforce photo-level visibility rules per role.
  if (!isAdmin) {
    if (photo.hiddenByPhotographer) {
      return new Response("Not found", { status: 404 });
    }
    if (photo.hiddenByClient && !isClientRole) {
      return new Response("Not found", { status: 404 });
    }
    if (rawVariant === "full") {
      if (!policy.allowFullResDownload) {
        return new Response("Full-resolution downloads disabled", {
          status: 403,
        });
      }
      if (
        policy.hasDownloadPin &&
        !isClientRole &&
        !session?.pinVerified
      ) {
        return new Response("Download PIN required", { status: 403 });
      }
    }
    if (rawVariant === "web" && isDownload) {
      if (!policy.allowWebDownload) {
        return new Response("Web downloads disabled", { status: 403 });
      }
    }
  }

  const objectKey = photoObjectKey(photo.r2KeyPrefix, rawVariant);
  const cacheControl = bypassedPreviewForAdminApp
    ? "private, no-store"
    : buildPrivateMediaCacheControl({
        privacyMode: policy.privacyMode,
        requireGuestEmail: policy.requireGuestEmail,
        isDownload,
        variant: rawVariant,
      });
  const ifNoneMatch = !isDownload
    ? context.request.headers.get("if-none-match")
    : null;

  // Fast path: HEAD requests or conditional GETs with If-None-Match check R2 metadata first
  // so 304 Not Modified responses stream zero body bytes.
  if (method === "HEAD" || ifNoneMatch) {
    const head = await bucket.head(objectKey);
    if (!head) {
      return new Response("Asset missing", { status: 404 });
    }
    const etag = formatStrongEtag(head.etag);
    const headers = new Headers();
    headers.set(
      "Content-Type",
      photoVariantContentType(rawVariant, photo.mimeType),
    );
    headers.set("Cache-Control", cacheControl);
    headers.set("Vary", "Cookie");
    if (etag) headers.set("ETag", etag);

    if (ifNoneMatch && etagMatches(ifNoneMatch, etag)) {
      return new Response(null, { status: 304, headers });
    }

    if (method === "HEAD") {
      headers.set("Content-Length", String(head.size));
      return new Response(null, { status: 200, headers });
    }
  }

  const object = await bucket.get(objectKey);
  if (!object?.body) {
    return new Response("Asset missing", { status: 404 });
  }

  const etag = formatStrongEtag(object.etag);
  const headers = new Headers();
  headers.set(
    "Content-Type",
    photoVariantContentType(rawVariant, photo.mimeType),
  );
  headers.set("Content-Length", String(object.size));
  headers.set("Cache-Control", cacheControl);
  headers.set("Vary", "Cookie");
  if (etag) {
    headers.set("ETag", etag);
  }

  if (ifNoneMatch && etagMatches(ifNoneMatch, etag)) {
    if (typeof object.body.cancel === "function") {
      await object.body.cancel().catch(() => {});
    }
    headers.delete("Content-Length");
    return new Response(null, { status: 304, headers });
  }

  if (isDownload) {
    const userAgent = context.request.headers.get("user-agent");
    runInBackground(async () => {
      if (session?.vid && !isStudioOwner) {
        await recordVisitorDownload(db, policy.id, session.vid);
      }
      if (!isStudioOwner && policy.status === "active") {
        const sessionKey = await computeAnalyticsSessionKey({
          galleryId: policy.id,
          ip,
          userAgent,
          secret: env.GALLERY_SESSION_SECRET,
        });
        await recordPhotoDownloadEvent(db, {
          studioId: policy.studioId,
          galleryId: policy.id,
          photoId: photo.id,
          visitorId: session?.vid ?? null,
          actorRole: session?.role === "client" ? "client" : "guest",
          sessionKey,
          downloadSize: rawVariant === "full" ? "full" : "web",
        });
      }
    }, "media-download-analytics");
    const safeFilename = photo.filename.replace(/["\\\r\n]/g, "_");
    headers.set(
      "Content-Disposition",
      `attachment; filename="${safeFilename}"`,
    );
  }

  return new Response(object.body, { status: 200, headers });
}

export const GET: APIRoute = (context) => handleMediaRequest(context, "GET");
export const HEAD: APIRoute = (context) => handleMediaRequest(context, "HEAD");
