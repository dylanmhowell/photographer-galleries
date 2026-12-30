import type { APIRoute } from "astro";
import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Db } from "../../../../db";
import { galleries, scenes } from "../../../../db/schema";
import { isDemoUserEmail } from "../../../../lib/env";
import {
  computeReorderedSceneIds,
  moveSceneId,
} from "../../../../lib/gallery-order";
import { createId, slugify } from "../../../../lib/id";
import { requirePhotographer } from "../../../../lib/request";

function isJsonRequest(request: Request): boolean {
  const contentType = request.headers.get("content-type") ?? "";
  const accept = request.headers.get("accept") ?? "";
  return (
    contentType.includes("application/json") ||
    accept.includes("application/json")
  );
}

function buildRedirectUrl(
  galleryId: string,
  params: { notice?: string; error?: string },
  returnTo?: string | null,
  dropSceneId?: string | null,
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
      // Fall back to base path
    }
  }
  if (dropSceneId && url.searchParams.get("scene") === dropSceneId) {
    url.searchParams.delete("scene");
  }
  url.searchParams.delete("notice");
  url.searchParams.delete("error");
  if (params.notice) url.searchParams.set("notice", params.notice);
  if (params.error) url.searchParams.set("error", params.error);
  return `${url.pathname}${url.search}`;
}

async function persistSceneOrder(
  db: Db,
  galleryId: string,
  orderedIds: readonly string[],
): Promise<void> {
  if (orderedIds.length === 0) return;

  const chunks: SQL[] = [sql`case ${scenes.id}`];
  for (let i = 0; i < orderedIds.length; i += 1) {
    chunks.push(sql`when ${orderedIds[i]!} then ${i}::int`);
  }
  chunks.push(sql`else ${scenes.sortOrder} end`);

  await db
    .update(scenes)
    .set({
      sortOrder: sql.join(chunks, sql.raw(" ")),
      updatedAt: new Date(),
    })
    .where(and(eq(scenes.galleryId, galleryId), inArray(scenes.id, [...orderedIds])));
}

export const POST: APIRoute = async (context) => {
  const wantsJson = isJsonRequest(context.request);
  const galleryId = context.params.id?.trim();
  const { user, studio, db, env } = await requirePhotographer(context);
  if (!user || !studio) {
    if (wantsJson) {
      return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
    }
    return context.redirect("/login");
  }
  if (!galleryId) {
    if (wantsJson) {
      return Response.json({ ok: false, error: "gallery_not_found" }, { status: 404 });
    }
    return context.redirect("/app?error=gallery_not_found");
  }
  if (isDemoUserEmail(user.email, env)) {
    if (wantsJson) {
      return Response.json({ ok: false, error: "demo_readonly" }, { status: 403 });
    }
    return context.redirect(`/app/galleries/${galleryId}?error=demo_readonly`);
  }

  const gallery = await db.query.galleries.findFirst({
    where: and(eq(galleries.id, galleryId), eq(galleries.studioId, studio.id)),
    columns: { id: true },
  });
  if (!gallery) {
    if (wantsJson) {
      return Response.json({ ok: false, error: "gallery_not_found" }, { status: 404 });
    }
    return context.redirect("/app?error=gallery_not_found");
  }

  const contentType = context.request.headers.get("content-type") ?? "";
  let action = "create";
  let sceneId = "";
  let name = "";
  let direction = "";
  let returnTo: string | null = null;
  let requestedSceneIds: string[] = [];

  if (contentType.includes("application/json")) {
    let body: Record<string, unknown>;
    try {
      body = (await context.request.json()) as Record<string, unknown>;
    } catch {
      return Response.json({ ok: false, error: "invalid_json" }, { status: 400 });
    }
    action = String(body.action ?? "create");
    sceneId = String(body.sceneId ?? "").trim();
    name = String(body.name ?? "").trim().slice(0, 80);
    direction = String(body.direction ?? "").trim();
    returnTo = typeof body.returnTo === "string" ? body.returnTo : null;
    if (Array.isArray(body.sceneIds)) {
      requestedSceneIds = body.sceneIds.map((v) => String(v ?? "").trim());
    }
  } else {
    const form = await context.request.formData();
    action = String(form.get("action") ?? "create");
    sceneId = String(form.get("sceneId") ?? "").trim();
    name = String(form.get("name") ?? "").trim().slice(0, 80);
    direction = String(form.get("direction") ?? "").trim();
    returnTo = form.get("returnTo") ? String(form.get("returnTo")) : null;
    const rawList = form.getAll("sceneIds").map((v) => String(v ?? ""));
    requestedSceneIds = rawList.flatMap((item) => item.split(","));
  }

  if (action === "create") {
    if (!name) {
      if (wantsJson) {
        return Response.json({ ok: false, error: "invalid_gallery" }, { status: 400 });
      }
      return context.redirect(
        buildRedirectUrl(galleryId, { error: "invalid_gallery" }, returnTo),
      );
    }
    const existingScenes = await db
      .select({ id: scenes.id, slug: scenes.slug, sortOrder: scenes.sortOrder })
      .from(scenes)
      .where(eq(scenes.galleryId, gallery.id))
      .orderBy(asc(scenes.sortOrder), asc(scenes.createdAt));

    const baseSlug = slugify(name, 48) || `scene-${createId(4).toLowerCase()}`;
    const taken = new Set(existingScenes.map((s) => s.slug));
    const finalSlug = taken.has(baseSlug)
      ? `${baseSlug}-${createId(4).toLowerCase()}`
      : baseSlug;
    const nextOrder =
      existingScenes.length > 0
        ? Math.max(...existingScenes.map((s) => s.sortOrder)) + 1
        : 0;

    const newId = createId();
    await db.insert(scenes).values({
      id: newId,
      galleryId: gallery.id,
      name,
      slug: finalSlug,
      sortOrder: nextOrder,
    });

    if (wantsJson) {
      return Response.json({
        ok: true,
        notice: "scene_added",
        scene: { id: newId, name, slug: finalSlug, sortOrder: nextOrder },
      });
    }
    return context.redirect(
      buildRedirectUrl(galleryId, { notice: "scene_added" }, returnTo),
    );
  }

  if (action === "rename") {
    if (!sceneId || !name) {
      if (wantsJson) {
        return Response.json({ ok: false, error: "invalid_gallery" }, { status: 400 });
      }
      return context.redirect(
        buildRedirectUrl(galleryId, { error: "invalid_gallery" }, returnTo),
      );
    }
    const updated = await db
      .update(scenes)
      .set({ name, updatedAt: new Date() })
      .where(and(eq(scenes.id, sceneId), eq(scenes.galleryId, gallery.id)))
      .returning({ id: scenes.id, name: scenes.name });

    if (updated.length === 0) {
      if (wantsJson) {
        return Response.json({ ok: false, error: "folder_not_found" }, { status: 404 });
      }
      return context.redirect(
        buildRedirectUrl(galleryId, { error: "invalid_gallery" }, returnTo),
      );
    }

    if (wantsJson) {
      return Response.json({
        ok: true,
        notice: "scene_updated",
        scene: updated[0],
      });
    }
    return context.redirect(
      buildRedirectUrl(galleryId, { notice: "scene_updated" }, returnTo),
    );
  }

  if (action === "delete") {
    if (!sceneId) {
      if (wantsJson) {
        return Response.json({ ok: false, error: "invalid_gallery" }, { status: 400 });
      }
      return context.redirect(
        buildRedirectUrl(galleryId, { error: "invalid_gallery" }, returnTo),
      );
    }
    await db
      .delete(scenes)
      .where(and(eq(scenes.id, sceneId), eq(scenes.galleryId, gallery.id)));

    if (wantsJson) {
      return Response.json({
        ok: true,
        notice: "scene_deleted",
        deletedSceneId: sceneId,
      });
    }
    return context.redirect(
      buildRedirectUrl(galleryId, { notice: "scene_deleted" }, returnTo, sceneId),
    );
  }

  if (action === "move") {
    if (!sceneId || (direction !== "up" && direction !== "down")) {
      if (wantsJson) {
        return Response.json({ ok: false, error: "invalid_gallery" }, { status: 400 });
      }
      return context.redirect(
        buildRedirectUrl(galleryId, { error: "invalid_gallery" }, returnTo),
      );
    }

    const existingScenes = await db
      .select({ id: scenes.id })
      .from(scenes)
      .where(eq(scenes.galleryId, gallery.id))
      .orderBy(asc(scenes.sortOrder), asc(scenes.createdAt));

    const existingIds = existingScenes.map((s) => s.id);
    const reorderedIds = moveSceneId(existingIds, sceneId, direction);
    await persistSceneOrder(db, gallery.id, reorderedIds);

    if (wantsJson) {
      return Response.json({
        ok: true,
        notice: "scene_reordered",
        sceneIds: reorderedIds,
      });
    }
    return context.redirect(
      buildRedirectUrl(galleryId, { notice: "scene_reordered" }, returnTo),
    );
  }

  if (action === "reorder") {
    const existingScenes = await db
      .select({ id: scenes.id })
      .from(scenes)
      .where(eq(scenes.galleryId, gallery.id))
      .orderBy(asc(scenes.sortOrder), asc(scenes.createdAt));

    const existingIds = existingScenes.map((s) => s.id);
    const reorderedIds = computeReorderedSceneIds(existingIds, requestedSceneIds);
    await persistSceneOrder(db, gallery.id, reorderedIds);

    if (wantsJson) {
      return Response.json({
        ok: true,
        notice: "scene_reordered",
        sceneIds: reorderedIds,
      });
    }
    return context.redirect(
      buildRedirectUrl(galleryId, { notice: "scene_reordered" }, returnTo),
    );
  }

  if (wantsJson) {
    return Response.json({ ok: false, error: "invalid_action" }, { status: 400 });
  }
  return context.redirect(`/app/galleries/${galleryId}`);
};
