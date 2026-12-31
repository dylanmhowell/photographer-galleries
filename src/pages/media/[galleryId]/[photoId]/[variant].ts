import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { galleries, photos } from "../../../../db/schema";
import { recordVisitorDownload } from "../../../../lib/gallery-download";
import {
  canAccessGalleryMedia,
  gallerySessionCookieName,
  verifyGallerySessionToken,
} from "../../../../lib/gallery-session";
import { previewGuestCookieName } from "../../../../lib/gallery-access";
import {
  photoObjectKey,
  photoVariantContentType,
  type PhotoVariant,
} from "../../../../lib/r2";
import { hasAuthSessionCookie } from "../../../../lib/auth";
import { getAppContext, requirePhotographer } from "../../../../lib/request";

const VALID_VARIANTS = new Set<PhotoVariant>(["thumb", "web", "full"]);

/**
 * Private-by-default R2 media proxy.
 * Enforces Admin, Client, or Guest session authorization before streaming bytes from R2.
 */
export const GET: APIRoute = async (context) => {
  const galleryId = context.params.galleryId?.trim();
  const photoId = context.params.photoId?.trim();
  const rawVariant = context.params.variant?.trim() as PhotoVariant | undefined;

  if (!galleryId || !photoId || !rawVariant || !VALID_VARIANTS.has(rawVariant)) {
    return new Response("Not found", { status: 404 });
  }

  const { db, env, bucket } = await getAppContext(context);
  if (!bucket) {
    return new Response("Media bucket unavailable", { status: 503 });
  }

  const gallery = await db.query.galleries.findFirst({
    where: eq(galleries.id, galleryId),
  });
  if (!gallery) {
    return new Response("Not found", { status: 404 });
  }

  // Check Admin ownership first; otherwise verify signed gallery session cookie.
  // Skip Neon Auth when the request has no studio session cookie, except in
  // local `astro dev` where LOCAL_DEV_BYPASS_AUTH can authenticate without one.
  let isAdmin = false;
  let isStudioOwner = false;
  const maybeAdminRequest =
    Boolean(import.meta.env.DEV) ||
    hasAuthSessionCookie(context.request.headers.get("cookie"));
  if (maybeAdminRequest) {
    try {
      const auth = await requirePhotographer(context);
      if (auth.studio && auth.studio.id === gallery.studioId) {
        isStudioOwner = true;
        isAdmin = true;
      }
    } catch {
      isStudioOwner = false;
    }
  }

  // During guest preview, the owning photographer is treated as a guest.
  const previewAsGuest =
    isStudioOwner &&
    context.cookies.get(previewGuestCookieName(gallery.id))?.value === "1";
  isAdmin = isStudioOwner && !previewAsGuest;

  const cookieToken = context.cookies.get(gallerySessionCookieName(gallery.id))?.value;
  const session = await verifyGallerySessionToken(
    cookieToken,
    gallery.id,
    env.GALLERY_SESSION_SECRET,
  );

  const allowed = canAccessGalleryMedia({
    isAdmin,
    galleryStatus: gallery.status,
    privacyMode: gallery.privacyMode,
    requireGuestEmail: gallery.requireGuestEmail,
    session,
  });
  if (!allowed) {
    return new Response("Unauthorized", {
      status: 401,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const photo = await db.query.photos.findFirst({
    where: and(eq(photos.id, photoId), eq(photos.galleryId, gallery.id)),
  });
  if (!photo) {
    return new Response("Not found", { status: 404 });
  }

  // Enforce photo-level visibility rules per role.
  if (!isAdmin) {
    if (photo.hiddenByPhotographer) {
      return new Response("Not found", { status: 404 });
    }
    if (photo.hiddenByClient && session?.role !== "client") {
      return new Response("Not found", { status: 404 });
    }
    if (rawVariant === "full") {
      if (!gallery.allowFullResDownload) {
        return new Response("Full-resolution downloads disabled", { status: 403 });
      }
      if (gallery.downloadPinHash && session?.role !== "client" && !session?.pinVerified) {
        return new Response("Download PIN required", { status: 403 });
      }
    }
    if (rawVariant === "web" && context.url.searchParams.get("download") === "1") {
      if (!gallery.allowWebDownload) {
        return new Response("Web downloads disabled", { status: 403 });
      }
    }
  }

  const objectKey = photoObjectKey(photo.r2KeyPrefix, rawVariant);
  const object = await bucket.get(objectKey);
  if (!object?.body) {
    return new Response("Asset missing", { status: 404 });
  }

  const headers = new Headers();
  headers.set(
    "Content-Type",
    object.httpMetadata?.contentType ||
      photoVariantContentType(rawVariant, photo.mimeType),
  );
  headers.set("Content-Length", String(object.size));
  const cacheableStandardGallery =
    gallery.privacyMode === "standard" && !gallery.requireGuestEmail;
  headers.set(
    "Cache-Control",
    cacheableStandardGallery ? "private, max-age=86400" : "private, no-store",
  );
  if (object.etag) {
    headers.set("ETag", object.etag);
  }
  const isDownload = context.url.searchParams.get("download") === "1";
  if (isDownload) {
    if (session?.vid) {
      await recordVisitorDownload(db, gallery.id, session.vid);
    }
    const safeFilename = photo.filename.replace(/["\\\r\n]/g, "_");
    headers.set(
      "Content-Disposition",
      `attachment; filename="${safeFilename}"`,
    );
    headers.set("Cache-Control", "private, no-store");
  }

  return new Response(object.body, { status: 200, headers });
};
