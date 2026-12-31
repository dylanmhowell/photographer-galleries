import type { APIRoute } from "astro";
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  favoriteItems,
  favoriteLists,
  galleries,
  galleryVisitors,
  photos,
  scenes,
} from "../../../../../db/schema";
import {
  buildPhotoR2DeleteBatches,
  bulkPhotoActionSchema,
  deduplicateIds,
} from "../../../../../lib/bulk-photos";
import { isDemoUserEmail } from "../../../../../lib/env";
import { invalidateGalleryMediaCache } from "../../../../../lib/media-cache";
import {
  fallbackClientVisitorEmail,
  normalizeEmail,
} from "../../../../../lib/gallery-access";
import { createId } from "../../../../../lib/id";
import { requirePhotographer } from "../../../../../lib/request";

export const POST: APIRoute = async (context) => {
  const galleryId = context.params.id?.trim();
  const { user, studio, db, env, bucket, kv } = await requirePhotographer(context);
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
  });
  if (!gallery) {
    return Response.json(
      { ok: false, error: "gallery_not_found" },
      { status: 404 },
    );
  }

  const rawBody = await context.request.json().catch(() => null);
  const parsed = bulkPhotoActionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return Response.json(
      { ok: false, error: "invalid_request" },
      { status: 400 },
    );
  }

  const data = parsed.data;
  const requestedIds = deduplicateIds(data.photoIds);
  if (requestedIds.length === 0) {
    return Response.json(
      { ok: false, error: "no_photos_selected" },
      { status: 400 },
    );
  }

  const matchedPhotos = await db
    .select({
      id: photos.id,
      r2KeyPrefix: photos.r2KeyPrefix,
    })
    .from(photos)
    .where(
      and(eq(photos.galleryId, gallery.id), inArray(photos.id, requestedIds)),
    );

  if (matchedPhotos.length === 0) {
    return Response.json(
      { ok: false, error: "no_matching_photos" },
      { status: 404 },
    );
  }

  const matchedIds = matchedPhotos.map((p) => p.id);

  if (data.action === "move_scene") {
    const nextSceneId = data.sceneId?.trim() || null;
    if (nextSceneId) {
      const targetScene = await db.query.scenes.findFirst({
        where: and(eq(scenes.id, nextSceneId), eq(scenes.galleryId, gallery.id)),
        columns: { id: true },
      });
      if (!targetScene) {
        return Response.json(
          { ok: false, error: "folder_not_found" },
          { status: 404 },
        );
      }
    }

    await db
      .update(photos)
      .set({ sceneId: nextSceneId })
      .where(
        and(eq(photos.galleryId, gallery.id), inArray(photos.id, matchedIds)),
      );

    return Response.json({
      ok: true,
      action: "move_scene",
      affectedCount: matchedIds.length,
      sceneId: nextSceneId,
      notice: "photos_moved",
    });
  }

  if (data.action === "delete") {
    if (bucket) {
      const batches = buildPhotoR2DeleteBatches(
        matchedPhotos.map((p) => p.r2KeyPrefix),
      );
      for (const batch of batches) {
        await bucket.delete(batch).catch((err) => {
          console.error(
            "Failed to delete R2 objects in bulk for gallery",
            gallery.id,
            err,
          );
        });
      }
    }

    if (gallery.coverPhotoId && matchedIds.includes(gallery.coverPhotoId)) {
      await db
        .update(galleries)
        .set({ coverPhotoId: null, updatedAt: new Date() })
        .where(eq(galleries.id, gallery.id));
    }

    await db
      .delete(photos)
      .where(
        and(eq(photos.galleryId, gallery.id), inArray(photos.id, matchedIds)),
      );

    await invalidateGalleryMediaCache(gallery.id, kv);

    return Response.json({
      ok: true,
      action: "delete",
      affectedCount: matchedIds.length,
      notice: "photos_deleted",
    });
  }

  if (data.action === "favorite") {
    const requestedListId = data.listId?.trim() || "";
    let targetList = requestedListId
      ? await db.query.favoriteLists.findFirst({
          where: and(
            eq(favoriteLists.id, requestedListId),
            eq(favoriteLists.galleryId, gallery.id),
          ),
        })
      : undefined;

    if (requestedListId && !targetList) {
      return Response.json(
        { ok: false, error: "list_not_found" },
        { status: 404 },
      );
    }

    if (!targetList) {
      const adminEmail =
        normalizeEmail(user.email) ??
        normalizeEmail(studio.contactEmail) ??
        fallbackClientVisitorEmail(gallery.id);
      const adminName =
        studio.photographerName?.trim() ||
        user.name?.trim() ||
        studio.name ||
        "Studio Admin";

      let adminVisitor = await db.query.galleryVisitors.findFirst({
        where: and(
          eq(galleryVisitors.galleryId, gallery.id),
          eq(galleryVisitors.email, adminEmail),
        ),
        columns: { id: true },
      });

      if (!adminVisitor) {
        const now = new Date();
        const [createdVisitor] = await db
          .insert(galleryVisitors)
          .values({
            id: createId(),
            galleryId: gallery.id,
            email: adminEmail,
            name: adminName.slice(0, 120),
            role: "client",
            viewCount: 0,
            firstViewedAt: now,
            lastViewedAt: now,
          })
          .returning({ id: galleryVisitors.id });
        adminVisitor = createdVisitor;
      }

      targetList = await db.query.favoriteLists.findFirst({
        where: and(
          eq(favoriteLists.galleryId, gallery.id),
          eq(favoriteLists.visitorId, adminVisitor!.id),
        ),
        orderBy: asc(favoriteLists.createdAt),
      });

      if (!targetList) {
        const now = new Date();
        const [createdList] = await db
          .insert(favoriteLists)
          .values({
            id: createId(),
            galleryId: gallery.id,
            visitorId: adminVisitor!.id,
            name: "Favorites",
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        targetList = createdList;
      }
    }

    const now = new Date();
    await db
      .insert(favoriteItems)
      .values(
        matchedIds.map((photoId) => ({
          id: createId(),
          listId: targetList!.id,
          photoId,
          createdAt: now,
        })),
      )
      .onConflictDoNothing();

    await db
      .update(favoriteLists)
      .set({ updatedAt: now })
      .where(eq(favoriteLists.id, targetList!.id));

    return Response.json({
      ok: true,
      action: "favorite",
      affectedCount: matchedIds.length,
      listId: targetList!.id,
      listName: targetList!.name,
      notice: "photos_favorited",
    });
  }

  // action === "unfavorite"
  const requestedListId = data.listId?.trim() || "";
  if (requestedListId) {
    const targetList = await db.query.favoriteLists.findFirst({
      where: and(
        eq(favoriteLists.id, requestedListId),
        eq(favoriteLists.galleryId, gallery.id),
      ),
      columns: { id: true },
    });
    if (!targetList) {
      return Response.json(
        { ok: false, error: "list_not_found" },
        { status: 404 },
      );
    }

    await db
      .delete(favoriteItems)
      .where(
        and(
          eq(favoriteItems.listId, targetList.id),
          inArray(favoriteItems.photoId, matchedIds),
        ),
      );
    await db
      .update(favoriteLists)
      .set({ updatedAt: new Date() })
      .where(eq(favoriteLists.id, targetList.id));
  } else {
    const galleryListIds = await db
      .select({ id: favoriteLists.id })
      .from(favoriteLists)
      .where(eq(favoriteLists.galleryId, gallery.id));
    if (galleryListIds.length > 0) {
      await db
        .delete(favoriteItems)
        .where(
          and(
            inArray(
              favoriteItems.listId,
              galleryListIds.map((l) => l.id),
            ),
            inArray(favoriteItems.photoId, matchedIds),
          ),
        );
    }
  }

  return Response.json({
    ok: true,
    action: "unfavorite",
    affectedCount: matchedIds.length,
    notice: "photos_unfavorited",
  });
};
