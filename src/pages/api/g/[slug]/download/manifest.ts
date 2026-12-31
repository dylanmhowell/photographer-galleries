import type { APIRoute } from "astro";
import { resolveMaxZipPhotosPerPart } from "../../../../../lib/env";
import {
  parseSelectedPhotoIds,
  resolveGalleryDownloadPlan,
  serializeDownloadManifest,
} from "../../../../../lib/gallery-download";
import { getAppContext } from "../../../../../lib/request";

async function handleManifest(
  context: Parameters<APIRoute>[0],
  params: {
    sizeParam: string | null;
    sceneId: string | null;
    listId: string | null;
    photoIds: string[];
  },
): Promise<Response> {
  const slug = context.params.slug?.trim();
  if (!slug) {
    return Response.json(
      { error: "not_found" },
      { status: 404, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const { db, env } = await getAppContext(context);
  const plan = await resolveGalleryDownloadPlan({
    context,
    db,
    sessionSecret: env.GALLERY_SESSION_SECRET,
    slug,
    sizeParam: params.sizeParam,
    sceneId: params.sceneId,
    listId: params.listId,
    photoIds: params.photoIds,
    enforcePin: false,
    maxEntriesPerPart: resolveMaxZipPhotosPerPart(env),
  });

  if (!plan.ok) {
    return Response.json(
      { error: plan.error },
      { status: plan.status, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const manifest = serializeDownloadManifest(
    plan,
    `/api/g/${encodeURIComponent(plan.gallery.slug)}/download`,
    { sceneId: params.sceneId, listId: params.listId },
    params.photoIds,
  );

  return Response.json(manifest, {
    status: 200,
    headers: { "Cache-Control": "private, no-store" },
  });
}

/**
 * Lightweight JSON manifest summarizing photo count, exact ZIP byte sizes,
 * PIN requirement, and multi-part URLs for bulk or selected-photo downloads.
 */
export const GET: APIRoute = async (context) => {
  const sp = context.url.searchParams;
  return handleManifest(context, {
    sizeParam: sp.get("size"),
    sceneId: sp.get("sceneId"),
    listId: sp.get("listId"),
    photoIds: parseSelectedPhotoIds(sp.getAll("photoIds")),
  });
};

export const POST: APIRoute = async (context) => {
  const body = ((await context.request.json().catch(() => null)) ?? {}) as {
    size?: unknown;
    sceneId?: unknown;
    listId?: unknown;
    photoIds?: unknown;
  };
  const photoIds = Array.isArray(body.photoIds)
    ? parseSelectedPhotoIds(body.photoIds.map((v) => String(v ?? "")))
    : typeof body.photoIds === "string"
      ? parseSelectedPhotoIds(body.photoIds)
      : [];

  return handleManifest(context, {
    sizeParam: typeof body.size === "string" ? body.size : null,
    sceneId: typeof body.sceneId === "string" ? body.sceneId : null,
    listId: typeof body.listId === "string" ? body.listId : null,
    photoIds,
  });
};
