import type { APIRoute } from "astro";
import { and, asc, eq } from "drizzle-orm";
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
  normalizeEmail,
  resolveGalleryViewer,
  upsertGalleryVisitor,
} from "../../../../../lib/gallery-access";
import { createId } from "../../../../../lib/id";
import { getAppContext } from "../../../../../lib/request";

/**
 * Toggle a photo inside a visitor's named Favorites list.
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

  // Resolve an email-backed visitor record (or create studio preview visitor for Admin).
  let visitorId: string | null = null;
  if (viewer.session?.vid) {
    const existingVisitor = await db.query.galleryVisitors.findFirst({
      where: and(
        eq(galleryVisitors.id, viewer.session.vid),
        eq(galleryVisitors.galleryId, gallery.id),
      ),
      columns: { id: true },
    });
    visitorId = existingVisitor?.id ?? null;
  }
  if (!visitorId && viewer.isAdmin) {
    const adminVisitor = await upsertGalleryVisitor(db, {
      galleryId: gallery.id,
      email:
        normalizeEmail(viewer.adminEmail) ??
        fallbackClientVisitorEmail(gallery.id),
      name: viewer.adminName ?? "Studio Admin",
      role: "client",
    });
    visitorId = adminVisitor.id;
  }

  if (!visitorId) {
    return Response.json({ error: "email_required" }, { status: 401 });
  }

  const body = (await context.request.json().catch(() => ({}))) as {
    photoId?: unknown;
    listId?: unknown;
  };
  const photoId = typeof body.photoId === "string" ? body.photoId.trim() : "";
  const requestedListId =
    typeof body.listId === "string" ? body.listId.trim() : "";

  if (!photoId) {
    return Response.json({ error: "invalid_photo" }, { status: 400 });
  }

  const photo = await db.query.photos.findFirst({
    where: and(eq(photos.id, photoId), eq(photos.galleryId, gallery.id)),
  });
  if (!photo || !canRoleViewPhoto(photo, viewer.effectiveRole)) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  let targetList = requestedListId
    ? await db.query.favoriteLists.findFirst({
        where: and(
          eq(favoriteLists.id, requestedListId),
          eq(favoriteLists.galleryId, gallery.id),
          eq(favoriteLists.visitorId, visitorId),
        ),
      })
    : await db.query.favoriteLists.findFirst({
        where: and(
          eq(favoriteLists.galleryId, gallery.id),
          eq(favoriteLists.visitorId, visitorId),
        ),
        orderBy: asc(favoriteLists.createdAt),
      });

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
      .returning();
    targetList = created!;
  }

  const existingItem = await db.query.favoriteItems.findFirst({
    where: and(
      eq(favoriteItems.listId, targetList.id),
      eq(favoriteItems.photoId, photo.id),
    ),
  });

  let favorited: boolean;
  if (existingItem) {
    await db
      .delete(favoriteItems)
      .where(eq(favoriteItems.id, existingItem.id));
    favorited = false;
  } else {
    await db
      .insert(favoriteItems)
      .values({
        id: createId(),
        listId: targetList.id,
        photoId: photo.id,
      })
      .onConflictDoNothing();
    favorited = true;
  }

  await db
    .update(favoriteLists)
    .set({ updatedAt: new Date() })
    .where(eq(favoriteLists.id, targetList.id));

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
