import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { blogStories, studios } from "../../../../db/schema";
import { buildPublicStoryDetail } from "../../../../lib/blog-export";
import { extractStoryPhotoIds } from "../../../../lib/blog-stories";
import { loadStudioPhotosByIds } from "../../../../lib/blog-stories-db";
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
  const slug = context.params.slug?.trim();
  if (!slug) {
    return new Response(JSON.stringify({ error: "Story not found" }), {
      status: 404,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        ...PUBLIC_CORS_HEADERS,
      },
    });
  }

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
    .where(and(eq(blogStories.slug, slug), eq(blogStories.published, true)))
    .limit(1);

  const match = rows[0];
  if (!match) {
    return new Response(JSON.stringify({ error: "Story not found" }), {
      status: 404,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        ...PUBLIC_CORS_HEADERS,
      },
    });
  }

  const referencedIds = [...extractStoryPhotoIds(match.story)];
  const { photosById } = await loadStudioPhotosByIds(
    db,
    match.studio.id,
    referencedIds,
  );

  const detail = buildPublicStoryDetail({
    story: match.story,
    studio: {
      slug: match.studio.slug,
      name: resolveStudioName(match.studio),
    },
    photosById,
    baseUrl: env.APP_URL,
  });

  return new Response(JSON.stringify(detail), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=600",
      ...PUBLIC_CORS_HEADERS,
    },
  });
};
