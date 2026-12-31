import type { APIRoute } from "astro";
import { and, eq, inArray } from "drizzle-orm";
import { photos } from "../../../../../db/schema";
import {
  computeAnalyticsSessionKey,
  dedupePhotoIdBatch,
  recordPhotoViewEvents,
} from "../../../../../lib/analytics";
import {
  canRoleViewPhoto,
  findGalleryBySlug,
  resolveGalleryViewer,
} from "../../../../../lib/gallery-access";
import { getAppContext } from "../../../../../lib/request";
import { checkRateLimit, getClientIp } from "../../../../../lib/security";

/**
 * Record batched lightbox photo view events for an active gallery.
 * Automatically ignores studio owners (including Client/Guest preview modes)
 * and verifies that every photo belongs to the gallery and is visible to the viewer.
 */
export const POST: APIRoute = async (context) => {
  const slug = context.params.slug?.trim();
  if (!slug) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  const { db, env } = await getAppContext(context);
  const gallery = await findGalleryBySlug(db, slug);
  if (!gallery || gallery.status !== "active") {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  const viewer = await resolveGalleryViewer(
    context,
    gallery,
    env.GALLERY_SESSION_SECRET,
  );
  if (!viewer.canAccess || !viewer.effectiveRole) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  // Never pollute client/guest analytics with the photographer's own views or preview modes.
  if (viewer.isStudioOwner) {
    return Response.json({ ok: true, recorded: 0, skipped: "studio_owner" });
  }

  const ip = getClientIp(context.request);
  // Use in-isolate rate limiting so high-frequency lightbox view flushes never burn KV writes.
  const rate = checkRateLimit(
    `gallery-analytics-view:${gallery.id}:${ip}`,
    120,
    15 * 60 * 1000,
  );
  if (!rate.allowed) {
    return Response.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSeconds) },
      },
    );
  }

  const rawBody = (await context.request.json().catch(() => null)) as {
    photoId?: unknown;
    photoIds?: unknown;
  } | null;

  const candidateIds = Array.isArray(rawBody?.photoIds)
    ? dedupePhotoIdBatch(rawBody.photoIds)
    : typeof rawBody?.photoId === "string"
      ? dedupePhotoIdBatch([rawBody.photoId])
      : [];

  if (candidateIds.length === 0) {
    return Response.json({ ok: true, recorded: 0 });
  }

  const matchingPhotos = await db
    .select({
      id: photos.id,
      hiddenByPhotographer: photos.hiddenByPhotographer,
      hiddenByClient: photos.hiddenByClient,
    })
    .from(photos)
    .where(
      and(eq(photos.galleryId, gallery.id), inArray(photos.id, candidateIds)),
    );

  const visiblePhotoIds = matchingPhotos
    .filter((p) => canRoleViewPhoto(p, viewer.effectiveRole!))
    .map((p) => p.id);

  if (visiblePhotoIds.length === 0) {
    return Response.json({ ok: true, recorded: 0 });
  }

  const sessionKey = await computeAnalyticsSessionKey({
    galleryId: gallery.id,
    ip,
    userAgent: context.request.headers.get("user-agent"),
    secret: env.GALLERY_SESSION_SECRET,
  });

  const actorRole = viewer.effectiveRole === "client" ? "client" : "guest";
  const result = await recordPhotoViewEvents(db, {
    studioId: gallery.studioId,
    galleryId: gallery.id,
    photoIds: visiblePhotoIds,
    visitorId: viewer.session?.vid ?? null,
    actorRole,
    sessionKey,
  });

  return Response.json(
    { ok: true, recorded: result.recorded },
    { headers: { "Cache-Control": "private, no-store" } },
  );
};
