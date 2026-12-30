import type { APIRoute } from "astro";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { blogStories, galleries, photos } from "../../../db/schema";
import {
  DEFAULT_BLOG_LAYOUT_PRESET,
  isBlogLayoutPreset,
} from "../../../lib/blog-stories";
import { generateUniqueStorySlug } from "../../../lib/blog-stories-db";
import { isDemoUserEmail } from "../../../lib/env";
import { createId } from "../../../lib/id";
import { requirePhotographer } from "../../../lib/request";

const createStorySchema = z.object({
  title: z.string().trim().max(200).optional().default(""),
  slug: z.string().trim().max(100).optional().default(""),
  description: z.string().trim().max(500).optional().default(""),
  galleryId: z.string().trim().max(64).optional().default(""),
  layoutPreset: z.string().trim().max(32).optional().default(""),
});

function wantsJson(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  const contentType = request.headers.get("content-type") ?? "";
  return (
    accept.includes("application/json") ||
    contentType.includes("application/json")
  );
}

export const GET: APIRoute = async (context) => {
  const { user, studio, db } = await requirePhotographer(context);
  if (!user || !studio) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const stories = await db
    .select()
    .from(blogStories)
    .where(eq(blogStories.studioId, studio.id))
    .orderBy(desc(blogStories.updatedAt), desc(blogStories.createdAt));

  return new Response(JSON.stringify({ stories }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};

export const POST: APIRoute = async (context) => {
  const jsonMode = wantsJson(context.request);
  const { user, studio, db, env } = await requirePhotographer(context);
  if (!user || !studio) {
    return jsonMode
      ? new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        })
      : context.redirect("/login");
  }
  if (isDemoUserEmail(user.email, env)) {
    return jsonMode
      ? new Response(
          JSON.stringify({ error: "Demo mode is read-only for blog stories." }),
          { status: 403, headers: { "Content-Type": "application/json" } },
        )
      : context.redirect("/app/stories?error=demo_readonly");
  }

  let rawInput: Record<string, unknown>;
  if ((context.request.headers.get("content-type") ?? "").includes("application/json")) {
    try {
      rawInput = (await context.request.json()) as Record<string, unknown>;
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON payload" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }
  } else {
    const form = await context.request.formData();
    rawInput = {
      title: String(form.get("title") ?? ""),
      slug: String(form.get("slug") ?? ""),
      description: String(form.get("description") ?? ""),
      galleryId: String(form.get("galleryId") ?? ""),
      layoutPreset: String(form.get("layoutPreset") ?? ""),
    };
  }

  const parsed = createStorySchema.safeParse(rawInput);
  if (!parsed.success) {
    return jsonMode
      ? new Response(JSON.stringify({ error: "Invalid story fields" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        })
      : context.redirect("/app/stories?error=invalid_story");
  }

  const data = parsed.data;
  let linkedGallery: {
    id: string;
    title: string;
    subtitle: string | null;
    coverPhotoId: string | null;
    eventDate: Date | null;
  } | null = null;

  if (data.galleryId) {
    const found = await db.query.galleries.findFirst({
      where: and(
        eq(galleries.id, data.galleryId),
        eq(galleries.studioId, studio.id),
      ),
      columns: {
        id: true,
        title: true,
        subtitle: true,
        coverPhotoId: true,
        eventDate: true,
      },
    });
    if (!found) {
      return jsonMode
        ? new Response(JSON.stringify({ error: "Gallery not found" }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          })
        : context.redirect("/app/stories?error=gallery_not_found");
    }
    linkedGallery = found;
  }

  const title = data.title || linkedGallery?.title || "";
  if (!title) {
    return jsonMode
      ? new Response(JSON.stringify({ error: "Story title is required" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        })
      : context.redirect("/app/stories?error=invalid_story");
  }

  let initialCoverPhotoId: string | null = null;
  if (linkedGallery?.coverPhotoId) {
    const coverPhoto = await db.query.photos.findFirst({
      where: and(
        eq(photos.id, linkedGallery.coverPhotoId),
        eq(photos.galleryId, linkedGallery.id),
        eq(photos.hiddenByPhotographer, false),
      ),
      columns: { id: true },
    });
    if (coverPhoto) {
      initialCoverPhotoId = coverPhoto.id;
    }
  }

  const slug = await generateUniqueStorySlug(db, data.slug || title);
  const storyId = createId();
  const now = new Date();
  const description = data.description || linkedGallery?.subtitle || "";

  const [created] = await db
    .insert(blogStories)
    .values({
      id: storyId,
      studioId: studio.id,
      galleryId: linkedGallery?.id ?? null,
      slug,
      title,
      description,
      pubDate: linkedGallery?.eventDate ?? now,
      coverPhotoId: initialCoverPhotoId,
      categories: [],
      tags: [],
      blocks: [],
      published: false,
      publishedAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  const preset = isBlogLayoutPreset(data.layoutPreset)
    ? data.layoutPreset
    : DEFAULT_BLOG_LAYOUT_PRESET;

  if (jsonMode) {
    return new Response(JSON.stringify({ ok: true, story: created, layoutPreset: preset }), {
      status: 201,
      headers: { "Content-Type": "application/json" },
    });
  }

  return context.redirect(
    `/app/stories/${storyId}?notice=story_created&preset=${encodeURIComponent(preset)}`,
  );
};
