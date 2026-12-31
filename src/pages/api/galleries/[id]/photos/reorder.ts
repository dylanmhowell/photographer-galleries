import type { APIRoute } from "astro";
import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { galleries, photos } from "../../../../../db/schema";
import { isDemoUserEmail } from "../../../../../lib/env";
import { computeReorderedPhotoIds } from "../../../../../lib/gallery-order";
import { requirePhotographer } from "../../../../../lib/request";

const PHOTO_REORDER_BATCH_SIZE = 400;

const reorderSchema = z.object({
  photoIds: z.array(z.string().trim().min(1).max(64)).min(1).max(5000),
  /** Optional scope: `"all"`, `"unassigned"`, or a specific scene/folder ID. */
  sceneFilter: z.string().trim().max(64).optional().default("all"),
});

export const POST: APIRoute = async (context) => {
  const galleryId = context.params.id?.trim();
  const { user, studio, db, env } = await requirePhotographer(context);
  if (!user || !studio) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  if (!galleryId) {
    return Response.json(
      { ok: false, error: "gallery_not_found" },
      { status: 404 },
    );
  }
  if (isDemoUserEmail(user.email, env)) {
    return Response.json(
      { ok: false, error: "demo_readonly" },
      { status: 403 },
    );
  }

  const gallery = await db.query.galleries.findFirst({
    where: and(eq(galleries.id, galleryId), eq(galleries.studioId, studio.id)),
    columns: { id: true },
  });
  if (!gallery) {
    return Response.json(
      { ok: false, error: "gallery_not_found" },
      { status: 404 },
    );
  }

  const rawBody = await context.request.json().catch(() => null);
  const parsed = reorderSchema.safeParse(rawBody);
  if (!parsed.success) {
    return Response.json(
      { ok: false, error: "invalid_request" },
      { status: 400 },
    );
  }

  const galleryPhotos = await db
    .select({
      id: photos.id,
      sceneId: photos.sceneId,
    })
    .from(photos)
    .where(eq(photos.galleryId, gallery.id))
    .orderBy(asc(photos.sortOrder), asc(photos.createdAt));

  if (galleryPhotos.length === 0) {
    return Response.json({ ok: true, updatedCount: 0 });
  }

  const allIds = galleryPhotos.map((p) => p.id);
  const { sceneFilter, photoIds } = parsed.data;
  let subsetMemberIds: Set<string> | undefined;

  if (sceneFilter === "unassigned") {
    subsetMemberIds = new Set(
      galleryPhotos.filter((p) => !p.sceneId).map((p) => p.id),
    );
  } else if (sceneFilter && sceneFilter !== "all") {
    subsetMemberIds = new Set(
      galleryPhotos.filter((p) => p.sceneId === sceneFilter).map((p) => p.id),
    );
  }

  const reorderedIds = computeReorderedPhotoIds(
    allIds,
    photoIds,
    subsetMemberIds,
  );

  for (
    let offset = 0;
    offset < reorderedIds.length;
    offset += PHOTO_REORDER_BATCH_SIZE
  ) {
    const slice = reorderedIds.slice(offset, offset + PHOTO_REORDER_BATCH_SIZE);
    const chunks: SQL[] = [sql`case ${photos.id}`];
    for (let i = 0; i < slice.length; i += 1) {
      chunks.push(sql`when ${slice[i]!} then ${offset + i}::int`);
    }
    chunks.push(sql`else ${photos.sortOrder} end`);

    await db
      .update(photos)
      .set({
        sortOrder: sql.join(chunks, sql.raw(" ")),
      })
      .where(and(eq(photos.galleryId, gallery.id), inArray(photos.id, slice)));
  }

  return Response.json({
    ok: true,
    updatedCount: reorderedIds.length,
  });
};
