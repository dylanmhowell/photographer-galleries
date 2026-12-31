import type { APIRoute } from "astro";
import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import {
  favoriteItems,
  favoriteLists,
  galleries,
  photos,
  scenes,
} from "../../../../../db/schema";
import { formatBytes } from "../../../../../lib/galleries";
import {
  parseGallerySortMode,
  sortGalleryPhotos,
} from "../../../../../lib/gallery-order";
import {
  DEFAULT_GALLERY_PAGE_SIZE,
  parsePaginationParams,
  slicePage,
} from "../../../../../lib/grid-pagination";
import {
  formatOrientationLabel,
  getPhotoOrientation,
  normalizeOrientationFilter,
} from "../../../../../lib/photo-orientation";
import { buildPhotoMediaUrl } from "../../../../../lib/r2";
import { requirePhotographer } from "../../../../../lib/request";

function formatPhotoTakenAt(takenAt: Date | null): string | null {
  if (!takenAt) return null;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(takenAt);
}

export const GET: APIRoute = async (context) => {
  const galleryId = context.params.id?.trim();
  const { user, studio, db, env } = await requirePhotographer(context);
  if (!user || !studio) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  if (!galleryId) {
    return Response.json(
      { ok: false, error: "gallery_not_found" },
      { status: 404 },
    );
  }

  const gallery = await db.query.galleries.findFirst({
    where: and(eq(galleries.id, galleryId), eq(galleries.studioId, studio.id)),
    columns: { id: true, coverPhotoId: true, privacyMode: true },
  });
  if (!gallery) {
    return Response.json(
      { ok: false, error: "gallery_not_found" },
      { status: 404 },
    );
  }

  const sp = context.url.searchParams;
  const activeSceneFilter = sp.get("scene")?.trim() || "all";
  const activeSort = parseGallerySortMode(sp.get("sort"));
  const activeOrientation = normalizeOrientationFilter(sp.get("orientation"));
  const { offset, limit } = parsePaginationParams(sp, DEFAULT_GALLERY_PAGE_SIZE);

  const conditions: SQL[] = [eq(photos.galleryId, gallery.id)];
  if (activeSceneFilter === "unassigned") {
    conditions.push(isNull(photos.sceneId));
  } else if (activeSceneFilter !== "all") {
    conditions.push(eq(photos.sceneId, activeSceneFilter));
  }

  // Matches getPhotoOrientation(): h > w * 1.05 = portrait, w > h * 1.05 = landscape, else square.
  if (activeOrientation === "landscape") {
    conditions.push(
      sql`greatest(${photos.width}, 1)::double precision > greatest(${photos.height}, 1)::double precision * 1.05`,
    );
  } else if (activeOrientation === "portrait") {
    conditions.push(
      sql`greatest(${photos.height}, 1)::double precision > greatest(${photos.width}, 1)::double precision * 1.05`,
    );
  } else if (activeOrientation === "square") {
    conditions.push(
      sql`greatest(${photos.width}, 1)::double precision <= greatest(${photos.height}, 1)::double precision * 1.05 and greatest(${photos.height}, 1)::double precision <= greatest(${photos.width}, 1)::double precision * 1.05`,
    );
  }

  const whereClause = and(...conditions);
  const selectColumns = {
    id: photos.id,
    sceneId: photos.sceneId,
    filename: photos.filename,
    r2KeyPrefix: photos.r2KeyPrefix,
    width: photos.width,
    height: photos.height,
    fullBytes: photos.fullBytes,
    takenAt: photos.takenAt,
    createdAt: photos.createdAt,
    sortOrder: photos.sortOrder,
    altText: photos.altText,
    hiddenByPhotographer: photos.hiddenByPhotographer,
    hiddenByClient: photos.hiddenByClient,
  };

  let pageRows: Array<{
    id: string;
    sceneId: string | null;
    filename: string;
    r2KeyPrefix: string;
    width: number;
    height: number;
    fullBytes: number;
    takenAt: Date | null;
    createdAt: Date;
    sortOrder: number;
    altText: string | null;
    hiddenByPhotographer: boolean;
    hiddenByClient: boolean;
  }>;
  let totalCount: number;
  let hasMore: boolean;
  let nextCursor: number | null;

  let galleryScenes: Array<{ id: string; name: string }>;
  let galleryFavoriteLists: Array<{ id: string; name: string }>;

  if (activeSort === "filename_asc" || activeSort === "filename_desc") {
    const [scenesRows, allPhotos, favLists] = await Promise.all([
      db
        .select({ id: scenes.id, name: scenes.name })
        .from(scenes)
        .where(eq(scenes.galleryId, gallery.id))
        .orderBy(asc(scenes.sortOrder), asc(scenes.createdAt)),
      db
        .select(selectColumns)
        .from(photos)
        .where(whereClause)
        .orderBy(asc(photos.sortOrder), asc(photos.createdAt)),
      db
        .select({ id: favoriteLists.id, name: favoriteLists.name })
        .from(favoriteLists)
        .where(eq(favoriteLists.galleryId, gallery.id)),
    ]);
    galleryScenes = scenesRows;
    galleryFavoriteLists = favLists;
    const sorted = sortGalleryPhotos(allPhotos, activeSort);
    const page = slicePage(sorted, offset, limit);
    pageRows = page.items;
    totalCount = page.totalCount;
    hasMore = page.hasMore;
    nextCursor = page.nextCursor;
  } else {
    const orderByClauses =
      activeSort === "taken_asc"
        ? [
            sql`${photos.takenAt} ASC NULLS LAST`,
            asc(photos.filename),
            asc(photos.sortOrder),
            asc(photos.createdAt),
          ]
        : activeSort === "taken_desc"
          ? [
              sql`${photos.takenAt} DESC NULLS LAST`,
              desc(photos.filename),
              asc(photos.sortOrder),
              asc(photos.createdAt),
            ]
          : [asc(photos.sortOrder), asc(photos.createdAt), asc(photos.id)];

    const [scenesRows, countRows, rows, favLists] = await Promise.all([
      db
        .select({ id: scenes.id, name: scenes.name })
        .from(scenes)
        .where(eq(scenes.galleryId, gallery.id))
        .orderBy(asc(scenes.sortOrder), asc(scenes.createdAt)),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(photos)
        .where(whereClause),
      db
        .select(selectColumns)
        .from(photos)
        .where(whereClause)
        .orderBy(...orderByClauses)
        .limit(limit)
        .offset(offset),
      db
        .select({ id: favoriteLists.id, name: favoriteLists.name })
        .from(favoriteLists)
        .where(eq(favoriteLists.galleryId, gallery.id)),
    ]);
    galleryScenes = scenesRows;
    galleryFavoriteLists = favLists;
    totalCount = Number(countRows[0]?.count ?? 0);
    pageRows = rows;
    hasMore = offset + pageRows.length < totalCount;
    nextCursor = hasMore ? offset + pageRows.length : null;
  }

  const pagePhotoIds = pageRows.map((p) => p.id);
  const favListsByPhotoId = new Map<string, string[]>();
  if (galleryFavoriteLists.length > 0 && pagePhotoIds.length > 0) {
    const listNameById = new Map(
      galleryFavoriteLists.map((l) => [l.id, l.name]),
    );
    const favItems = await db
      .select({
        listId: favoriteItems.listId,
        photoId: favoriteItems.photoId,
      })
      .from(favoriteItems)
      .where(
        and(
          inArray(
            favoriteItems.listId,
            galleryFavoriteLists.map((l) => l.id),
          ),
          inArray(favoriteItems.photoId, pagePhotoIds),
        ),
      );
    for (const item of favItems) {
      const arr = favListsByPhotoId.get(item.photoId) ?? [];
      const name = listNameById.get(item.listId) ?? "Favorites";
      if (!arr.includes(name)) arr.push(name);
      favListsByPhotoId.set(item.photoId, arr);
    }
  }

  const sceneNameById = new Map(galleryScenes.map((s) => [s.id, s.name]));
  const mediaNow = new Date();

  const serialized = await Promise.all(
    pageRows.map(async (p) => {
      const orientation = getPhotoOrientation(p.width, p.height);
      const thumbUrl = await buildPhotoMediaUrl({
        env,
        galleryId: gallery.id,
        photoId: p.id,
        r2KeyPrefix: p.r2KeyPrefix,
        variant: "thumb",
        privacyMode: gallery.privacyMode,
        now: mediaNow,
      });
      return {
        id: p.id,
        sceneId: p.sceneId,
        sceneName: p.sceneId ? (sceneNameById.get(p.sceneId) ?? null) : null,
        filename: p.filename,
        width: p.width,
        height: p.height,
        fullBytesLabel: formatBytes(p.fullBytes),
        takenAtLabel: formatPhotoTakenAt(p.takenAt),
        altText: p.altText ?? p.filename,
        hiddenByPhotographer: p.hiddenByPhotographer,
        hiddenByClient: p.hiddenByClient,
        isCover: gallery.coverPhotoId === p.id,
        orientation,
        orientationLabel: formatOrientationLabel(orientation),
        favListNames: favListsByPhotoId.get(p.id) ?? [],
        thumbUrl,
      };
    }),
  );

  return Response.json(
    {
      ok: true,
      photos: serialized,
      totalCount,
      offset,
      limit,
      hasMore,
      nextCursor,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
};
