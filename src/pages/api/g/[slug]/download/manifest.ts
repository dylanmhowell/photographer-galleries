import type { APIRoute } from "astro";
import {
  resolveGalleryDownloadPlan,
  serializeDownloadManifest,
} from "../../../../../lib/gallery-download";
import { getAppContext } from "../../../../../lib/request";

/**
 * Lightweight JSON manifest summarizing photo count, exact ZIP byte sizes,
 * PIN requirement, and multi-part URLs for bulk downloads.
 */
export const GET: APIRoute = async (context) => {
  const slug = context.params.slug?.trim();
  if (!slug) {
    return Response.json(
      { error: "not_found" },
      { status: 404, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const { db, env } = await getAppContext(context);
  const sizeParam = context.url.searchParams.get("size");
  const sceneId = context.url.searchParams.get("sceneId");
  const listId = context.url.searchParams.get("listId");

  const plan = await resolveGalleryDownloadPlan({
    context,
    db,
    sessionSecret: env.GALLERY_SESSION_SECRET,
    slug,
    sizeParam,
    sceneId,
    listId,
    enforcePin: false,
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
    { sceneId, listId },
  );

  return Response.json(manifest, {
    status: 200,
    headers: { "Cache-Control": "private, no-store" },
  });
};
