import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { galleries } from "../../../../db/schema";
import { previewGuestCookieName } from "../../../../lib/gallery-access";
import { requirePhotographer } from "../../../../lib/request";

/**
 * Set or clear the "preview as guest" cookie so the photographer can
 * see password/email gates while browsing a gallery as a visitor.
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
  const mode = String(form.get("mode") ?? "").trim();
  const cookieName = previewGuestCookieName(gallery.id);
  const isHttps = context.url.protocol === "https:";

  if (mode === "guest") {
    context.cookies.set(cookieName, "1", {
      path: "/",
      httpOnly: true,
      secure: isHttps,
      sameSite: "lax",
      maxAge: 60 * 60 * 2,
    });
    return context.redirect(`/g/${encodeURIComponent(gallery.slug)}`);
  }

  if (mode === "admin") {
    context.cookies.delete(cookieName, { path: "/" });
    return context.redirect(`/app/galleries/${gallery.id}`);
  }

  return context.redirect(`/app/galleries/${gallery.id}?error=invalid_gallery`);
};
