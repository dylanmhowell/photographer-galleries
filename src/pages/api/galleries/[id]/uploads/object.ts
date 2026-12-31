import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { galleries } from "../../../../../db/schema";
import { isDemoUserEmail } from "../../../../../lib/env";
import {
  maxUploadBytesForObjectKey,
  ORIGINAL_IMAGE_CONTENT_TYPES,
  verifyWorkerUploadToken,
} from "../../../../../lib/r2";
import { requirePhotographer } from "../../../../../lib/request";

const ALLOWED_CONTENT_TYPES = new Set<string>(ORIGINAL_IMAGE_CONTENT_TYPES);

/**
 * Zero-config Worker R2 binding upload target used when direct S3 presigned
 * credentials aren't configured. Verifies both admin session and HMAC token.
 */
export const PUT: APIRoute = async (context) => {
  const galleryId = context.params.id?.trim();
  const { user, studio, db, env, bucket } = await requirePhotographer(context);
  if (!user || !studio) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  if (isDemoUserEmail(user.email, env)) {
    return Response.json({ ok: false, error: "Read-only demo" }, { status: 403 });
  }
  if (!galleryId || !bucket) {
    return Response.json(
      { ok: false, error: "R2 bucket binding unavailable" },
      { status: 503 },
    );
  }

  const gallery = await db.query.galleries.findFirst({
    where: and(eq(galleries.id, galleryId), eq(galleries.studioId, studio.id)),
    columns: { id: true, studioId: true },
  });
  if (!gallery) {
    return Response.json({ ok: false, error: "Gallery not found" }, { status: 404 });
  }

  const key = context.url.searchParams.get("key") ?? "";
  const contentType = context.url.searchParams.get("ct") ?? "";
  const exp = Number.parseInt(context.url.searchParams.get("exp") ?? "0", 10);
  const sig = context.url.searchParams.get("sig") ?? "";

  const expectedPrefix = `studios/${studio.id}/galleries/${gallery.id}/`;
  const keySegments = key.split("/");
  if (
    !key.startsWith(expectedPrefix) ||
    keySegments.includes("..") ||
    keySegments.includes(".") ||
    !ALLOWED_CONTENT_TYPES.has(contentType)
  ) {
    return Response.json({ ok: false, error: "Invalid upload target" }, { status: 400 });
  }

  const valid = await verifyWorkerUploadToken({
    galleryId: gallery.id,
    key,
    contentType,
    exp,
    sig,
    secret: env.GALLERY_SESSION_SECRET,
  });
  if (!valid) {
    return Response.json(
      { ok: false, error: "Invalid or expired upload signature" },
      { status: 403 },
    );
  }

  if (!context.request.body) {
    return Response.json({ ok: false, error: "Empty upload body" }, { status: 400 });
  }

  const maxBytes = maxUploadBytesForObjectKey(key);
  const contentLengthHeader = context.request.headers.get("content-length");
  const contentLength = contentLengthHeader
    ? Number.parseInt(contentLengthHeader, 10)
    : Number.NaN;
  if (!Number.isFinite(contentLength) || contentLength <= 0) {
    return Response.json(
      { ok: false, error: "Content-Length required" },
      { status: 411 },
    );
  }
  if (contentLength > maxBytes) {
    return Response.json(
      { ok: false, error: "Upload exceeds size limit" },
      { status: 413 },
    );
  }

  await bucket.put(key, context.request.body, {
    httpMetadata: { contentType },
  });

  return Response.json({ ok: true, key });
};
