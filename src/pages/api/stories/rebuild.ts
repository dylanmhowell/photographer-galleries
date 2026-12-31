import type { APIRoute } from "astro";
import {
  resolveBlogDeployHookUrl,
  triggerBlogDeployHook,
} from "../../../lib/deploy-hook";
import { isDemoUserEmail } from "../../../lib/env";
import { requirePhotographer } from "../../../lib/request";

function wantsJson(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  return accept.includes("application/json");
}

/**
 * Manually trigger the studio's configured static-site rebuild deploy hook
 * from `/app/stories`.
 */
export const POST: APIRoute = async (context) => {
  const jsonMode = wantsJson(context.request);
  const { user, studio, env } = await requirePhotographer(context);
  if (!user || !studio) {
    return jsonMode
      ? Response.json({ ok: false, error: "unauthorized" }, { status: 401 })
      : context.redirect("/login");
  }
  if (isDemoUserEmail(user.email, env)) {
    return jsonMode
      ? Response.json({ ok: false, error: "demo_readonly" }, { status: 403 })
      : context.redirect("/app/stories?error=demo_readonly");
  }

  const deployHookUrl = resolveBlogDeployHookUrl(studio, env);
  if (!deployHookUrl) {
    return jsonMode
      ? Response.json(
          { ok: false, error: "deploy_hook_not_configured" },
          { status: 400 },
        )
      : context.redirect("/app/stories?error=deploy_hook_not_configured");
  }

  const result = await triggerBlogDeployHook({
    url: deployHookUrl,
    event: "manual.rebuild",
  });

  if (!result.ok) {
    console.error("Manual deploy hook failed:", result.error);
    return jsonMode
      ? Response.json(
          { ok: false, error: "deploy_hook_failed", details: result.error },
          { status: 502 },
        )
      : context.redirect("/app/stories?error=deploy_hook_failed");
  }

  if (jsonMode) {
    return Response.json({ ok: true, status: result.status });
  }
  return context.redirect("/app/stories?notice=site_rebuild_triggered");
};
