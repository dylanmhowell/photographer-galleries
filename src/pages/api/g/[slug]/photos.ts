import type { APIRoute } from "astro";
import { and, asc, eq } from "drizzle-orm";
import {
  favoriteItems,
  favoriteLists,
  galleryVisitors,
  photos,
  scenes,
} from "../../../../db/schema";
import {
  fallbackClientVisitorEmail,
  filterPhotosForRole,
  findGalleryBySlug,
  isVisitorAccessibleToRole,
  normalizeEmail,
  resolveGalleryViewer,
} from "../../../../lib/gallery-access";
import {
  parseGallerySortMode,
  sortGalleryPhotos,
} from "../../../../lib/gallery-order";
import {
  DEFAULT_GALLERY_PAGE_SIZE,
  parsePaginationParams,
  slicePage,
} from "../../../../lib/grid-pagination";
import { getAppContext } from "../../../../lib/request";

export const GET: APIRoute = async (context) => {
  const slug = context.params.slug?.trim();
  if (!slug) {
    return Response.json({ ok: false, error: "not_found" }, { status: 404 });
  }

  const { db, env } = await getAppContext(context);
  const gallery = await findGalleryBySlug(db, slug);
  if (!gallery) {
    return Response.json({ ok: false, error: "not_found" }, { status: 404 });
  }

  const viewer = await resolveGalleryViewer(
    context,
    gallery,
    env.GALLERY_SESSION_SECRET,
  );
  if (gallery.status === "draft" && !viewer.isStudioOwner) {
    return Response.json({ ok: false, error: "not_found" }, { status: 404 });
  }
  if (gallery.status === "archived" && !viewer.isAdmin) {
    return Response.json({ ok: false, error: "archived" }, { status: 403 });
  }
  if (!viewer.canAccess || !viewer.effectiveRole) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const sp = context.url.searchParams;
  const tab = sp.get("tab")?.trim() || "all";
  const listId = sp.get("listId")?.trim() || "";
  const sortMode = parseGallerySortMode(sp.get("sort"));
  const { offset, limit } = parsePaginationParams(sp, DEFAULT_GALLERY_PAGE_SIZE);

  const [rawScenes, rawPhotos] = await Promise.all([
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
  ]);

  const roleFiltered = filterPhotosForRole(rawPhotos, viewer.effectiveRole);
  const sceneNameMap = new Map(rawScenes.map((s) => [s.id, s.name]));

  let favPhotoIds: Set<string> | null = null;
  if (tab === "favorites") {
    favPhotoIds = new Set<string>();
    let visitorId: string | null = null;
    if (viewer.session?.vid) {
      const existing = await db.query.galleryVisitors.findFirst({
        where: and(
          eq(galleryVisitors.id, viewer.session.vid),
          eq(galleryVisitors.galleryId, gallery.id),
        ),
        columns: { id: true, role: true },
      });
      visitorId =
        existing && isVisitorAccessibleToRole(existing.role, viewer.effectiveRole)
          ? existing.id
          : null;
    } else if (viewer.isAdmin) {
      const adminEmail =
        normalizeEmail(viewer.adminEmail) ??
        fallbackClientVisitorEmail(gallery.id);
      const existing = await db.query.galleryVisitors.findFirst({
        where: and(
          eq(galleryVisitors.galleryId, gallery.id),
          eq(galleryVisitors.email, adminEmail),
        ),
        columns: { id: true },
      });
      visitorId = existing?.id ?? null;
    }

    if (visitorId) {
      const targetList = await db.query.favoriteLists.findFirst({
        where: and(
          listId ? eq(favoriteLists.id, listId) : undefined,
          eq(favoriteLists.galleryId, gallery.id),
          eq(favoriteLists.visitorId, visitorId),
        ),
        columns: { id: true },
        orderBy: asc(favoriteLists.createdAt),
      });
      if (targetList) {
        const items = await db
          .select({ photoId: favoriteItems.photoId })
          .from(favoriteItems)
          .where(eq(favoriteItems.listId, targetList.id));
        for (const item of items) favPhotoIds.add(item.photoId);
      }
    }
  }

  const tabFiltered = roleFiltered.filter((p) => {
    const isHidden = p.hiddenByClient || p.hiddenByPhotographer;
    if (tab === "hidden") return isHidden;
    if (tab === "favorites") return Boolean(favPhotoIds?.has(p.id));
    if (isHidden) return false;
    if (tab.startsWith("scene:")) {
      return p.sceneId === tab.slice("scene:".length);
    }
    return true;
  });

  const mapped = sortGalleryPhotos(
    tabFiltered.map((p) => ({
      id: p.id,
      sceneId: p.sceneId,
      sceneName: p.sceneId ? (sceneNameMap.get(p.sceneId) ?? null) : null,
      filename: p.filename,
      width: Math.max(1, p.width),
      height: Math.max(1, p.height),
      alt: p.altText?.trim() || `${gallery.title} — ${p.filename}`,
      sortOrder: p.sortOrder,
      takenAt: p.takenAt ? p.takenAt.toISOString() : null,
      createdAt: p.createdAt.toISOString(),
      hiddenByClient: p.hiddenByClient,
      hiddenByPhotographer: p.hiddenByPhotographer,
    })),
    sortMode,
  );

  const page = slicePage(mapped, offset, limit);

  return Response.json(
    {
      ok: true,
      photos: page.items,
      totalCount: page.totalCount,
      offset: page.offset,
      limit: page.limit,
      hasMore: page.hasMore,
      nextCursor: page.nextCursor,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
};
