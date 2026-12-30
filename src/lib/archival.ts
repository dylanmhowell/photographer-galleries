import { and, eq, isNotNull, lte } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db";
import { galleries, galleryVisitors, photos, type Gallery } from "../db/schema";
import { sendGalleryExpiryReminderEmail } from "./email";
import type { AppEnv } from "./env";
import { addMonths } from "./galleries";
import {
  formatCentsAsAnnualPrice,
  isSyntheticVisitorEmail,
  normalizeEmail,
} from "./gallery-access";
import {
  transitionGalleryR2StorageClass,
  type DbStorageClass,
  type R2StorageTransitionResult,
} from "./r2";
import { timingSafeEqual } from "./security";
import { resolveStudioName } from "./studio";

export const REMINDER_30_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
export const REMINDER_7_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export type BearerAuthResult =
  | { ok: true }
  | { ok: false; status: 401 | 503; error: "not_configured" | "unauthorized" };

/**
 * Constant-time `Authorization: Bearer <secret>` verifier for cron & inbound webhook routes.
 * Returns 503 when the server secret is unset, 401 when missing or mismatched.
 */
export async function verifyBearerSecret(
  request: Request,
  configuredSecret: string | undefined,
): Promise<BearerAuthResult> {
  const expected = configuredSecret?.trim();
  if (!expected) {
    return { ok: false, status: 503, error: "not_configured" };
  }

  const header = request.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  const provided = match?.[1]?.trim() ?? "";
  if (!provided) {
    return { ok: false, status: 401, error: "unauthorized" };
  }

  const matched = await timingSafeEqual(provided, expected);
  if (!matched) {
    return { ok: false, status: 401, error: "unauthorized" };
  }

  return { ok: true };
}

export type GalleryLifecycleAction =
  | { action: "none" }
  | { action: "remind_30d" }
  | { action: "remind_7d" }
  | { action: "archive" };

/**
 * Pure lifecycle decision helper for the daily archival cron.
 * - Expired active galleries (`expiresAt <= now`) archive immediately.
 * - Galleries within 7 days of expiry send the 7-day reminder once (taking priority over 30d).
 * - Galleries within 30 days of expiry send the 30-day reminder once.
 */
export function evaluateGalleryLifecycle(
  gallery: Pick<
    Gallery,
    "status" | "expiresAt" | "expiryReminder30SentAt" | "expiryReminder7SentAt"
  >,
  now: Date = new Date(),
): GalleryLifecycleAction {
  if (gallery.status !== "active" || !gallery.expiresAt) {
    return { action: "none" };
  }

  const nowMs = now.getTime();
  const expiresMs = gallery.expiresAt.getTime();

  if (expiresMs <= nowMs) {
    return { action: "archive" };
  }

  if (expiresMs <= nowMs + REMINDER_7_DAYS_MS) {
    return gallery.expiryReminder7SentAt
      ? { action: "none" }
      : { action: "remind_7d" };
  }

  if (expiresMs <= nowMs + REMINDER_30_DAYS_MS) {
    return gallery.expiryReminder30SentAt
      ? { action: "none" }
      : { action: "remind_30d" };
  }

  return { action: "none" };
}

export type ExpiryRecipient = {
  email: string;
  name: string | null;
};

/**
 * Deduplicate reminder recipients across the gallery's primary `clientEmail`
 * and opted-in visitors (`notifyOnExpiry = true`), ignoring synthetic local addresses.
 */
export function collectExpiryReminderRecipients(opts: {
  clientEmail?: string | null;
  clientName?: string | null;
  visitors: ReadonlyArray<{
    email: string;
    name?: string | null;
    notifyOnExpiry: boolean;
  }>;
}): ExpiryRecipient[] {
  const byEmail = new Map<string, ExpiryRecipient>();

  const primaryEmail = normalizeEmail(opts.clientEmail);
  if (primaryEmail && !isSyntheticVisitorEmail(primaryEmail)) {
    byEmail.set(primaryEmail, {
      email: primaryEmail,
      name: opts.clientName?.trim() || null,
    });
  }

  for (const visitor of opts.visitors) {
    if (!visitor.notifyOnExpiry) continue;
    const normalized = normalizeEmail(visitor.email);
    if (!normalized || isSyntheticVisitorEmail(normalized)) continue;
    if (!byEmail.has(normalized)) {
      byEmail.set(normalized, {
        email: normalized,
        name: visitor.name?.trim() || null,
      });
    }
  }

  return [...byEmail.values()];
}

export const renewalWebhookPayloadSchema = z
  .object({
    galleryId: z.string().trim().min(1).max(120).optional(),
    slug: z.string().trim().min(1).max(120).optional(),
    crmJobId: z.string().trim().min(1).max(120).optional(),
    extendMonths: z.coerce
      .number()
      .int()
      .min(1)
      .max(120)
      .optional()
      .default(12),
    restoreStorage: z.boolean().optional().default(true),
  })
  .refine((d) => Boolean(d.galleryId || d.slug || d.crmJobId), {
    message: "One of galleryId, slug, or crmJobId is required",
  });

export type RenewalWebhookPayload = z.infer<typeof renewalWebhookPayloadSchema>;

/**
 * Extend a gallery's expiration date from `max(existingExpiresAt, now)` by `extendMonths`.
 */
export function computeRenewedExpiry(opts: {
  existingExpiresAt: Date | null | undefined;
  extendMonths?: number;
  now?: Date;
}): Date {
  const now = opts.now ?? new Date();
  const months = Math.max(1, Math.min(120, Math.floor(opts.extendMonths ?? 12)));
  const base =
    opts.existingExpiresAt && opts.existingExpiresAt.getTime() > now.getTime()
      ? opts.existingExpiresAt
      : now;
  return addMonths(base, months);
}

export type ArchiveGalleryResult = {
  galleryId: string;
  slug: string;
  status: "archived";
  storageClass: DbStorageClass;
  archivedAt: Date;
  r2: R2StorageTransitionResult;
};

/**
 * Transition a gallery to `archived` and move its R2 objects (`thumb`, `web`, `full`)
 * to Infrequent Access (`STANDARD_IA`) when R2 S3 credentials are configured.
 */
export async function archiveGalleryNow(
  db: Db,
  env: Pick<
    AppEnv,
    "R2_ACCOUNT_ID" | "R2_ACCESS_KEY_ID" | "R2_SECRET_ACCESS_KEY" | "R2_BUCKET_NAME"
  >,
  gallery: Pick<Gallery, "id" | "slug" | "storageClass" | "archivedAt">,
  options?: { now?: Date; fetchImpl?: typeof fetch },
): Promise<ArchiveGalleryResult> {
  const now = options?.now ?? new Date();
  const galleryPhotos = await db
    .select({ r2KeyPrefix: photos.r2KeyPrefix })
    .from(photos)
    .where(eq(photos.galleryId, gallery.id));

  const r2 = await transitionGalleryR2StorageClass({
    env,
    photoKeyPrefixes: galleryPhotos.map((p) => p.r2KeyPrefix),
    targetClass: "infrequent_access",
    fetchImpl: options?.fetchImpl,
  });

  // Record `infrequent_access` when all copies succeeded OR when S3 creds aren't configured
  // (graceful fallback; `r2.configured` / `r2.skipped` reports the skipped R2 copy).
  const nextStorageClass: DbStorageClass =
    !r2.configured || r2.failed === 0 ? "infrequent_access" : gallery.storageClass;
  const archivedAt = gallery.archivedAt ?? now;

  await db
    .update(galleries)
    .set({
      status: "archived",
      archivedAt,
      storageClass: nextStorageClass,
      updatedAt: now,
    })
    .where(eq(galleries.id, gallery.id));

  return {
    galleryId: gallery.id,
    slug: gallery.slug,
    status: "archived",
    storageClass: nextStorageClass,
    archivedAt,
    r2,
  };
}

export type RestoreGalleryResult = {
  galleryId: string;
  slug: string;
  status: "active";
  storageClass: DbStorageClass;
  expiresAt: Date;
  r2: R2StorageTransitionResult | null;
};

/**
 * Restore (or extend) a gallery: set `status = "active"`, extend `expiresAt` from
 * `max(existing.expiresAt, now)` by `extendMonths`, clear archival/reminder timestamps,
 * and restore R2 objects back to `STANDARD` storage class when currently `infrequent_access`.
 */
export async function restoreAndExtendGallery(
  db: Db,
  env: Pick<
    AppEnv,
    "R2_ACCOUNT_ID" | "R2_ACCESS_KEY_ID" | "R2_SECRET_ACCESS_KEY" | "R2_BUCKET_NAME"
  >,
  gallery: Pick<
    Gallery,
    "id" | "slug" | "storageClass" | "expiresAt" | "deliveredAt"
  >,
  options?: {
    extendMonths?: number;
    restoreStorage?: boolean;
    now?: Date;
    fetchImpl?: typeof fetch;
  },
): Promise<RestoreGalleryResult> {
  const now = options?.now ?? new Date();
  const extendMonths = options?.extendMonths ?? 12;
  const restoreStorage = options?.restoreStorage ?? true;

  const nextExpiresAt = computeRenewedExpiry({
    existingExpiresAt: gallery.expiresAt,
    extendMonths,
    now,
  });

  let r2: R2StorageTransitionResult | null = null;
  let nextStorageClass: DbStorageClass = gallery.storageClass;

  if (restoreStorage && gallery.storageClass === "infrequent_access") {
    const galleryPhotos = await db
      .select({ r2KeyPrefix: photos.r2KeyPrefix })
      .from(photos)
      .where(eq(photos.galleryId, gallery.id));

    r2 = await transitionGalleryR2StorageClass({
      env,
      photoKeyPrefixes: galleryPhotos.map((p) => p.r2KeyPrefix),
      targetClass: "standard",
      fetchImpl: options?.fetchImpl,
    });

    if (!r2.configured || r2.failed === 0) {
      nextStorageClass = "standard";
    }
  }

  await db
    .update(galleries)
    .set({
      status: "active",
      expiresAt: nextExpiresAt,
      archivedAt: null,
      expiryReminder30SentAt: null,
      expiryReminder7SentAt: null,
      storageClass: nextStorageClass,
      deliveredAt: gallery.deliveredAt ?? now,
      updatedAt: now,
    })
    .where(eq(galleries.id, gallery.id));

  return {
    galleryId: gallery.id,
    slug: gallery.slug,
    status: "active",
    storageClass: nextStorageClass,
    expiresAt: nextExpiresAt,
    r2,
  };
}

export type DailyArchivalCronSummary = {
  ranAt: string;
  checkedGalleries: number;
  reminders30d: { galleries: number; emailsSent: number; emailsFailed: number };
  reminders7d: { galleries: number; emailsSent: number; emailsFailed: number };
  archived: Array<{
    galleryId: string;
    slug: string;
    storageClass: string;
    r2Configured: boolean;
    r2Succeeded: number;
    r2Failed: number;
    r2Skipped: number;
  }>;
};

/**
 * Shared daily archival lifecycle runner invoked by both:
 * - Cloudflare Workers native `scheduled()` Cron Trigger (`src/worker.ts`)
 * - External HTTP cron via `POST /api/cron/daily` (`Authorization: Bearer <CRON_SECRET>`)
 *
 * 1. Sends idempotent 30-day and 7-day expiration reminder emails.
 * 2. Transitions expired active galleries (`expiresAt <= now`) to `archived`
 *    and moves their R2 objects to `STANDARD_IA` when R2 S3 credentials are configured.
 */
export async function runDailyArchivalCron(
  db: Db,
  env: Pick<
    AppEnv,
    | "APP_URL"
    | "RESEND_API_KEY"
    | "EMAIL_FROM"
    | "EMAIL_REPLY_TO"
    | "R2_ACCOUNT_ID"
    | "R2_ACCESS_KEY_ID"
    | "R2_SECRET_ACCESS_KEY"
    | "R2_BUCKET_NAME"
  >,
  options?: { now?: Date; fetchImpl?: typeof fetch },
): Promise<DailyArchivalCronSummary> {
  const now = options?.now ?? new Date();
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
  const archived: DailyArchivalCronSummary["archived"] = [];

  for (const gallery of candidates) {
    const decision = evaluateGalleryLifecycle(gallery, now);
    if (decision.action === "none") continue;

    if (decision.action === "archive") {
      const result = await archiveGalleryNow(db, env, gallery, {
        now,
        fetchImpl: options?.fetchImpl,
      });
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

  return {
    ranAt: now.toISOString(),
    checkedGalleries: candidates.length,
    reminders30d,
    reminders7d,
    archived,
  };
}
