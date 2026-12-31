import type { APIContext } from "astro";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db";
import {
  favoriteItems,
  favoriteLists,
  galleryVisitors,
  photos,
  scenes,
  type Gallery,
} from "../db/schema";
import {
  fallbackClientVisitorEmail,
  filterPhotosForRole,
  findGalleryBySlug,
  isVisitorAccessibleToRole,
  normalizeEmail,
  resolveGalleryViewer,
  type ResolvedGalleryViewer,
} from "./gallery-access";
import { slugify } from "./id";
import { photoObjectKey } from "./r2";
import {
  assignZipEntryPaths,
  buildDownloadArchiveFilename,
  DEFAULT_MAX_ZIP_PART_BYTES,
  splitZipEntriesIntoParts,
  type ZipPart,
  type ZipSourceEntry,
} from "./zip";

export type DownloadSize = "web" | "full";
export type DownloadScopeType = "gallery" | "scene" | "favorites" | "selection";

export const MAX_SELECTED_DOWNLOAD_PHOTOS = 500;

/**
 * Parse and deduplicate explicit photo IDs for a hand-picked selection ZIP download.
 * Accepts a comma-separated string, an array of strings, or null/undefined.
 */
export function parseSelectedPhotoIds(
  raw: string | readonly string[] | null | undefined,
): string[] {
  if (!raw) return [];
  const parts = Array.isArray(raw) ? raw : [raw];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    for (const token of String(part).split(",")) {
      const id = token.trim();
      if (!id || id.length > 64 || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
      if (out.length >= MAX_SELECTED_DOWNLOAD_PHOTOS) return out;
    }
  }
  return out;
}

export type GalleryZipEntry = ZipSourceEntry & {
  photoId: string;
  r2Key: string;
};

export type ResolvedDownloadPlan =
  | {
      ok: false;
      status: number;
      error: string;
    }
  | {
      ok: true;
      gallery: Gallery;
      viewer: ResolvedGalleryViewer;
      size: DownloadSize;
      scope: DownloadScopeType;
      scopeLabel: string;
      scopeSlug: string | null;
      requiresPin: boolean;
      photoCount: number;
      totalContentBytes: number;
      totalZipBytes: number;
      parts: ZipPart<GalleryZipEntry>[];
    };

export async function recordVisitorDownload(
  db: Db,
  galleryId: string,
  visitorId: string | null | undefined,
): Promise<void> {
  if (!visitorId) return;
  try {
    await db
      .update(galleryVisitors)
      .set({
        downloadCount: sql`${galleryVisitors.downloadCount} + 1`,
      })
      .where(
        and(
          eq(galleryVisitors.id, visitorId),
          eq(galleryVisitors.galleryId, galleryId),
        ),
      );
  } catch (err) {
    console.error("Failed to increment visitor download count", err);
  }
}

async function resolveCurrentVisitorIdForLists(
  db: Db,
  galleryId: string,
  viewer: ResolvedGalleryViewer,
): Promise<string | null> {
  if (viewer.session?.vid) {
    const row = await db.query.galleryVisitors.findFirst({
      where: and(
        eq(galleryVisitors.id, viewer.session.vid),
        eq(galleryVisitors.galleryId, galleryId),
      ),
      columns: { id: true, role: true },
    });
    if (row && isVisitorAccessibleToRole(row.role, viewer.effectiveRole)) {
      return row.id;
    }
  }

  if (viewer.isAdmin) {
    const email =
      normalizeEmail(viewer.adminEmail) ?? fallbackClientVisitorEmail(galleryId);
    const row = await db.query.galleryVisitors.findFirst({
      where: and(
        eq(galleryVisitors.galleryId, galleryId),
        eq(galleryVisitors.email, email),
      ),
      columns: { id: true },
    });
    if (row) return row.id;
  }

  return null;
}

/**
 * Resolve auth, permissions, scope (full gallery / scene / favorites list),
 * role-based photo filtering, filename deduplication, and multi-part ZIP plan.
 */
export async function resolveGalleryDownloadPlan(opts: {
  context: APIContext;
  db: Db;
  sessionSecret: string;
  slug: string;
  sizeParam: string | null;
  sceneId: string | null;
  listId: string | null;
  photoIds?: readonly string[] | null;
  enforcePin: boolean;
  maxPartBytes?: number;
  maxEntriesPerPart?: number;
}): Promise<ResolvedDownloadPlan> {
  const { context, db, sessionSecret, slug } = opts;
  const gallery = await findGalleryBySlug(db, slug);
  if (!gallery) {
    return { ok: false, status: 404, error: "not_found" };
  }

  const viewer = await resolveGalleryViewer(context, gallery, sessionSecret);
  if (!viewer.canAccess || !viewer.effectiveRole) {
    return { ok: false, status: 401, error: "unauthorized" };
  }

  // Non-admins can only download from active galleries.
  if (gallery.status !== "active" && !viewer.isAdmin) {
    return { ok: false, status: 403, error: "gallery_not_active" };
  }

  const rawSize = opts.sizeParam?.trim().toLowerCase();
  let size: DownloadSize;
  if (rawSize === "web" || rawSize === "full") {
    size = rawSize;
  } else if (!rawSize) {
    size = viewer.isAdmin || gallery.allowFullResDownload ? "full" : "web";
  } else {
    return { ok: false, status: 400, error: "invalid_size" };
  }

  if (!viewer.isAdmin) {
    if (size === "web" && !gallery.allowWebDownload) {
      return { ok: false, status: 403, error: "web_download_disabled" };
    }
    if (size === "full" && !gallery.allowFullResDownload) {
      return { ok: false, status: 403, error: "full_download_disabled" };
    }
  }

  const requiresPin =
    size === "full" &&
    !viewer.isAdmin &&
    viewer.effectiveRole !== "client" &&
    Boolean(gallery.downloadPinHash) &&
    !viewer.session?.pinVerified;

  if (opts.enforcePin && requiresPin) {
    return { ok: false, status: 403, error: "download_pin_required" };
  }

  const sceneId = opts.sceneId?.trim() || null;
  const listId = opts.listId?.trim() || null;
  const selectedPhotoIds = parseSelectedPhotoIds(opts.photoIds);

  let scope: DownloadScopeType = "gallery";
  let scopeLabel = gallery.title;
  let scopeSlug: string | null = null;
  let useSceneFolders = false;

  const galleryScenes = await db
    .select()
    .from(scenes)
    .where(eq(scenes.galleryId, gallery.id))
    .orderBy(asc(scenes.sortOrder), asc(scenes.createdAt));
  const sceneById = new Map(galleryScenes.map((s) => [s.id, s]));

  let candidatePhotos: Array<typeof photos.$inferSelect>;

  if (selectedPhotoIds.length > 0) {
    scope = "selection";
    scopeLabel = "Selected photos";
    scopeSlug = "selected";

    candidatePhotos = await db
      .select()
      .from(photos)
      .where(
        and(
          eq(photos.galleryId, gallery.id),
          inArray(photos.id, selectedPhotoIds),
        ),
      )
      .orderBy(asc(photos.sortOrder), asc(photos.createdAt));
  } else if (listId) {
    const list = await db.query.favoriteLists.findFirst({
      where: and(
        eq(favoriteLists.id, listId),
        eq(favoriteLists.galleryId, gallery.id),
      ),
    });
    if (!list) {
      return { ok: false, status: 404, error: "list_not_found" };
    }

    if (!viewer.isAdmin) {
      const currentVisitorId = await resolveCurrentVisitorIdForLists(
        db,
        gallery.id,
        viewer,
      );
      if (!currentVisitorId || list.visitorId !== currentVisitorId) {
        return { ok: false, status: 403, error: "forbidden_list" };
      }
    }

    scope = "favorites";
    scopeLabel = list.name;
    scopeSlug = slugify(list.name, 40) || "favorites";

    const items = await db
      .select({ photoId: favoriteItems.photoId })
      .from(favoriteItems)
      .where(eq(favoriteItems.listId, list.id));

    if (items.length === 0) {
      candidatePhotos = [];
    } else {
      candidatePhotos = await db
        .select()
        .from(photos)
        .where(
          and(
            eq(photos.galleryId, gallery.id),
            inArray(
              photos.id,
              items.map((i) => i.photoId),
            ),
          ),
        )
        .orderBy(asc(photos.sortOrder), asc(photos.createdAt));
    }
  } else if (sceneId) {
    const scene = sceneById.get(sceneId);
    if (!scene) {
      return { ok: false, status: 404, error: "scene_not_found" };
    }

    scope = "scene";
    scopeLabel = scene.name;
    scopeSlug = scene.slug;

    candidatePhotos = await db
      .select()
      .from(photos)
      .where(
        and(eq(photos.galleryId, gallery.id), eq(photos.sceneId, scene.id)),
      )
      .orderBy(asc(photos.sortOrder), asc(photos.createdAt));
  } else {
    useSceneFolders = galleryScenes.length > 0;
    candidatePhotos = await db
      .select()
      .from(photos)
      .where(eq(photos.galleryId, gallery.id))
      .orderBy(asc(photos.sortOrder), asc(photos.createdAt));
  }

  // Enforce server-side visibility rules (`hiddenByPhotographer`, and `hiddenByClient` for Guests).
  const allowedPhotos = filterPhotosForRole(candidatePhotos, viewer.effectiveRole);

  const pathed = assignZipEntryPaths(
    allowedPhotos.map((p) => ({
      photo: p,
      filename: p.filename,
      sceneFolder: p.sceneId ? (sceneById.get(p.sceneId)?.slug ?? null) : null,
    })),
    { useSceneFolders },
  );

  const zipEntries: GalleryZipEntry[] = pathed.map(({ item, path }) => {
    const p = item.photo;
    return {
      photoId: p.id,
      path,
      size: size === "full" ? p.fullBytes : p.webBytes,
      crc32Hex: size === "full" ? p.fullCrc32 : p.webCrc32,
      r2Key: photoObjectKey(p.r2KeyPrefix, size),
      lastModified: p.takenAt ?? p.createdAt,
    };
  });

  const parts = splitZipEntriesIntoParts(
    zipEntries,
    opts.maxPartBytes ?? DEFAULT_MAX_ZIP_PART_BYTES,
    opts.maxEntriesPerPart,
  );

  const totalContentBytes = parts.reduce((sum, part) => sum + part.contentBytes, 0);
  const totalZipBytes = parts.reduce((sum, part) => sum + part.zipBytes, 0);

  return {
    ok: true,
    gallery,
    viewer,
    size,
    scope,
    scopeLabel,
    scopeSlug,
    requiresPin,
    photoCount: zipEntries.length,
    totalContentBytes,
    totalZipBytes,
    parts,
  };
}

export function serializeDownloadManifest(
  plan: Extract<ResolvedDownloadPlan, { ok: true }>,
  baseDownloadPath: string,
  extraQuery: Record<string, string | null | undefined>,
  selectedPhotoIds?: readonly string[],
) {
  const selectionIds = selectedPhotoIds && selectedPhotoIds.length > 0
    ? [...selectedPhotoIds]
    : undefined;
  return {
    ok: true,
    size: plan.size,
    scope: plan.scope,
    scopeLabel: plan.scopeLabel,
    requiresPin: plan.requiresPin,
    photoCount: plan.photoCount,
    totalContentBytes: plan.totalContentBytes,
    totalZipBytes: plan.totalZipBytes,
    totalParts: plan.parts.length,
    parts: plan.parts.map((part) => {
      const params = new URLSearchParams();
      params.set("size", plan.size);
      if (extraQuery.sceneId) params.set("sceneId", extraQuery.sceneId);
      if (extraQuery.listId) params.set("listId", extraQuery.listId);
      if (selectionIds && selectionIds.length <= 40) {
        params.set("photoIds", selectionIds.join(","));
      }
      if (part.totalParts > 1) {
        params.set("part", String(part.partNumber));
        params.set("parts", String(part.totalParts));
      }
      return {
        partNumber: part.partNumber,
        totalParts: part.totalParts,
        photoCount: part.photoCount,
        contentBytes: part.contentBytes,
        zipBytes: part.zipBytes,
        filename: buildDownloadArchiveFilename({
          gallerySlug: plan.gallery.slug,
          scopeSlug: plan.scopeSlug,
          size: plan.size,
          partNumber: part.partNumber,
          totalParts: part.totalParts,
        }),
        url: `${baseDownloadPath}?${params.toString()}`,
        usePost: Boolean(selectionIds && selectionIds.length > 0),
      };
    }),
  };
}
