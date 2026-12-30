import type { AppEnv } from "./env";
import { escapeHtml } from "./security";

export type SendOtpEmailOptions = {
  env: Pick<AppEnv, "RESEND_API_KEY" | "EMAIL_FROM" | "EMAIL_REPLY_TO">;
  to: string;
  code: string;
  galleryTitle: string;
  gallerySlug: string;
  studioName: string;
  studioReplyTo?: string | null;
};

/**
 * Send a 6-digit one-time verification code for Private / Client-Only galleries.
 * Uses Resend when `RESEND_API_KEY` is configured, and falls back to console logging in dev.
 */
export async function sendGalleryOtpEmail(
  opts: SendOtpEmailOptions,
): Promise<{ delivered: boolean; mode: "resend" | "console" }> {
  const apiKey = opts.env.RESEND_API_KEY?.trim();
  const formattedCode = `${opts.code.slice(0, 3)} ${opts.code.slice(3)}`;

  if (!apiKey) {
    console.info(
      `[DEV OTP] Gallery "${opts.galleryTitle}" (/g/${opts.gallerySlug}) -> ${opts.to}: ${opts.code}`,
    );
    return { delivered: true, mode: "console" };
  }

  const from =
    opts.env.EMAIL_FROM?.trim() || `${opts.studioName} <onboarding@resend.dev>`;
  const replyTo = opts.studioReplyTo?.trim() || opts.env.EMAIL_REPLY_TO?.trim();

  const subject = `Your private gallery code: ${opts.code} — ${opts.galleryTitle}`;
  const text = [
    `Your verification code for "${opts.galleryTitle}" (${opts.studioName}):`,
    "",
    formattedCode,
    "",
    "This code expires in 10 minutes. If you did not request access to this gallery, you can safely ignore this email.",
  ].join("\n");

  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:32px 16px;background:#f7f4ef;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1c1917;">
    <div style="max-width:460px;margin:0 auto;background:#ffffff;border:1px solid #e7e0d5;border-radius:14px;padding:32px;">
      <p style="margin:0;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#57534e;font-weight:600;">
        ${escapeHtml(opts.studioName)}
      </p>
      <h1 style="margin:10px 0 8px;font-size:22px;line-height:1.25;font-weight:600;">
        ${escapeHtml(opts.galleryTitle)}
      </h1>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.5;color:#57534e;">
        Enter this one-time code to unlock your private client gallery:
      </p>
      <div style="margin:0 0 24px;padding:18px 20px;border-radius:10px;background:#f7f4ef;border:1px solid #e7e0d5;text-align:center;font-size:30px;font-weight:700;letter-spacing:0.22em;font-variant-numeric:tabular-nums;">
        ${escapeHtml(formattedCode)}
      </div>
      <p style="margin:0;font-size:13px;line-height:1.5;color:#78716c;">
        This code expires in 10 minutes. If you didn't request this code, you can ignore this message.
      </p>
    </div>
  </body>
</html>`;

  const payload: Record<string, unknown> = {
    from,
    to: [opts.to],
    subject,
    text,
    html,
  };
  if (replyTo) {
    payload.reply_to = replyTo;
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    console.error("Resend OTP delivery failed", response.status, body.slice(0, 300));
    return { delivered: false, mode: "resend" };
  }

  return { delivered: true, mode: "resend" };
}
