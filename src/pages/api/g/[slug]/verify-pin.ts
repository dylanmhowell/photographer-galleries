import type { APIRoute } from "astro";
import {
  findGalleryBySlug,
  resolveGalleryViewer,
  setGallerySessionCookie,
} from "../../../../lib/gallery-access";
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
 * Verify a gallery's optional Full-Resolution Download PIN for Guests
 * and refresh their signed gallery session cookie with `pinVerified: true`.
 */
export const POST: APIRoute = async (context) => {
  const slug = context.params.slug?.trim();
  if (!slug) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  const { db, env, kv } = await getAppContext(context);
  const gallery = await findGalleryBySlug(db, slug);
  if (!gallery || gallery.status !== "active") {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  const viewer = await resolveGalleryViewer(
    context,
    gallery,
    env.GALLERY_SESSION_SECRET,
  );
  if (!viewer.canAccess) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  if (
    viewer.isAdmin ||
    viewer.session?.role === "client" ||
    !gallery.downloadPinHash
  ) {
    return Response.json({ ok: true });
  }

  const ip = getClientIp(context.request);
  const rate = await checkEdgeRateLimit(
    kv,
    `download-pin:${gallery.id}:${ip}`,
    10,
    15 * 60 * 1000,
  );
  if (!rate.allowed) {
    return Response.json({ error: "rate_limited" }, { status: 429 });
  }

  const body = (await context.request.json().catch(() => ({}))) as {
    pin?: unknown;
  };
  const pin = typeof body.pin === "string" ? body.pin.trim() : "";
  const valid = await verifySecret(pin, gallery.downloadPinHash);
  if (!valid) {
    return Response.json({ error: "invalid_pin" }, { status: 401 });
  }

  const versions = await computeGalleryCredentialVersions(
    gallery,
    env.GALLERY_SESSION_SECRET,
  );
  const token = await createGallerySessionToken(
    {
      gid: gallery.id,
      role: viewer.session?.role ?? "guest",
      ...(viewer.session?.vid ? { vid: viewer.session.vid } : {}),
      ...(viewer.session?.email ? { email: viewer.session.email } : {}),
      ...(viewer.session?.cv ? { cv: viewer.session.cv } : {}),
      ...(viewer.session?.pv ? { pv: viewer.session.pv } : {}),
      ...(versions.pinVersion ? { dv: versions.pinVersion } : {}),
      pinVerified: true,
    },
    env.GALLERY_SESSION_SECRET,
  );
  setGallerySessionCookie(
    context.cookies,
    gallery.id,
    token,
    context.url.protocol === "https:",
  );

  return Response.json({ ok: true });
};
