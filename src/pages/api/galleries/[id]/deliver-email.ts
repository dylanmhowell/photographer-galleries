import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { galleries } from "../../../../db/schema";
import { normalizeEmail } from "../../../../lib/gallery-access";
import { recoverClientAccessUrl } from "../../../../lib/client-link";
import { sendGalleryDeliveryEmail } from "../../../../lib/email";
import { isDemoUserEmail } from "../../../../lib/env";
import { invalidateGalleryMediaCache } from "../../../../lib/media-cache";
import { requirePhotographer } from "../../../../lib/request";
import { resolveStudioName } from "../../../../lib/studio";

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

  const form = await context.request.formData();
  const to = String(form.get("to") ?? "").trim();
  const message = String(form.get("message") ?? "").trim().slice(0, 2000);
  const password = String(form.get("password") ?? "").trim().slice(0, 120);
  const downloadPin = String(form.get("downloadPin") ?? "").trim().slice(0, 64);

  const recipient = normalizeEmail(to) ?? normalizeEmail(gallery.clientEmail);
  if (!recipient) {
    return context.redirect(
      `/app/galleries/${galleryId}?error=email_missing_recipient`,
    );
  }

  const guestUrl = new URL(
    `/g/${encodeURIComponent(gallery.slug)}`,
    env.APP_URL,
  ).toString();

  const clientUrl = await recoverClientAccessUrl({
    slug: gallery.slug,
    clientAccessTokenEnc: gallery.clientAccessTokenEnc,
    appUrl: env.APP_URL,
    masterSecret: env.GALLERY_SESSION_SECRET,
  });

  const delivery = await sendGalleryDeliveryEmail({
    env,
    to: recipient,
    recipientName: gallery.clientName,
    galleryTitle: gallery.title,
    guestUrl,
    clientUrl: clientUrl || undefined,
    password: password || undefined,
    downloadPin: downloadPin || undefined,
    message: message || undefined,
    studioName: resolveStudioName(studio),
    studioContactEmail: studio.contactEmail,
  });

  if (!delivery.delivered) {
    return context.redirect(
      `/app/galleries/${galleryId}?error=email_delivery_failed`,
    );
  }

  const now = new Date();
  await db
    .update(galleries)
    .set({
      status: gallery.status === "draft" ? "active" : gallery.status,
      deliveredAt: gallery.deliveredAt ?? now,
      updatedAt: now,
    })
    .where(eq(galleries.id, gallery.id));

  await invalidateGalleryMediaCache(gallery.id, kv);

  return context.redirect(`/app/galleries/${galleryId}?notice=gallery_emailed`);
};
