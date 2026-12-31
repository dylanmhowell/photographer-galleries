import type { APIRoute } from "astro";
import { and, asc, eq, inArray } from "drizzle-orm";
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
  const { user, studio, db } = await requirePhotographer(context);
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
    columns: { id: true, coverPhotoId: true },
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

  const [galleryScenes, galleryPhotos, galleryFavoriteLists] =
    await Promise.all([
      db
        .select({ id: scenes.id, name: scenes.name })
        .from(scenes)
        .where(eq(scenes.galleryId, gallery.id))
        .orderBy(asc(scenes.sortOrder), asc(scenes.createdAt)),
      db
        .select()
        .from(photos)
        .where(eq(photos.galleryId, gallery.id))
        .orderBy(asc(photos.sortOrder), asc(photos.createdAt)),
      db
        .select({ id: favoriteLists.id, name: favoriteLists.name })
        .from(favoriteLists)
        .where(eq(favoriteLists.galleryId, gallery.id)),
    ]);

  const sortedPhotos = sortGalleryPhotos(galleryPhotos, activeSort);
  const sceneFiltered =
    activeSceneFilter === "all"
      ? sortedPhotos
      : activeSceneFilter === "unassigned"
        ? sortedPhotos.filter((p) => !p.sceneId)
        : sortedPhotos.filter((p) => p.sceneId === activeSceneFilter);

  const orientationFiltered =
    activeOrientation === "all"
      ? sceneFiltered
      : sceneFiltered.filter(
          (p) => getPhotoOrientation(p.width, p.height) === activeOrientation,
        );

  const page = slicePage(orientationFiltered, offset, limit);

  const pagePhotoIds = page.items.map((p) => p.id);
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

  const serialized = page.items.map((p) => {
    const orientation = getPhotoOrientation(p.width, p.height);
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
    };
  });

  return Response.json(
    {
      ok: true,
      photos: serialized,
      totalCount: page.totalCount,
      offset: page.offset,
      limit: page.limit,
      hasMore: page.hasMore,
      nextCursor: page.nextCursor,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
};
