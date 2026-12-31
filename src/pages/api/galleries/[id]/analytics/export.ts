import type { APIRoute } from "astro";
import {
  buildPhotoAnalyticsCsv,
  loadGalleryAnalytics,
  parseAnalyticsAudience,
  parseAnalyticsRange,
  parsePhotoAnalyticsSort,
} from "../../../../../lib/analytics";
import { requirePhotographer } from "../../../../../lib/request";

/**
 * Download a CSV report of per-photo views, favorites, and downloads for a gallery.
 */
export const GET: APIRoute = async (context) => {
  const auth = await requirePhotographer(context);
  if (!auth.user || !auth.studio) {
    return new Response("Unauthorized", { status: 401 });
  }

  const galleryId = context.params.id?.trim();
  if (!galleryId) {
    return new Response("Not found", { status: 404 });
  }

  const sp = context.url.searchParams;
  const range = parseAnalyticsRange(sp.get("range"));
  const audience = parseAnalyticsAudience(sp.get("audience"));
  const photoSort = parsePhotoAnalyticsSort(sp.get("photoSort"));

  const result = await loadGalleryAnalytics(auth.db, auth.studio.id, galleryId, {
    range,
    audience,
    photoSort,
  });
  if (!result) {
    return new Response("Not found", { status: 404 });
  }

  const csv = buildPhotoAnalyticsCsv(result.report.photoStats);
  const safeSlug = result.gallery.slug.replace(/[^a-zA-Z0-9_-]/g, "_");
  const filename = `${safeSlug}-analytics-${range}.csv`;

  return new Response(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
};
