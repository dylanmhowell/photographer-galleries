import type { APIRoute } from "astro";
import { runInBackground } from "../../../../lib/background";
import { dispatchCrmActivityWebhook } from "../../../../lib/crm-webhook";
import {
  CLIENT_PREAUTH_TTL_SECONDS,
  clientPreAuthCookieName,
  createClientPreAuthToken,
  fallbackClientVisitorEmail,
  findGalleryBySlug,
  normalizeEmail,
  setGallerySessionCookie,
  upsertGalleryVisitor,
  verifyClientAccessToken,
} from "../../../../lib/gallery-access";
import {
  computeGalleryCredentialVersions,
  createGallerySessionToken,
} from "../../../../lib/gallery-session";
import { getAppContext } from "../../../../lib/request";
import { checkEdgeRateLimit, getClientIp } from "../../../../lib/security";

/**
 * Private Client Link entry point: `/g/<slug>/client/<token>`.
 *
 * Verifies the SHA-256 token hash, sets an HttpOnly signed session cookie
 * (or short-lived pre-auth cookie if Private mode also requires a gallery password),
 * and immediately 302-redirects to `/g/<slug>` so sharing the browser URL never
 * leaks Client privileges.
 */
export const GET: APIRoute = async (context) => {
  const slug = context.params.slug?.trim();
  const rawToken = context.params.token?.trim();
  if (!slug || !rawToken) {
    return new Response("Not found", { status: 404 });
  }

  const { db, env, kv } = await getAppContext(context);
  const gallery = await findGalleryBySlug(db, slug);
  if (!gallery || gallery.status === "draft") {
    return new Response("Not found", { status: 404 });
  }

  const cleanUrl = `/g/${encodeURIComponent(gallery.slug)}`;
  const redirectHeaders = {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  };

  if (gallery.status === "archived") {
    return new Response(null, {
      status: 302,
      headers: { ...redirectHeaders, Location: cleanUrl },
    });
  }

  const ip = getClientIp(context.request);
  const rate = await checkEdgeRateLimit(
    kv,
    `client-link:${gallery.id}:${ip}`,
    20,
    15 * 60 * 1000,
  );
  if (!rate.allowed) {
    return new Response(null, {
      status: 302,
      headers: {
        ...redirectHeaders,
        Location: `${cleanUrl}?error=rate_limited`,
      },
    });
  }

  const valid = await verifyClientAccessToken(
    rawToken,
    gallery.clientAccessTokenHash,
  );
  if (!valid) {
    return new Response(null, {
      status: 302,
      headers: {
        ...redirectHeaders,
        Location: `${cleanUrl}?error=invalid_client_link`,
      },
    });
  }

  const isHttps = context.url.protocol === "https:";

  // Private / Boudoir galleries with an optional gallery password require a second step
  // without ever leaving the secret client token in the URL.
  if (gallery.privacyMode === "private" && gallery.galleryPasswordHash) {
    const preAuthToken = await createClientPreAuthToken(
      gallery.id,
      env.GALLERY_SESSION_SECRET,
      CLIENT_PREAUTH_TTL_SECONDS,
    );
    context.cookies.set(clientPreAuthCookieName(gallery.id), preAuthToken, {
      path: "/",
      httpOnly: true,
      secure: isHttps,
      sameSite: "lax",
      maxAge: CLIENT_PREAUTH_TTL_SECONDS,
    });
    return new Response(null, {
      status: 302,
      headers: {
        ...redirectHeaders,
        Location: `${cleanUrl}?step=passcode`,
      },
    });
  }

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
  setGallerySessionCookie(context.cookies, gallery.id, sessionToken, isHttps);

  runInBackground(
    () =>
      dispatchCrmActivityWebhook({
        studio: gallery.studio,
        env,
        event: "gallery.visitor_accessed",
        gallery,
        visitor: {
          id: visitor.id,
          email: visitor.email,
          name: visitor.name,
          role: "client",
        },
      }),
    "client-link-crm-webhook",
  );

  return new Response(null, {
    status: 302,
    headers: {
      ...redirectHeaders,
      Location: cleanUrl,
    },
  });
};
