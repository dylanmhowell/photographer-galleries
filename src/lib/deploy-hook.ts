import type { Studio } from "../db/schema";
import type { AppEnv } from "./env";
import { sanitizePublicHttpsUrl } from "./security";

export type BlogDeployHookEvent =
  | "story.published"
  | "story.updated"
  | "story.unpublished"
  | "story.deleted"
  | "manual.rebuild";

export type BlogDeployHookResult = {
  triggered: boolean;
  ok: boolean;
  status: number;
  error?: string;
};

export function resolveBlogDeployHookUrl(
  studio: Pick<Studio, "blogDeployHookUrl">,
  env: Pick<AppEnv, "BLOG_DEPLOY_HOOK_URL">,
): string | null {
  const raw =
    studio.blogDeployHookUrl?.trim() || env.BLOG_DEPLOY_HOOK_URL?.trim();
  return sanitizePublicHttpsUrl(raw);
}

/**
 * Only rebuild the static site when a story is live before or after the change.
 * Editing an unpublished draft never triggers an unnecessary rebuild.
 */
export function shouldTriggerStoryDeployHook(
  wasPublished: boolean,
  isNowPublished: boolean,
): boolean {
  return wasPublished || isNowPublished;
}

export function resolveStoryDeployEvent(
  wasPublished: boolean,
  isNowPublished: boolean,
): BlogDeployHookEvent | null {
  if (!wasPublished && isNowPublished) return "story.published";
  if (wasPublished && isNowPublished) return "story.updated";
  if (wasPublished && !isNowPublished) return "story.unpublished";
  return null;
}

export async function triggerBlogDeployHook(opts: {
  url: string | null | undefined;
  event: BlogDeployHookEvent;
  storySlug?: string;
  storyTitle?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<BlogDeployHookResult> {
  const safeUrl = sanitizePublicHttpsUrl(opts.url);
  if (!safeUrl) {
    return { triggered: false, ok: false, status: 0 };
  }

  const doFetch = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    Math.max(500, opts.timeoutMs ?? 5000),
  );

  try {
    const res = await doFetch(safeUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event: opts.event,
        ...(opts.storySlug ? { storySlug: opts.storySlug } : {}),
        ...(opts.storyTitle ? { storyTitle: opts.storyTitle } : {}),
        triggeredAt: new Date().toISOString(),
      }),
      redirect: "manual",
      signal: controller.signal,
    });

    if (res.status >= 300 && res.status < 400) {
      return {
        triggered: true,
        ok: false,
        status: res.status,
        error: `Deploy hook redirected unexpectedly (HTTP ${res.status})`,
      };
    }

    if (!res.ok) {
      return {
        triggered: true,
        ok: false,
        status: res.status,
        error: `Deploy hook returned HTTP ${res.status}`,
      };
    }

    return { triggered: true, ok: true, status: res.status };
  } catch (err) {
    return {
      triggered: true,
      ok: false,
      status: 0,
      error:
        err instanceof Error
          ? err.message
          : "Network error triggering deploy hook",
    };
  } finally {
    clearTimeout(timeout);
  }
}
