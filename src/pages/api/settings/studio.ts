import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { studios } from "../../../db/schema";
import { BODY_FONTS, HEADING_FONTS, normalizeHexColor } from "../../../lib/brand";
import { isDemoUserEmail } from "../../../lib/env";
import {
  DEFAULT_GALLERY_HERO_LAYOUT,
  GALLERY_HERO_LAYOUTS,
} from "../../../lib/hero-layout";
import {
  invalidatePhotographerSessionCache,
  requirePhotographer,
} from "../../../lib/request";
import {
  encryptAtRest,
  isValidTimeZone,
  sanitizePublicHttpsUrl,
} from "../../../lib/security";
import {
  normalizeGallerySectionLabel,
  normalizeInstagramHandle,
  normalizeWebsiteUrl,
} from "../../../lib/studio";

const headingFontIds = new Set(HEADING_FONTS.map((f) => f.id));
const bodyFontIds = new Set(BODY_FONTS.map((f) => f.id));

const studioSettingsSchema = z.object({
  businessName: z.string().trim().min(1).max(120),
  photographerName: z.string().trim().max(120).optional().default(""),
  contactEmail: z
    .string()
    .trim()
    .max(254)
    .optional()
    .default("")
    .refine((v) => !v || z.email().safeParse(v).success, "Invalid email"),
  websiteUrl: z.string().trim().max(500).optional().default(""),
  instagramHandle: z.string().trim().max(120).optional().default(""),
  timezone: z.string().trim().min(1).max(100),
  brandLogoUrl: z.string().trim().max(2048).optional().default(""),
  brandAccentColor: z.string().trim().max(16).optional().default(""),
  brandBackgroundColor: z.string().trim().max(16).optional().default(""),
  brandHeadingFont: z.string().trim().max(64).optional().default(""),
  brandBodyFont: z.string().trim().max(64).optional().default(""),
  defaultGalleryTheme: z.enum(["light", "dark"]).default("light"),
  defaultHeroLayout: z
    .enum(GALLERY_HERO_LAYOUTS)
    .default(DEFAULT_GALLERY_HERO_LAYOUT),
  defaultPrivacyMode: z.enum(["standard", "password", "private"]).default("standard"),
  defaultRequireGuestEmail: z.boolean().default(true),
  defaultExpiryMonths: z.coerce.number().int().min(1).max(120).default(12),
  archiveRenewalDollars: z.string().trim().max(20).optional().default(""),
  crmWebhookUrl: z.string().trim().max(2048).optional().default(""),
  crmActivityWebhookUrl: z.string().trim().max(2048).optional().default(""),
  crmWebhookSecret: z.string().trim().max(512).optional().default(""),
  clearCrmSecret: z.boolean().default(false),
  blogMediaBaseUrl: z.string().trim().max(2048).optional().default(""),
  blogDeployHookUrl: z.string().trim().max(2048).optional().default(""),
  gallerySectionLabel: z.string().trim().max(32).optional().default(""),
});

export const POST: APIRoute = async (context) => {
  const { user, studio, db, env } = await requirePhotographer(context);
  if (!user || !studio) {
    return context.redirect("/login");
  }
  if (isDemoUserEmail(user.email, env)) {
    return context.redirect("/app/settings?error=demo_readonly");
  }

  const form = await context.request.formData();
  const parsed = studioSettingsSchema.safeParse({
    businessName: String(form.get("businessName") ?? ""),
    photographerName: String(form.get("photographerName") ?? ""),
    contactEmail: String(form.get("contactEmail") ?? ""),
    websiteUrl: String(form.get("websiteUrl") ?? ""),
    instagramHandle: String(form.get("instagramHandle") ?? ""),
    timezone: String(form.get("timezone") ?? studio.timezone),
    brandLogoUrl: String(form.get("brandLogoUrl") ?? ""),
    brandAccentColor: String(form.get("brandAccentColor") ?? ""),
    brandBackgroundColor: String(form.get("brandBackgroundColor") ?? ""),
    brandHeadingFont: String(form.get("brandHeadingFont") ?? ""),
    brandBodyFont: String(form.get("brandBodyFont") ?? ""),
    defaultGalleryTheme: String(form.get("defaultGalleryTheme") ?? "light"),
    defaultHeroLayout: String(
      form.get("defaultHeroLayout") ??
        studio.defaultHeroLayout ??
        DEFAULT_GALLERY_HERO_LAYOUT,
    ),
    defaultPrivacyMode: String(form.get("defaultPrivacyMode") ?? "standard"),
    defaultRequireGuestEmail: form.get("defaultRequireGuestEmail") === "on",
    defaultExpiryMonths: String(form.get("defaultExpiryMonths") ?? "12"),
    archiveRenewalDollars: String(form.get("archiveRenewalDollars") ?? ""),
    crmWebhookUrl: String(form.get("crmWebhookUrl") ?? ""),
    crmActivityWebhookUrl: String(form.get("crmActivityWebhookUrl") ?? ""),
    crmWebhookSecret: String(form.get("crmWebhookSecret") ?? ""),
    clearCrmSecret: form.get("clearCrmSecret") === "on",
    blogMediaBaseUrl: String(form.get("blogMediaBaseUrl") ?? ""),
    blogDeployHookUrl: String(form.get("blogDeployHookUrl") ?? ""),
    gallerySectionLabel: String(form.get("gallerySectionLabel") ?? ""),
  });

  if (!parsed.success) {
    return context.redirect("/app/settings?error=invalid_settings");
  }

  const data = parsed.data;
  if (!isValidTimeZone(data.timezone)) {
    return context.redirect("/app/settings?error=invalid_timezone");
  }

  let cleanLogoUrl: string | null = null;
  if (data.brandLogoUrl) {
    cleanLogoUrl = sanitizePublicHttpsUrl(data.brandLogoUrl);
    if (!cleanLogoUrl) {
      return context.redirect("/app/settings?error=invalid_logo_url");
    }
  }

  let cleanCrmWebhookUrl: string | null = null;
  if (data.crmWebhookUrl) {
    cleanCrmWebhookUrl = sanitizePublicHttpsUrl(data.crmWebhookUrl);
    if (!cleanCrmWebhookUrl) {
      return context.redirect("/app/settings?error=invalid_webhook_url");
    }
  }

  let cleanCrmActivityWebhookUrl: string | null = null;
  if (data.crmActivityWebhookUrl) {
    cleanCrmActivityWebhookUrl = sanitizePublicHttpsUrl(data.crmActivityWebhookUrl);
    if (!cleanCrmActivityWebhookUrl) {
      return context.redirect("/app/settings?error=invalid_activity_webhook_url");
    }
  }

  let cleanBlogMediaBaseUrl: string | null = null;
  if (data.blogMediaBaseUrl) {
    // Allow optional `{slug}` placeholder in the path while validating origin via public HTTPS check.
    const probeUrl = data.blogMediaBaseUrl.replaceAll("{slug}", "sample-story");
    if (!sanitizePublicHttpsUrl(probeUrl)) {
      return context.redirect("/app/settings?error=invalid_blog_media_url");
    }
    cleanBlogMediaBaseUrl = data.blogMediaBaseUrl.replace(/\/+$/, "");
  }

  let cleanBlogDeployHookUrl: string | null = null;
  if (data.blogDeployHookUrl) {
    cleanBlogDeployHookUrl = sanitizePublicHttpsUrl(data.blogDeployHookUrl);
    if (!cleanBlogDeployHookUrl) {
      return context.redirect("/app/settings?error=invalid_deploy_hook_url");
    }
  }

  let renewalPriceCents: number | null = null;
  if (data.archiveRenewalDollars) {
    const dollars = Number.parseFloat(data.archiveRenewalDollars);
    if (!Number.isFinite(dollars) || dollars < 0 || dollars > 10_000) {
      return context.redirect("/app/settings?error=invalid_settings");
    }
    renewalPriceCents = Math.round(dollars * 100);
  }

  let nextCrmSecretEnc = studio.crmWebhookSecretEnc;
  if (data.clearCrmSecret) {
    nextCrmSecretEnc = null;
  } else if (data.crmWebhookSecret) {
    nextCrmSecretEnc = await encryptAtRest(
      data.crmWebhookSecret,
      env.GALLERY_SESSION_SECRET,
    );
  }

  await db
    .update(studios)
    .set({
      name: data.businessName,
      businessName: data.businessName,
      photographerName: data.photographerName || null,
      contactEmail: data.contactEmail || null,
      websiteUrl: normalizeWebsiteUrl(data.websiteUrl),
      instagramHandle: normalizeInstagramHandle(data.instagramHandle),
      timezone: data.timezone,
      brandLogoUrl: cleanLogoUrl,
      brandAccentColor: normalizeHexColor(data.brandAccentColor),
      brandBackgroundColor: normalizeHexColor(data.brandBackgroundColor),
      brandHeadingFont: headingFontIds.has(data.brandHeadingFont)
        ? data.brandHeadingFont
        : null,
      brandBodyFont: bodyFontIds.has(data.brandBodyFont)
        ? data.brandBodyFont
        : null,
      defaultGalleryTheme: data.defaultGalleryTheme,
      defaultHeroLayout: data.defaultHeroLayout,
      defaultPrivacyMode: data.defaultPrivacyMode,
      defaultRequireGuestEmail: data.defaultRequireGuestEmail,
      defaultExpiryMonths: data.defaultExpiryMonths,
      archiveRenewalPriceCents: renewalPriceCents,
      crmWebhookUrl: cleanCrmWebhookUrl,
      crmActivityWebhookUrl: cleanCrmActivityWebhookUrl,
      crmWebhookSecretEnc: nextCrmSecretEnc,
      blogMediaBaseUrl: cleanBlogMediaBaseUrl,
      blogDeployHookUrl: cleanBlogDeployHookUrl,
      gallerySectionLabel: normalizeGallerySectionLabel(data.gallerySectionLabel),
      updatedAt: new Date(),
    })
    .where(eq(studios.id, studio.id));

  await invalidatePhotographerSessionCache(null, studio.id);

  return context.redirect("/app/settings?notice=settings_saved");
};
