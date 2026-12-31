import type { APIRoute } from "astro";
import { and, eq, isNull } from "drizzle-orm";
import { galleryOtpCodes } from "../../../../../db/schema";
import { sendGalleryOtpEmail } from "../../../../../lib/email";
import {
  findGalleryBySlug,
  generateOtpCode,
  hashOtpCode,
  normalizeEmail,
  OTP_TTL_MS,
} from "../../../../../lib/gallery-access";
import { createId } from "../../../../../lib/id";
import { getAppContext } from "../../../../../lib/request";
import {
  checkEdgeRateLimit,
  getClientIp,
  timingSafeEqual,
} from "../../../../../lib/security";
import { resolveStudioName } from "../../../../../lib/studio";

/**
 * Send a 6-digit one-time verification code strictly to `galleries.clientEmail`
 * for Private / Client-Only galleries.
 *
 * Always responds generically so attackers cannot enumerate `clientEmail`.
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

  const [ipRate, galleryRate] = await Promise.all([
    checkEdgeRateLimit(kv, `otp-req-ip:${gallery.id}:${ip}`, 5, 15 * 60 * 1000),
    checkEdgeRateLimit(kv, `otp-req-gal:${gallery.id}`, 40, 15 * 60 * 1000),
  ]);
  if (!ipRate.allowed || !galleryRate.allowed) {
    return context.redirect(`${galleryPath}?step=otp&error=rate_limited`);
  }

  const form = await context.request.formData();
  const submittedEmail = normalizeEmail(String(form.get("email") ?? ""));
  if (!submittedEmail) {
    return context.redirect(`${galleryPath}?step=otp&error=invalid_email`);
  }

  // Fail closed before checking whether `submittedEmail` matches `clientEmail` so
  // missing email configuration cannot be used as an email-enumeration oracle.
  const isProdBuild = Boolean(
    (import.meta as ImportMeta & { env?: { PROD?: boolean } }).env?.PROD,
  );
  if (isProdBuild && !env.RESEND_API_KEY?.trim()) {
    return context.redirect(`${galleryPath}?step=otp&error=otp_unavailable`);
  }

  const expectedClientEmail = normalizeEmail(gallery.clientEmail);
  const emailMatches =
    expectedClientEmail !== null &&
    (await timingSafeEqual(submittedEmail, expectedClientEmail));

  if (emailMatches && expectedClientEmail) {
    const now = new Date();
    const code = generateOtpCode();
    const codeHash = await hashOtpCode(gallery.id, expectedClientEmail, code);

    // Invalidate any previously issued unconsumed codes for this gallery & client email.
    await db
      .update(galleryOtpCodes)
      .set({ consumedAt: now })
      .where(
        and(
          eq(galleryOtpCodes.galleryId, gallery.id),
          eq(galleryOtpCodes.email, expectedClientEmail),
          isNull(galleryOtpCodes.consumedAt),
        ),
      );

    await db.insert(galleryOtpCodes).values({
      id: createId(),
      galleryId: gallery.id,
      email: expectedClientEmail,
      codeHash,
      attempts: 0,
      expiresAt: new Date(now.getTime() + OTP_TTL_MS),
    });

    const delivery = await sendGalleryOtpEmail({
      env,
      to: expectedClientEmail,
      code,
      galleryTitle: gallery.title,
      gallerySlug: gallery.slug,
      studioName: resolveStudioName(gallery.studio),
      studioReplyTo: gallery.studio.contactEmail,
    });
    if (!delivery.delivered) {
      console.error(
        "Private gallery OTP email delivery failed for gallery",
        gallery.id,
      );
    }
  }

  return context.redirect(
    `${galleryPath}?step=otp&sent=1&email=${encodeURIComponent(submittedEmail)}`,
  );
};
