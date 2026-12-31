import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { galleries } from "../../../../db/schema";
import { isDemoUserEmail } from "../../../../lib/env";
import {
  DEFAULT_GALLERY_HERO_LAYOUT,
  GALLERY_HERO_LAYOUTS,
} from "../../../../lib/hero-layout";
import { invalidateGalleryMediaCache } from "../../../../lib/media-cache";
import { requirePhotographer } from "../../../../lib/request";
import { hashSecret } from "../../../../lib/security";

const updateGallerySchema = z.object({
  title: z.string().trim().min(1).max(160),
  subtitle: z.string().trim().max(160).optional().default(""),
  location: z.string().trim().max(160).optional().default(""),
  eventDate: z.string().trim().max(32).optional().default(""),
  status: z.enum(["draft", "active", "archived"]),
  theme: z.enum(["light", "dark"]),
  heroLayout: z.enum(GALLERY_HERO_LAYOUTS),
  privacyMode: z.enum(["standard", "password", "private"]),
  requireGuestEmail: z.boolean().default(true),
  clientName: z.string().trim().max(160).optional().default(""),
  clientEmail: z
    .string()
    .trim()
    .max(254)
    .optional()
    .default("")
    .refine((v) => !v || z.email().safeParse(v).success, "Invalid client email"),
  clientCanHidePhotos: z.boolean().default(true),
  allowWebDownload: z.boolean().default(true),
  allowFullResDownload: z.boolean().default(true),
  galleryPassword: z.string().trim().max(120).optional().default(""),
  clearGalleryPassword: z.boolean().default(false),
  downloadPin: z.string().trim().max(32).optional().default(""),
  clearDownloadPin: z.boolean().default(false),
  expiresAt: z.string().trim().max(32).optional().default(""),
  crmJobId: z.string().trim().max(120).optional().default(""),
});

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

  const existing = await db.query.galleries.findFirst({
    where: and(eq(galleries.id, galleryId), eq(galleries.studioId, studio.id)),
  });
  if (!existing) {
    return context.redirect("/app?error=gallery_not_found");
  }

  const form = await context.request.formData();
  const parsed = updateGallerySchema.safeParse({
    title: String(form.get("title") ?? ""),
    subtitle: String(form.get("subtitle") ?? ""),
    location: String(form.get("location") ?? ""),
    eventDate: String(form.get("eventDate") ?? ""),
    status: String(form.get("status") ?? existing.status),
    theme: String(form.get("theme") ?? existing.theme),
    heroLayout: String(
      form.get("heroLayout") ??
        existing.heroLayout ??
        DEFAULT_GALLERY_HERO_LAYOUT,
    ),
    privacyMode: String(form.get("privacyMode") ?? existing.privacyMode),
    requireGuestEmail: form.get("requireGuestEmail") === "on",
    clientName: String(form.get("clientName") ?? ""),
    clientEmail: String(form.get("clientEmail") ?? ""),
    clientCanHidePhotos: form.get("clientCanHidePhotos") === "on",
    allowWebDownload: form.get("allowWebDownload") === "on",
    allowFullResDownload: form.get("allowFullResDownload") === "on",
    galleryPassword: String(form.get("galleryPassword") ?? ""),
    clearGalleryPassword: form.get("clearGalleryPassword") === "on",
    downloadPin: String(form.get("downloadPin") ?? ""),
    clearDownloadPin: form.get("clearDownloadPin") === "on",
    expiresAt: String(form.get("expiresAt") ?? ""),
    crmJobId: String(form.get("crmJobId") ?? ""),
  });

  if (!parsed.success) {
    return context.redirect(`/app/galleries/${galleryId}?error=invalid_gallery`);
  }

  const data = parsed.data;

  let eventDate: Date | null = null;
  if (data.eventDate) {
    const d = new Date(`${data.eventDate}T12:00:00.000Z`);
    if (Number.isNaN(d.getTime())) {
      return context.redirect(`/app/galleries/${galleryId}?error=invalid_gallery`);
    }
    eventDate = d;
  }

  let expiresAt: Date | null = null;
  if (data.expiresAt) {
    const d = new Date(`${data.expiresAt}T23:59:59.000Z`);
    if (Number.isNaN(d.getTime())) {
      return context.redirect(`/app/galleries/${galleryId}?error=invalid_gallery`);
    }
    expiresAt = d;
  }

  let nextPasswordHash = existing.galleryPasswordHash;
  if (data.clearGalleryPassword) {
    nextPasswordHash = null;
  } else if (data.galleryPassword) {
    nextPasswordHash = await hashSecret(data.galleryPassword);
  }

  let nextPinHash = existing.downloadPinHash;
  if (data.clearDownloadPin) {
    nextPinHash = null;
  } else if (data.downloadPin) {
    nextPinHash = await hashSecret(data.downloadPin);
  }

  const now = new Date();
  await db
    .update(galleries)
    .set({
      title: data.title,
      subtitle: data.subtitle || null,
      location: data.location || null,
      eventDate,
      status: data.status,
      theme: data.theme,
      heroLayout: data.heroLayout,
      privacyMode: data.privacyMode,
      requireGuestEmail:
        data.privacyMode === "private" ? false : data.requireGuestEmail,
      clientName: data.clientName || null,
      clientEmail: data.clientEmail ? data.clientEmail.toLowerCase() : null,
      clientCanHidePhotos: data.clientCanHidePhotos,
      allowWebDownload: data.allowWebDownload,
      allowFullResDownload: data.allowFullResDownload,
      galleryPasswordHash: nextPasswordHash,
      downloadPinHash: nextPinHash,
      expiresAt,
      crmJobId: data.crmJobId || null,
      deliveredAt:
        data.status === "active" && !existing.deliveredAt
          ? now
          : existing.deliveredAt,
      archivedAt:
        data.status === "archived"
          ? (existing.archivedAt ?? now)
          : null,
      updatedAt: now,
    })
    .where(eq(galleries.id, existing.id));

  await invalidateGalleryMediaCache(existing.id, kv);

  return context.redirect(`/app/galleries/${galleryId}?notice=gallery_saved`);
};
