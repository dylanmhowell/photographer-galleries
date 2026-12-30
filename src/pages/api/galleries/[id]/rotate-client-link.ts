import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { galleries } from "../../../../db/schema";
import { isDemoUserEmail } from "../../../../lib/env";
import { createSecretToken } from "../../../../lib/id";
import { requirePhotographer } from "../../../../lib/request";
import { sha256Hex } from "../../../../lib/security";

export const POST: APIRoute = async (context) => {
  const galleryId = context.params.id?.trim();
  const { user, studio, db, env } = await requirePhotographer(context);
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

  const rawToken = createSecretToken();
  const tokenHash = await sha256Hex(rawToken);

  await db
    .update(galleries)
    .set({ clientAccessTokenHash: tokenHash, updatedAt: new Date() })
    .where(eq(galleries.id, gallery.id));

  const clientUrl = new URL(
    `/g/${encodeURIComponent(gallery.slug)}/client/${encodeURIComponent(rawToken)}`,
    env.APP_URL,
  ).toString();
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
