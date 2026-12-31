/**
 * Idempotent public demo seed script (`npm run seed:demo`).
 *
 * Usage:
 *   npm run seed:demo
 *   node --import ./scripts/ts-loader.mjs scripts/seed-demo.mjs --demo [--skip-r2] [--force-r2]
 *
 * Safety guard:
 * - Refuses to run unless `--demo` is explicitly passed.
 * - Reads `.env.demo` (never `.env.local`).
 * - Refuses to run if `DEMO_LOGIN_ENABLED` is disabled, if `NEON_BRANCH` is
 *   `production` or `main`, or if `DATABASE_URL` / target R2 bucket matches `.env.local`.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";
import { and, asc, eq, sql } from "drizzle-orm";
import { createDb } from "../src/db/index.ts";
import {
  blogStories,
  favoriteItems,
  favoriteLists,
  galleries,
  galleryAnalyticsEvents,
  galleryVisitors,
  photos,
  scenes,
  studios,
} from "../src/db/schema.ts";
import {
  DEFAULT_DEMO_STUDIO_NAME,
  DEMO_GALLERIES_SPEC,
  DEMO_GALLERY_SLUGS,
  DEMO_PASSWORD_GALLERY_PASSWORD,
  DEMO_PASSWORD_GALLERY_PIN,
  DEMO_PRIVATE_GALLERY_PASSCODE,
  DEMO_STUDIO_BRANDING,
  DEMO_STUDIO_SLUG,
} from "../src/lib/demo.ts";
import { generateDemoPhotoVariants } from "../src/lib/demo-images.ts";
import { isDemoLoginEnabled } from "../src/lib/env.ts";
import { createId } from "../src/lib/id.ts";
import {
  buildPhotoKeyPrefix,
  createR2PresignedPutUrl,
  hasPresignedR2Config,
  photoObjectKey,
  photoVariantContentType,
} from "../src/lib/r2.ts";
import { hashSecret } from "../src/lib/security.ts";
import { mintClientAccessCredentials } from "../src/lib/client-link.ts";

const PROTECTED_BRANCH_NAMES = new Set(["production", "prod", "main", "master"]);

/**
 * @param {string[]} argv
 */
export function parseDemoSeedArgs(argv) {
  const out = {
    demo: false,
    envFile: ".env.demo",
    skipR2: false,
    forceR2: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--demo") out.demo = true;
    else if (arg === "--skip-r2") out.skipR2 = true;
    else if (arg === "--force-r2") out.forceR2 = true;
    else if (arg === "--env-file" && argv[i + 1]) {
      out.envFile = argv[++i];
    }
  }
  return out;
}

/**
 * Validates that the target environment is unambiguously a demo deployment
 * and never the live studio production database or R2 bucket.
 *
 * @param {{
 *   args: { demo?: boolean; envFile?: string; skipR2?: boolean; forceR2?: boolean };
 *   demoVars: Record<string, string | undefined>;
 *   prodVars?: Record<string, string | undefined> | null;
 * }} opts
 */
export function validateDemoSeedConfig({
  args,
  demoVars,
  prodVars = null,
}) {
  if (!args?.demo) {
    throw new Error(
      "Refusing to run without explicit `--demo` flag. Usage: npm run seed:demo (or pass --demo).",
    );
  }

  if (!demoVars.DATABASE_URL?.trim()) {
    throw new Error("DATABASE_URL is missing in the demo env file.");
  }

  if (!isDemoLoginEnabled(demoVars)) {
    throw new Error(
      "DEMO_LOGIN_ENABLED with valid DEMO_EMAIL and DEMO_PASSWORD (8+ chars) must be set in .env.demo.",
    );
  }

  const branch = demoVars.NEON_BRANCH?.trim().toLowerCase();
  if (branch && PROTECTED_BRANCH_NAMES.has(branch)) {
    throw new Error(
      `Refusing to seed demo data into protected NEON_BRANCH="${demoVars.NEON_BRANCH}". Point .env.demo at a dedicated Neon demo branch.`,
    );
  }

  const r2Bucket =
    demoVars.R2_BUCKET_NAME?.trim() ||
    demoVars.CF_DEMO_R2_BUCKET?.trim() ||
    "";

  if (prodVars) {
    if (
      prodVars.DATABASE_URL?.trim() &&
      prodVars.DATABASE_URL.trim() === demoVars.DATABASE_URL.trim()
    ) {
      throw new Error(
        "Refusing to run: .env.demo DATABASE_URL matches .env.local DATABASE_URL (production guard).",
      );
    }
    const prodBucket =
      prodVars.R2_BUCKET_NAME?.trim() || prodVars.CF_R2_BUCKET?.trim() || "";
    if (r2Bucket && prodBucket && r2Bucket === prodBucket) {
      throw new Error(
        `Refusing to run: demo R2 bucket "${r2Bucket}" matches production R2 bucket in .env.local.`,
      );
    }
  }

  return {
    databaseUrl: demoVars.DATABASE_URL.trim(),
    demoEmail: demoVars.DEMO_EMAIL.trim().toLowerCase(),
    demoStudioName: demoVars.DEMO_STUDIO_NAME?.trim() || DEFAULT_DEMO_STUDIO_NAME,
    r2Bucket: r2Bucket || "photographer-galleries-demo",
    appUrl: (demoVars.APP_URL || demoVars.PUBLIC_APP_URL || "http://localhost:4321").trim(),
  };
}

/**
 * Inspect existing photos in a demo gallery to determine whether the gallery
 * already contains real uploaded photography (i.e. any photo whose filename is
 * not one of the synthetic placeholder specs).
 *
 * When real photos are present, `seed-demo.mjs` preserves the gallery's photos,
 * folders, cover selection, and blog stories instead of re-inserting synthetic
 * placeholder rows over real photography.
 *
 * @template {{ id: string; filename: string }} TPhoto
 * @param {readonly TPhoto[]} existingPhotos
 * @param {readonly { filename: string }[]} specPhotos
 */
export function classifyGalleryPhotosForDemoSeed(existingPhotos, specPhotos) {
  const syntheticNames = new Set(
    specPhotos.map((p) => p.filename.trim().toLowerCase()),
  );
  /** @type {TPhoto[]} */
  const realPhotos = [];
  /** @type {TPhoto[]} */
  const syntheticPhotos = [];

  for (const photo of existingPhotos) {
    const key = photo.filename.trim().toLowerCase();
    if (syntheticNames.has(key)) {
      syntheticPhotos.push(photo);
    } else {
      realPhotos.push(photo);
    }
  }

  const hasRealPhotos = realPhotos.length > 0;
  return {
    realPhotos,
    syntheticPhotos,
    hasRealPhotos,
    shouldSeedSyntheticPhotos: !hasRealPhotos,
  };
}

/**
 * Resolve `coverPhotoId` and `blocks` for a seeded blog story without
 * clobbering existing story media when the linked gallery holds real photos.
 *
 * @param {{
 *   existingStory: { coverPhotoId: string | null; blocks: unknown[] } | null | undefined;
 *   galleryHasRealPhotos: boolean;
 *   realPhotos: ReadonlyArray<{ id: string }>;
 *   syntheticCoverPhotoId: string | null;
 *   syntheticBlocks: ReadonlyArray<Record<string, unknown>>;
 * }} opts
 */
export function resolveSeededBlogStoryMedia({
  existingStory,
  galleryHasRealPhotos,
  realPhotos,
  syntheticCoverPhotoId,
  syntheticBlocks,
}) {
  if (!galleryHasRealPhotos) {
    return {
      coverPhotoId: syntheticCoverPhotoId,
      blocks: syntheticBlocks,
      preserved: false,
    };
  }

  if (existingStory) {
    return {
      coverPhotoId: existingStory.coverPhotoId,
      blocks: existingStory.blocks,
      preserved: true,
    };
  }

  // First-time story creation on a gallery that already has real photos:
  // populate row slots sequentially from the real photos instead of empty synthetic IDs.
  const layoutSlotCount = (layout, fallbackCount) => {
    if (fallbackCount > 0) return fallbackCount;
    if (layout === "2-up") return 2;
    if (
      layout === "3-up" ||
      layout === "1-left-2-right" ||
      layout === "2-left-1-right"
    ) {
      return 3;
    }
    return 1;
  };
  let cursor = 0;
  const blocks = syntheticBlocks.map((block) => {
    if (block.type !== "row" || !Array.isArray(block.photoIds)) {
      return block;
    }
    const slotCount = layoutSlotCount(block.layout, block.photoIds.length);
    const chosen = [];
    for (let i = 0; i < slotCount && cursor < realPhotos.length; i += 1) {
      chosen.push(realPhotos[cursor].id);
      cursor += 1;
    }
    return { ...block, photoIds: chosen };
  });

  return {
    coverPhotoId: realPhotos[0]?.id ?? null,
    blocks,
    preserved: false,
  };
}

async function putSignedUrl(url, contentType, bytes) {
  const res = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: bytes,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`R2 PUT failed (${res.status}): ${body.slice(0, 200)}`);
  }
}

async function uploadToR2({
  demoVars,
  bucketName,
  key,
  contentType,
  bytes,
  tmpDir,
}) {
  if (
    hasPresignedR2Config({
      ...demoVars,
      R2_BUCKET_NAME: bucketName,
    })
  ) {
    const signedUrl = await createR2PresignedPutUrl({
      accountId: demoVars.R2_ACCOUNT_ID.trim(),
      accessKeyId: demoVars.R2_ACCESS_KEY_ID.trim(),
      secretAccessKey: demoVars.R2_SECRET_ACCESS_KEY.trim(),
      bucketName,
      key,
      contentType,
    });
    await putSignedUrl(signedUrl, contentType, bytes);
    return "sigv4";
  }

  // Fallback to wrangler CLI (`wrangler r2 object put --remote`) when S3 API keys aren't configured.
  const tmpFile = path.join(tmpDir, `${createId(10)}.bin`);
  await fsp.writeFile(tmpFile, bytes);
  try {
    const wranglerPkg = createRequire(import.meta.url).resolve("wrangler/package.json");
    const wranglerBin = path.join(path.dirname(wranglerPkg), "bin", "wrangler.js");
    const result = spawnSync(
      process.execPath,
      [
        wranglerBin,
        "r2",
        "object",
        "put",
        `${bucketName}/${key}`,
        "--file",
        tmpFile,
        "--content-type",
        contentType,
        "--remote",
      ],
      { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(
        `wrangler r2 object put failed (${result.status}): ${(result.stderr || result.stdout || "").trim()}`,
      );
    }
    return "wrangler";
  } finally {
    await fsp.unlink(tmpFile).catch(() => {});
  }
}

async function resolveDemoOwnerUserId(db, demoEmail) {
  try {
    const rows = await db.execute(
      sql`select id from neon_auth."user" where lower(email) = ${demoEmail} limit 1`,
    );
    const id = rows?.rows?.[0]?.id;
    if (typeof id === "string" && id.trim()) {
      return id.trim();
    }
  } catch {
    // `neon_auth.user` may not exist yet before first login; `ensureStudioForUser` adopts by email.
  }
  return `demo-owner-${demoEmail}`;
}

async function ensureDemoStudio(db, { demoEmail, demoStudioName }) {
  const ownerUserId = await resolveDemoOwnerUserId(db, demoEmail);
  const now = new Date();

  const existing =
    (await db.query.studios.findFirst({
      where: eq(studios.ownerUserId, ownerUserId),
    })) ??
    (await db.query.studios.findFirst({
      where: sql`lower(${studios.contactEmail}) = ${demoEmail}`,
    })) ??
    (await db.query.studios.findFirst({
      where: eq(studios.slug, DEMO_STUDIO_SLUG),
    }));

  if (existing) {
    const [updated] = await db
      .update(studios)
      .set({
        name: demoStudioName,
        businessName: demoStudioName,
        contactEmail: demoEmail,
        ...DEMO_STUDIO_BRANDING,
        updatedAt: now,
      })
      .where(eq(studios.id, existing.id))
      .returning();
    return updated ?? existing;
  }

  const [created] = await db
    .insert(studios)
    .values({
      id: createId(),
      name: demoStudioName,
      slug: DEMO_STUDIO_SLUG,
      ownerUserId,
      businessName: demoStudioName,
      contactEmail: demoEmail,
      ...DEMO_STUDIO_BRANDING,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  return created;
}

async function main() {
  const args = parseDemoSeedArgs(process.argv.slice(2));
  const envPath = path.resolve(args.envFile);
  if (!fs.existsSync(envPath)) {
    throw new Error(
      `Demo env file not found at ${envPath}. Copy .env.example to .env.demo and configure your Neon demo branch + demo R2 bucket first.`,
    );
  }

  const demoVars = parse(fs.readFileSync(envPath, "utf8"));
  const prodPath = path.resolve(".env.local");
  const prodVars = fs.existsSync(prodPath)
    ? parse(fs.readFileSync(prodPath, "utf8"))
    : null;

  const cfg = validateDemoSeedConfig({ args, demoVars, prodVars });
  const masterSecret =
    demoVars.GALLERY_SESSION_SECRET?.trim() || demoVars.NEON_AUTH_COOKIE_SECRET?.trim();
  if (!masterSecret) {
    throw new Error(
      "GALLERY_SESSION_SECRET or NEON_AUTH_COOKIE_SECRET must be set in .env.demo to mint Client Link credentials.",
    );
  }
  const db = createDb(cfg.databaseUrl);
  const now = new Date();

  console.log(`Seeding public demo workspace (${cfg.demoStudioName})...`);
  const studio = await ensureDemoStudio(db, cfg);
  console.log(`  Studio: ${studio.businessName || studio.name} (${studio.slug})`);

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "pg-demo-seed-"));
  const seededPhotosByGallerySlug = new Map();
  let uploadedObjects = 0;
  let uploadTransport = args.skipR2 ? "skipped" : "none";

  try {
    for (const spec of DEMO_GALLERIES_SPEC) {
      const expiresAt = new Date(now);
      expiresAt.setMonth(expiresAt.getMonth() + spec.expiresInMonths);
      const eventDate = new Date(now.getTime() - 1000 * 60 * 60 * 24 * spec.daysAgo);
      const deliveredAt = new Date(
        now.getTime() - 1000 * 60 * 60 * 24 * Math.max(1, spec.daysAgo - 10),
      );

      const [passwordHash, pinHash] = await Promise.all([
        spec.password ? hashSecret(spec.password) : Promise.resolve(null),
        spec.downloadPin ? hashSecret(spec.downloadPin) : Promise.resolve(null),
      ]);

      let gallery = await db.query.galleries.findFirst({
        where: eq(galleries.slug, spec.slug),
      });

      if (gallery) {
        if (gallery.studioId !== studio.id) {
          throw new Error(
            `Gallery slug "${spec.slug}" belongs to a different studio (${gallery.studioId}).`,
          );
        }
        const updateSet = {
          title: spec.title,
          subtitle: spec.subtitle,
          location: spec.location,
          eventDate,
          status: spec.status,
          storageClass: "standard",
          privacyMode: spec.privacyMode,
          theme: spec.theme,
          heroLayout: spec.heroLayout,
          requireGuestEmail: spec.requireGuestEmail,
          galleryPasswordHash: passwordHash,
          downloadPinHash: pinHash,
          clientName: spec.clientName,
          clientEmail: spec.clientEmail,
          deliveredAt,
          expiresAt,
          archivedAt: null,
          updatedAt: now,
        };
        if (!gallery.clientAccessTokenEnc) {
          const creds = await mintClientAccessCredentials(masterSecret);
          updateSet.clientAccessTokenHash = creds.tokenHash;
          updateSet.clientAccessTokenEnc = creds.tokenEnc;
        }
        const [updated] = await db
          .update(galleries)
          .set(updateSet)
          .where(eq(galleries.id, gallery.id))
          .returning();
        gallery = updated ?? gallery;
      } else {
        const creds = await mintClientAccessCredentials(masterSecret);
        const [created] = await db
          .insert(galleries)
          .values({
            id: createId(),
            studioId: studio.id,
            slug: spec.slug,
            title: spec.title,
            subtitle: spec.subtitle,
            location: spec.location,
            eventDate,
            status: spec.status,
            storageClass: "standard",
            privacyMode: spec.privacyMode,
            theme: spec.theme,
            heroLayout: spec.heroLayout,
            requireGuestEmail: spec.requireGuestEmail,
            galleryPasswordHash: passwordHash,
            downloadPinHash: pinHash,
            clientName: spec.clientName,
            clientEmail: spec.clientEmail,
            clientAccessTokenHash: creds.tokenHash,
            clientAccessTokenEnc: creds.tokenEnc,
            deliveredAt,
            expiresAt,
          })
          .returning();
        gallery = created;
      }

      // Inspect existing photos first: if the gallery already has real uploaded
      // photos, preserve its photos, folders, cover selection, and stories
      // instead of re-inserting synthetic placeholder rows on top of them.
      const existingPhotos = await db
        .select()
        .from(photos)
        .where(eq(photos.galleryId, gallery.id))
        .orderBy(asc(photos.sortOrder), asc(photos.createdAt));

      const photoClassification = classifyGalleryPhotosForDemoSeed(
        existingPhotos,
        spec.photos,
      );
      const { realPhotos, hasRealPhotos, shouldSeedSyntheticPhotos } =
        photoClassification;

      const photoRecordsByFilename = new Map();

      if (shouldSeedSyntheticPhotos) {
        // Upsert scenes deterministically by (galleryId, slug)
        const sceneIdBySlug = new Map();
        const existingScenes = await db
          .select()
          .from(scenes)
          .where(eq(scenes.galleryId, gallery.id));
        const existingScenesBySlug = new Map(existingScenes.map((s) => [s.slug, s]));

        for (let i = 0; i < spec.scenes.length; i += 1) {
          const s = spec.scenes[i];
          const found = existingScenesBySlug.get(s.slug);
          if (found) {
            await db
              .update(scenes)
              .set({ name: s.name, sortOrder: i, updatedAt: now })
              .where(eq(scenes.id, found.id));
            sceneIdBySlug.set(s.slug, found.id);
          } else {
            const [inserted] = await db
              .insert(scenes)
              .values({
                id: createId(),
                galleryId: gallery.id,
                name: s.name,
                slug: s.slug,
                sortOrder: i,
              })
              .returning();
            sceneIdBySlug.set(s.slug, inserted.id);
          }
        }

        const existingByFilename = new Map(
          existingPhotos.map((p) => [p.filename.toLowerCase(), p]),
        );

        let coverPhotoId = null;

        for (let i = 0; i < spec.photos.length; i += 1) {
          const pSpec = spec.photos[i];
          const sceneId = sceneIdBySlug.get(pSpec.sceneSlug) ?? null;
          const found = existingByFilename.get(pSpec.filename.toLowerCase());
          const needsUpload = !args.skipR2 && (!found || args.forceR2);

          const photoId = found?.id ?? createId();
          const r2KeyPrefix =
            found?.r2KeyPrefix ?? buildPhotoKeyPrefix(studio.id, gallery.id, photoId);

          let variants = null;
          if (!found || needsUpload) {
            variants = generateDemoPhotoVariants(pSpec.art);
          }

          if (needsUpload && variants) {
            const items = [
              ["thumb", variants.thumbBuffer],
              ["web", variants.webBuffer],
              ["full", variants.fullBuffer],
            ];
            for (const [variant, bytes] of items) {
              uploadTransport = await uploadToR2({
                demoVars,
                bucketName: cfg.r2Bucket,
                key: photoObjectKey(r2KeyPrefix, variant),
                contentType: photoVariantContentType(variant),
                bytes,
                tmpDir,
              });
              uploadedObjects += 1;
            }
          }

          if (found) {
            const [updated] = await db
              .update(photos)
              .set({
                sceneId,
                altText: pSpec.altText,
                sortOrder: i,
                hiddenByClient: Boolean(pSpec.hiddenByClient),
                ...(variants
                  ? {
                      width: variants.width,
                      height: variants.height,
                      fullBytes: variants.fullBytes,
                      fullCrc32: variants.fullCrc32,
                      webBytes: variants.webBytes,
                      webCrc32: variants.webCrc32,
                      thumbBytes: variants.thumbBytes,
                    }
                  : {}),
              })
              .where(eq(photos.id, found.id))
              .returning();
            photoRecordsByFilename.set(pSpec.filename, updated ?? found);
          } else {
            const [inserted] = await db
              .insert(photos)
              .values({
                id: photoId,
                galleryId: gallery.id,
                sceneId,
                filename: pSpec.filename,
                r2KeyPrefix,
                mimeType: "image/jpeg",
                width: variants.width,
                height: variants.height,
                fullBytes: variants.fullBytes,
                fullCrc32: variants.fullCrc32,
                webBytes: variants.webBytes,
                webCrc32: variants.webCrc32,
                thumbBytes: variants.thumbBytes,
                altText: pSpec.altText,
                sortOrder: i,
                hiddenByClient: Boolean(pSpec.hiddenByClient),
              })
              .returning();
            photoRecordsByFilename.set(pSpec.filename, inserted);
          }

          if (pSpec.isCover) {
            coverPhotoId = photoId;
          }
        }

        if (coverPhotoId) {
          await db
            .update(galleries)
            .set({ coverPhotoId, updatedAt: now })
            .where(eq(galleries.id, gallery.id));
        }
      } else {
        const existingPhotoIds = new Set(existingPhotos.map((p) => p.id));
        if (
          realPhotos.length > 0 &&
          (!gallery.coverPhotoId || !existingPhotoIds.has(gallery.coverPhotoId))
        ) {
          await db
            .update(galleries)
            .set({ coverPhotoId: realPhotos[0].id, updatedAt: now })
            .where(eq(galleries.id, gallery.id));
        }
      }

      // Seed realistic sample visitor & Favorites list on the wedding gallery
      if (spec.key === "wedding") {
        let clientVisitor = await db.query.galleryVisitors.findFirst({
          where: and(
            eq(galleryVisitors.galleryId, gallery.id),
            eq(galleryVisitors.email, spec.clientEmail),
          ),
        });
        if (!clientVisitor) {
          const [inserted] = await db
            .insert(galleryVisitors)
            .values({
              id: createId(),
              galleryId: gallery.id,
              email: spec.clientEmail,
              name: spec.clientName,
              role: "client",
              viewCount: 6,
              downloadCount: 2,
            })
            .returning();
          clientVisitor = inserted;
        }

        const guestEmail = "clara.guest@example.com";
        let guestVisitor = await db.query.galleryVisitors.findFirst({
          where: and(
            eq(galleryVisitors.galleryId, gallery.id),
            eq(galleryVisitors.email, guestEmail),
          ),
        });
        if (!guestVisitor) {
          const [insertedGuest] = await db
            .insert(galleryVisitors)
            .values({
              id: createId(),
              galleryId: gallery.id,
              email: guestEmail,
              name: "Aunt Clara",
              role: "guest",
              viewCount: 3,
              downloadCount: 1,
            })
            .returning();
          guestVisitor = insertedGuest;
        }

        let favList = await db.query.favoriteLists.findFirst({
          where: and(
            eq(favoriteLists.galleryId, gallery.id),
            eq(favoriteLists.visitorId, clientVisitor.id),
            eq(favoriteLists.name, "Album Selects"),
          ),
        });
        if (!favList) {
          const [inserted] = await db
            .insert(favoriteLists)
            .values({
              id: createId(),
              galleryId: gallery.id,
              visitorId: clientVisitor.id,
              name: "Album Selects",
            })
            .returning();
          favList = inserted;
        }

        if (shouldSeedSyntheticPhotos) {
          for (const pSpec of spec.photos) {
            if (!pSpec.favorite) continue;
            const record = photoRecordsByFilename.get(pSpec.filename);
            if (!record) continue;
            await db
              .insert(favoriteItems)
              .values({
                id: createId(),
                listId: favList.id,
                photoId: record.id,
              })
              .onConflictDoNothing();
          }
        }

        // Seed idempotent sample analytics events (client, identified guest, and anonymous guest)
        const existingEvent = await db.query.galleryAnalyticsEvents.findFirst({
          where: eq(galleryAnalyticsEvents.galleryId, gallery.id),
          columns: { id: true },
        });
        if (!existingEvent) {
          const seededPhotos = hasRealPhotos
            ? realPhotos
            : Array.from(photoRecordsByFilename.values());
          const dayMs = 24 * 60 * 60 * 1000;
          const sampleEvents = [];
          const pickPhoto = (idx) => seededPhotos[idx % seededPhotos.length]?.id ?? null;

          if (seededPhotos.length > 0) {
            sampleEvents.push(
              {
                id: createId(),
                studioId: studio.id,
                galleryId: gallery.id,
                visitorId: clientVisitor.id,
                actorRole: "client",
                eventType: "gallery_view",
                photoCount: 1,
                createdAt: new Date(now.getTime() - 6 * dayMs),
              },
              {
                id: createId(),
                studioId: studio.id,
                galleryId: gallery.id,
                visitorId: clientVisitor.id,
                actorRole: "client",
                eventType: "gallery_view",
                photoCount: 1,
                createdAt: new Date(now.getTime() - 2 * dayMs),
              },
              {
                id: createId(),
                studioId: studio.id,
                galleryId: gallery.id,
                photoId: pickPhoto(0),
                visitorId: clientVisitor.id,
                actorRole: "client",
                eventType: "photo_view",
                photoCount: 1,
                createdAt: new Date(now.getTime() - 6 * dayMs + 60_000),
              },
              {
                id: createId(),
                studioId: studio.id,
                galleryId: gallery.id,
                photoId: pickPhoto(1),
                visitorId: clientVisitor.id,
                actorRole: "client",
                eventType: "photo_view",
                photoCount: 1,
                createdAt: new Date(now.getTime() - 6 * dayMs + 120_000),
              },
              {
                id: createId(),
                studioId: studio.id,
                galleryId: gallery.id,
                photoId: pickPhoto(0),
                visitorId: clientVisitor.id,
                actorRole: "client",
                eventType: "photo_download",
                downloadSize: "full",
                downloadScope: "single",
                photoCount: 1,
                createdAt: new Date(now.getTime() - 2 * dayMs + 90_000),
              },
              {
                id: createId(),
                studioId: studio.id,
                galleryId: gallery.id,
                visitorId: clientVisitor.id,
                actorRole: "client",
                eventType: "zip_download",
                downloadSize: "full",
                downloadScope: "gallery",
                photoCount: seededPhotos.length,
                metadata: { scopeLabel: gallery.title, partNumber: 1, totalParts: 1 },
                createdAt: new Date(now.getTime() - 2 * dayMs + 180_000),
              },
              {
                id: createId(),
                studioId: studio.id,
                galleryId: gallery.id,
                visitorId: guestVisitor?.id ?? null,
                actorRole: "guest",
                eventType: "gallery_view",
                photoCount: 1,
                createdAt: new Date(now.getTime() - 4 * dayMs),
              },
              {
                id: createId(),
                studioId: studio.id,
                galleryId: gallery.id,
                photoId: pickPhoto(0),
                visitorId: guestVisitor?.id ?? null,
                actorRole: "guest",
                eventType: "photo_view",
                photoCount: 1,
                createdAt: new Date(now.getTime() - 4 * dayMs + 60_000),
              },
              {
                id: createId(),
                studioId: studio.id,
                galleryId: gallery.id,
                photoId: pickPhoto(2),
                visitorId: guestVisitor?.id ?? null,
                actorRole: "guest",
                eventType: "photo_download",
                downloadSize: "web",
                downloadScope: "single",
                photoCount: 1,
                createdAt: new Date(now.getTime() - 4 * dayMs + 120_000),
              },
              {
                id: createId(),
                studioId: studio.id,
                galleryId: gallery.id,
                visitorId: null,
                actorRole: "guest",
                eventType: "gallery_view",
                sessionKey: "demo-anon-guest-1",
                photoCount: 1,
                createdAt: new Date(now.getTime() - 1 * dayMs),
              },
              {
                id: createId(),
                studioId: studio.id,
                galleryId: gallery.id,
                photoId: pickPhoto(1),
                visitorId: null,
                actorRole: "guest",
                eventType: "photo_view",
                sessionKey: "demo-anon-guest-1",
                photoCount: 1,
                createdAt: new Date(now.getTime() - 1 * dayMs + 45_000),
              },
              {
                id: createId(),
                studioId: studio.id,
                galleryId: gallery.id,
                photoId: pickPhoto(1),
                visitorId: null,
                actorRole: "guest",
                eventType: "photo_download",
                sessionKey: "demo-anon-guest-1",
                downloadSize: "web",
                downloadScope: "single",
                photoCount: 1,
                createdAt: new Date(now.getTime() - 1 * dayMs + 90_000),
              },
            );
            await db.insert(galleryAnalyticsEvents).values(sampleEvents);
          }
        }
      }

      seededPhotosByGallerySlug.set(spec.slug, {
        gallery,
        hasRealPhotos,
        realPhotos,
        photosByFilename: photoRecordsByFilename,
      });
      console.log(
        hasRealPhotos
          ? `  Gallery [${spec.privacyMode}]: /g/${gallery.slug} (preserved ${realPhotos.length} existing real photos)`
          : `  Gallery [${spec.privacyMode}]: /g/${gallery.slug} (${spec.photos.length} photos)`,
      );
    }

    // Seed 2 published Blog Stories using demo gallery photos
    const weddingData = seededPhotosByGallerySlug.get(DEMO_GALLERY_SLUGS.wedding);
    const familyData = seededPhotosByGallerySlug.get(DEMO_GALLERY_SLUGS.family);

    const pId = (data, filename) => data?.photosByFilename.get(filename)?.id ?? null;

    const weddingStoryBlocks = [
      {
        id: "w-h1",
        type: "heading",
        level: 2,
        text: "Morning Light Among the Pines",
      },
      {
        id: "w-t1",
        type: "text",
        markdown:
          "Hannah and Devon started their wedding morning in a quiet cedar cabin overlooking **Payette Lake**. Soft mountain mist lingered across the shoreline as family gathered for coffee and handwritten vows.",
      },
      {
        id: "w-r1",
        type: "row",
        layout: "2-up",
        photoIds: [
          pId(weddingData, "CL_0108_Morning_Light_Cabin.jpg"),
          pId(weddingData, "CL_0124_Bridal_Bouquet_Details.jpg"),
        ].filter(Boolean),
      },
      {
        id: "w-h2",
        type: "heading",
        level: 2,
        text: "Lakeside Vows & Golden Hour Portraits",
      },
      {
        id: "w-r2",
        type: "row",
        layout: "1-left-2-right",
        photoIds: [
          pId(weddingData, "CL_0311_Sunset_Shoreline_Walk.jpg"),
          pId(weddingData, "CL_0205_Pine_Grove_Vows.jpg"),
          pId(weddingData, "CL_0242_First_Kiss_Dock.jpg"),
        ].filter(Boolean),
      },
      {
        id: "w-r3",
        type: "row",
        layout: "1-up",
        photoIds: [pId(weddingData, "CL_0356_Candlelit_Toasts.jpg")].filter(Boolean),
      },
    ];

    const familyStoryBlocks = [
      {
        id: "f-h1",
        type: "heading",
        level: 2,
        text: "Last Light Over the Boise Foothills",
      },
      {
        id: "f-t1",
        type: "text",
        markdown:
          "October light in the **Boise Foothills** turns every ridge gold for thirty unforgettable minutes. Elena and Marco brought the kids out just before sunset for relaxed portraits along the trail.",
      },
      {
        id: "f-r1",
        type: "row",
        layout: "2-left-1-right",
        photoIds: [
          pId(familyData, "CL_0401_Foothills_Horizon.jpg"),
          pId(familyData, "CL_0429_Trail_Laughter.jpg"),
          pId(familyData, "CL_0415_Autumn_Grass_Portrait.jpg"),
        ].filter(Boolean),
      },
      {
        id: "f-r2",
        type: "row",
        layout: "1-up",
        photoIds: [pId(familyData, "CL_0444_Last_Light_Embrace.jpg")].filter(Boolean),
      },
    ];

    const storiesToSeed = [
      {
        slug: "payette-lake-summer-wedding",
        title: "Payette Lake Summer Wedding in McCall, Idaho",
        description:
          "A warm lakeside celebration surrounded by towering pines, timber docks, and golden mountain light in McCall, Idaho.",
        galleryData: weddingData,
        galleryId: weddingData.gallery.id,
        coverPhotoId: pId(weddingData, "CL_0101_Payette_Lake_Hero.jpg"),
        categories: ["Weddings", "Idaho Weddings"],
        tags: ["McCall", "Payette Lake", "Lakeside", "Summer"],
        pubDate: new Date(now.getTime() - 1000 * 60 * 60 * 24 * 12),
        blocks: weddingStoryBlocks,
      },
      {
        slug: "boise-foothills-autumn-family",
        title: "Golden Hour in the Boise Foothills",
        description:
          "Relaxed autumn family portraits bathed in warm October light along the Boise Foothills trails.",
        galleryData: familyData,
        galleryId: familyData.gallery.id,
        coverPhotoId: pId(familyData, "CL_0401_Foothills_Horizon.jpg"),
        categories: ["Families", "Portraits"],
        tags: ["Boise", "Autumn", "Golden Hour"],
        pubDate: new Date(now.getTime() - 1000 * 60 * 60 * 24 * 5),
        blocks: familyStoryBlocks,
      },
    ];

    for (const storySpec of storiesToSeed) {
      const existingStory = await db.query.blogStories.findFirst({
        where: eq(blogStories.slug, storySpec.slug),
      });

      const resolvedMedia = resolveSeededBlogStoryMedia({
        existingStory,
        galleryHasRealPhotos: Boolean(storySpec.galleryData?.hasRealPhotos),
        realPhotos: storySpec.galleryData?.realPhotos ?? [],
        syntheticCoverPhotoId: storySpec.coverPhotoId,
        syntheticBlocks: storySpec.blocks,
      });

      if (existingStory) {
        if (existingStory.studioId !== studio.id) {
          throw new Error(
            `Blog story slug "${storySpec.slug}" belongs to another studio.`,
          );
        }
        await db
          .update(blogStories)
          .set({
            title: storySpec.title,
            description: storySpec.description,
            galleryId: storySpec.galleryId,
            coverPhotoId: resolvedMedia.coverPhotoId,
            categories: storySpec.categories,
            tags: storySpec.tags,
            pubDate: storySpec.pubDate,
            blocks: resolvedMedia.blocks,
            published: true,
            publishedAt: existingStory.publishedAt ?? now,
            updatedAt: now,
          })
          .where(eq(blogStories.id, existingStory.id));
      } else {
        await db.insert(blogStories).values({
          id: createId(),
          studioId: studio.id,
          galleryId: storySpec.galleryId,
          slug: storySpec.slug,
          title: storySpec.title,
          description: storySpec.description,
          pubDate: storySpec.pubDate,
          coverPhotoId: resolvedMedia.coverPhotoId,
          categories: storySpec.categories,
          tags: storySpec.tags,
          blocks: resolvedMedia.blocks,
          published: true,
          publishedAt: now,
        });
      }

      console.log(
        resolvedMedia.preserved
          ? `  Blog Story [published]: /api/public/stories/${storySpec.slug} (preserved existing real-photo layout)`
          : `  Blog Story [published]: /api/public/stories/${storySpec.slug}`,
      );
    }
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  console.log("");
  console.log("Demo seed complete!");
  console.log(
    `  R2 objects uploaded: ${uploadedObjects} (transport: ${uploadTransport}, bucket: ${cfg.r2Bucket})`,
  );
  console.log(`  Admin demo login:     ${cfg.appUrl.replace(/\/+$/, "")}/login`);
  console.log(
    `  Standard gallery:     ${cfg.appUrl.replace(/\/+$/, "")}/g/${DEMO_GALLERY_SLUGS.wedding}`,
  );
  console.log(
    `  Password gallery:     ${cfg.appUrl.replace(/\/+$/, "")}/g/${DEMO_GALLERY_SLUGS.family} (password: ${DEMO_PASSWORD_GALLERY_PASSWORD}, PIN: ${DEMO_PASSWORD_GALLERY_PIN})`,
  );
  console.log(
    `  Private gallery:      ${cfg.appUrl.replace(/\/+$/, "")}/g/${DEMO_GALLERY_SLUGS.privateSession} (passcode: ${DEMO_PRIVATE_GALLERY_PASSCODE})`,
  );
  console.log(
    `  Public stories feed:  ${cfg.appUrl.replace(/\/+$/, "")}/api/public/stories`,
  );
}

if (
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
