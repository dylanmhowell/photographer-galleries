import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { galleries } from "../../../../db/schema";
import { isDemoUserEmail } from "../../../../lib/env";
import { buildClientAccessUrl, mintClientAccessCredentials } from "../../../../lib/client-link";
import { invalidateGalleryMediaCache } from "../../../../lib/media-cache";
import { requirePhotographer } from "../../../../lib/request";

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

  const gallery = await db.query.galleries.findFirst({
    where: and(eq(galleries.id, galleryId), eq(galleries.studioId, studio.id)),
  });
  if (!gallery) {
    return context.redirect("/app?error=gallery_not_found");
  }

  const { rawToken, tokenHash, tokenEnc } = await mintClientAccessCredentials(env.GALLERY_SESSION_SECRET);

  await db
    .update(galleries)
    .set({ clientAccessTokenHash: tokenHash, clientAccessTokenEnc: tokenEnc, updatedAt: new Date() })
    .where(eq(galleries.id, gallery.id));

  await invalidateGalleryMediaCache(gallery.id, kv);

  const clientUrl = buildClientAccessUrl({ appUrl: env.APP_URL, slug: gallery.slug, rawToken });
  context.cookies.set(`pg_client_link_${gallery.id}`, clientUrl, {
    path: `/app/galleries/${gallery.id}`,
    httpOnly: true,
    secure: context.url.protocol === "https:",
    sameSite: "lax",
    maxAge: 120,
  });

  return context.redirect(
    `/app/galleries/${gallery.id}?notice=client_link_rotated`,
  );
};
