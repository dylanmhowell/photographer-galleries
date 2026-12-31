import type { APIRoute } from "astro";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { blogStories, galleries } from "../../../../db/schema";
import {
  buildPublicStoryApiUrl,
  generateAstroMdx,
  generateStandaloneHtml,
} from "../../../../lib/blog-export";
import {
  extractStoryPhotoIds,
  normalizeBlogStoryBlocks,
  normalizeStorySlug,
  normalizeTagList,
} from "../../../../lib/blog-stories";
import {
  generateUniqueStorySlug,
  loadStudioPhotosByIds,
} from "../../../../lib/blog-stories-db";
import {
  resolveBlogDeployHookUrl,
  resolveStoryDeployEvent,
  shouldTriggerStoryDeployHook,
  triggerBlogDeployHook,
} from "../../../../lib/deploy-hook";
import { isDemoUserEmail } from "../../../../lib/env";
import { requirePhotographer } from "../../../../lib/request";

const updateStorySchema = z.object({
  title: z.string().trim().min(1).max(200),
  slug: z.string().trim().max(100).optional().default(""),
  description: z.string().trim().max(500).optional().default(""),
  pubDate: z.string().trim().max(40).nullable().optional(),
  coverPhotoId: z.string().trim().max(64).nullable().optional(),
  galleryId: z.string().trim().max(64).nullable().optional(),
  categories: z.union([z.array(z.string()), z.string()]).optional().default([]),
  tags: z.union([z.array(z.string()), z.string()]).optional().default([]),
  blocks: z.array(z.unknown()).max(200).optional().default([]),
  published: z.boolean().optional().default(false),
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function parsePubDate(raw: string | null | undefined): Date | null | "invalid" {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  const isoCandidate = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? `${trimmed}T12:00:00.000Z`
    : trimmed;
  const date = new Date(isoCandidate);
  if (Number.isNaN(date.getTime())) return "invalid";
  return date;
}

export const GET: APIRoute = async (context) => {
  const storyId = context.params.id?.trim();
  const { user, studio, db, env } = await requirePhotographer(context);
  if (!user || !studio) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  if (!storyId) {
    return jsonResponse({ error: "Story not found" }, 404);
  }

  const story = await db.query.blogStories.findFirst({
    where: and(
      eq(blogStories.id, storyId),
      eq(blogStories.studioId, studio.id),
    ),
  });
  if (!story) {
    return jsonResponse({ error: "Story not found" }, 404);
  }

  const referencedIds = [...extractStoryPhotoIds(story)];
  const { photosById } = await loadStudioPhotosByIds(db, studio.id, referencedIds);
  const mdx = generateAstroMdx({ story, photosById, baseUrl: env.APP_URL });
  const html = generateStandaloneHtml({ story, photosById, baseUrl: env.APP_URL });

  return jsonResponse({
    ok: true,
    story,
    mdx,
    html,
    publicJsonUrl: buildPublicStoryApiUrl(env.APP_URL, story.slug),
  });
};

const handleUpdate: APIRoute = async (context) => {
  const storyId = context.params.id?.trim();
  const { user, studio, db, env } = await requirePhotographer(context);
  if (!user || !studio) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  if (!storyId) {
    return jsonResponse({ error: "Story not found" }, 404);
  }
  if (isDemoUserEmail(user.email, env)) {
    return jsonResponse(
      { error: "Demo mode is read-only for blog stories." },
      403,
    );
  }

  const existing = await db.query.blogStories.findFirst({
    where: and(
      eq(blogStories.id, storyId),
      eq(blogStories.studioId, studio.id),
    ),
  });
  if (!existing) {
    return jsonResponse({ error: "Story not found" }, 404);
  }

  let body: unknown;
  try {
    body = await context.request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload" }, 400);
  }

  const parsed = updateStorySchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      { error: "Please check your story fields and try again." },
      400,
    );
  }

  const data = parsed.data;

  // Validate pubDate if provided
  const pubDate = parsePubDate(data.pubDate);
  if (pubDate === "invalid") {
    return jsonResponse({ error: "Invalid publish date format." }, 400);
  }

  // Validate and resolve slug uniqueness
  let nextSlug: string;
  const requestedSlug = normalizeStorySlug(data.slug, 80);
  if (requestedSlug) {
    const collision = await db.query.blogStories.findFirst({
      where: and(
        eq(blogStories.slug, requestedSlug),
        ne(blogStories.id, existing.id),
      ),
      columns: { id: true },
    });
    if (collision) {
      return jsonResponse(
        { error: `The slug "${requestedSlug}" is already in use.` },
        409,
      );
    }
    nextSlug = requestedSlug;
  } else {
    nextSlug = await generateUniqueStorySlug(db, data.title, existing.id);
  }

  // Verify linked gallery belongs to this studio
  const nextGalleryId = data.galleryId?.trim() || null;
  if (nextGalleryId) {
    const gallery = await db.query.galleries.findFirst({
      where: and(
        eq(galleries.id, nextGalleryId),
        eq(galleries.studioId, studio.id),
      ),
      columns: { id: true },
    });
    if (!gallery) {
      return jsonResponse({ error: "Linked gallery not found." }, 404);
    }
  }

  // Pre-normalize blocks and verify every referenced photo belongs to this studio
  const preliminaryBlocks = normalizeBlogStoryBlocks(data.blocks);
  const requestedCoverPhotoId = data.coverPhotoId?.trim() || null;
  const allRequestedPhotoIds = [
    ...extractStoryPhotoIds({
      coverPhotoId: requestedCoverPhotoId,
      blocks: preliminaryBlocks,
    }),
  ];

  const { photosById, hasForeignStudioPhoto } = await loadStudioPhotosByIds(
    db,
    studio.id,
    allRequestedPhotoIds,
  );
  if (hasForeignStudioPhoto) {
    return jsonResponse(
      { error: "Selected photos must belong to your studio." },
      403,
    );
  }

  const allowedPhotoIds = new Set(photosById.keys());
  const sanitizedBlocks = normalizeBlogStoryBlocks(
    preliminaryBlocks,
    allowedPhotoIds,
  );
  const sanitizedCoverPhotoId =
    requestedCoverPhotoId && allowedPhotoIds.has(requestedCoverPhotoId)
      ? requestedCoverPhotoId
      : null;

  const categories = normalizeTagList(data.categories, 12, 48);
  const tags = normalizeTagList(data.tags, 24, 48);
  const now = new Date();
  const nextPublished = Boolean(data.published);
  const nextPublishedAt = nextPublished ? (existing.publishedAt ?? now) : null;

  const [updated] = await db
    .update(blogStories)
    .set({
      title: data.title,
      slug: nextSlug,
      description: data.description,
      pubDate,
      coverPhotoId: sanitizedCoverPhotoId,
      galleryId: nextGalleryId,
      categories,
      tags,
      blocks: sanitizedBlocks,
      published: nextPublished,
      publishedAt: nextPublishedAt,
      updatedAt: now,
    })
    .where(eq(blogStories.id, existing.id))
    .returning();

  const mdx = generateAstroMdx({
    story: updated!,
    photosById,
    baseUrl: env.APP_URL,
  });
  const html = generateStandaloneHtml({
    story: updated!,
    photosById,
    baseUrl: env.APP_URL,
  });

  let deployHook: { triggered: boolean; ok: boolean; status: number; error?: string } | undefined;
  const deployEvent = resolveStoryDeployEvent(existing.published, nextPublished);
  if (deployEvent && shouldTriggerStoryDeployHook(existing.published, nextPublished)) {
    const deployHookUrl = resolveBlogDeployHookUrl(studio, env);
    if (deployHookUrl) {
      deployHook = await triggerBlogDeployHook({
        url: deployHookUrl,
        event: deployEvent,
        storySlug: updated!.slug,
        storyTitle: updated!.title,
      });
      if (!deployHook.ok) {
        console.error("Blog deploy hook failed after story update:", deployHook.error);
      }
    }
  }

  return jsonResponse({
    ok: true,
    story: updated,
    mdx,
    html,
    publicJsonUrl: buildPublicStoryApiUrl(env.APP_URL, updated!.slug),
    ...(deployHook ? { deployHook } : {}),
  });
};

export const PUT: APIRoute = handleUpdate;
export const POST: APIRoute = handleUpdate;
