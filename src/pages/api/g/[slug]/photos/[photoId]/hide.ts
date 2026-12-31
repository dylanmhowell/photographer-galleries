import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { photos } from "../../../../../../db/schema";
import {
  findGalleryBySlug,
  resolveGalleryViewer,
} from "../../../../../../lib/gallery-access";
import { isDemoLoginEnabled } from "../../../../../../lib/env";
import { invalidateGalleryMediaCache } from "../../../../../../lib/media-cache";
import { getAppContext } from "../../../../../../lib/request";

/**
 * Toggle `photos.hiddenByClient` for a photo.
 * Permitted only for Admin or a verified Client session when `clientCanHidePhotos` is enabled.
 * Guests are always forbidden.
 */
export const POST: APIRoute = async (context) => {
  const slug = context.params.slug?.trim();
  const photoId = context.params.photoId?.trim();
  if (!slug || !photoId) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  const { db, env, kv } = await getAppContext(context);
  if (isDemoLoginEnabled(env)) {
    return Response.json({ error: "demo_readonly" }, { status: 403 });
  }
  const gallery = await findGalleryBySlug(db, slug);
  if (!gallery) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  const viewer = await resolveGalleryViewer(
    context,
    gallery,
    env.GALLERY_SESSION_SECRET,
  );
  if (!viewer.canAccess) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const canHide =
    viewer.isAdmin ||
    (viewer.effectiveRole === "client" && gallery.clientCanHidePhotos);
  if (!canHide) {
    return Response.json({ error: "forbidden" }, { status: 403 });
  }

  const photo = await db.query.photos.findFirst({
    where: and(eq(photos.id, photoId), eq(photos.galleryId, gallery.id)),
  });
  if (!photo || (!viewer.isAdmin && photo.hiddenByPhotographer)) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  const body = (await context.request.json().catch(() => ({}))) as {
    hidden?: unknown;
  };
  const nextHidden =
    typeof body.hidden === "boolean" ? body.hidden : !photo.hiddenByClient;

  await db
    .update(photos)
    .set({ hiddenByClient: nextHidden })
    .where(eq(photos.id, photo.id));

  await invalidateGalleryMediaCache(gallery.id, kv);

  return Response.json({
    ok: true,
    photoId: photo.id,
    hiddenByClient: nextHidden,
  });
};
