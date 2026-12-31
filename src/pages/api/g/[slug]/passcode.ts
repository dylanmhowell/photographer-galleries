import type { APIRoute } from "astro";
import {
  clientPreAuthCookieName,
  fallbackClientVisitorEmail,
  findGalleryBySlug,
  normalizeEmail,
  setGallerySessionCookie,
  upsertGalleryVisitor,
  verifyClientPreAuthToken,
} from "../../../../lib/gallery-access";
import { isDemoLoginEnabled } from "../../../../lib/env";
import {
  computeGalleryCredentialVersions,
  createGallerySessionToken,
} from "../../../../lib/gallery-session";
import { getAppContext } from "../../../../lib/request";
import {
  checkEdgeRateLimit,
  getClientIp,
  verifySecret,
} from "../../../../lib/security";

/**
 * Second-step passcode verification for Private / Client-Only galleries
 * that have both a Client Link and an optional gallery password set.
 */
export const POST: APIRoute = async (context) => {
  const slug = context.params.slug?.trim();
  if (!slug) return new Response("Not found", { status: 404 });

  const { db, env, kv } = await getAppContext(context);
  const gallery = await findGalleryBySlug(db, slug);
  if (!gallery || gallery.status !== "active" || gallery.privacyMode !== "private") {
    return new Response("Not found", { status: 404 });
  }

  const galleryPath = `/g/${encodeURIComponent(gallery.slug)}`;
  const ip = getClientIp(context.request);
  const rate = await checkEdgeRateLimit(
    kv,
    `private-passcode:${gallery.id}:${ip}`,
    10,
    15 * 60 * 1000,
  );
  if (!rate.allowed) {
    return context.redirect(`${galleryPath}?step=passcode&error=rate_limited`);
  }

  const preAuthCookie = context.cookies.get(
    clientPreAuthCookieName(gallery.id),
  )?.value;
  const hasPreAuth = await verifyClientPreAuthToken(
    preAuthCookie,
    gallery.id,
    env.GALLERY_SESSION_SECRET,
  );
  // Demo deployments publish the private-gallery passcode on /login so friends
  // can open the sample gallery without a one-time Client Link or OTP email.
  if (!hasPreAuth && !isDemoLoginEnabled(env)) {
    return context.redirect(`${galleryPath}?error=invalid_client_link`);
  }

  const form = await context.request.formData();
  const password = String(form.get("password") ?? "");
  const ok = await verifySecret(password, gallery.galleryPasswordHash);
  if (!ok) {
    return context.redirect(`${galleryPath}?step=passcode&error=invalid_password`);
  }

  context.cookies.delete(clientPreAuthCookieName(gallery.id), { path: "/" });

  const clientEmail =
    normalizeEmail(gallery.clientEmail) ?? fallbackClientVisitorEmail(gallery.id);
  const visitor = await upsertGalleryVisitor(db, {
    galleryId: gallery.id,
    email: clientEmail,
    name: gallery.clientName,
    role: "client",
  });

  const versions = await computeGalleryCredentialVersions(
    gallery,
    env.GALLERY_SESSION_SECRET,
  );
  const sessionToken = await createGallerySessionToken(
    {
      gid: gallery.id,
      role: "client",
      vid: visitor.id,
      email: visitor.email,
      pinVerified: true,
      cv: versions.clientVersion,
      ...(versions.passwordVersion ? { pv: versions.passwordVersion } : {}),
      ...(versions.pinVersion ? { dv: versions.pinVersion } : {}),
    },
    env.GALLERY_SESSION_SECRET,
  );
  setGallerySessionCookie(
    context.cookies,
    gallery.id,
    sessionToken,
    context.url.protocol === "https:",
  );

  return context.redirect(galleryPath);
};
