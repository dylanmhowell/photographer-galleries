import type { APIRoute } from "astro";
import { eq } from "drizzle-orm";
import { blogStories, galleries, photos } from "../../../../db/schema";
import {
  canServeBlogMedia,
  isBlogMediaVariant,
} from "../../../../lib/blog-stories";
import { photoObjectKey, photoVariantContentType } from "../../../../lib/r2";
import { getAppContext, requirePhotographer } from "../../../../lib/request";

function formatStrongEtag(etag: string | undefined): string | null {
  if (!etag) return null;
  const cleaned = etag.trim().replace(/^W\//, "").replace(/^"+|"+$/g, "");
  return cleaned ? `"${cleaned}"` : null;
}

function etagMatches(ifNoneMatch: string | null, etag: string | null): boolean {
  if (!ifNoneMatch || !etag) return false;
  if (ifNoneMatch.trim() === "*") return true;
  const target = etag.replace(/^W\//, "");
  return ifNoneMatch
    .split(",")
    .map((part) => part.trim().replace(/^W\//, ""))
    .includes(target);
}

function notFoundResponse(): Response {
  return new Response("Not found", {
    status: 404,
    headers: {
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

async function handleBlogMedia(
  context: Parameters<APIRoute>[0],
  method: "GET" | "HEAD",
): Promise<Response> {
  const storySlug = context.params.storySlug?.trim();
  const photoId = context.params.photoId?.trim();
  const rawVariant = context.params.variant?.trim();

  // Never serve `full` raw originals on the public blog media route.
  if (!storySlug || !photoId || !isBlogMediaVariant(rawVariant)) {
    return notFoundResponse();
  }

  const { db, bucket } = await getAppContext(context);
  if (!bucket) {
    return new Response("Media bucket unavailable", {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const [story, photoRows] = await Promise.all([
    db.query.blogStories.findFirst({
      where: eq(blogStories.slug, storySlug),
    }),
    db
      .select({
        id: photos.id,
        r2KeyPrefix: photos.r2KeyPrefix,
        hiddenByPhotographer: photos.hiddenByPhotographer,
        studioId: galleries.studioId,
      })
      .from(photos)
      .innerJoin(galleries, eq(photos.galleryId, galleries.id))
      .where(eq(photos.id, photoId))
      .limit(1),
  ]);

  const photo = photoRows[0];
  if (!story || !photo) {
    return notFoundResponse();
  }

  let isAdminForStoryStudio = false;
  if (!story.published) {
    try {
      const auth = await requirePhotographer(context);
      if (auth.studio && auth.studio.id === story.studioId) {
        isAdminForStoryStudio = true;
      }
    } catch {
      isAdminForStoryStudio = false;
    }
  }

  const decision = canServeBlogMedia({
    storyPublished: story.published,
    storyStudioId: story.studioId,
    storyCoverPhotoId: story.coverPhotoId,
    storyBlocks: story.blocks,
    photoId: photo.id,
    photoStudioId: photo.studioId,
    photoHiddenByPhotographer: photo.hiddenByPhotographer,
    variant: rawVariant,
    isAdminForStoryStudio,
  });

  if (!decision.allowed) {
    return notFoundResponse();
  }

  const objectKey = photoObjectKey(photo.r2KeyPrefix, rawVariant);

  if (method === "HEAD") {
    const head = await bucket.head(objectKey);
    if (!head) {
      return notFoundResponse();
    }
    const headers = buildMediaHeaders({
      contentType: photoVariantContentType(rawVariant),
      size: head.size,
      etag: formatStrongEtag(head.etag),
      mode: decision.mode,
    });
    return new Response(null, { status: 200, headers });
  }

  const object = await bucket.get(objectKey);
  if (!object?.body) {
    return notFoundResponse();
  }

  const etag = formatStrongEtag(object.etag);
  const headers = buildMediaHeaders({
    contentType:
      object.httpMetadata?.contentType || photoVariantContentType(rawVariant),
    size: object.size,
    etag,
    mode: decision.mode,
  });

  if (
    decision.mode === "public" &&
    etagMatches(context.request.headers.get("if-none-match"), etag)
  ) {
    if (typeof object.body.cancel === "function") {
      await object.body.cancel().catch(() => {});
    }
    headers.delete("Content-Length");
    return new Response(null, { status: 304, headers });
  }

  return new Response(object.body, { status: 200, headers });
}

function buildMediaHeaders(opts: {
  contentType: string;
  size: number;
  etag: string | null;
  mode: "public" | "admin_preview";
}): Headers {
  const headers = new Headers();
  headers.set("Content-Type", opts.contentType);
  headers.set("Content-Length", String(opts.size));
  if (opts.etag) {
    headers.set("ETag", opts.etag);
  }

  if (opts.mode === "public") {
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
    headers.set("X-Robots-Tag", "index, follow");
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Cross-Origin-Resource-Policy", "cross-origin");
  } else {
    headers.set("Cache-Control", "private, no-store");
    headers.set("X-Robots-Tag", "noindex, nofollow");
    headers.set("Vary", "Cookie");
  }

  return headers;
}

export const GET: APIRoute = (context) => handleBlogMedia(context, "GET");
export const HEAD: APIRoute = (context) => handleBlogMedia(context, "HEAD");
