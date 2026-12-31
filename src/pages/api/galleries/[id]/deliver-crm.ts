import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { galleries } from "../../../../db/schema";
import { recoverClientAccessUrl } from "../../../../lib/client-link";
import {
  buildCrmWebhookPayload,
  deliverGalleryToCrm,
  resolveCrmWebhookConfig,
} from "../../../../lib/crm-webhook";
import { isDemoUserEmail } from "../../../../lib/env";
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

  const recoveredUrl = await recoverClientAccessUrl({
    slug: gallery.slug,
    clientAccessTokenEnc: gallery.clientAccessTokenEnc,
    appUrl: env.APP_URL,
    masterSecret: env.GALLERY_SESSION_SECRET,
  });

  const crmConfig = await resolveCrmWebhookConfig(studio, env);
  if (!crmConfig) {
    return context.redirect(
      `/app/galleries/${galleryId}?error=crm_not_configured`,
    );
  }

  if (!gallery.crmJobId && !gallery.clientEmail) {
    return context.redirect(
      `/app/galleries/${galleryId}?error=crm_missing_match`,
    );
  }

  const form = await context.request.formData();
  const notify = form.get("notify") === "on";
  const markCompleted = form.get("markCompleted") === "on";
  const requireFullPayment = form.get("requireFullPayment") === "on";
  const message = String(form.get("message") ?? "").trim().slice(0, 2000);
  const password = String(form.get("password") ?? "").trim().slice(0, 120);
  const downloadPin = String(form.get("downloadPin") ?? "").trim().slice(0, 64);

  const payload = buildCrmWebhookPayload({
    gallery,
    appUrl: env.APP_URL,
    clientUrl: recoveredUrl || undefined,
    password: password || undefined,
    downloadPin: downloadPin || undefined,
    message: message || undefined,
    requireFullPayment,
    notify,
    markCompleted,
  });

  const result = await deliverGalleryToCrm({
    url: crmConfig.url,
    secret: crmConfig.secret,
    payload,
  });

  if (!result.ok) {
    console.error("CRM delivery webhook failed:", result.error);
    return context.redirect(
      `/app/galleries/${galleryId}?error=crm_delivery_failed`,
    );
  }

  const now = new Date();
  await db
    .update(galleries)
    .set({
      status: gallery.status === "draft" ? "active" : gallery.status,
      deliveredAt: gallery.deliveredAt ?? now,
      crmDeliveredAt: now,
      crmJobId: result.jobId ?? gallery.crmJobId,
      updatedAt: now,
    })
    .where(eq(galleries.id, gallery.id));

  await invalidateGalleryMediaCache(gallery.id, kv);

  return context.redirect(`/app/galleries/${galleryId}?notice=crm_delivered`);
};
