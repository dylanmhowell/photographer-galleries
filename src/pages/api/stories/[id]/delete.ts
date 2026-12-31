import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { blogStories } from "../../../../db/schema";
import {
  resolveBlogDeployHookUrl,
  triggerBlogDeployHook,
} from "../../../../lib/deploy-hook";
import { isDemoUserEmail } from "../../../../lib/env";
import { requirePhotographer } from "../../../../lib/request";

function wantsJson(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  return accept.includes("application/json");
}

const handleDelete: APIRoute = async (context) => {
  const storyId = context.params.id?.trim();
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
  if (!storyId) {
    return jsonMode
      ? new Response(JSON.stringify({ error: "Story not found" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        })
      : context.redirect("/app/stories?error=story_not_found");
  }
  if (isDemoUserEmail(user.email, env)) {
    return jsonMode
      ? new Response(
          JSON.stringify({ error: "Demo mode is read-only for blog stories." }),
          { status: 403, headers: { "Content-Type": "application/json" } },
        )
      : context.redirect(`/app/stories/${storyId}?error=demo_readonly`);
  }

  const existing = await db.query.blogStories.findFirst({
    where: and(
      eq(blogStories.id, storyId),
      eq(blogStories.studioId, studio.id),
    ),
    columns: { id: true, slug: true, title: true, published: true },
  });
  if (!existing) {
    return jsonMode
      ? new Response(JSON.stringify({ error: "Story not found" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        })
      : context.redirect("/app/stories?error=story_not_found");
  }

  await db.delete(blogStories).where(eq(blogStories.id, existing.id));

  if (existing.published) {
    const deployHookUrl = resolveBlogDeployHookUrl(studio, env);
    if (deployHookUrl) {
      const hookResult = await triggerBlogDeployHook({
        url: deployHookUrl,
        event: "story.deleted",
        storySlug: existing.slug,
        storyTitle: existing.title,
      });
      if (!hookResult.ok) {
        console.error("Blog deploy hook failed after story delete:", hookResult.error);
      }
    }
  }

  if (jsonMode) {
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  return context.redirect("/app/stories?notice=story_deleted");
};

export const POST: APIRoute = handleDelete;
export const DELETE: APIRoute = handleDelete;
