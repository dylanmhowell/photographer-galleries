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
}): Promise<CrmDeliveryResult> {
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(opts.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${opts.secret}`,
      },
      body: JSON.stringify(opts.payload),
    });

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
  }
}
