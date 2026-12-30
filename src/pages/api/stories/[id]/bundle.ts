import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { blogStories } from "../../../../db/schema";
import { buildPortableStoryBundleEntries } from "../../../../lib/blog-bundle";
import {
  type BlogExportImageMode,
  isBlogExportImageMode,
} from "../../../../lib/blog-export";
import { extractStoryPhotoIds } from "../../../../lib/blog-stories";
import { loadStudioPhotosByIds } from "../../../../lib/blog-stories-db";
import { requirePhotographer } from "../../../../lib/request";
import { sanitizePublicHttpsUrl } from "../../../../lib/security";
import { resolveStudioName } from "../../../../lib/studio";
import { createStoreZipStream } from "../../../../lib/zip";

/**
 * Streams a self-contained Portable Blog Bundle (.zip) containing `<slug>.mdx`,
 * `<slug>.html`, `blog-story.css`, `story.json`, `README.txt`, and all 2048px
 * `web.jpg` photos referenced in the story directly from R2 with zero memory buffering.
 *
 * Works for both Draft and Published stories (authenticated studio Admin only).
 */
export const GET: APIRoute = async (context) => {
  const storyId = context.params.id?.trim();
  const { user, studio, db, env, bucket } = await requirePhotographer(context);
  if (!user || !studio) {
    return new Response("Unauthorized", {
      status: 401,
      headers: { "Cache-Control": "no-store" },
    });
  }
  if (!storyId) {
    return new Response("Story not found", {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const story = await db.query.blogStories.findFirst({
    where: and(
      eq(blogStories.id, storyId),
      eq(blogStories.studioId, studio.id),
    ),
  });
  if (!story) {
    return new Response("Story not found", {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const rawMode = context.url.searchParams.get("mode")?.trim();
  const defaultMode: BlogExportImageMode = studio.blogMediaBaseUrl
    ? "custom-cdn"
    : "astro-local";
  const imageMode: BlogExportImageMode = isBlogExportImageMode(rawMode)
    ? rawMode
    : defaultMode;

  const rawMediaBase = context.url.searchParams.get("mediaBaseUrl")?.trim() ?? "";
  let customMediaBaseUrl = studio.blogMediaBaseUrl ?? "";
  if (rawMediaBase) {
    const probe = rawMediaBase.replaceAll("{slug}", "sample-story");
    if (!sanitizePublicHttpsUrl(probe)) {
      return new Response("Invalid mediaBaseUrl (must be public https://)", {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      });
    }
    customMediaBaseUrl = rawMediaBase.replace(/\/+$/, "");
  }

  const astroAssetPath =
    context.url.searchParams.get("astroAssetPath")?.trim() || undefined;
  const includeStyles =
    context.url.searchParams.get("includeStyles") !== "0";
  const includeHero =
    context.url.searchParams.get("includeHero") === "1";

  const referencedIds = [...extractStoryPhotoIds(story)];
  const { photosById } = await loadStudioPhotosByIds(
    db,
    studio.id,
    referencedIds,
  );

  const plan = buildPortableStoryBundleEntries({
    story,
    studio: {
      slug: studio.slug,
      name: resolveStudioName(studio),
    },
    photosById,
    appBaseUrl: env.APP_URL,
    imageMode,
    customMediaBaseUrl,
    astroAssetPath,
    includeStyles,
    includeHero,
  });

  if (plan.photoCount > 0 && !bucket) {
    return new Response("Media bucket unavailable", {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const { stream, contentLength } = createStoreZipStream(
    plan.entries,
    async (entry) => {
      if (entry.kind === "memory") {
        return entry.bytes;
      }
      if (!bucket) return null;
      const object = await bucket.get(entry.r2Key);
      return object?.body ?? null;
    },
  );

  const safeFilename = plan.archiveFilename.replace(/["\\\r\n]/g, "_");
  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Length": String(contentLength),
      "Content-Disposition": `attachment; filename="${safeFilename}"`,
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
};
