import type { APIRoute } from "astro";
import { desc, eq } from "drizzle-orm";
import { galleries } from "../../../db/schema";
import {
  renewalWebhookPayloadSchema,
  restoreAndExtendGallery,
  verifyBearerSecret,
} from "../../../lib/archival";
import { invalidateGalleryMediaCache } from "../../../lib/media-cache";
import { getAppContext } from "../../../lib/request";
import { checkEdgeRateLimit, getClientIp } from "../../../lib/security";

/**
 * Inbound gallery renewal webhook (e.g. triggered by `photographer-crm` or billing automation).
 * Protected by `Authorization: Bearer <RENEWAL_WEBHOOK_SECRET>` (CSRF-exempt in middleware).
 *
 * Looks up a gallery by `galleryId`, `slug`, or `crmJobId`, extends `expiresAt` from
 * `max(existing.expiresAt, now)` by `extendMonths` (default 12), restores `status = "active"`,
 * clears archival & reminder timestamps, and restores R2 objects from `STANDARD_IA` to `STANDARD`.
 */
export const POST: APIRoute = async (context) => {
  const { db, env, kv } = await getAppContext(context);

  const ip = getClientIp(context.request);
  const rate = await checkEdgeRateLimit(
    kv,
    `webhook:renewal:${ip}`,
    60,
    15 * 60_000,
  );
  if (!rate.allowed) {
    return Response.json(
      { ok: false, error: "rate_limited" },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": String(rate.retryAfterSeconds),
        },
      },
    );
  }

  const auth = await verifyBearerSecret(
    context.request,
    env.RENEWAL_WEBHOOK_SECRET,
  );
  if (!auth.ok) {
    return Response.json(
      { ok: false, error: auth.error },
      { status: auth.status, headers: { "Cache-Control": "no-store" } },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await context.request.json();
  } catch {
    return Response.json(
      { ok: false, error: "invalid_json" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const parsed = renewalWebhookPayloadSchema.safeParse(rawBody);
  if (!parsed.success) {
    return Response.json(
      {
        ok: false,
        error: "invalid_payload",
        details: parsed.error.issues.map((issue) => issue.message),
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { galleryId, slug, crmJobId, extendMonths, restoreStorage } = parsed.data;

  let gallery = galleryId
    ? await db.query.galleries.findFirst({
        where: eq(galleries.id, galleryId),
      })
    : undefined;

  if (!gallery && slug) {
    gallery = await db.query.galleries.findFirst({
      where: eq(galleries.slug, slug),
    });
  }

  if (!gallery && crmJobId) {
    gallery = await db.query.galleries.findFirst({
      where: eq(galleries.crmJobId, crmJobId),
      orderBy: [desc(galleries.createdAt)],
    });
  }

  if (!gallery) {
    return Response.json(
      { ok: false, error: "gallery_not_found" },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }

  const result = await restoreAndExtendGallery(db, env, gallery, {
    extendMonths,
    restoreStorage,
  });

  await invalidateGalleryMediaCache(gallery.id, kv);

  return Response.json(
    {
      ok: true,
      galleryId: result.galleryId,
      slug: result.slug,
      status: result.status,
      storageClass: result.storageClass,
      expiresAt: result.expiresAt.toISOString(),
      ...(result.r2
        ? {
            r2: {
              configured: result.r2.configured,
              attempted: result.r2.attempted,
              succeeded: result.r2.succeeded,
              failed: result.r2.failed,
              skipped: result.r2.skipped,
            },
          }
        : {}),
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
};
