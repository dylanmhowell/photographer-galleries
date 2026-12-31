import type { APIRoute } from "astro";
import { z } from "zod";
import { galleries, scenes } from "../../../db/schema";
import { isDemoUserEmail } from "../../../lib/env";
import { addMonths, generateUniqueGallerySlug } from "../../../lib/galleries";
import {
  DEFAULT_GALLERY_HERO_LAYOUT,
  GALLERY_HERO_LAYOUTS,
} from "../../../lib/hero-layout";
import { createId } from "../../../lib/id";
import { requirePhotographer } from "../../../lib/request";
import { hashSecret } from "../../../lib/security";
import { buildClientAccessUrl, mintClientAccessCredentials } from "../../../lib/client-link";

const createGallerySchema = z.object({
  title: z.string().trim().min(1).max(160),
  slug: z.string().trim().max(80).optional().default(""),
  subtitle: z.string().trim().max(160).optional().default(""),
  location: z.string().trim().max(160).optional().default(""),
  eventDate: z.string().trim().max(32).optional().default(""),
  clientName: z.string().trim().max(160).optional().default(""),
  clientEmail: z
    .string()
    .trim()
    .max(254)
    .optional()
    .default("")
    .refine((v) => !v || z.email().safeParse(v).success, "Invalid client email"),
  crmJobId: z.string().trim().max(120).optional().default(""),
  privacyMode: z.enum(["standard", "password", "private"]).default("standard"),
  requireGuestEmail: z.boolean().default(true),
  galleryPassword: z.string().trim().max(120).optional().default(""),
  downloadPin: z.string().trim().max(32).optional().default(""),
  theme: z.enum(["light", "dark"]).default("light"),
  heroLayout: z
    .enum(GALLERY_HERO_LAYOUTS)
    .default(DEFAULT_GALLERY_HERO_LAYOUT),
  expiresAt: z.string().trim().max(32).optional().default(""),
});

export const POST: APIRoute = async (context) => {
  const { user, studio, db, env } = await requirePhotographer(context);
  if (!user || !studio) {
    return context.redirect("/login");
  }
  if (isDemoUserEmail(user.email, env)) {
    return context.redirect("/app?error=demo_readonly");
  }

  const form = await context.request.formData();
  const parsed = createGallerySchema.safeParse({
    title: String(form.get("title") ?? ""),
    slug: String(form.get("slug") ?? ""),
    subtitle: String(form.get("subtitle") ?? ""),
    location: String(form.get("location") ?? ""),
    eventDate: String(form.get("eventDate") ?? ""),
    clientName: String(form.get("clientName") ?? ""),
    clientEmail: String(form.get("clientEmail") ?? ""),
    crmJobId: String(form.get("crmJobId") ?? ""),
    privacyMode: String(form.get("privacyMode") ?? studio.defaultPrivacyMode),
    requireGuestEmail: form.get("requireGuestEmail") === "on",
    galleryPassword: String(form.get("galleryPassword") ?? ""),
    downloadPin: String(form.get("downloadPin") ?? ""),
    theme: String(form.get("theme") ?? studio.defaultGalleryTheme),
    heroLayout: String(
      form.get("heroLayout") ??
        studio.defaultHeroLayout ??
        DEFAULT_GALLERY_HERO_LAYOUT,
    ),
    expiresAt: String(form.get("expiresAt") ?? ""),
  });

  if (!parsed.success) {
    return context.redirect("/app/galleries/new?error=invalid_gallery");
  }

  const data = parsed.data;
  let eventDate: Date | null = null;
  if (data.eventDate) {
    const d = new Date(`${data.eventDate}T12:00:00.000Z`);
    if (Number.isNaN(d.getTime())) {
      return context.redirect("/app/galleries/new?error=invalid_gallery");
    }
    eventDate = d;
  }

  let expiresAt: Date | null = addMonths(new Date(), studio.defaultExpiryMonths);
  if (data.expiresAt) {
    const d = new Date(`${data.expiresAt}T23:59:59.000Z`);
    if (Number.isNaN(d.getTime())) {
      return context.redirect("/app/galleries/new?error=invalid_gallery");
    }
    expiresAt = d;
  }

  const slug = await generateUniqueGallerySlug(db, data.slug || data.title);
  const galleryId = createId();
  const { rawToken, tokenHash, tokenEnc } = await mintClientAccessCredentials(env.GALLERY_SESSION_SECRET);
  const [galleryPasswordHash, downloadPinHash] = await Promise.all([
    data.galleryPassword ? hashSecret(data.galleryPassword) : Promise.resolve(null),
    data.downloadPin ? hashSecret(data.downloadPin) : Promise.resolve(null),
  ]);

  await db.insert(galleries).values({
    id: galleryId,
    studioId: studio.id,
    slug,
    title: data.title,
    subtitle: data.subtitle || null,
    location: data.location || null,
    eventDate,
    status: "draft",
    theme: data.theme,
    heroLayout: data.heroLayout,
    privacyMode: data.privacyMode,
    requireGuestEmail:
      data.privacyMode === "private" ? false : data.requireGuestEmail,
    galleryPasswordHash,
    downloadPinHash,
    clientName: data.clientName || null,
    clientEmail: data.clientEmail ? data.clientEmail.toLowerCase() : null,
    clientAccessTokenHash: tokenHash,
    clientAccessTokenEnc: tokenEnc,
    crmJobId: data.crmJobId || null,
    expiresAt,
  });

  await db.insert(scenes).values({
    id: createId(),
    galleryId,
    name: "Highlights",
    slug: "highlights",
    sortOrder: 0,
  });

  // Pass the newly minted one-time Client Link via short-lived HttpOnly cookie (never in URL).
  const clientUrl = buildClientAccessUrl({ appUrl: env.APP_URL, slug, rawToken });
  context.cookies.set(`pg_client_link_${galleryId}`, clientUrl, {
    path: `/app/galleries/${galleryId}`,
    httpOnly: true,
    secure: context.url.protocol === "https:",
    sameSite: "lax",
    maxAge: 120,
  });

  return context.redirect(`/app/galleries/${galleryId}?notice=gallery_created`);
};
