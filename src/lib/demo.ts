import { eq } from "drizzle-orm";
import type { Db } from "../db";
import { galleries, scenes, studios } from "../db/schema";
import type { DemoPhotoArtSpec } from "./demo-images";
import { createId, createSecretToken } from "./id";
import { hashSecret, sha256Hex } from "./security";

export const DEFAULT_DEMO_STUDIO_NAME = "Cedar & Light Photography";
export const DEMO_STUDIO_SLUG = "demo-cedar-and-light";

export const DEMO_GALLERY_SLUGS = {
  wedding: "demo-payette-lake-wedding",
  family: "demo-boise-foothills-family",
  privateSession: "demo-elena-private-studio",
} as const;

export const DEMO_PASSWORD_GALLERY_PASSWORD = "cedar2026";
export const DEMO_PASSWORD_GALLERY_PIN = "4821";
export const DEMO_PRIVATE_GALLERY_PASSCODE = "studio2026";

export type DemoSeedPhotoSpec = {
  filename: string;
  sceneSlug: string;
  altText: string;
  art: DemoPhotoArtSpec;
  isCover?: boolean;
  hiddenByClient?: boolean;
  favorite?: boolean;
};

export type DemoSeedGallerySpec = {
  key: keyof typeof DEMO_GALLERY_SLUGS;
  slug: string;
  title: string;
  subtitle: string;
  location: string;
  daysAgo: number;
  expiresInMonths: number;
  status: "active" | "draft" | "archived";
  privacyMode: "standard" | "password" | "private";
  theme: "light" | "dark";
  requireGuestEmail: boolean;
  password?: string;
  downloadPin?: string;
  clientName: string;
  clientEmail: string;
  scenes: ReadonlyArray<{ name: string; slug: string }>;
  photos: ReadonlyArray<DemoSeedPhotoSpec>;
};

export const DEMO_GALLERIES_SPEC: readonly DemoSeedGallerySpec[] = [
  {
    key: "wedding",
    slug: DEMO_GALLERY_SLUGS.wedding,
    title: "Hannah & Devon — Payette Lake Wedding",
    subtitle: "McCall, Idaho",
    location: "McCall, ID",
    daysAgo: 28,
    expiresInMonths: 11,
    status: "active",
    privacyMode: "standard",
    theme: "light",
    requireGuestEmail: true,
    clientName: "Hannah & Devon",
    clientEmail: "hannah@example.com",
    scenes: [
      { name: "Highlights", slug: "highlights" },
      { name: "Getting Ready", slug: "getting-ready" },
      { name: "Ceremony", slug: "ceremony" },
      { name: "Portraits & Reception", slug: "portraits-reception" },
    ],
    photos: [
      {
        filename: "CL_0101_Payette_Lake_Hero.jpg",
        sceneSlug: "highlights",
        altText: "Hannah and Devon overlooking Payette Lake at golden hour in McCall, Idaho",
        isCover: true,
        favorite: true,
        art: {
          seed: 101,
          orientation: "landscape",
          style: "lake-sunset",
          palette: [[44, 68, 92], [186, 134, 108], [244, 198, 148], [38, 52, 48]],
        },
      },
      {
        filename: "CL_0108_Morning_Light_Cabin.jpg",
        sceneSlug: "getting-ready",
        altText: "Soft morning window light streaming into the cedar cabin before the ceremony",
        favorite: true,
        art: {
          seed: 108,
          orientation: "portrait",
          style: "alpine-morning",
          palette: [[138, 165, 184], [218, 206, 192], [245, 224, 196], [72, 86, 78]],
        },
      },
      {
        filename: "CL_0124_Bridal_Bouquet_Details.jpg",
        sceneSlug: "getting-ready",
        altText: "Wildflower wedding bouquet resting on linen by the window",
        art: {
          seed: 124,
          orientation: "portrait",
          style: "golden-portrait",
          palette: [[194, 178, 158], [230, 204, 174], [248, 226, 198], [94, 98, 78]],
        },
      },
      {
        filename: "CL_0205_Pine_Grove_Vows.jpg",
        sceneSlug: "ceremony",
        altText: "Lakeside pine grove ceremony as guests gather under afternoon sunlight",
        favorite: true,
        art: {
          seed: 205,
          orientation: "landscape",
          style: "forest-ceremony",
          palette: [[78, 106, 114], [156, 176, 164], [234, 210, 172], [42, 62, 50]],
        },
      },
      {
        filename: "CL_0242_First_Kiss_Dock.jpg",
        sceneSlug: "ceremony",
        altText: "First kiss along the timber dock with Payette Lake mountains behind",
        favorite: true,
        art: {
          seed: 242,
          orientation: "landscape",
          style: "lake-sunset",
          palette: [[58, 86, 108], [164, 146, 138], [242, 206, 164], [46, 58, 56]],
        },
      },
      {
        filename: "CL_0311_Sunset_Shoreline_Walk.jpg",
        sceneSlug: "portraits-reception",
        altText: "Couple walking hand in hand along the rocky shoreline at dusk",
        favorite: true,
        art: {
          seed: 311,
          orientation: "portrait",
          style: "lake-sunset",
          palette: [[62, 74, 98], [198, 138, 112], [248, 196, 138], [48, 44, 46]],
        },
      },
      {
        filename: "CL_0356_Candlelit_Toasts.jpg",
        sceneSlug: "portraits-reception",
        altText: "Warm string lights and candlelit toasts under the open-air pavilion",
        art: {
          seed: 356,
          orientation: "landscape",
          style: "candlelit-reception",
          palette: [[28, 26, 34], [96, 66, 52], [246, 186, 112], [32, 24, 20]],
        },
      },
      {
        filename: "CL_0389_Candid_Test_Frame.jpg",
        sceneSlug: "portraits-reception",
        altText: "Candid evening reception frame hidden by the couple from guests",
        hiddenByClient: true,
        art: {
          seed: 389,
          orientation: "landscape",
          style: "candlelit-reception",
          palette: [[36, 32, 42], [116, 78, 62], [238, 178, 122], [44, 34, 28]],
        },
      },
    ],
  },
  {
    key: "family",
    slug: DEMO_GALLERY_SLUGS.family,
    title: "The Morales Family — Autumn Foothills",
    subtitle: "Golden Hour Family Session",
    location: "Boise, ID",
    daysAgo: 16,
    expiresInMonths: 11,
    status: "active",
    privacyMode: "password",
    theme: "light",
    requireGuestEmail: true,
    password: DEMO_PASSWORD_GALLERY_PASSWORD,
    downloadPin: DEMO_PASSWORD_GALLERY_PIN,
    clientName: "Elena & Marco Morales",
    clientEmail: "morales.family@example.com",
    scenes: [
      { name: "Golden Hour", slug: "golden-hour" },
      { name: "Candid Moments", slug: "candid-moments" },
    ],
    photos: [
      {
        filename: "CL_0401_Foothills_Horizon.jpg",
        sceneSlug: "golden-hour",
        altText: "Morales family standing along the golden Boise Foothills ridge at sunset",
        isCover: true,
        favorite: true,
        art: {
          seed: 401,
          orientation: "landscape",
          style: "autumn-foothills",
          palette: [[86, 102, 124], [212, 152, 106], [248, 206, 144], [116, 78, 46]],
        },
      },
      {
        filename: "CL_0415_Autumn_Grass_Portrait.jpg",
        sceneSlug: "golden-hour",
        altText: "Warm backlit portrait surrounded by tall autumn grasses",
        favorite: true,
        art: {
          seed: 415,
          orientation: "portrait",
          style: "golden-portrait",
          palette: [[166, 134, 104], [224, 176, 122], [250, 218, 162], [108, 76, 48]],
        },
      },
      {
        filename: "CL_0429_Trail_Laughter.jpg",
        sceneSlug: "candid-moments",
        altText: "Candid laughter walking down the sunlit foothills trail together",
        art: {
          seed: 429,
          orientation: "landscape",
          style: "autumn-foothills",
          palette: [[98, 114, 128], [202, 148, 110], [244, 198, 142], [96, 68, 44]],
        },
      },
      {
        filename: "CL_0444_Last_Light_Embrace.jpg",
        sceneSlug: "candid-moments",
        altText: "Final warm blue-hour embrace overlooking the Treasure Valley",
        art: {
          seed: 444,
          orientation: "portrait",
          style: "lake-sunset",
          palette: [[58, 66, 92], [176, 118, 98], [242, 184, 134], [62, 48, 44]],
        },
      },
    ],
  },
  {
    key: "privateSession",
    slug: DEMO_GALLERY_SLUGS.privateSession,
    title: "Elena — Private Studio Session",
    subtitle: "Client-Only Private Gallery",
    location: "Boise, ID",
    daysAgo: 10,
    expiresInMonths: 12,
    status: "active",
    privacyMode: "private",
    theme: "dark",
    requireGuestEmail: false,
    password: DEMO_PRIVATE_GALLERY_PASSCODE,
    clientName: "Elena",
    clientEmail: "elena@example.com",
    scenes: [
      { name: "Window Light", slug: "window-light" },
      { name: "Editorial Shadows", slug: "editorial-shadows" },
    ],
    photos: [
      {
        filename: "CL_0501_Studio_Window_Light.jpg",
        sceneSlug: "window-light",
        altText: "Soft directional studio window light portrait in moody tones",
        isCover: true,
        art: {
          seed: 501,
          orientation: "portrait",
          style: "studio-noir",
          palette: [[58, 52, 48], [164, 138, 118], [218, 186, 156], [24, 21, 20]],
        },
      },
      {
        filename: "CL_0514_Warm_Rim_Silhouette.jpg",
        sceneSlug: "window-light",
        altText: "Warm amber rim lighting against a deep charcoal studio backdrop",
        art: {
          seed: 514,
          orientation: "landscape",
          style: "studio-noir",
          palette: [[48, 44, 42], [154, 126, 102], [226, 188, 146], [20, 18, 18]],
        },
      },
      {
        filename: "CL_0528_Editorial_Shadow_Study.jpg",
        sceneSlug: "editorial-shadows",
        altText: "High-contrast monochrome-inspired editorial studio shadow study",
        art: {
          seed: 528,
          orientation: "portrait",
          style: "studio-noir",
          palette: [[62, 60, 58], [142, 136, 130], [206, 198, 188], [18, 18, 18]],
        },
      },
      {
        filename: "CL_0539_Evening_Studio_Frame.jpg",
        sceneSlug: "editorial-shadows",
        altText: "Intimate studio frame with soft golden key light",
        art: {
          seed: 539,
          orientation: "landscape",
          style: "studio-noir",
          palette: [[52, 46, 44], [170, 132, 108], [230, 192, 154], [22, 20, 20]],
        },
      },
    ],
  },
];

export const DEMO_STUDIO_BRANDING = {
  photographerName: "Maya Lin",
  websiteUrl: "https://example.com",
  instagramHandle: "@cedarandlightphoto",
  brandAccentColor: "#0f766e",
  brandBackgroundColor: "#f7f4ef",
  brandHeadingFont: "fraunces",
  brandBodyFont: "source-sans-3",
  archiveRenewalPriceCents: 3500,
} as const;

/**
 * Lightweight fallback seeder run during demo login if `npm run seed:demo`
 * has not been run yet on the demo branch. Creates studio branding + the 3
 * representative galleries matching `DEMO_GALLERIES_SPEC` without touching R2.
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
      ...DEMO_STUDIO_BRANDING,
      updatedAt: new Date(),
    })
    .where(eq(studios.id, studioId));

  const now = new Date();
  for (const spec of DEMO_GALLERIES_SPEC) {
    const existingSlug = await db.query.galleries.findFirst({
      where: eq(galleries.slug, spec.slug),
      columns: { id: true },
    });
    if (existingSlug) continue;

    const galleryId = createId();
    const expiresAt = new Date(now);
    expiresAt.setMonth(expiresAt.getMonth() + spec.expiresInMonths);

    const [clientAccessTokenHash, galleryPasswordHash, downloadPinHash] =
      await Promise.all([
        sha256Hex(createSecretToken()),
        spec.password ? hashSecret(spec.password) : Promise.resolve(null),
        spec.downloadPin ? hashSecret(spec.downloadPin) : Promise.resolve(null),
      ]);

    await db.insert(galleries).values({
      id: galleryId,
      studioId,
      slug: spec.slug,
      title: spec.title,
      subtitle: spec.subtitle,
      eventDate: new Date(now.getTime() - 1000 * 60 * 60 * 24 * spec.daysAgo),
      location: spec.location,
      status: spec.status,
      privacyMode: spec.privacyMode,
      theme: spec.theme,
      requireGuestEmail: spec.requireGuestEmail,
      galleryPasswordHash,
      downloadPinHash,
      clientName: spec.clientName,
      clientEmail: spec.clientEmail,
      clientAccessTokenHash,
      deliveredAt: new Date(now.getTime() - 1000 * 60 * 60 * 24 * Math.max(1, spec.daysAgo - 10)),
      expiresAt,
    });

    await db.insert(scenes).values(
      spec.scenes.map((scene, idx) => ({
        id: createId(),
        galleryId,
        name: scene.name,
        slug: scene.slug,
        sortOrder: idx,
      })),
    );
  }

  return true;
}
