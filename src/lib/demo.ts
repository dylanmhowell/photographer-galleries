import { eq } from "drizzle-orm";
import type { Db } from "../db";
import { galleries, scenes, studios } from "../db/schema";
import { createId, createSecretToken } from "./id";
import { sha256Hex } from "./security";

export const DEFAULT_DEMO_STUDIO_NAME = "Cedar & Light Photography";

/**
 * Idempotently seeds sample gallery metadata for the optional public demo workspace
 * (`--mode demo`). Never runs on the live studio Worker unless DEMO_* env vars are set.
 */
export async function seedDemoStudioData(
  db: Db,
  studioId: string,
  demoStudioName?: string,
): Promise<boolean> {
  const existing = await db.query.galleries.findFirst({
    where: eq(galleries.studioId, studioId),
    columns: { id: true },
  });
  if (existing) return false;

  const displayName = demoStudioName?.trim() || DEFAULT_DEMO_STUDIO_NAME;
  await db
    .update(studios)
    .set({
      name: displayName,
      businessName: displayName,
      photographerName: "Maya Lin",
      websiteUrl: "https://example.com",
      instagramHandle: "@cedarandlightphoto",
      brandAccentColor: "#0f766e",
      brandBackgroundColor: "#f7f4ef",
      brandHeadingFont: "fraunces",
      brandBodyFont: "source-sans-3",
      archiveRenewalPriceCents: 3500,
      updatedAt: new Date(),
    })
    .where(eq(studios.id, studioId));

  const now = new Date();
  const inElevenMonths = new Date(now);
  inElevenMonths.setMonth(inElevenMonths.getMonth() + 11);

  const weddingId = createId();
  const weddingTokenHash = await sha256Hex(createSecretToken());

  await db.insert(galleries).values({
    id: weddingId,
    studioId,
    slug: `demo-wedding-${createId(5).toLowerCase()}`,
    title: "Hannah & Devon — Payette Lake Wedding",
    subtitle: "McCall, Idaho",
    eventDate: new Date(now.getTime() - 1000 * 60 * 60 * 24 * 28),
    location: "McCall, ID",
    status: "active",
    privacyMode: "standard",
    requireGuestEmail: true,
    clientName: "Hannah & Devon",
    clientEmail: "hannah@example.com",
    clientAccessTokenHash: weddingTokenHash,
    deliveredAt: new Date(now.getTime() - 1000 * 60 * 60 * 24 * 14),
    expiresAt: inElevenMonths,
  });

  await db.insert(scenes).values([
    { id: createId(), galleryId: weddingId, name: "Highlights", slug: "highlights", sortOrder: 0 },
    { id: createId(), galleryId: weddingId, name: "Getting Ready", slug: "getting-ready", sortOrder: 1 },
    { id: createId(), galleryId: weddingId, name: "Ceremony", slug: "ceremony", sortOrder: 2 },
    { id: createId(), galleryId: weddingId, name: "Portraits", slug: "portraits", sortOrder: 3 },
    { id: createId(), galleryId: weddingId, name: "Reception", slug: "reception", sortOrder: 4 },
  ]);

  const boudoirId = createId();
  const boudoirTokenHash = await sha256Hex(createSecretToken());
  await db.insert(galleries).values({
    id: boudoirId,
    studioId,
    slug: `demo-private-${createId(5).toLowerCase()}`,
    title: "Elena — Private Studio Session",
    subtitle: "Client-Only Private Gallery",
    eventDate: new Date(now.getTime() - 1000 * 60 * 60 * 24 * 10),
    location: "Boise, ID",
    status: "draft",
    privacyMode: "private",
    requireGuestEmail: false,
    clientName: "Elena",
    clientEmail: "elena@example.com",
    clientAccessTokenHash: boudoirTokenHash,
  });

  return true;
}
