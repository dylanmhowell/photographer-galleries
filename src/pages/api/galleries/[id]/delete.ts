import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { galleries, photos } from "../../../../db/schema";
import { isDemoUserEmail } from "../../../../lib/env";
import { invalidateGalleryMediaCache } from "../../../../lib/media-cache";
import { photoObjectKey } from "../../../../lib/r2";
import { requirePhotographer } from "../../../../lib/request";

export const POST: APIRoute = async (context) => {
  const galleryId = context.params.id?.trim();
  const { user, studio, db, env, bucket, kv } = await requirePhotographer(context);
  if (!user || !studio) {
    return context.redirect("/login");
  }
  if (!galleryId) {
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

  if (bucket) {
    const galleryPhotos = await db
      .select({ r2KeyPrefix: photos.r2KeyPrefix })
      .from(photos)
      .where(eq(photos.galleryId, gallery.id));

    const keys = galleryPhotos.flatMap((p) => [
      photoObjectKey(p.r2KeyPrefix, "thumb"),
      photoObjectKey(p.r2KeyPrefix, "web"),
      photoObjectKey(p.r2KeyPrefix, "full"),
    ]);

    // R2 delete accepts up to 1,000 keys per call.
    for (let i = 0; i < keys.length; i += 500) {
      await bucket.delete(keys.slice(i, i + 500)).catch((err) => {
        console.error("Failed to delete R2 objects during gallery delete", err);
      });
    }
  }

  await db.delete(galleries).where(eq(galleries.id, gallery.id));
  await invalidateGalleryMediaCache(gallery.id, kv);
  return context.redirect("/app?notice=gallery_deleted");
};
