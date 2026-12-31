import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { studios } from "../../../../../db/schema";
import {
  computeAnalyticsSessionKey,
  recordZipDownloadEvent,
} from "../../../../../lib/analytics";
import { runInBackground } from "../../../../../lib/background";
import { dispatchCrmActivityWebhook } from "../../../../../lib/crm-webhook";
import { resolveMaxZipPhotosPerPart } from "../../../../../lib/env";
import {
  parseSelectedPhotoIds,
  recordVisitorDownload,
  resolveGalleryDownloadPlan,
} from "../../../../../lib/gallery-download";
import { getAppContext } from "../../../../../lib/request";
import { checkEdgeRateLimit, getClientIp } from "../../../../../lib/security";
import {
  buildDownloadArchiveFilename,
  createStoreZipStream,
} from "../../../../../lib/zip";

async function handleDownload(
  context: Parameters<APIRoute>[0],
  params: {
    sizeParam: string | null;
    sceneId: string | null;
    listId: string | null;
    photoIds: string[];
    partParam: string | null;
  },
): Promise<Response> {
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

  const plan = await resolveGalleryDownloadPlan({
    context,
    db,
    sessionSecret: env.GALLERY_SESSION_SECRET,
    slug,
    sizeParam: params.sizeParam,
    sceneId: params.sceneId,
    listId: params.listId,
    photoIds: params.photoIds,
    enforcePin: true,
    maxEntriesPerPart: resolveMaxZipPhotosPerPart(env),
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
  if (params.partParam !== null && params.partParam.trim() !== "") {
    if (!/^\d+$/.test(params.partParam.trim())) {
      return Response.json(
        { error: "invalid_part" },
        { status: 400, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    requestedPart = Number.parseInt(params.partParam.trim(), 10);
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

  const userAgent = context.request.headers.get("user-agent");
  runInBackground(async () => {
    if (plan.viewer.session?.vid && !plan.viewer.isStudioOwner) {
      await recordVisitorDownload(db, plan.gallery.id, plan.viewer.session.vid);
    }

    if (!plan.viewer.isStudioOwner && plan.gallery.status === "active") {
      const sessionKey = await computeAnalyticsSessionKey({
        galleryId: plan.gallery.id,
        ip,
        userAgent,
        secret: env.GALLERY_SESSION_SECRET,
      });
      const trackedPhotoIds =
        plan.scope === "selection" || plan.scope === "favorites"
          ? selectedPart.entries.slice(0, 100).map((entry) => entry.photoId)
          : undefined;
      await recordZipDownloadEvent(db, {
        studioId: plan.gallery.studioId,
        galleryId: plan.gallery.id,
        visitorId: plan.viewer.session?.vid ?? null,
        actorRole: plan.viewer.effectiveRole === "client" ? "client" : "guest",
        sessionKey,
        downloadSize: plan.size,
        downloadScope: plan.scope,
        photoCount: selectedPart.photoCount,
        metadata: {
          scopeLabel: plan.scopeLabel,
          partNumber: selectedPart.partNumber,
          totalParts: selectedPart.totalParts,
          ...(trackedPhotoIds && trackedPhotoIds.length > 0
            ? { photoIds: trackedPhotoIds }
            : {}),
        },
      });
    }

    const galleryStudio = await db.query.studios.findFirst({
      where: eq(studios.id, plan.gallery.studioId),
      columns: { crmActivityWebhookUrl: true, crmWebhookSecretEnc: true },
    });
    if (galleryStudio) {
      await dispatchCrmActivityWebhook({
        studio: galleryStudio,
        env,
        event: "gallery.downloaded",
        gallery: plan.gallery,
        visitor: {
          id: plan.viewer.session?.vid,
          email: plan.viewer.session?.email ?? plan.viewer.adminEmail ?? undefined,
          role: plan.viewer.effectiveRole ?? "guest",
        },
        download: {
          scope: plan.scope,
          size: plan.size,
          photoCount: selectedPart.photoCount,
        },
      });
    }
  }, "zip-download-analytics");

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
}

/**
 * Zero-CPU streaming Store-mode ZIP download route.
 * Supports full gallery, single folder (`sceneId`), visitor Favorites list (`listId`),
 * or hand-picked photo selection (`photoIds`), via GET or POST (for large selections).
 */
export const GET: APIRoute = async (context) => {
  const sp = context.url.searchParams;
  return handleDownload(context, {
    sizeParam: sp.get("size"),
    sceneId: sp.get("sceneId"),
    listId: sp.get("listId"),
    photoIds: parseSelectedPhotoIds(sp.getAll("photoIds")),
    partParam: sp.get("part"),
  });
};

export const POST: APIRoute = async (context) => {
  const contentType = context.request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    const body = ((await context.request.json().catch(() => null)) ?? {}) as {
      size?: unknown;
      sceneId?: unknown;
      listId?: unknown;
      photoIds?: unknown;
      part?: unknown;
    };
    const photoIds = Array.isArray(body.photoIds)
      ? parseSelectedPhotoIds(body.photoIds.map((v) => String(v ?? "")))
      : typeof body.photoIds === "string"
        ? parseSelectedPhotoIds(body.photoIds)
        : [];
    return handleDownload(context, {
      sizeParam: typeof body.size === "string" ? body.size : null,
      sceneId: typeof body.sceneId === "string" ? body.sceneId : null,
      listId: typeof body.listId === "string" ? body.listId : null,
      photoIds,
      partParam:
        body.part !== undefined && body.part !== null ? String(body.part) : null,
    });
  }

  const form = await context.request.formData().catch(() => null);
  if (!form) {
    return Response.json(
      { error: "invalid_request" },
      { status: 400, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  return handleDownload(context, {
    sizeParam: form.get("size") ? String(form.get("size")) : null,
    sceneId: form.get("sceneId") ? String(form.get("sceneId")) : null,
    listId: form.get("listId") ? String(form.get("listId")) : null,
    photoIds: parseSelectedPhotoIds(form.getAll("photoIds").map((v) => String(v))),
    partParam: form.get("part") ? String(form.get("part")) : null,
  });
};
