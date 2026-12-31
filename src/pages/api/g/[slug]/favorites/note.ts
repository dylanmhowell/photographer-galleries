import type { APIRoute } from "astro";
import { and, asc, eq } from "drizzle-orm";
import {
  favoriteItems,
  favoriteLists,
  galleryVisitors,
  photos,
} from "../../../../../db/schema";
import { runInBackground } from "../../../../../lib/background";
import { dispatchCrmActivityWebhook } from "../../../../../lib/crm-webhook";
import { normalizeFavoriteNote } from "../../../../../lib/favorite-notes";
import {
  canRoleViewPhoto,
  fallbackClientVisitorEmail,
  findGalleryBySlug,
  isVisitorAccessibleToRole,
  normalizeEmail,
  resolveGalleryViewer,
  upsertGalleryVisitor,
} from "../../../../../lib/gallery-access";
import { createId } from "../../../../../lib/id";
import { getAppContext } from "../../../../../lib/request";

/**
 * Save or clear a client/guest note (`favoriteItems.note`) on a favorited photo.
 * If the photo is not yet in the list and a non-empty note is provided, it is automatically added.
 */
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

  const body = ((await context.request.json().catch(() => null)) ?? {}) as {
    photoId?: unknown;
    listId?: unknown;
    note?: unknown;
  };
  const photoId = typeof body.photoId === "string" ? body.photoId.trim() : "";
  const requestedListId =
    typeof body.listId === "string" ? body.listId.trim() : "";
  const note = normalizeFavoriteNote(body.note);

  if (!photoId) {
    return Response.json({ error: "invalid_photo" }, { status: 400 });
  }

  const findPhoto = () =>
    db.query.photos.findFirst({
      where: and(eq(photos.id, photoId), eq(photos.galleryId, gallery.id)),
      columns: { id: true, hiddenByPhotographer: true, hiddenByClient: true },
    });

  const findList = (visitorId: string) =>
    db.query.favoriteLists.findFirst({
      where: and(
        requestedListId ? eq(favoriteLists.id, requestedListId) : undefined,
        eq(favoriteLists.galleryId, gallery.id),
        eq(favoriteLists.visitorId, visitorId),
      ),
      columns: { id: true, name: true },
      orderBy: asc(favoriteLists.createdAt),
    });

  const sessionVisitorId = viewer.session?.vid;
  const [existingVisitor, photo, sessionList] = await Promise.all([
    sessionVisitorId
      ? db.query.galleryVisitors.findFirst({
          where: and(
            eq(galleryVisitors.id, sessionVisitorId),
            eq(galleryVisitors.galleryId, gallery.id),
          ),
          columns: { id: true, role: true },
        })
      : undefined,
    findPhoto(),
    sessionVisitorId ? findList(sessionVisitorId) : undefined,
  ]);

  let visitorId: string | null =
    existingVisitor &&
    isVisitorAccessibleToRole(existingVisitor.role, viewer.effectiveRole)
      ? existingVisitor.id
      : null;
  let targetList = visitorId ? sessionList : undefined;

  if (!visitorId && viewer.isAdmin) {
    const adminEmail =
      normalizeEmail(viewer.adminEmail) ?? fallbackClientVisitorEmail(gallery.id);
    const adminVisitor =
      (await db.query.galleryVisitors.findFirst({
        where: and(
          eq(galleryVisitors.galleryId, gallery.id),
          eq(galleryVisitors.email, adminEmail),
        ),
        columns: { id: true },
      })) ??
      (await upsertGalleryVisitor(db, {
        galleryId: gallery.id,
        email: adminEmail,
        name: viewer.adminName ?? "Studio Admin",
        role: "client",
      }));
    visitorId = adminVisitor.id;
    if (photo) targetList = await findList(visitorId);
  }

  if (!visitorId) {
    return Response.json({ error: "email_required" }, { status: 401 });
  }

  if (!photo || !canRoleViewPhoto(photo, viewer.effectiveRole)) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  if (requestedListId && !targetList) {
    return Response.json({ error: "list_not_found" }, { status: 404 });
  }

  if (!targetList) {
    if (!note) {
      return Response.json({
        ok: true,
        list: null,
        photoId: photo.id,
        favorited: false,
        note: null,
      });
    }
    const now = new Date();
    const [created] = await db
      .insert(favoriteLists)
      .values({
        id: createId(),
        galleryId: gallery.id,
        visitorId,
        name: "Favorites",
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: favoriteLists.id, name: favoriteLists.name });
    targetList = created!;
  }

  const existingItem = await db.query.favoriteItems.findFirst({
    where: and(
      eq(favoriteItems.listId, targetList.id),
      eq(favoriteItems.photoId, photo.id),
    ),
    columns: { id: true },
  });

  if (existingItem) {
    await db.batch([
      db
        .update(favoriteItems)
        .set({ note })
        .where(eq(favoriteItems.id, existingItem.id)),
      db
        .update(favoriteLists)
        .set({ updatedAt: new Date() })
        .where(eq(favoriteLists.id, targetList.id)),
    ]);
    const bgList = targetList;
    const bgRole = viewer.effectiveRole;
    runInBackground(
      () =>
        dispatchCrmActivityWebhook({
          studio: gallery.studio,
          env,
          event: "gallery.favorite_updated",
          gallery,
          visitor: {
            id: visitorId,
            email: viewer.session?.email ?? viewer.adminEmail ?? undefined,
            role: bgRole,
          },
          favorite: {
            listId: bgList.id,
            listName: bgList.name,
            photoId: photo.id,
            favorited: true,
            note,
          },
        }),
      "favorite-note-crm-webhook",
    );
    return Response.json({
      ok: true,
      list: { id: targetList.id, name: targetList.name },
      photoId: photo.id,
      favorited: true,
      note,
    });
  }

  if (note) {
    await db.batch([
      db
        .insert(favoriteItems)
        .values({
          id: createId(),
          listId: targetList.id,
          photoId: photo.id,
          note,
        })
        .onConflictDoUpdate({
          target: [favoriteItems.listId, favoriteItems.photoId],
          set: { note },
        }),
      db
        .update(favoriteLists)
        .set({ updatedAt: new Date() })
        .where(eq(favoriteLists.id, targetList.id)),
    ]);
    const bgList = targetList;
    const bgRole = viewer.effectiveRole;
    runInBackground(
      () =>
        dispatchCrmActivityWebhook({
          studio: gallery.studio,
          env,
          event: "gallery.favorite_updated",
          gallery,
          visitor: {
            id: visitorId,
            email: viewer.session?.email ?? viewer.adminEmail ?? undefined,
            role: bgRole,
          },
          favorite: {
            listId: bgList.id,
            listName: bgList.name,
            photoId: photo.id,
            favorited: true,
            note,
          },
        }),
      "favorite-note-crm-webhook",
    );
    return Response.json({
      ok: true,
      list: { id: targetList.id, name: targetList.name },
      photoId: photo.id,
      favorited: true,
      note,
    });
  }

  return Response.json({
    ok: true,
    list: { id: targetList.id, name: targetList.name },
    photoId: photo.id,
    favorited: false,
    note: null,
  });
};
