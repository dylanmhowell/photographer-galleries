import type { APIRoute } from "astro";
import { clearAuthSessionCookies, withNeonAuthContext } from "../../../lib/auth";
import { invalidateAdminStudioCache } from "../../../lib/media-cache";
import {
  getAppContext,
  invalidatePhotographerSessionCache,
} from "../../../lib/request";
import { sha256Hex } from "../../../lib/security";

export const POST: APIRoute = async (context) => {
  const { env } = await getAppContext(context);
  const rawCookieHeader = context.request.headers.get("cookie") ?? "";
  await invalidatePhotographerSessionCache(rawCookieHeader || null);
  if (rawCookieHeader) {
    invalidateAdminStudioCache(await sha256Hex(`admin:${rawCookieHeader}`));
  }
  try {
    await withNeonAuthContext(context, env, async (auth) => {
      await auth.signOut();
    });
  } catch {
    // Still clear local cookies and redirect to login.
  }
  clearAuthSessionCookies(context);
  return context.redirect("/login?notice=signed_out");
};
