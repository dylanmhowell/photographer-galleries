import type { APIRoute } from "astro";
import { and, asc, eq } from "drizzle-orm";
import {
  favoriteItems,
  favoriteLists,
  galleryVisitors,
  photos,
} from "../../../../../db/schema";
import { recordFavoriteEvent } from "../../../../../lib/analytics";
import { runInBackground } from "../../../../../lib/background";
import { dispatchCrmActivityWebhook } from "../../../../../lib/crm-webhook";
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
 * Add or remove a photo inside a visitor's named Favorites list.
 * An explicit `favorited` boolean sets that state idempotently; omitting it toggles.
 * Auto-creates a default "Favorites" list if the visitor doesn't have one yet.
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
    favorited?: unknown;
  };
  const photoId = typeof body.photoId === "string" ? body.photoId.trim() : "";
  const requestedListId =
    typeof body.listId === "string" ? body.listId.trim() : "";
  const requestedState =
    typeof body.favorited === "boolean" ? body.favorited : null;

  const findPhoto = () =>
    photoId
      ? db.query.photos.findFirst({
          where: and(eq(photos.id, photoId), eq(photos.galleryId, gallery.id)),
          columns: { id: true, hiddenByPhotographer: true, hiddenByClient: true },
        })
      : undefined;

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

  // Resolve an email-backed visitor record (or create studio preview visitor for Admin).
  // Lookups are independent, so they run together to save database round trips.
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
    sessionVisitorId && photoId ? findList(sessionVisitorId) : undefined,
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

  if (!photoId) {
    return Response.json({ error: "invalid_photo" }, { status: 400 });
  }

  if (!photo || !canRoleViewPhoto(photo, viewer.effectiveRole)) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  if (requestedListId && !targetList) {
    return Response.json({ error: "list_not_found" }, { status: 404 });
  }

  if (!targetList) {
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

  const itemMatch = and(
    eq(favoriteItems.listId, targetList.id),
    eq(favoriteItems.photoId, photo.id),
  );

  let favorited = requestedState;
  if (favorited === null) {
    const existingItem = await db.query.favoriteItems.findFirst({
      where: itemMatch,
      columns: { id: true },
    });
    favorited = !existingItem;
  }

  await db.batch([
    favorited
      ? db
          .insert(favoriteItems)
          .values({
            id: createId(),
            listId: targetList.id,
            photoId: photo.id,
          })
          .onConflictDoNothing()
      : db.delete(favoriteItems).where(itemMatch),
    db
      .update(favoriteLists)
      .set({ updatedAt: new Date() })
      .where(eq(favoriteLists.id, targetList.id)),
  ]);

  const bgListId = targetList.id;
  const bgListName = targetList.name;
  const bgActorRole = viewer.effectiveRole;
  const bgIsStudioOwner = viewer.isStudioOwner;
  const bgVisitorId = visitorId;
  const bgFavorited = favorited;
  runInBackground(async () => {
    if (!bgIsStudioOwner && gallery.status === "active") {
      await recordFavoriteEvent(db, {
        studioId: gallery.studioId,
        galleryId: gallery.id,
        photoId: photo.id,
        visitorId: bgVisitorId,
        actorRole: bgActorRole === "client" ? "client" : "guest",
        favorited: bgFavorited,
        listId: bgListId,
        listName: bgListName,
      });
    }

    await dispatchCrmActivityWebhook({
      studio: gallery.studio,
      env,
      event: "gallery.favorite_updated",
      gallery,
      visitor: {
        id: bgVisitorId,
        email: viewer.session?.email ?? viewer.adminEmail ?? undefined,
        role: bgActorRole,
      },
      favorite: {
        listId: bgListId,
        listName: bgListName,
        photoId: photo.id,
        favorited: bgFavorited,
      },
    });
  }, "favorite-toggle-side-effects");

  return Response.json({
    ok: true,
    list: {
      id: targetList.id,
      name: targetList.name,
    },
    photoId: photo.id,
    favorited,
  });
};
