import type { APIRoute } from "astro";
import { and, asc, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import {
  favoriteItems,
  favoriteLists,
  galleryVisitors,
  photos,
  scenes,
} from "../../../../db/schema";
import {
  fallbackClientVisitorEmail,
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
import { buildPhotoMediaUrls } from "../../../../lib/r2";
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

  // Resolve scenes and (if needed) favorite photo IDs in parallel.
  const loadFavoritePhotoIds = async (): Promise<string[] | null> => {
    if (tab !== "favorites") return null;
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
    if (!visitorId) return [];

    const targetList = await db.query.favoriteLists.findFirst({
      where: and(
        listId ? eq(favoriteLists.id, listId) : undefined,
        eq(favoriteLists.galleryId, gallery.id),
        eq(favoriteLists.visitorId, visitorId),
      ),
      columns: { id: true },
      orderBy: asc(favoriteLists.createdAt),
    });
    if (!targetList) return [];

    const items = await db
      .select({ photoId: favoriteItems.photoId })
      .from(favoriteItems)
      .where(eq(favoriteItems.listId, targetList.id));
    return items.map((item) => item.photoId);
  };

  const [rawScenes, favPhotoIds] = await Promise.all([
    db
      .select({ id: scenes.id, name: scenes.name })
      .from(scenes)
      .where(eq(scenes.galleryId, gallery.id))
      .orderBy(asc(scenes.sortOrder), asc(scenes.createdAt)),
    loadFavoritePhotoIds(),
  ]);

  if (tab === "favorites" && (!favPhotoIds || favPhotoIds.length === 0)) {
    return Response.json(
      {
        ok: true,
        photos: [],
        totalCount: 0,
        offset,
        limit,
        hasMore: false,
        nextCursor: null,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const conditions: SQL[] = [eq(photos.galleryId, gallery.id)];

  // Role-based visibility pushed directly into SQL.
  if (viewer.effectiveRole === "guest") {
    conditions.push(eq(photos.hiddenByPhotographer, false));
    conditions.push(eq(photos.hiddenByClient, false));
  } else if (viewer.effectiveRole === "client") {
    conditions.push(eq(photos.hiddenByPhotographer, false));
  }

  // Tab filter pushed directly into SQL.
  if (tab === "hidden") {
    conditions.push(
      or(
        eq(photos.hiddenByClient, true),
        eq(photos.hiddenByPhotographer, true),
      )!,
    );
  } else if (tab === "favorites" && favPhotoIds) {
    conditions.push(inArray(photos.id, favPhotoIds));
  } else {
    conditions.push(eq(photos.hiddenByClient, false));
    conditions.push(eq(photos.hiddenByPhotographer, false));
    if (tab.startsWith("scene:")) {
      conditions.push(eq(photos.sceneId, tab.slice("scene:".length)));
    }
  }

  const whereClause = and(...conditions);
  const sceneNameMap = new Map(rawScenes.map((s) => [s.id, s.name]));

  const selectColumns = {
    id: photos.id,
    sceneId: photos.sceneId,
    filename: photos.filename,
    r2KeyPrefix: photos.r2KeyPrefix,
    width: photos.width,
    height: photos.height,
    altText: photos.altText,
    sortOrder: photos.sortOrder,
    takenAt: photos.takenAt,
    createdAt: photos.createdAt,
    hiddenByClient: photos.hiddenByClient,
    hiddenByPhotographer: photos.hiddenByPhotographer,
  };

  let pageRows: Array<{
    id: string;
    sceneId: string | null;
    filename: string;
    r2KeyPrefix: string;
    width: number;
    height: number;
    altText: string | null;
    sortOrder: number;
    takenAt: Date | null;
    createdAt: Date;
    hiddenByClient: boolean;
    hiddenByPhotographer: boolean;
  }>;
  let totalCount: number;
  let hasMore: boolean;
  let nextCursor: number | null;

  if (sortMode === "filename_asc" || sortMode === "filename_desc") {
    // Natural numeric filename collation (IMG_2 before IMG_10) runs in JS over slim rows.
    const allMatched = await db
      .select(selectColumns)
      .from(photos)
      .where(whereClause)
      .orderBy(asc(photos.sortOrder), asc(photos.createdAt));
    const sorted = sortGalleryPhotos(allMatched, sortMode);
    const page = slicePage(sorted, offset, limit);
    pageRows = page.items;
    totalCount = page.totalCount;
    hasMore = page.hasMore;
    nextCursor = page.nextCursor;
  } else {
    const orderByClauses =
      sortMode === "taken_asc"
        ? [
            sql`${photos.takenAt} ASC NULLS LAST`,
            asc(photos.filename),
            asc(photos.sortOrder),
            asc(photos.createdAt),
          ]
        : sortMode === "taken_desc"
          ? [
              sql`${photos.takenAt} DESC NULLS LAST`,
              desc(photos.filename),
              asc(photos.sortOrder),
              asc(photos.createdAt),
            ]
          : [asc(photos.sortOrder), asc(photos.createdAt), asc(photos.id)];

    const [countRows, rows] = await Promise.all([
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
    ]);

    totalCount = Number(countRows[0]?.count ?? 0);
    pageRows = rows;
    hasMore = offset + pageRows.length < totalCount;
    nextCursor = hasMore ? offset + pageRows.length : null;
  }

  const mediaNow = new Date();
  const serialized = await Promise.all(
    pageRows.map(async (p) => {
      const urls = await buildPhotoMediaUrls({
        env,
        galleryId: gallery.id,
        photoId: p.id,
        r2KeyPrefix: p.r2KeyPrefix,
        privacyMode: gallery.privacyMode,
        now: mediaNow,
      });
      return {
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
        thumbUrl: urls.thumbUrl,
        webUrl: urls.webUrl,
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
