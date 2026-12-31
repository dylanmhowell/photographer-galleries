import type { APIRoute } from "astro";
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  favoriteItems,
  favoriteLists,
  galleryVisitors,
  photos,
} from "../../../../../db/schema";
import {
  canRoleViewPhoto,
  fallbackClientVisitorEmail,
  findGalleryBySlug,
  isVisitorAccessibleToRole,
  normalizeEmail,
  resolveGalleryViewer,
  upsertGalleryVisitor,
  type EffectiveViewerRole,
} from "../../../../../lib/gallery-access";
import { createId } from "../../../../../lib/id";
import { getAppContext } from "../../../../../lib/request";

const MAX_LISTS_PER_VISITOR = 20;

async function resolveVisitorId(
  db: Awaited<ReturnType<typeof getAppContext>>["db"],
  galleryId: string,
  viewer: Awaited<ReturnType<typeof resolveGalleryViewer>>,
  createForAdmin: boolean,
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
    const existing = await db.query.galleryVisitors.findFirst({
      where: and(
        eq(galleryVisitors.galleryId, galleryId),
        eq(galleryVisitors.email, email),
      ),
      columns: { id: true },
    });
    if (existing) return existing.id;
    if (createForAdmin) {
      const created = await upsertGalleryVisitor(db, {
        galleryId,
        email,
        name: viewer.adminName ?? "Studio Admin",
        role: "client",
      });
      return created.id;
    }
  }

  return null;
}

async function serializeVisitorLists(
  db: Awaited<ReturnType<typeof getAppContext>>["db"],
  galleryId: string,
  visitorId: string,
  role: EffectiveViewerRole,
) {
  const lists = await db
    .select()
    .from(favoriteLists)
    .where(
      and(
        eq(favoriteLists.galleryId, galleryId),
        eq(favoriteLists.visitorId, visitorId),
      ),
    )
    .orderBy(asc(favoriteLists.createdAt));

  if (lists.length === 0) return [];

  const listIds = lists.map((l) => l.id);
  const items = await db
    .select({
      listId: favoriteItems.listId,
      photoId: favoriteItems.photoId,
      note: favoriteItems.note,
      hiddenByPhotographer: photos.hiddenByPhotographer,
      hiddenByClient: photos.hiddenByClient,
    })
    .from(favoriteItems)
    .innerJoin(photos, eq(favoriteItems.photoId, photos.id))
    .where(inArray(favoriteItems.listId, listIds))
    .orderBy(asc(favoriteItems.createdAt));

  const itemsByList = new Map<string, string[]>();
  const notesByList = new Map<string, Record<string, string>>();
  for (const item of items) {
    if (!canRoleViewPhoto(item, role)) continue;
    const arr = itemsByList.get(item.listId) ?? [];
    arr.push(item.photoId);
    itemsByList.set(item.listId, arr);
    if (item.note && item.note.trim()) {
      const notes = notesByList.get(item.listId) ?? {};
      notes[item.photoId] = item.note.trim();
      notesByList.set(item.listId, notes);
    }
  }

  return lists.map((list) => ({
    id: list.id,
    name: list.name,
    photoIds: itemsByList.get(list.id) ?? [],
    notes: notesByList.get(list.id) ?? {},
  }));
}

export const GET: APIRoute = async (context) => {
  const slug = context.params.slug?.trim();
  if (!slug) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  const { db, env } = await getAppContext(context);
  const gallery = await findGalleryBySlug(db, slug);
  if (!gallery) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  const viewer = await resolveGalleryViewer(
    context,
    gallery,
    env.GALLERY_SESSION_SECRET,
  );
  if (!viewer.canAccess || !viewer.effectiveRole) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const visitorId = await resolveVisitorId(db, gallery.id, viewer, false);
  if (!visitorId) {
    return Response.json({
      lists: [],
      requiresEmail: !viewer.isAdmin,
    });
  }

  const lists = await serializeVisitorLists(
    db,
    gallery.id,
    visitorId,
    viewer.effectiveRole,
  );
  return Response.json({ lists, requiresEmail: false });
};

export const POST: APIRoute = async (context) => {
  const slug = context.params.slug?.trim();
  if (!slug) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  const { db, env } = await getAppContext(context);
  const gallery = await findGalleryBySlug(db, slug);
  if (!gallery) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  const viewer = await resolveGalleryViewer(
    context,
    gallery,
    env.GALLERY_SESSION_SECRET,
  );
  if (!viewer.canAccess || !viewer.effectiveRole) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const visitorId = await resolveVisitorId(db, gallery.id, viewer, true);
  if (!visitorId) {
    return Response.json({ error: "email_required" }, { status: 401 });
  }

  const body = (await context.request.json().catch(() => ({}))) as {
    action?: unknown;
    name?: unknown;
    listId?: unknown;
  };
  const action = typeof body.action === "string" ? body.action : "create";

  if (action === "create") {
    const cleanName =
      typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
    if (!cleanName) {
      return Response.json({ error: "invalid_name" }, { status: 400 });
    }

    const existing = await db
      .select({ id: favoriteLists.id })
      .from(favoriteLists)
      .where(
        and(
          eq(favoriteLists.galleryId, gallery.id),
          eq(favoriteLists.visitorId, visitorId),
        ),
      );
    if (existing.length >= MAX_LISTS_PER_VISITOR) {
      return Response.json({ error: "too_many_lists" }, { status: 400 });
    }

    const now = new Date();
    const [created] = await db
      .insert(favoriteLists)
      .values({
        id: createId(),
        galleryId: gallery.id,
        visitorId,
        name: cleanName,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    return Response.json(
      {
        ok: true,
        list: {
          id: created!.id,
          name: created!.name,
          photoIds: [],
          notes: {},
        },
      },
      { status: 201 },
    );
  }

  if (action === "rename") {
    const listId = typeof body.listId === "string" ? body.listId.trim() : "";
    const cleanName =
      typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
    if (!listId || !cleanName) {
      return Response.json({ error: "invalid_input" }, { status: 400 });
    }

    const [updated] = await db
      .update(favoriteLists)
      .set({ name: cleanName, updatedAt: new Date() })
      .where(
        and(
          eq(favoriteLists.id, listId),
          eq(favoriteLists.galleryId, gallery.id),
          eq(favoriteLists.visitorId, visitorId),
        ),
      )
      .returning();

    if (!updated) {
      return Response.json({ error: "not_found" }, { status: 404 });
    }
    return Response.json({
      ok: true,
      list: { id: updated.id, name: updated.name },
    });
  }

  if (action === "delete") {
    const listId = typeof body.listId === "string" ? body.listId.trim() : "";
    if (!listId) {
      return Response.json({ error: "invalid_input" }, { status: 400 });
    }

    await db
      .delete(favoriteLists)
      .where(
        and(
          eq(favoriteLists.id, listId),
          eq(favoriteLists.galleryId, gallery.id),
          eq(favoriteLists.visitorId, visitorId),
        ),
      );

    return Response.json({ ok: true, deletedId: listId });
  }

  return Response.json({ error: "invalid_action" }, { status: 400 });
};
