import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { galleries } from "../../../../db/schema";
import { previewGuestCookieName } from "../../../../lib/gallery-access";
import { requirePhotographer } from "../../../../lib/request";

/**
 * Set or clear the gallery preview mode cookie so the owning photographer can
 * preview a gallery as a Guest (gates + guest visibility) or as a Client
 * (client access controls + no guest download PIN), or return to Admin view.
 */
export const POST: APIRoute = async (context) => {
  const galleryId = context.params.id?.trim();
  const { user, studio, db } = await requirePhotographer(context);
  if (!user || !studio) {
    return context.redirect("/login");
  }
  if (!galleryId) {
    return context.redirect("/app?error=gallery_not_found");
  }

  const gallery = await db.query.galleries.findFirst({
    where: and(eq(galleries.id, galleryId), eq(galleries.studioId, studio.id)),
  });
  if (!gallery) {
    return context.redirect("/app?error=gallery_not_found");
  }

  const form = await context.request.formData();
  const mode = String(form.get("mode") ?? "").trim().toLowerCase();
  const stayOnGallery = String(form.get("stay") ?? "").trim() === "1";
  const cookieName = previewGuestCookieName(gallery.id);
  const isHttps = context.url.protocol === "https:";
  const galleryPath = `/g/${encodeURIComponent(gallery.slug)}`;

  if (mode === "guest" || mode === "client") {
    context.cookies.set(cookieName, mode, {
      path: "/",
      httpOnly: true,
      secure: isHttps,
      sameSite: "lax",
      maxAge: 60 * 60 * 2,
    });
    return context.redirect(galleryPath);
  }

  if (mode === "admin") {
    context.cookies.delete(cookieName, {
      path: "/",
      httpOnly: true,
      secure: isHttps,
      sameSite: "lax",
    });
    return context.redirect(
      stayOnGallery ? galleryPath : `/app/galleries/${gallery.id}`,
    );
  }

  return context.redirect(`/app/galleries/${gallery.id}?error=invalid_gallery`);
};
