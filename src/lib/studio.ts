import { eq, sql } from "drizzle-orm";
import type { Db } from "../db";
import { studios, type Studio } from "../db/schema";
import { DEMO_STUDIO_SLUG } from "./demo";
import {
  type AppEnv,
  isDemoUserEmail,
  isMultiStudioSignupEnabled,
} from "./env";
import { createId, slugify } from "./id";
import { sanitizePublicHttpsUrl } from "./security";

export const DEFAULT_GALLERY_SECTION_LABEL = "Folder";

export const GALLERY_SECTION_LABEL_SUGGESTIONS = [
  "Folder",
  "Set",
  "Section",
  "Chapter",
  "Collection",
  "Category",
  "Part",
] as const;

export type GallerySectionLabel = {
  singular: string;
  plural: string;
  singularLower: string;
  pluralLower: string;
};

const INVARIANT_SECTION_PLURALS = new Set(["series", "species"]);

export function normalizeGallerySectionLabel(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 32)
    .trim();
  if (!cleaned) return null;
  if (cleaned.toLowerCase() === DEFAULT_GALLERY_SECTION_LABEL.toLowerCase()) {
    return null;
  }
  return cleaned;
}

export function pluralizeSectionLabel(singular: string): string {
  const trimmed = singular.trim();
  if (!trimmed) return "Folders";
  const lower = trimmed.toLowerCase();
  const isAllCaps = trimmed.length > 1 && trimmed === trimmed.toUpperCase();

  if (INVARIANT_SECTION_PLURALS.has(lower)) {
    return trimmed;
  }
  if (/[^aeiou]y$/i.test(trimmed)) {
    return `${trimmed.slice(0, -1)}${isAllCaps ? "IES" : "ies"}`;
  }
  if (/(?:s|x|z|ch|sh)$/i.test(trimmed)) {
    return `${trimmed}${isAllCaps ? "ES" : "es"}`;
  }
  return `${trimmed}${isAllCaps ? "S" : "s"}`;
}

export function resolveGallerySectionLabel(
  studio?: Pick<Studio, "gallerySectionLabel"> | null,
): GallerySectionLabel {
  const raw = studio?.gallerySectionLabel?.trim() || DEFAULT_GALLERY_SECTION_LABEL;
  const singular = raw.charAt(0).toUpperCase() + raw.slice(1);
  const plural = pluralizeSectionLabel(singular);
  const isAllCaps = singular.length > 1 && singular === singular.toUpperCase();
  return {
    singular,
    plural,
    singularLower: isAllCaps ? singular : singular.toLowerCase(),
    pluralLower: isAllCaps ? plural : plural.toLowerCase(),
  };
}

export function resolveStudioName(
  studio: Pick<Studio, "name" | "businessName">,
): string {
  return studio.businessName?.trim() || studio.name;
}

export function defaultStudioName(userName: string): string {
  const trimmed = userName.trim();
  if (!trimmed) return "My Photography Studio";
  if (/\bphotography\b/i.test(trimmed)) return trimmed;
  return `${trimmed} Photography`;
}

export function normalizeWebsiteUrl(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  return sanitizePublicHttpsUrl(withScheme);
}

export function normalizeInstagramHandle(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  let value = raw.trim();
  if (!value) return null;
  value = value.replace(/^https?:\/\/(?:www\.)?instagram\.com\//i, "");
  value = value.split(/[/?#]/)[0]?.trim() ?? "";
  value = value.replace(/^@+/, "");
  if (!value) return null;
  return `@${value.slice(0, 59)}`;
}

export async function isSignupOpen(
  db: Db,
  env: Pick<AppEnv, "ALLOW_SIGNUP">,
): Promise<boolean> {
  if (isMultiStudioSignupEnabled(env)) {
    return true;
  }
  const existing = await db.query.studios.findFirst({
    columns: { id: true },
  });
  return !existing;
}

export async function ensureStudioForUser(
  db: Db,
  user: { id: string; name: string; email?: string },
  env?: Pick<
    AppEnv,
    | "ALLOW_SIGNUP"
    | "DEMO_LOGIN_ENABLED"
    | "DEMO_EMAIL"
    | "DEMO_PASSWORD"
    | "DEMO_STUDIO_NAME"
  >,
): Promise<Studio | null> {
  const existing = await db.query.studios.findFirst({
    where: eq(studios.ownerUserId, user.id),
  });
  if (existing) {
    if (!existing.contactEmail && user.email) {
      const [updated] = await db
        .update(studios)
        .set({ contactEmail: user.email, updatedAt: new Date() })
        .where(eq(studios.id, existing.id))
        .returning();
      return updated ?? existing;
    }
    return existing;
  }

  // Single-owner mode: lock studio creation once one studio exists (except demo user).
  const allowDemoProvision = Boolean(env && isDemoUserEmail(user.email, env));
  if (allowDemoProvision) {
    // Adopt an existing pre-seeded demo studio (from `npm run seed:demo`) if present.
    const seededDemoStudio =
      (user.email
        ? await db.query.studios.findFirst({
            where: sql`lower(${studios.contactEmail}) = ${user.email.trim().toLowerCase()}`,
          })
        : undefined) ??
      (await db.query.studios.findFirst({
        where: eq(studios.slug, DEMO_STUDIO_SLUG),
      }));

    if (seededDemoStudio) {
      const [adopted] = await db
        .update(studios)
        .set({
          ownerUserId: user.id,
          contactEmail: user.email || seededDemoStudio.contactEmail,
          updatedAt: new Date(),
        })
        .where(eq(studios.id, seededDemoStudio.id))
        .returning();
      return adopted ?? seededDemoStudio;
    }
  }

  if (env && !allowDemoProvision && !(await isSignupOpen(db, env))) {
    return null;
  }

  const studioName =
    (allowDemoProvision && env?.DEMO_STUDIO_NAME?.trim()) ||
    defaultStudioName(user.name);
  const photographerName =
    allowDemoProvision &&
    user.name.trim().toLowerCase() === studioName.toLowerCase()
      ? null
      : user.name.trim() || null;

  const baseSlug = slugify(studioName, 48) || "studio";
  const slug = `${baseSlug}-${createId(6).toLowerCase()}`;

  const [created] = await db
    .insert(studios)
    .values({
      id: createId(),
      name: studioName,
      slug,
      ownerUserId: user.id,
      businessName: studioName,
      photographerName,
      contactEmail: user.email || null,
    })
    .returning();

  return created ?? null;
}
