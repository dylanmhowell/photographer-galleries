import type { APIRoute } from "astro";
import { and, desc, eq, inArray } from "drizzle-orm";
import { blogStories, galleries, photos, studios } from "../../../../db/schema";
import {
  type BlogExportPhoto,
  buildPublicStorySummary,
} from "../../../../lib/blog-export";
import { getAppContext } from "../../../../lib/request";
import { resolveStudioName } from "../../../../lib/studio";

const PUBLIC_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export const OPTIONS: APIRoute = () =>
  new Response(null, {
    status: 204,
    headers: {
      ...PUBLIC_CORS_HEADERS,
      "Cache-Control": "public, max-age=86400",
    },
  });

export const GET: APIRoute = async (context) => {
  const studioSlug = context.url.searchParams.get("studio")?.trim() || null;
  const { db, env } = await getAppContext(context);

  const rows = await db
    .select({
      story: blogStories,
      studio: {
        id: studios.id,
        slug: studios.slug,
        name: studios.name,
        businessName: studios.businessName,
      },
    })
    .from(blogStories)
    .innerJoin(studios, eq(blogStories.studioId, studios.id))
    .where(
      studioSlug
        ? and(eq(blogStories.published, true), eq(studios.slug, studioSlug))
        : eq(blogStories.published, true),
    )
    .orderBy(
      desc(blogStories.pubDate),
      desc(blogStories.publishedAt),
      desc(blogStories.updatedAt),
    );

  const coverPhotoIds = [
    ...new Set(
      rows
        .map((r) => r.story.coverPhotoId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];

  const coverPhotoMap = new Map<
    string,
    BlogExportPhoto & { studioId: string }
  >();
  if (coverPhotoIds.length > 0) {
    const coverRows = await db
      .select({
        id: photos.id,
        studioId: galleries.studioId,
        filename: photos.filename,
        width: photos.width,
        height: photos.height,
        altText: photos.altText,
        hiddenByPhotographer: photos.hiddenByPhotographer,
      })
      .from(photos)
      .innerJoin(galleries, eq(photos.galleryId, galleries.id))
      .where(inArray(photos.id, coverPhotoIds));

    for (const row of coverRows) {
      coverPhotoMap.set(row.id, row);
    }
  }

  const stories = rows.map(({ story, studio }) => {
    const rawCover = story.coverPhotoId
      ? coverPhotoMap.get(story.coverPhotoId) ?? null
      : null;
    const coverPhoto =
      rawCover && rawCover.studioId === studio.id && !rawCover.hiddenByPhotographer
        ? rawCover
        : null;

    return buildPublicStorySummary({
      story,
      studio: {
        slug: studio.slug,
        name: resolveStudioName(studio),
      },
      coverPhoto,
      baseUrl: env.APP_URL,
    });
  });

  return new Response(JSON.stringify({ stories }), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=600",
      ...PUBLIC_CORS_HEADERS,
    },
  });
};
