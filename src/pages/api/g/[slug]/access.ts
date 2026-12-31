import type { APIRoute } from "astro";
import { and, eq } from "drizzle-orm";
import { galleryVisitors } from "../../../../db/schema";
import { runInBackground } from "../../../../lib/background";
import { dispatchCrmActivityWebhook } from "../../../../lib/crm-webhook";
import {
  findGalleryBySlug,
  isEmailReservedForClient,
  normalizeEmail,
  setGallerySessionCookie,
  upsertGalleryVisitor,
} from "../../../../lib/gallery-access";
import {
  computeGalleryCredentialVersions,
  createGallerySessionToken,
  gallerySessionCookieName,
  validateGallerySessionForPolicy,
  verifyGallerySessionToken,
} from "../../../../lib/gallery-session";
import { getAppContext } from "../../../../lib/request";
import {
  checkEdgeRateLimit,
  getClientIp,
  verifySecret,
} from "../../../../lib/security";

function wantsJson(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  const contentType = request.headers.get("content-type") ?? "";
  return (
    accept.includes("application/json") ||
    contentType.includes("application/json")
  );
}

async function readBodyFields(request: Request): Promise<Record<string, string>> {
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    const raw = (await request.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  }
  const form = await request.formData();
  const out: Record<string, string> = {};
  for (const [k, v] of form.entries()) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

/**
 * Guest gate sign-in for Standard (email gate or optional Favorites sign-in)
 * and Password Protected galleries. Never allows guests into Private galleries.
 */
export const POST: APIRoute = async (context) => {
  const slug = context.params.slug?.trim();
  const jsonMode = wantsJson(context.request);

  if (!slug) {
    return jsonMode
      ? Response.json({ error: "not_found" }, { status: 404 })
      : new Response("Not found", { status: 404 });
  }

  const { db, env, kv } = await getAppContext(context);
  const gallery = await findGalleryBySlug(db, slug);
  if (!gallery || gallery.status !== "active") {
    return jsonMode
      ? Response.json({ error: "not_found" }, { status: 404 })
      : new Response("Not found", { status: 404 });
  }

  const galleryPath = `/g/${encodeURIComponent(gallery.slug)}`;
  const fail = (code: string, status = 400) =>
    jsonMode
      ? Response.json({ error: code }, { status })
      : context.redirect(`${galleryPath}?error=${encodeURIComponent(code)}`);

  if (gallery.privacyMode === "private") {
    return fail("private_gallery_only", 403);
  }

  const ip = getClientIp(context.request);
  const rate = await checkEdgeRateLimit(
    kv,
    `gallery-access:${gallery.id}:${ip}`,
    15,
    15 * 60 * 1000,
  );
  if (!rate.allowed) {
    return fail("rate_limited", 429);
  }

  const fields = await readBodyFields(context.request);
  const password = fields.password ?? "";
  const rawEmail = fields.email ?? "";
  const rawName = (fields.name ?? "").trim().slice(0, 120);
  const intent = fields.intent ?? "gate";

  const versions = await computeGalleryCredentialVersions(
    gallery,
    env.GALLERY_SESSION_SECRET,
  );

  // Check if the caller already holds a valid, non-revoked session (e.g., identifying with email for Favorites).
  const existingCookie = context.cookies.get(
    gallerySessionCookieName(gallery.id),
  )?.value;
  const rawExistingSession = await verifyGallerySessionToken(
    existingCookie,
    gallery.id,
    env.GALLERY_SESSION_SECRET,
  );
  const existingSession = validateGallerySessionForPolicy(rawExistingSession, {
    privacyMode: gallery.privacyMode,
    ...versions,
  });

  let passwordVerified = false;
  if (gallery.privacyMode === "password" && !existingSession) {
    if (!gallery.galleryPasswordHash) {
      return fail("password_not_configured", 403);
    }
    const ok = await verifySecret(password, gallery.galleryPasswordHash);
    if (!ok) {
      return fail("invalid_password", 401);
    }
    passwordVerified = true;
  }

  const emailRequired = gallery.requireGuestEmail || intent === "identify";
  const normalizedEmail = normalizeEmail(rawEmail);

  if (emailRequired && !normalizedEmail) {
    return fail("invalid_email", 400);
  }

  const effectiveRole =
    existingSession?.role === "client" ? "client" : "guest";
  let visitorId = existingSession?.vid;
  let visitorEmail = existingSession?.email;
  let visitorName: string | null = rawName || null;

  if (normalizedEmail) {
    const existingVisitorRow = await db.query.galleryVisitors.findFirst({
      where: and(
        eq(galleryVisitors.galleryId, gallery.id),
        eq(galleryVisitors.email, normalizedEmail),
      ),
      columns: { id: true, role: true },
    });

    if (
      effectiveRole !== "client" &&
      isEmailReservedForClient({
        submittedEmail: normalizedEmail,
        galleryClientEmail: gallery.clientEmail,
        existingVisitorRole: existingVisitorRow?.role ?? null,
      })
    ) {
      return fail("client_email_requires_client_link", 403);
    }

    const canUpdateName =
      effectiveRole === "client" ||
      !existingVisitorRow ||
      existingSession?.vid === existingVisitorRow.id;

    const visitor = await upsertGalleryVisitor(db, {
      galleryId: gallery.id,
      email: normalizedEmail,
      name: rawName || null,
      role: effectiveRole,
      allowNameUpdate: canUpdateName,
    });
    visitorId = visitor.id;
    visitorEmail = visitor.email;
    visitorName = visitor.name;
  }

  const nextPv =
    passwordVerified || existingSession?.pv === versions.passwordVersion
      ? (versions.passwordVersion ?? undefined)
      : undefined;

  const sessionToken = await createGallerySessionToken(
    {
      gid: gallery.id,
      role: effectiveRole,
      ...(visitorId ? { vid: visitorId } : {}),
      ...(visitorEmail ? { email: visitorEmail } : {}),
      ...(existingSession?.pinVerified ? { pinVerified: true } : {}),
      ...(effectiveRole === "client" ? { cv: versions.clientVersion } : {}),
      ...(nextPv ? { pv: nextPv } : {}),
      ...(existingSession?.pinVerified && versions.pinVersion
        ? { dv: versions.pinVersion }
        : {}),
    },
    env.GALLERY_SESSION_SECRET,
  );

  setGallerySessionCookie(
    context.cookies,
    gallery.id,
    sessionToken,
    context.url.protocol === "https:",
  );

  runInBackground(
    () =>
      dispatchCrmActivityWebhook({
        studio: gallery.studio,
        env,
        event: "gallery.visitor_accessed",
        gallery,
        visitor: {
          id: visitorId,
          email: visitorEmail,
          name: visitorName,
          role: effectiveRole,
        },
      }),
    "gallery-access-crm-webhook",
  );

  if (jsonMode) {
    return Response.json({
      ok: true,
      visitor: visitorId
        ? {
            id: visitorId,
            email: visitorEmail,
            name: visitorName,
            role: effectiveRole,
          }
        : null,
    });
  }

  return context.redirect(galleryPath);
};
