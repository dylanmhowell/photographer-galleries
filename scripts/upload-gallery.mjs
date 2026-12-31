/**
 * Optional local CLI batch uploader for large weddings or migrating local archives.
 *
 * Usage:
 *   node --import ./scripts/ts-loader.mjs scripts/upload-gallery.mjs \
 *     --gallery <gallery-slug> \
 *     --dir "C:\Photos\2026-Wedding-Export" \
 *     [--concurrency 4]
 *
 * Requires `.env.local` with DATABASE_URL and R2_ACCOUNT_ID / R2_ACCESS_KEY_ID /
 * R2_SECRET_ACCESS_KEY / R2_BUCKET_NAME, plus `sharp` installed (`npm i -D sharp`).
 * Subfolders inside `--dir` become gallery folders automatically; existing filenames are skipped
 * so interrupted uploads can be resumed safely.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { config } from "dotenv";
import { asc, eq, sql } from "drizzle-orm";
import { createDb } from "../src/db/index.ts";
import { galleries, photos, scenes } from "../src/db/schema.ts";
import { crc32Hex } from "../src/lib/crc32.ts";
import { extractExifTakenAt } from "../src/lib/exif.ts";
import { normalizeSceneNameFromFolder } from "../src/lib/galleries.ts";
import {
  isHeicFile,
  isSupportedUploadImage,
  replaceHeicExtensionWithJpg,
} from "../src/lib/heic.ts";
import { createId, slugify } from "../src/lib/id.ts";
import {
  buildPhotoKeyPrefix,
  createR2PresignedPutUrl,
  normalizeOriginalImageContentType,
  photoObjectKey,
  photoVariantContentType,
} from "../src/lib/r2.ts";

config({ path: ".env.local" });
config();

function parseArgs(argv) {
  const out = { gallery: "", dir: "", concurrency: 4 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--gallery") out.gallery = argv[++i] ?? "";
    else if (arg === "--dir") out.dir = argv[++i] ?? "";
    else if (arg === "--concurrency") {
      out.concurrency = Math.max(1, Math.min(12, Number.parseInt(argv[++i] ?? "4", 10) || 4));
    }
  }
  return out;
}

async function loadSharp() {
  try {
    const mod = await import("sharp");
    return mod.default ?? mod;
  } catch {
    console.error(
      "This CLI requires `sharp` for fast local resizing. Install it with:\n  npm i -D sharp",
    );
    process.exit(1);
  }
}

async function loadHeicConvert() {
  try {
    const mod = await import("heic-convert");
    return mod.default ?? mod;
  } catch {
    return null;
  }
}

async function decodeImageForSharp(sharp, rawBuffer, filename) {
  const heic = isHeicFile({ name: filename });
  if (!heic) {
    return {
      sourceBuffer: rawBuffer,
      fullBuffer: rawBuffer,
      filename,
      originalMimeType: normalizeOriginalImageContentType(null, filename),
    };
  }

  try {
    // Test if sharp's bundled libvips has libheif decoding support.
    const probe = sharp(rawBuffer).rotate();
    await probe.metadata();
    const convertedFull = await probe.clone().jpeg({ quality: 94, mozjpeg: true }).toBuffer();
    return {
      sourceBuffer: convertedFull,
      fullBuffer: convertedFull,
      filename: replaceHeicExtensionWithJpg(filename),
      originalMimeType: "image/jpeg",
    };
  } catch {
    const heicConvert = await loadHeicConvert();
    if (!heicConvert) {
      throw new Error(
        `HEIC decoding requires either libheif in sharp or optional \`heic-convert\` (install with: npm i -D heic-convert).`,
      );
    }
    const output = await heicConvert({
      buffer: rawBuffer,
      format: "JPEG",
      quality: 0.94,
    });
    const convertedFull = Buffer.from(output);
    return {
      sourceBuffer: convertedFull,
      fullBuffer: convertedFull,
      filename: replaceHeicExtensionWithJpg(filename),
      originalMimeType: "image/jpeg",
    };
  }
}

async function collectFiles(rootDir) {
  const results = [];
  const entries = await fs.readdir(rootDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  for (const entry of entries) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      const subEntries = await fs.readdir(fullPath, { withFileTypes: true });
      subEntries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      for (const sub of subEntries) {
        if (sub.isFile() && isSupportedUploadImage({ name: sub.name })) {
          results.push({
            filePath: path.join(fullPath, sub.name),
            filename: sub.name,
            folderName: entry.name,
          });
        }
      }
    } else if (entry.isFile() && isSupportedUploadImage({ name: entry.name })) {
      results.push({
        filePath: fullPath,
        filename: entry.name,
        folderName: null,
      });
    }
  }
  return results;
}

async function putSigned(url, contentType, bytes) {
  const res = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: bytes,
  });
  if (!res.ok) {
    throw new Error(`R2 PUT failed (${res.status}): ${await res.text().catch(() => "")}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.gallery || !args.dir) {
    console.error(
      "Usage: node --import ./scripts/ts-loader.mjs scripts/upload-gallery.mjs --gallery <slug> --dir <folder>",
    );
    process.exit(1);
  }

  const required = [
    "DATABASE_URL",
    "R2_ACCOUNT_ID",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
    "R2_BUCKET_NAME",
  ];
  for (const key of required) {
    if (!process.env[key]) {
      console.error(`Missing required env var: ${key}`);
      process.exit(1);
    }
  }

  const sharp = await loadSharp();
  const db = createDb(process.env.DATABASE_URL);

  const gallery = await db.query.galleries.findFirst({
    where: eq(galleries.slug, args.gallery.trim()),
  });
  if (!gallery) {
    console.error(`Gallery not found with slug: ${args.gallery}`);
    process.exit(1);
  }

  const files = await collectFiles(path.resolve(args.dir));
  if (files.length === 0) {
    console.log("No JPEG/PNG/WebP/HEIC images found.");
    return;
  }

  const existingPhotos = await db
    .select({ filename: photos.filename })
    .from(photos)
    .where(eq(photos.galleryId, gallery.id));
  const existingNames = new Set(existingPhotos.map((p) => p.filename.toLowerCase()));

  const pending = files.filter((f) => {
    const targetName = isHeicFile({ name: f.filename })
      ? replaceHeicExtensionWithJpg(f.filename)
      : f.filename;
    return (
      !existingNames.has(f.filename.toLowerCase()) &&
      !existingNames.has(targetName.toLowerCase())
    );
  });
  console.log(
    `Found ${files.length} images (${files.length - pending.length} already uploaded, ${pending.length} to upload).`,
  );
  if (pending.length === 0) return;

  const existingScenes = await db
    .select()
    .from(scenes)
    .where(eq(scenes.galleryId, gallery.id))
    .orderBy(asc(scenes.sortOrder));
  const scenesByName = new Map(existingScenes.map((s) => [s.name.toLowerCase(), s]));
  const usedSlugs = new Set(existingScenes.map((s) => s.slug));
  let nextSceneOrder =
    existingScenes.length > 0
      ? Math.max(...existingScenes.map((s) => s.sortOrder)) + 1
      : 0;

  // Pre-create all needed scenes deterministically before concurrent uploads.
  const folderSceneIds = new Map();
  for (const item of pending) {
    if (!item.folderName || folderSceneIds.has(item.folderName)) continue;
    const cleanName = normalizeSceneNameFromFolder(item.folderName);
    const existing = scenesByName.get(cleanName.toLowerCase());
    if (existing) {
      folderSceneIds.set(item.folderName, existing.id);
      continue;
    }
    const baseSlug = slugify(cleanName, 48) || `scene-${createId(4).toLowerCase()}`;
    const finalSlug = usedSlugs.has(baseSlug)
      ? `${baseSlug}-${createId(4).toLowerCase()}`
      : baseSlug;
    usedSlugs.add(finalSlug);
    const [inserted] = await db
      .insert(scenes)
      .values({
        id: createId(),
        galleryId: gallery.id,
        name: cleanName,
        slug: finalSlug,
        sortOrder: nextSceneOrder++,
      })
      .returning();
    scenesByName.set(inserted.name.toLowerCase(), inserted);
    folderSceneIds.set(item.folderName, inserted.id);
  }

  const maxSortRow = await db
    .select({ maxSort: sql`coalesce(max(${photos.sortOrder}), -1)::int` })
    .from(photos)
    .where(eq(photos.galleryId, gallery.id));
  let nextSort = Number(maxSortRow[0]?.maxSort ?? -1) + 1;
  let coverSet = Boolean(gallery.coverPhotoId);

  let cursor = 0;
  let uploaded = 0;
  let failed = 0;

  async function worker() {
    while (cursor < pending.length) {
      const idx = cursor++;
      const item = pending[idx];
      const sortOrder = nextSort + idx;
      try {
        const rawBuffer = await fs.readFile(item.filePath);
        const decoded = await decodeImageForSharp(sharp, rawBuffer, item.filename);
        const fullBuffer = decoded.fullBuffer;
        const targetFilename = decoded.filename;
        const takenAtIso =
          extractExifTakenAt(fullBuffer) ?? extractExifTakenAt(rawBuffer);
        const image = sharp(decoded.sourceBuffer).rotate();
        const meta = await image.metadata();
        const width = meta.width || 1;
        const height = meta.height || 1;

        const [thumbBuf, webBuf] = await Promise.all([
          image
            .clone()
            .resize({ width: 600, height: 600, fit: "inside", withoutEnlargement: true })
            .webp({ quality: 80 })
            .toBuffer(),
          image
            .clone()
            .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
            .jpeg({ quality: 86, mozjpeg: true })
            .toBuffer(),
        ]);

        const photoId = createId();
        const r2KeyPrefix = buildPhotoKeyPrefix(gallery.studioId, gallery.id, photoId);
        const originalMimeType = decoded.originalMimeType;
        const r2Base = {
          accountId: process.env.R2_ACCOUNT_ID.trim(),
          accessKeyId: process.env.R2_ACCESS_KEY_ID.trim(),
          secretAccessKey: process.env.R2_SECRET_ACCESS_KEY.trim(),
          bucketName: process.env.R2_BUCKET_NAME.trim(),
        };

        const [thumbUrl, webUrl, fullUrl] = await Promise.all([
          createR2PresignedPutUrl({
            ...r2Base,
            key: photoObjectKey(r2KeyPrefix, "thumb"),
            contentType: photoVariantContentType("thumb"),
          }),
          createR2PresignedPutUrl({
            ...r2Base,
            key: photoObjectKey(r2KeyPrefix, "web"),
            contentType: photoVariantContentType("web"),
          }),
          createR2PresignedPutUrl({
            ...r2Base,
            key: photoObjectKey(r2KeyPrefix, "full"),
            contentType: photoVariantContentType("full", originalMimeType),
          }),
        ]);

        await Promise.all([
          putSigned(thumbUrl, photoVariantContentType("thumb"), thumbBuf),
          putSigned(webUrl, photoVariantContentType("web"), webBuf),
          putSigned(
            fullUrl,
            photoVariantContentType("full", originalMimeType),
            fullBuffer,
          ),
        ]);

        const sceneId = item.folderName
          ? folderSceneIds.get(item.folderName) ?? null
          : existingScenes[0]?.id ?? null;

        await db.insert(photos).values({
          id: photoId,
          galleryId: gallery.id,
          sceneId,
          filename: targetFilename,
          r2KeyPrefix,
          mimeType: originalMimeType,
          width,
          height,
          fullBytes: fullBuffer.byteLength,
          fullCrc32: crc32Hex(new Uint8Array(fullBuffer)),
          webBytes: webBuf.byteLength,
          webCrc32: crc32Hex(new Uint8Array(webBuf)),
          thumbBytes: thumbBuf.byteLength,
          takenAt: takenAtIso ? new Date(takenAtIso) : null,
          sortOrder,
        });

        if (!coverSet) {
          coverSet = true;
          await db
            .update(galleries)
            .set({ coverPhotoId: photoId, updatedAt: new Date() })
            .where(eq(galleries.id, gallery.id));
        }

        uploaded++;
        console.log(`[${uploaded + failed}/${pending.length}] Uploaded ${item.filename}`);
      } catch (err) {
        failed++;
        console.error(`Failed ${item.filename}:`, err instanceof Error ? err.message : err);
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(args.concurrency, pending.length) }, () => worker()),
  );

  console.log(`Complete: ${uploaded} uploaded, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main();
