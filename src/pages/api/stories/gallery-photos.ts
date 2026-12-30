import type { APIRoute } from "astro";
import { and, asc, eq } from "drizzle-orm";
import { galleries, photos, scenes } from "../../../db/schema";
import { requirePhotographer } from "../../../lib/request";

/**
 * Loads scenes and visible photos for a single studio gallery so the visual
 * blog story composer can switch between any gallery in the studio on demand.
 */
export const GET: APIRoute = async (context) => {
  const { user, studio, db } = await requirePhotographer(context);
  if (!user || !studio) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const galleryId = context.url.searchParams.get("galleryId")?.trim();
  if (!galleryId) {
    return new Response(JSON.stringify({ error: "galleryId is required" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const gallery = await db.query.galleries.findFirst({
    where: and(eq(galleries.id, galleryId), eq(galleries.studioId, studio.id)),
    columns: {
      id: true,
      title: true,
      slug: true,
      privacyMode: true,
      coverPhotoId: true,
    },
  });
  if (!gallery) {
    return new Response(JSON.stringify({ error: "Gallery not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }

  const [galleryScenes, galleryPhotos] = await Promise.all([
    db
      .select({
        id: scenes.id,
        name: scenes.name,
      })
      .from(scenes)
      .where(eq(scenes.galleryId, gallery.id))
      .orderBy(asc(scenes.sortOrder), asc(scenes.createdAt)),
    db
      .select({
        id: photos.id,
        galleryId: photos.galleryId,
        sceneId: photos.sceneId,
        filename: photos.filename,
        width: photos.width,
        height: photos.height,
        altText: photos.altText,
        hiddenByPhotographer: photos.hiddenByPhotographer,
      })
      .from(photos)
      .where(
        and(
          eq(photos.galleryId, gallery.id),
          eq(photos.hiddenByPhotographer, false),
        ),
      )
      .orderBy(asc(photos.sortOrder), asc(photos.createdAt)),
  ]);

  return new Response(
    JSON.stringify({
      gallery,
      scenes: galleryScenes,
      photos: galleryPhotos,
    }),
    {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    },
  );
};
