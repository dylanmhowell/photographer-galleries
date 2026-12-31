import type { APIRoute } from "astro";
import { and, asc, eq } from "drizzle-orm";
import { galleries, studios } from "../../../db/schema";
import { verifyBearerSecret } from "../../../lib/archival";
import {
  buildClientAccessUrl,
  mintClientAccessCredentials,
  recoverClientAccessUrl,
} from "../../../lib/client-link";
import { provisionGalleryWebhookSchema } from "../../../lib/crm-webhook";
import { addMonths, generateUniqueGallerySlug } from "../../../lib/galleries";
import { createId } from "../../../lib/id";
import { getAppContext } from "../../../lib/request";
import { checkEdgeRateLimit, getClientIp } from "../../../lib/security";

/**
 * Inbound draft-gallery provisioning webhook (e.g. triggered by `photographer-crm` when a job is booked).
 * Protected by `Authorization: Bearer <CRM_INBOUND_WEBHOOK_SECRET>`
 * (CSRF-exempt under `/api/webhooks/`).
 *
 * Idempotent on `crmJobId`: if a gallery with that `crmJobId` already exists for the studio,
 * returns it without creating a duplicate.
 */
export const POST: APIRoute = async (context) => {
  const { db, env, kv } = await getAppContext(context);

  const ip = getClientIp(context.request);
  const rate = await checkEdgeRateLimit(
    kv,
    `webhook:galleries:${ip}`,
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

  const expectedSecret = env.CRM_INBOUND_WEBHOOK_SECRET?.trim();
  const auth = await verifyBearerSecret(context.request, expectedSecret);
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

  const parsed = provisionGalleryWebhookSchema.safeParse(rawBody);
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

  const data = parsed.data;

  const studio = data.studioSlug
    ? await db.query.studios.findFirst({
        where: eq(studios.slug, data.studioSlug),
      })
    : await db.query.studios.findFirst({
        orderBy: [asc(studios.createdAt)],
      });

  if (!studio) {
    return Response.json(
      { ok: false, error: "studio_not_found" },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }

  let eventDate: Date | null = null;
  if (data.eventDate) {
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(data.eventDate)
      ? `${data.eventDate}T12:00:00.000Z`
      : data.eventDate;
    const candidate = new Date(iso);
    if (Number.isNaN(candidate.getTime())) {
      return Response.json(
        { ok: false, error: "invalid_event_date" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    eventDate = candidate;
  }

  // Idempotency check: return existing gallery linked to this CRM job.
  const existing = await db.query.galleries.findFirst({
    where: and(
      eq(galleries.studioId, studio.id),
      eq(galleries.crmJobId, data.crmJobId),
    ),
  });

  if (existing) {
    const guestUrl = new URL(
      `/g/${encodeURIComponent(existing.slug)}`,
      env.APP_URL,
    ).toString();
    const adminUrl = new URL(
      `/app/galleries/${encodeURIComponent(existing.id)}`,
      env.APP_URL,
    ).toString();
    const clientUrl = await recoverClientAccessUrl({
      slug: existing.slug,
      clientAccessTokenEnc: existing.clientAccessTokenEnc,
      appUrl: env.APP_URL,
      masterSecret: env.GALLERY_SESSION_SECRET,
    });

    return Response.json(
      {
        ok: true,
        created: false,
        galleryId: existing.id,
        slug: existing.slug,
        status: existing.status,
        adminUrl,
        guestUrl,
        ...(clientUrl ? { clientUrl } : {}),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  const galleryId = createId();
  const slug = await generateUniqueGallerySlug(db, data.title);
  const { rawToken, tokenHash, tokenEnc } = await mintClientAccessCredentials(
    env.GALLERY_SESSION_SECRET,
  );
  const privacyMode = data.privacyMode ?? studio.defaultPrivacyMode;
  const now = new Date();
  const expiresAt = addMonths(now, studio.defaultExpiryMonths);

  await db.insert(galleries).values({
    id: galleryId,
    studioId: studio.id,
    slug,
    title: data.title,
    subtitle: data.subtitle || null,
    location: data.location || null,
    eventDate,
    status: "draft",
    theme: studio.defaultGalleryTheme,
    heroLayout: studio.defaultHeroLayout,
    privacyMode,
    requireGuestEmail:
      privacyMode === "private" ? false : studio.defaultRequireGuestEmail,
    clientName: data.clientName || null,
    clientEmail: data.clientEmail ? data.clientEmail.toLowerCase() : null,
    clientAccessTokenHash: tokenHash,
    clientAccessTokenEnc: tokenEnc,
    crmJobId: data.crmJobId,
    expiresAt,
    createdAt: now,
    updatedAt: now,
  });

  const guestUrl = new URL(
    `/g/${encodeURIComponent(slug)}`,
    env.APP_URL,
  ).toString();
  const adminUrl = new URL(
    `/app/galleries/${encodeURIComponent(galleryId)}`,
    env.APP_URL,
  ).toString();
  const clientUrl = buildClientAccessUrl({
    appUrl: env.APP_URL,
    slug,
    rawToken,
  });

  return Response.json(
    {
      ok: true,
      created: true,
      galleryId,
      slug,
      status: "draft",
      adminUrl,
      guestUrl,
      clientUrl,
    },
    { status: 201, headers: { "Cache-Control": "no-store" } },
  );
};
