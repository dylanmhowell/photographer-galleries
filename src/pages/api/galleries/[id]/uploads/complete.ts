import type { APIRoute } from "astro";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { galleries, photos } from "../../../../../db/schema";
import { isDemoUserEmail } from "../../../../../lib/env";
import { invalidateGalleryMediaCache } from "../../../../../lib/media-cache";
import { normalizeOriginalImageContentType } from "../../../../../lib/r2";
import { requirePhotographer } from "../../../../../lib/request";

const completeSchema = z.object({
  photos: z
    .array(
      z.object({
        photoId: z.string().min(1).max(64),
        sceneId: z.string().min(1).max(64).nullable().optional(),
        filename: z.string().trim().min(1).max(255),
        mimeType: z.string().trim().max(80).nullable().optional(),
        r2KeyPrefix: z.string().min(1).max(400),
        width: z.number().int().min(1).max(50_000),
        height: z.number().int().min(1).max(50_000),
        fullBytes: z.number().int().min(1).max(200_000_000),
        fullCrc32: z.string().regex(/^[0-9a-f]{8}$/i),
        webBytes: z.number().int().min(1).max(50_000_000),
        webCrc32: z.string().regex(/^[0-9a-f]{8}$/i),
        thumbBytes: z.number().int().min(1).max(10_000_000),
        takenAt: z.iso.datetime().nullable().optional(),
      }),
    )
    .min(1)
    .max(50),
});

export const POST: APIRoute = async (context) => {
  const galleryId = context.params.id?.trim();
  const { user, studio, db, env, kv } = await requirePhotographer(context);
  if (!user || !studio) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  if (isDemoUserEmail(user.email, env)) {
    return Response.json({ ok: false, error: "Read-only demo" }, { status: 403 });
  }
  if (!galleryId) {
    return Response.json({ ok: false, error: "Missing gallery id" }, { status: 400 });
  }

  const gallery = await db.query.galleries.findFirst({
    where: and(eq(galleries.id, galleryId), eq(galleries.studioId, studio.id)),
  });
  if (!gallery) {
    return Response.json({ ok: false, error: "Gallery not found" }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await context.request.json();
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = completeSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { ok: false, error: "Invalid photo metadata", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const expectedPrefix = `studios/${studio.id}/galleries/${gallery.id}/`;
  for (const item of parsed.data.photos) {
    if (!item.r2KeyPrefix.startsWith(expectedPrefix)) {
      return Response.json(
        { ok: false, error: "Invalid R2 key prefix" },
        { status: 400 },
      );
    }
  }

  const maxSortRow = await db
    .select({ maxSort: sql<number>`coalesce(max(${photos.sortOrder}), -1)::int` })
    .from(photos)
    .where(eq(photos.galleryId, gallery.id));
  let nextSort = Number(maxSortRow[0]?.maxSort ?? -1) + 1;

  const rows = parsed.data.photos.map((p) => ({
    id: p.photoId,
    galleryId: gallery.id,
    sceneId: p.sceneId ?? null,
    filename: p.filename,
    r2KeyPrefix: p.r2KeyPrefix,
    mimeType: normalizeOriginalImageContentType(p.mimeType, p.filename),
    width: p.width,
    height: p.height,
    fullBytes: p.fullBytes,
    fullCrc32: p.fullCrc32.toLowerCase(),
    webBytes: p.webBytes,
    webCrc32: p.webCrc32.toLowerCase(),
    thumbBytes: p.thumbBytes,
    takenAt: p.takenAt ? new Date(p.takenAt) : null,
    sortOrder: nextSort++,
  }));

  await db.insert(photos).values(rows).onConflictDoNothing();

  if (!gallery.coverPhotoId && rows[0]) {
    await db
      .update(galleries)
      .set({ coverPhotoId: rows[0].id, updatedAt: new Date() })
      .where(eq(galleries.id, gallery.id));
  }

  await invalidateGalleryMediaCache(gallery.id, kv);

  return Response.json({ ok: true, count: rows.length });
};
