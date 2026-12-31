import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { galleries, photos, scenes } from "../../../../../db/schema";
import { isDemoUserEmail } from "../../../../../lib/env";
import { invalidateGalleryMediaCache } from "../../../../../lib/media-cache";
import { photoObjectKey } from "../../../../../lib/r2";
import { requirePhotographer } from "../../../../../lib/request";

export const POST: APIRoute = async (context) => {
  const galleryId = context.params.id?.trim();
  const photoId = context.params.photoId?.trim();
  const { user, studio, db, env, bucket, kv } = await requirePhotographer(context);
  if (!user || !studio) {
    return context.redirect("/login");
  }
  if (!galleryId || !photoId) {
    return context.redirect("/app?error=gallery_not_found");
  }
  if (isDemoUserEmail(user.email, env)) {
    return context.redirect(`/app/galleries/${galleryId}?error=demo_readonly`);
  }

  const gallery = await db.query.galleries.findFirst({
    where: and(eq(galleries.id, galleryId), eq(galleries.studioId, studio.id)),
  });
  if (!gallery) {
    return context.redirect("/app?error=gallery_not_found");
  }

  const photo = await db.query.photos.findFirst({
    where: and(eq(photos.id, photoId), eq(photos.galleryId, gallery.id)),
  });
  if (!photo) {
    return context.redirect(`/app/galleries/${gallery.id}`);
  }

  const form = await context.request.formData();
  const action = String(form.get("action") ?? "");
  const returnTo = String(form.get("returnTo") ?? "").trim();
  const basePath = `/app/galleries/${gallery.id}`;
  let redirectTarget = basePath;
  if (returnTo.startsWith(basePath)) {
    try {
      const candidate = new URL(returnTo, "http://local");
      if (candidate.pathname === basePath) {
        redirectTarget = `${candidate.pathname}${candidate.search}`;
      }
    } catch {
      // Fall back to basePath
    }
  }

  if (action === "set_cover") {
    await db
      .update(galleries)
      .set({ coverPhotoId: photo.id, coverFocalX: 50, coverFocalY: 50, updatedAt: new Date() })
      .where(eq(galleries.id, gallery.id));
    return context.redirect(redirectTarget);
  }

  if (action === "set_cover_focal") {
    const rawX = String(form.get("focalX") ?? "").trim();
    const rawY = String(form.get("focalY") ?? "").trim();
    const focalX = Number(rawX);
    const focalY = Number(rawY);
    if (
      !rawX ||
      !rawY ||
      !Number.isFinite(focalX) ||
      !Number.isFinite(focalY) ||
      photo.id !== gallery.coverPhotoId
    ) {
      return context.redirect(redirectTarget);
    }
    const clampedX = Math.min(100, Math.max(0, Math.round(focalX)));
    const clampedY = Math.min(100, Math.max(0, Math.round(focalY)));
    await db
      .update(galleries)
      .set({ coverFocalX: clampedX, coverFocalY: clampedY, updatedAt: new Date() })
      .where(eq(galleries.id, gallery.id));
    return context.redirect(redirectTarget);
  }

  if (action === "toggle_hide") {
    await db
      .update(photos)
      .set({ hiddenByPhotographer: !photo.hiddenByPhotographer })
      .where(eq(photos.id, photo.id));
    await invalidateGalleryMediaCache(gallery.id, kv);
    return context.redirect(redirectTarget);
  }

  if (action === "move_scene") {
    const nextSceneId = String(form.get("sceneId") ?? "").trim() || null;
    if (nextSceneId) {
      const scene = await db.query.scenes.findFirst({
        where: and(eq(scenes.id, nextSceneId), eq(scenes.galleryId, gallery.id)),
        columns: { id: true },
      });
      if (!scene) {
        return context.redirect(redirectTarget);
      }
    }
    await db
      .update(photos)
      .set({ sceneId: nextSceneId })
      .where(eq(photos.id, photo.id));
    return context.redirect(redirectTarget);
  }

  if (action === "delete") {
    if (bucket) {
      await bucket
        .delete([
          photoObjectKey(photo.r2KeyPrefix, "thumb"),
          photoObjectKey(photo.r2KeyPrefix, "web"),
          photoObjectKey(photo.r2KeyPrefix, "full"),
        ])
        .catch((err) => {
          console.error("Failed to delete R2 objects for photo", photo.id, err);
        });
    }
    if (gallery.coverPhotoId === photo.id) {
      await db
        .update(galleries)
        .set({ coverPhotoId: null, updatedAt: new Date() })
        .where(eq(galleries.id, gallery.id));
    }
    await db.delete(photos).where(eq(photos.id, photo.id));
    await invalidateGalleryMediaCache(gallery.id, kv);
    return context.redirect(redirectTarget);
  }

  return context.redirect(redirectTarget);
};
