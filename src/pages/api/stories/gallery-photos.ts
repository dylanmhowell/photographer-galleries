import type { APIRoute } from "astro";
import { and, asc, eq } from "drizzle-orm";
import { galleries, photos, scenes } from "../../../db/schema";
import { buildPhotoMediaUrls } from "../../../lib/r2";
import { requirePhotographer } from "../../../lib/request";

/**
 * Loads scenes and visible photos for a single studio gallery so the visual
 * blog story composer can switch between any gallery in the studio on demand.
 */
export const GET: APIRoute = async (context) => {
  const { user, studio, db, env } = await requirePhotographer(context);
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
        r2KeyPrefix: photos.r2KeyPrefix,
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

  const mediaNow = new Date();
  const signedPhotos = await Promise.all(
    galleryPhotos.map(async (p) => {
      const urls = await buildPhotoMediaUrls({
        env,
        galleryId: gallery.id,
        photoId: p.id,
        r2KeyPrefix: p.r2KeyPrefix,
        privacyMode: gallery.privacyMode,
        now: mediaNow,
      });
      return {
        id: p.id,
        galleryId: p.galleryId,
        sceneId: p.sceneId,
        filename: p.filename,
        width: p.width,
        height: p.height,
        altText: p.altText,
        hiddenByPhotographer: p.hiddenByPhotographer,
        thumbUrl: urls.thumbUrl,
        webUrl: urls.webUrl,
      };
    }),
  );

  return new Response(
    JSON.stringify({
      gallery,
      scenes: galleryScenes,
      photos: signedPhotos,
    }),
    {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    },
  );
};
