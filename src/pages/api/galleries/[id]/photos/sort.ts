import type { APIRoute } from "astro";
import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { galleries, photos } from "../../../../../db/schema";
import { isDemoUserEmail } from "../../../../../lib/env";
import {
  parseGallerySortMode,
  sortGalleryPhotos,
} from "../../../../../lib/gallery-order";
import { requirePhotographer } from "../../../../../lib/request";

const PHOTO_SORT_BATCH_SIZE = 400;

function buildRedirectUrl(
  galleryId: string,
  params: { notice?: string; error?: string },
  returnTo?: string | null,
): string {
  const basePath = `/app/galleries/${galleryId}`;
  let url = new URL(basePath, "http://local");
  if (returnTo && returnTo.startsWith(basePath)) {
    try {
      const candidate = new URL(returnTo, "http://local");
      if (candidate.pathname === basePath) {
        url = candidate;
      }
    } catch {
      // Ignore malformed returnTo
    }
  }
  // Once persisted as gallery order, clear any temporary view-only sort param.
  url.searchParams.delete("sort");
  url.searchParams.delete("notice");
  url.searchParams.delete("error");
  if (params.notice) url.searchParams.set("notice", params.notice);
  if (params.error) url.searchParams.set("error", params.error);
  return `${url.pathname}${url.search}`;
}

export const POST: APIRoute = async (context) => {
  const galleryId = context.params.id?.trim();
  const { user, studio, db, env } = await requirePhotographer(context);
  if (!user || !studio) {
    return context.redirect("/login");
  }
  if (!galleryId) {
    return context.redirect("/app?error=gallery_not_found");
  }
  if (isDemoUserEmail(user.email, env)) {
    return context.redirect(`/app/galleries/${galleryId}?error=demo_readonly`);
  }

  const gallery = await db.query.galleries.findFirst({
    where: and(eq(galleries.id, galleryId), eq(galleries.studioId, studio.id)),
    columns: { id: true },
  });
  if (!gallery) {
    return context.redirect("/app?error=gallery_not_found");
  }

  const form = await context.request.formData();
  const requestedSort = parseGallerySortMode(String(form.get("sort") ?? ""));
  const returnTo = form.get("returnTo") ? String(form.get("returnTo")) : null;

  if (requestedSort === "default") {
    return context.redirect(
      buildRedirectUrl(galleryId, { error: "invalid_gallery" }, returnTo),
    );
  }

  const galleryPhotos = await db
    .select({
      id: photos.id,
      filename: photos.filename,
      sortOrder: photos.sortOrder,
      takenAt: photos.takenAt,
      createdAt: photos.createdAt,
    })
    .from(photos)
    .where(eq(photos.galleryId, gallery.id))
    .orderBy(asc(photos.sortOrder), asc(photos.createdAt));

  const sorted = sortGalleryPhotos(galleryPhotos, requestedSort);

  for (let offset = 0; offset < sorted.length; offset += PHOTO_SORT_BATCH_SIZE) {
    const slice = sorted.slice(offset, offset + PHOTO_SORT_BATCH_SIZE);
    const ids = slice.map((p) => p.id);
    const chunks: SQL[] = [sql`case ${photos.id}`];
    for (let i = 0; i < slice.length; i += 1) {
      chunks.push(sql`when ${slice[i]!.id} then ${offset + i}::int`);
    }
    chunks.push(sql`else ${photos.sortOrder} end`);

    await db
      .update(photos)
      .set({
        sortOrder: sql.join(chunks, sql.raw(" ")),
      })
      .where(and(eq(photos.galleryId, gallery.id), inArray(photos.id, ids)));
  }

  return context.redirect(
    buildRedirectUrl(galleryId, { notice: "photos_sorted" }, returnTo),
  );
};
