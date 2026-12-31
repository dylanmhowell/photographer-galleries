import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { galleries } from "../../../../db/schema";
import {
  archiveGalleryNow,
  restoreAndExtendGallery,
} from "../../../../lib/archival";
import { isDemoUserEmail } from "../../../../lib/env";
import { invalidateGalleryMediaCache } from "../../../../lib/media-cache";
import { requirePhotographer } from "../../../../lib/request";

/**
 * Manual photographer archival lifecycle actions from `/app/galleries/[id]`:
 * - `archive_now`: archive gallery & transition R2 objects to Infrequent Access
 * - `restore_extend`: restore gallery to active, extend expiry by 12 months, and restore R2 to Standard
 */
export const POST: APIRoute = async (context) => {
  const galleryId = context.params.id?.trim();
  const { user, studio, db, env, kv } = await requirePhotographer(context);
  if (!user || !studio) {
    return context.redirect("/login");
  }
  if (!galleryId) {
    return context.redirect("/app?error=gallery_not_found");
  }
  if (isDemoUserEmail(user.email, env)) {
    return context.redirect(`/app/galleries/${galleryId}?error=demo_readonly`);
  }

  const existing = await db.query.galleries.findFirst({
    where: and(eq(galleries.id, galleryId), eq(galleries.studioId, studio.id)),
  });
  if (!existing) {
    return context.redirect("/app?error=gallery_not_found");
  }

  const form = await context.request.formData();
  const action = String(form.get("action") ?? "").trim();

  if (action === "archive_now") {
    const result = await archiveGalleryNow(db, env, existing);
    await invalidateGalleryMediaCache(existing.id, kv);
    const notice =
      !result.r2.configured && result.r2.skipped > 0
        ? "gallery_archived_r2_skipped"
        : "gallery_archived";
    return context.redirect(`/app/galleries/${galleryId}?notice=${notice}`);
  }

  if (action === "restore_extend") {
    const result = await restoreAndExtendGallery(db, env, existing, {
      extendMonths: 12,
      restoreStorage: true,
    });
    await invalidateGalleryMediaCache(existing.id, kv);
    const notice =
      result.r2 && !result.r2.configured && result.r2.skipped > 0
        ? "gallery_restored_r2_skipped"
        : "gallery_restored";
    return context.redirect(`/app/galleries/${galleryId}?notice=${notice}`);
  }

  return context.redirect(
    `/app/galleries/${galleryId}?error=invalid_lifecycle_action`,
  );
};
