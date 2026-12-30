import type { APIRoute } from "astro";
import { and, eq, isNotNull, lte } from "drizzle-orm";
import { galleries, galleryVisitors } from "../../../db/schema";
import {
  archiveGalleryNow,
  collectExpiryReminderRecipients,
  evaluateGalleryLifecycle,
  REMINDER_30_DAYS_MS,
  verifyBearerSecret,
} from "../../../lib/archival";
import { sendGalleryExpiryReminderEmail } from "../../../lib/email";
import { formatCentsAsAnnualPrice } from "../../../lib/gallery-access";
import { getAppContext } from "../../../lib/request";
import { resolveStudioName } from "../../../lib/studio";

/**
 * Daily archival lifecycle cron endpoint.
 * Protected by `Authorization: Bearer <CRON_SECRET>` (CSRF-exempt in middleware).
 *
 * 1. Sends idempotent 30-day and 7-day expiration reminder emails.
 * 2. Transitions expired active galleries (`expiresAt <= now`) to `archived`
 *    and moves their R2 objects to `STANDARD_IA` when R2 S3 credentials are configured.
 */
export const POST: APIRoute = async (context) => {
  const { db, env } = await getAppContext(context);

  const auth = await verifyBearerSecret(context.request, env.CRON_SECRET);
  if (!auth.ok) {
    return Response.json(
      { ok: false, error: auth.error },
      { status: auth.status, headers: { "Cache-Control": "no-store" } },
    );
  }

  const now = new Date();
  const windowCutoff = new Date(now.getTime() + REMINDER_30_DAYS_MS);

  const candidates = await db.query.galleries.findMany({
    where: and(
      eq(galleries.status, "active"),
      isNotNull(galleries.expiresAt),
      lte(galleries.expiresAt, windowCutoff),
    ),
    with: {
      studio: true,
    },
  });

  const reminders30d = { galleries: 0, emailsSent: 0, emailsFailed: 0 };
  const reminders7d = { galleries: 0, emailsSent: 0, emailsFailed: 0 };
  const archived: Array<{
    galleryId: string;
    slug: string;
    storageClass: string;
    r2Configured: boolean;
    r2Succeeded: number;
    r2Failed: number;
    r2Skipped: number;
  }> = [];

  for (const gallery of candidates) {
    const decision = evaluateGalleryLifecycle(gallery, now);
    if (decision.action === "none") continue;

    if (decision.action === "archive") {
      const result = await archiveGalleryNow(db, env, gallery, { now });
      archived.push({
        galleryId: result.galleryId,
        slug: result.slug,
        storageClass: result.storageClass,
        r2Configured: result.r2.configured,
        r2Succeeded: result.r2.succeeded,
        r2Failed: result.r2.failed,
        r2Skipped: result.r2.skipped,
      });
      continue;
    }

    const daysRemaining: 30 | 7 = decision.action === "remind_7d" ? 7 : 30;
    const stats = daysRemaining === 7 ? reminders7d : reminders30d;

    const visitors = await db
      .select({
        email: galleryVisitors.email,
        name: galleryVisitors.name,
        notifyOnExpiry: galleryVisitors.notifyOnExpiry,
      })
      .from(galleryVisitors)
      .where(
        and(
          eq(galleryVisitors.galleryId, gallery.id),
          eq(galleryVisitors.notifyOnExpiry, true),
        ),
      );

    const recipients = collectExpiryReminderRecipients({
      clientEmail: gallery.clientEmail,
      clientName: gallery.clientName,
      visitors,
    });

    const studioName = resolveStudioName(gallery.studio);
    const renewalPriceLabel = formatCentsAsAnnualPrice(
      gallery.studio.archiveRenewalPriceCents,
    );
    const galleryUrl = new URL(
      `/g/${encodeURIComponent(gallery.slug)}`,
      env.APP_URL,
    ).toString();

    let sentForGallery = 0;
    let failedForGallery = 0;

    for (const recipient of recipients) {
      const delivery = await sendGalleryExpiryReminderEmail({
        env,
        to: recipient.email,
        recipientName: recipient.name,
        daysRemaining,
        galleryTitle: gallery.title,
        galleryUrl,
        expiresAt: gallery.expiresAt!,
        studioName,
        studioContactEmail: gallery.studio.contactEmail,
        renewalPriceLabel,
      });
      if (delivery.delivered) {
        sentForGallery += 1;
      } else {
        failedForGallery += 1;
      }
    }

    // Stamp reminder timestamp only when there were no recipients or at least one delivery succeeded,
    // so transient Resend errors retry cleanly on the next run.
    if (recipients.length === 0 || sentForGallery > 0) {
      await db
        .update(galleries)
        .set(
          daysRemaining === 7
            ? {
                expiryReminder7SentAt: now,
                expiryReminder30SentAt: gallery.expiryReminder30SentAt ?? now,
                updatedAt: now,
              }
            : {
                expiryReminder30SentAt: now,
                updatedAt: now,
              },
        )
        .where(eq(galleries.id, gallery.id));

      stats.galleries += 1;
    }

    stats.emailsSent += sentForGallery;
    stats.emailsFailed += failedForGallery;
  }

  return Response.json(
    {
      ok: true,
      ranAt: now.toISOString(),
      checkedGalleries: candidates.length,
      reminders30d,
      reminders7d,
      archived,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
};
