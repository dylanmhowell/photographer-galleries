import { z } from "zod";
import type { Gallery, Studio } from "../db/schema";
import type { AppEnv } from "./env";
import { decryptAtRest, sanitizePublicHttpsUrl } from "./security";

export type CrmGalleryWebhookPayload = {
  jobId?: string;
  clientEmail?: string;
  galleryUrl: string;
  clientUrl?: string;
  provider: string;
  password?: string;
  downloadPin?: string;
  coverImageUrl?: string;
  expiresAt?: string;
  message?: string;
  requireFullPayment?: boolean;
  share: boolean;
  notify: boolean;
  markCompleted: boolean;
};

export type CrmDeliveryResult =
  | { ok: true; status: number; portalUrl?: string; jobId?: string }
  | { ok: false; status: number; error: string };

export async function resolveCrmWebhookConfig(
  studio: Pick<Studio, "crmWebhookUrl" | "crmWebhookSecretEnc">,
  env: Pick<
    AppEnv,
    "CRM_WEBHOOK_URL" | "CRM_WEBHOOK_SECRET" | "GALLERY_SESSION_SECRET"
  >,
): Promise<{ url: string; secret: string } | null> {
  const rawUrl = studio.crmWebhookUrl?.trim() || env.CRM_WEBHOOK_URL?.trim();
  const url = sanitizePublicHttpsUrl(rawUrl);
  if (!url) return null;

  const decrypted = studio.crmWebhookSecretEnc
    ? await decryptAtRest(studio.crmWebhookSecretEnc, env.GALLERY_SESSION_SECRET)
    : null;
  const secret = decrypted?.trim() || env.CRM_WEBHOOK_SECRET?.trim() || "";
  if (!secret) return null;

  return { url, secret };
}

/**
 * Build the exact JSON payload expected by `photographer-crm`'s
 * `POST /api/webhooks/gallery` endpoint.
 */
export function buildCrmWebhookPayload(opts: {
  gallery: Pick<
    Gallery,
    "slug" | "crmJobId" | "clientEmail" | "expiresAt"
  >;
  appUrl: string;
  clientUrl?: string;
  password?: string;
  downloadPin?: string;
  message?: string;
  requireFullPayment?: boolean;
  notify?: boolean;
  markCompleted?: boolean;
}): CrmGalleryWebhookPayload {
  const galleryUrl = new URL(
    `/g/${encodeURIComponent(opts.gallery.slug)}`,
    opts.appUrl,
  ).toString();

  const payload: CrmGalleryWebhookPayload = {
    galleryUrl,
    provider: "other",
    share: true,
    notify: Boolean(opts.notify),
    markCompleted: Boolean(opts.markCompleted),
  };

  if (opts.gallery.crmJobId?.trim()) {
    payload.jobId = opts.gallery.crmJobId.trim();
  }
  if (opts.gallery.clientEmail?.trim()) {
    payload.clientEmail = opts.gallery.clientEmail.trim();
  }
  if (opts.password?.trim()) {
    payload.password = opts.password.trim();
  }
  if (opts.downloadPin?.trim()) {
    payload.downloadPin = opts.downloadPin.trim();
  }
  if (opts.gallery.expiresAt) {
    payload.expiresAt = opts.gallery.expiresAt.toISOString().slice(0, 10);
  }
  if (opts.message?.trim()) {
    payload.message = opts.message.trim();
  }
  if (opts.clientUrl?.trim()) {
    payload.clientUrl = opts.clientUrl.trim();
  }
  if (opts.requireFullPayment !== undefined) {
    payload.requireFullPayment = opts.requireFullPayment;
  }

  return payload;
}

export async function deliverGalleryToCrm(opts: {
  url: string;
  secret: string;
  payload: CrmGalleryWebhookPayload;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<CrmDeliveryResult> {
  const safeUrl = sanitizePublicHttpsUrl(opts.url);
  if (!safeUrl) {
    return {
      ok: false,
      status: 0,
      error: "Invalid CRM webhook URL",
    };
  }

  const doFetch = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    Math.max(500, opts.timeoutMs ?? 10_000),
  );
  try {
    const res = await doFetch(safeUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${opts.secret}`,
      },
      body: JSON.stringify(opts.payload),
      redirect: "manual",
      signal: controller.signal,
    });

    if (res.status >= 300 && res.status < 400) {
      return {
        ok: false,
        status: res.status,
        error: `CRM webhook redirected unexpectedly (HTTP ${res.status})`,
      };
    }

    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      error?: string;
      portalUrl?: string;
      jobId?: string;
    } | null;

    if (!res.ok || data?.ok === false) {
      return {
        ok: false,
        status: res.status,
        error: data?.error || `CRM returned HTTP ${res.status}`,
      };
    }

    return {
      ok: true,
      status: res.status,
      portalUrl: data?.portalUrl,
      jobId: data?.jobId,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : "Network error reaching CRM",
    };
  } finally {
    clearTimeout(timeout);
  }
}

// --- Inbound Draft-Gallery Provisioning Webhook (CRM -> Galleries) ---

export const provisionGalleryWebhookSchema = z.object({
  crmJobId: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(160),
  subtitle: z.string().trim().max(160).optional(),
  location: z.string().trim().max(160).optional(),
  eventDate: z.string().trim().max(40).optional(),
  clientName: z.string().trim().max(160).optional(),
  clientEmail: z
    .string()
    .trim()
    .max(254)
    .optional()
    .refine((v) => !v || z.email().safeParse(v).success, "Invalid clientEmail"),
  privacyMode: z.enum(["standard", "password", "private"]).optional(),
  studioSlug: z.string().trim().max(100).optional(),
});

export type ProvisionGalleryWebhookPayload = z.infer<
  typeof provisionGalleryWebhookSchema
>;

// --- Outbound Activity & Favorites Sync Webhook (Galleries -> CRM) ---

export type CrmActivityEventType =
  | "gallery.visitor_accessed"
  | "gallery.favorite_updated"
  | "gallery.downloaded";

export type CrmGalleryActivityPayload = {
  event: CrmActivityEventType;
  occurredAt: string;
  galleryId: string;
  slug: string;
  title: string;
  galleryUrl: string;
  crmJobId?: string;
  clientEmail?: string;
  visitor?: {
    id?: string;
    email?: string;
    name?: string | null;
    role: "client" | "guest" | "admin";
  };
  favorite?: {
    listId: string;
    listName: string;
    photoId: string;
    favorited: boolean;
    note?: string | null;
  };
  download?: {
    scope: string;
    size: "web" | "full";
    photoCount: number;
  };
};

export async function resolveCrmActivityWebhookConfig(
  studio: Pick<Studio, "crmActivityWebhookUrl" | "crmWebhookSecretEnc">,
  env: Pick<
    AppEnv,
    "CRM_ACTIVITY_WEBHOOK_URL" | "CRM_WEBHOOK_SECRET" | "GALLERY_SESSION_SECRET"
  >,
): Promise<{ url: string; secret: string } | null> {
  const rawUrl =
    studio.crmActivityWebhookUrl?.trim() ||
    env.CRM_ACTIVITY_WEBHOOK_URL?.trim();
  const url = sanitizePublicHttpsUrl(rawUrl);
  if (!url) return null;

  const decrypted = studio.crmWebhookSecretEnc
    ? await decryptAtRest(studio.crmWebhookSecretEnc, env.GALLERY_SESSION_SECRET)
    : null;
  const secret = decrypted?.trim() || env.CRM_WEBHOOK_SECRET?.trim() || "";
  if (!secret) return null;

  return { url, secret };
}

export function buildCrmActivityPayload(opts: {
  event: CrmActivityEventType;
  gallery: Pick<Gallery, "id" | "slug" | "title" | "crmJobId" | "clientEmail">;
  appUrl: string;
  visitor?: CrmGalleryActivityPayload["visitor"];
  favorite?: CrmGalleryActivityPayload["favorite"];
  download?: CrmGalleryActivityPayload["download"];
  occurredAt?: Date;
}): CrmGalleryActivityPayload {
  const galleryUrl = new URL(
    `/g/${encodeURIComponent(opts.gallery.slug)}`,
    opts.appUrl,
  ).toString();

  const payload: CrmGalleryActivityPayload = {
    event: opts.event,
    occurredAt: (opts.occurredAt ?? new Date()).toISOString(),
    galleryId: opts.gallery.id,
    slug: opts.gallery.slug,
    title: opts.gallery.title,
    galleryUrl,
  };

  if (opts.gallery.crmJobId?.trim()) {
    payload.crmJobId = opts.gallery.crmJobId.trim();
  }
  if (opts.gallery.clientEmail?.trim()) {
    payload.clientEmail = opts.gallery.clientEmail.trim();
  }
  if (opts.visitor) {
    payload.visitor = opts.visitor;
  }
  if (opts.favorite) {
    payload.favorite = opts.favorite;
  }
  if (opts.download) {
    payload.download = opts.download;
  }

  return payload;
}

export async function dispatchCrmActivityWebhook(opts: {
  studio: Pick<Studio, "crmActivityWebhookUrl" | "crmWebhookSecretEnc">;
  env: Pick<
    AppEnv,
    "CRM_ACTIVITY_WEBHOOK_URL" | "CRM_WEBHOOK_SECRET" | "GALLERY_SESSION_SECRET" | "APP_URL"
  >;
  event: CrmActivityEventType;
  gallery: Pick<Gallery, "id" | "slug" | "title" | "crmJobId" | "clientEmail">;
  visitor?: CrmGalleryActivityPayload["visitor"];
  favorite?: CrmGalleryActivityPayload["favorite"];
  download?: CrmGalleryActivityPayload["download"];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ sent: boolean; ok: boolean; status: number; error?: string }> {
  const config = await resolveCrmActivityWebhookConfig(opts.studio, opts.env);
  if (!config) {
    return { sent: false, ok: false, status: 0 };
  }

  const payload = buildCrmActivityPayload({
    event: opts.event,
    gallery: opts.gallery,
    appUrl: opts.env.APP_URL,
    visitor: opts.visitor,
    favorite: opts.favorite,
    download: opts.download,
  });

  const doFetch = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    Math.max(500, opts.timeoutMs ?? 4000),
  );

  try {
    const res = await doFetch(config.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.secret}`,
      },
      body: JSON.stringify(payload),
      redirect: "manual",
      signal: controller.signal,
    });
    if (res.status >= 300 && res.status < 400) {
      return {
        sent: true,
        ok: false,
        status: res.status,
        error: `CRM activity webhook redirected unexpectedly (HTTP ${res.status})`,
      };
    }
    return {
      sent: true,
      ok: res.ok,
      status: res.status,
      ...(res.ok ? {} : { error: `CRM activity webhook returned HTTP ${res.status}` }),
    };
  } catch (err) {
    return {
      sent: true,
      ok: false,
      status: 0,
      error:
        err instanceof Error ? err.message : "Network error reaching CRM activity webhook",
    };
  } finally {
    clearTimeout(timeout);
  }
}
