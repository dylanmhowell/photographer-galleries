import type { APIRoute } from "astro";
import {
  clearGallerySessionCookie,
  clientPreAuthCookieName,
  findGalleryBySlug,
} from "../../../../lib/gallery-access";
import { getAppContext } from "../../../../lib/request";

export const POST: APIRoute = async (context) => {
  const slug = context.params.slug?.trim();
  if (!slug) return new Response("Not found", { status: 404 });

  const { db } = await getAppContext(context);
  const gallery = await findGalleryBySlug(db, slug);
  if (!gallery) return new Response("Not found", { status: 404 });

  clearGallerySessionCookie(context.cookies, gallery.id);
  context.cookies.delete(clientPreAuthCookieName(gallery.id), { path: "/" });

  return context.redirect(`/g/${encodeURIComponent(gallery.slug)}`);
};
