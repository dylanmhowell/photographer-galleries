import type { APIRoute } from "astro";
import {
  recordVisitorDownload,
  resolveGalleryDownloadPlan,
} from "../../../../../lib/gallery-download";
import { getAppContext } from "../../../../../lib/request";
import { checkEdgeRateLimit, getClientIp } from "../../../../../lib/security";
import {
  buildDownloadArchiveFilename,
  createStoreZipStream,
} from "../../../../../lib/zip";

/**
 * Zero-CPU streaming Store-mode ZIP download route.
 * Supports full gallery, single scene (`sceneId`), or visitor Favorites list (`listId`),
 * in `web` or `full` resolution, with automatic multi-part splitting (`part=1&parts=N`).
 */
export const GET: APIRoute = async (context) => {
  const slug = context.params.slug?.trim();
  if (!slug) {
    return new Response("Not found", {
      status: 404,
      headers: { "Cache-Control": "private, no-store" },
    });
  }

  const { db, env, bucket, kv } = await getAppContext(context);
  if (!bucket) {
    return new Response("Media bucket unavailable", {
      status: 503,
      headers: { "Cache-Control": "private, no-store" },
    });
  }

  const ip = getClientIp(context.request);
  const rate = await checkEdgeRateLimit(
    kv,
    `gallery-download:${slug}:${ip}`,
    20,
    15 * 60 * 1000,
  );
  if (!rate.allowed) {
    return Response.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: {
          "Cache-Control": "private, no-store",
          "Retry-After": String(rate.retryAfterSeconds),
        },
      },
    );
  }

  const sizeParam = context.url.searchParams.get("size");
  const sceneId = context.url.searchParams.get("sceneId");
  const listId = context.url.searchParams.get("listId");
  const partParam = context.url.searchParams.get("part");

  const plan = await resolveGalleryDownloadPlan({
    context,
    db,
    sessionSecret: env.GALLERY_SESSION_SECRET,
    slug,
    sizeParam,
    sceneId,
    listId,
    enforcePin: true,
  });

  if (!plan.ok) {
    return Response.json(
      { error: plan.error },
      { status: plan.status, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  if (plan.parts.length === 0) {
    return Response.json(
      { error: "no_photos" },
      { status: 404, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  let requestedPart = 1;
  if (partParam !== null && partParam.trim() !== "") {
    if (!/^\d+$/.test(partParam.trim())) {
      return Response.json(
        { error: "invalid_part" },
        { status: 400, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    requestedPart = Number.parseInt(partParam.trim(), 10);
  }

  const selectedPart = plan.parts[requestedPart - 1];
  if (!selectedPart) {
    return Response.json(
      {
        error: "invalid_part",
        totalParts: plan.parts.length,
      },
      { status: 400, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  let zipStream: { stream: ReadableStream<Uint8Array>; contentLength: number };
  try {
    zipStream = createStoreZipStream(selectedPart.entries, async (entry) => {
      const obj = await bucket.get(entry.r2Key);
      return obj?.body ?? null;
    });
  } catch (err) {
    console.error("Failed to initialize Store-mode ZIP stream", err);
    return Response.json(
      { error: "zip_init_failed" },
      { status: 500, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  // Track visitor download activity (only once auth, permissions, and ZIP layout are validated).
  if (plan.viewer.session?.vid) {
    await recordVisitorDownload(db, plan.gallery.id, plan.viewer.session.vid);
  }

  const filename = buildDownloadArchiveFilename({
    gallerySlug: plan.gallery.slug,
    scopeSlug: plan.scopeSlug,
    size: plan.size,
    partNumber: selectedPart.partNumber,
    totalParts: selectedPart.totalParts,
  }).replace(/["\\\r\n]/g, "_");

  const headers = new Headers();
  headers.set("Content-Type", "application/zip");
  headers.set("Content-Length", String(zipStream.contentLength));
  headers.set("Content-Disposition", `attachment; filename="${filename}"`);
  headers.set("Cache-Control", "private, no-store");
  headers.set(
    "X-Download-Part",
    `${selectedPart.partNumber}/${selectedPart.totalParts}`,
  );

  return new Response(zipStream.stream, { status: 200, headers });
};
