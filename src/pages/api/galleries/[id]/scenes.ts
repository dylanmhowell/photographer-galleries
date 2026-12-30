import type { APIRoute } from "astro";
import { and, asc, eq } from "drizzle-orm";
import { galleries, scenes } from "../../../../db/schema";
import { isDemoUserEmail } from "../../../../lib/env";
import { createId, slugify } from "../../../../lib/id";
import { requirePhotographer } from "../../../../lib/request";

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
  const action = String(form.get("action") ?? "create");

  if (action === "create") {
    const name = String(form.get("name") ?? "").trim().slice(0, 80);
    if (!name) {
      return context.redirect(`/app/galleries/${galleryId}?error=invalid_gallery`);
    }
    const existingScenes = await db
      .select({ id: scenes.id, slug: scenes.slug, sortOrder: scenes.sortOrder })
      .from(scenes)
      .where(eq(scenes.galleryId, gallery.id))
      .orderBy(asc(scenes.sortOrder));

    const baseSlug = slugify(name, 48) || `scene-${createId(4).toLowerCase()}`;
    const taken = new Set(existingScenes.map((s) => s.slug));
    const finalSlug = taken.has(baseSlug)
      ? `${baseSlug}-${createId(4).toLowerCase()}`
      : baseSlug;
    const nextOrder =
      existingScenes.length > 0
        ? Math.max(...existingScenes.map((s) => s.sortOrder)) + 1
        : 0;

    await db.insert(scenes).values({
      id: createId(),
      galleryId: gallery.id,
      name,
      slug: finalSlug,
      sortOrder: nextOrder,
    });
    return context.redirect(`/app/galleries/${galleryId}?notice=scene_added`);
  }

  if (action === "rename") {
    const sceneId = String(form.get("sceneId") ?? "").trim();
    const name = String(form.get("name") ?? "").trim().slice(0, 80);
    if (!sceneId || !name) {
      return context.redirect(`/app/galleries/${galleryId}?error=invalid_gallery`);
    }
    await db
      .update(scenes)
      .set({ name, updatedAt: new Date() })
      .where(and(eq(scenes.id, sceneId), eq(scenes.galleryId, gallery.id)));
    return context.redirect(`/app/galleries/${galleryId}?notice=scene_updated`);
  }

  if (action === "delete") {
    const sceneId = String(form.get("sceneId") ?? "").trim();
    if (!sceneId) {
      return context.redirect(`/app/galleries/${galleryId}?error=invalid_gallery`);
    }
    await db
      .delete(scenes)
      .where(and(eq(scenes.id, sceneId), eq(scenes.galleryId, gallery.id)));
    return context.redirect(`/app/galleries/${galleryId}?notice=scene_deleted`);
  }

  return context.redirect(`/app/galleries/${galleryId}`);
};
