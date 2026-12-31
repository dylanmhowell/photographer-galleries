import type { APIRoute } from "astro";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { galleryOtpCodes } from "../../../../../db/schema";
import {
  evaluateOtpAttempt,
  findGalleryBySlug,
  hashOtpCode,
  normalizeEmail,
  OTP_MAX_ATTEMPTS,
  setGallerySessionCookie,
  upsertGalleryVisitor,
} from "../../../../../lib/gallery-access";
import {
  computeGalleryCredentialVersions,
  createGallerySessionToken,
} from "../../../../../lib/gallery-session";
import { getAppContext } from "../../../../../lib/request";
import { checkEdgeRateLimit, getClientIp } from "../../../../../lib/security";

/**
 * Verify a 6-digit one-time code for Private / Client-Only galleries.
 * Enforces expiry, attempt limits, and single-use consumption.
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
    `otp-verify:${gallery.id}:${ip}`,
    10,
    15 * 60 * 1000,
  );
  if (!rate.allowed) {
    return context.redirect(`${galleryPath}?step=otp&error=rate_limited`);
  }

  const form = await context.request.formData();
  const submittedEmail = normalizeEmail(String(form.get("email") ?? ""));
  const cleanedCode = String(form.get("code") ?? "").replace(/[\s-]+/g, "");

  const emailQuery = submittedEmail
    ? `&email=${encodeURIComponent(submittedEmail)}`
    : "";

  if (!submittedEmail) {
    return context.redirect(`${galleryPath}?step=otp&error=invalid_email`);
  }
  if (!/^\d{6}$/.test(cleanedCode)) {
    return context.redirect(
      `${galleryPath}?step=otp&sent=1${emailQuery}&error=otp_invalid`,
    );
  }

  const latestOtp = await db.query.galleryOtpCodes.findFirst({
    where: and(
      eq(galleryOtpCodes.galleryId, gallery.id),
      eq(galleryOtpCodes.email, submittedEmail),
      isNull(galleryOtpCodes.consumedAt),
    ),
    orderBy: desc(galleryOtpCodes.createdAt),
  });

  if (!latestOtp) {
    return context.redirect(
      `${galleryPath}?step=otp&sent=1${emailQuery}&error=otp_invalid`,
    );
  }

  const now = new Date();
  const providedHash = await hashOtpCode(gallery.id, submittedEmail, cleanedCode);
  const verdict = await evaluateOtpAttempt({
    storedHash: latestOtp.codeHash,
    providedHash,
    attempts: latestOtp.attempts,
    expiresAt: latestOtp.expiresAt,
    consumedAt: latestOtp.consumedAt,
    now,
    maxAttempts: OTP_MAX_ATTEMPTS,
  });

  if (!verdict.ok) {
    if (verdict.reason === "mismatch") {
      const nextAttempts = latestOtp.attempts + 1;
      await db
        .update(galleryOtpCodes)
        .set({
          attempts: sql`${galleryOtpCodes.attempts} + 1`,
          ...(nextAttempts >= OTP_MAX_ATTEMPTS ? { consumedAt: now } : {}),
        })
        .where(eq(galleryOtpCodes.id, latestOtp.id));

      const errCode =
        nextAttempts >= OTP_MAX_ATTEMPTS ? "otp_locked" : "otp_invalid";
      return context.redirect(
        `${galleryPath}?step=otp&sent=1${emailQuery}&error=${errCode}`,
      );
    }

    if (verdict.reason === "expired") {
      return context.redirect(
        `${galleryPath}?step=otp${emailQuery}&error=otp_expired`,
      );
    }

    return context.redirect(
      `${galleryPath}?step=otp${emailQuery}&error=otp_locked`,
    );
  }

  // Consume atomically (only if still unconsumed) to prevent replay races.
  const consumed = await db
    .update(galleryOtpCodes)
    .set({ consumedAt: now })
    .where(
      and(
        eq(galleryOtpCodes.id, latestOtp.id),
        isNull(galleryOtpCodes.consumedAt),
      ),
    )
    .returning({ id: galleryOtpCodes.id });

  if (consumed.length === 0) {
    return context.redirect(
      `${galleryPath}?step=otp${emailQuery}&error=otp_invalid`,
    );
  }

  const visitor = await upsertGalleryVisitor(db, {
    galleryId: gallery.id,
    email: submittedEmail,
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
