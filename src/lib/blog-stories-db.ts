import { and, eq, inArray, ne } from "drizzle-orm";
import type { Db } from "../db";
import { blogStories, galleries, photos } from "../db/schema";
import type { BlogExportPhoto } from "./blog-export";
import { normalizeStorySlug } from "./blog-stories";
import { createId } from "./id";

export async function generateUniqueStorySlug(
  db: Db,
  desired: string,
  excludeStoryId?: string,
): Promise<string> {
  const base =
    normalizeStorySlug(desired, 72) || `story-${createId(6).toLowerCase()}`;
  const existing = await db.query.blogStories.findFirst({
    where: excludeStoryId
      ? and(eq(blogStories.slug, base), ne(blogStories.id, excludeStoryId))
      : eq(blogStories.slug, base),
    columns: { id: true },
  });
  if (!existing) return base;
  return `${base}-${createId(4).toLowerCase()}`;
}

export type StudioPhotoRecord = BlogExportPhoto & {
  galleryId: string;
  studioId: string;
  r2KeyPrefix: string;
  webBytes: number;
  webCrc32: string;
};

/**
 * Loads only photos owned by `studioId` matching `photoIds`.
 * Returns both a lookup map of authorized photos and a flag if any requested ID
 * belongs to a different studio (IDOR protection).
 */
export async function loadStudioPhotosByIds(
  db: Db,
  studioId: string,
  photoIds: readonly string[],
): Promise<{
  photosById: Map<string, StudioPhotoRecord>;
  hasForeignStudioPhoto: boolean;
}> {
  const uniqueIds = [...new Set(photoIds.map((id) => id.trim()).filter(Boolean))];
  if (uniqueIds.length === 0) {
    return { photosById: new Map(), hasForeignStudioPhoto: false };
  }

  const rows = await db
    .select({
      id: photos.id,
      galleryId: photos.galleryId,
      studioId: galleries.studioId,
      filename: photos.filename,
      width: photos.width,
      height: photos.height,
      altText: photos.altText,
      hiddenByPhotographer: photos.hiddenByPhotographer,
      r2KeyPrefix: photos.r2KeyPrefix,
      webBytes: photos.webBytes,
      webCrc32: photos.webCrc32,
    })
    .from(photos)
    .innerJoin(galleries, eq(photos.galleryId, galleries.id))
    .where(inArray(photos.id, uniqueIds));

  const photosById = new Map<string, StudioPhotoRecord>();
  let hasForeignStudioPhoto = false;

  for (const row of rows) {
    if (row.studioId !== studioId) {
      hasForeignStudioPhoto = true;
      continue;
    }
    photosById.set(row.id, row);
  }

  return { photosById, hasForeignStudioPhoto };
}
