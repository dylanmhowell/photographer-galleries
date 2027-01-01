import type { AppEnv } from "./env";
import {
  DEFAULT_FETCH_TIMEOUT_MS,
  escapeHtml,
  fetchWithTimeout,
} from "./security";

function allowDevEmailFallback(): boolean {
  const viteEnv = (
    import.meta as ImportMeta & { env?: { PROD?: boolean } }
  ).env;
  return viteEnv?.PROD !== true;
}

export type SendOtpEmailOptions = {
  env: Pick<AppEnv, "RESEND_API_KEY" | "EMAIL_FROM" | "EMAIL_REPLY_TO">;
  to: string;
  code: string;
  galleryTitle: string;
  gallerySlug: string;
  studioName: string;
  studioReplyTo?: string | null;
  fetchImpl?: typeof fetch;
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
    if (!allowDevEmailFallback()) {
      console.error(
        "RESEND_API_KEY is not configured; private gallery OTP email was not sent",
      );
      return { delivered: false, mode: "console" };
    }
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

  let response: Response;
  try {
    response = await fetchWithTimeout(
      "https://api.resend.com/emails",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      },
      DEFAULT_FETCH_TIMEOUT_MS,
      opts.fetchImpl,
    );
  } catch (err) {
    console.error("Resend OTP delivery failed", err);
    return { delivered: false, mode: "resend" };
  }

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    console.error("Resend OTP delivery failed", response.status, body.slice(0, 300));
    return { delivered: false, mode: "resend" };
  }

  return { delivered: true, mode: "resend" };
}

export type SendExpiryReminderEmailOptions = {
  env: Pick<AppEnv, "RESEND_API_KEY" | "EMAIL_FROM" | "EMAIL_REPLY_TO">;
  to: string;
  recipientName?: string | null;
  daysRemaining: 30 | 7;
  galleryTitle: string;
  galleryUrl: string;
  expiresAt: Date;
  studioName: string;
  studioContactEmail?: string | null;
  renewalPriceLabel?: string | null;
  fetchImpl?: typeof fetch;
};

/**
 * Send a 30-day or 7-day gallery expiration reminder email via Resend
 * (with console logging fallback when `RESEND_API_KEY` is unset).
 */
export async function sendGalleryExpiryReminderEmail(
  opts: SendExpiryReminderEmailOptions,
): Promise<{ delivered: boolean; mode: "resend" | "console" }> {
  const apiKey = opts.env.RESEND_API_KEY?.trim();
  const formattedDate = new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(opts.expiresAt);

  if (!apiKey) {
    if (!allowDevEmailFallback()) {
      console.error(
        "RESEND_API_KEY is not configured; gallery expiry reminder email was not sent",
      );
      return { delivered: false, mode: "console" };
    }
    console.info(
      `[DEV EXPIRY REMINDER (${opts.daysRemaining}d)] Gallery "${opts.galleryTitle}" (expires ${formattedDate}) -> ${opts.to}${opts.renewalPriceLabel ? ` [Renewal: ${opts.renewalPriceLabel}]` : ""}`,
    );
    return { delivered: true, mode: "console" };
  }

  const from =
    opts.env.EMAIL_FROM?.trim() || `${opts.studioName} <onboarding@resend.dev>`;
  const replyTo =
    opts.studioContactEmail?.trim() || opts.env.EMAIL_REPLY_TO?.trim();

  const urgencyLabel =
    opts.daysRemaining === 7 ? "7 days left" : "30 days left";
  const subject = `${urgencyLabel}: Download "${opts.galleryTitle}" before it archives`;
  const greeting = opts.recipientName?.trim()
    ? `Hi ${opts.recipientName.trim()},`
    : "Hello,";

  const renewalTextLine = opts.renewalPriceLabel
    ? `\nWant to keep your gallery online for another year? Annual archive renewal is available for ${opts.renewalPriceLabel} — just reply to this email${opts.studioContactEmail ? ` (${opts.studioContactEmail})` : ""}.`
    : "";

  const text = [
    greeting,
    "",
    `Your online photo gallery "${opts.galleryTitle}" from ${opts.studioName} is scheduled to archive on ${formattedDate}.`,
    "",
    "Please visit the gallery and download your favorite photos or the full ZIP archive before then:",
    opts.galleryUrl,
    renewalTextLine,
    "",
    `Warmly,\n${opts.studioName}`,
  ]
    .filter((line) => line !== undefined)
    .join("\n");

  const renewalHtmlBlock = opts.renewalPriceLabel
    ? `<div style="margin:20px 0 0;padding:14px 16px;border-radius:10px;background:#f7f4ef;border:1px solid #e7e0d5;font-size:13px;line-height:1.5;color:#44403c;">
        <strong>Keep your gallery online longer:</strong> Annual backup renewal is available for <strong>${escapeHtml(opts.renewalPriceLabel)}</strong>. Reply to this email${opts.studioContactEmail ? ` or write to ${escapeHtml(opts.studioContactEmail)}` : ""} to extend your gallery for another year.
      </div>`
    : "";

  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:32px 16px;background:#f7f4ef;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1c1917;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e7e0d5;border-radius:14px;padding:32px;">
      <p style="margin:0;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#57534e;font-weight:600;">
        ${escapeHtml(opts.studioName)}
      </p>
      <h1 style="margin:10px 0 8px;font-size:22px;line-height:1.25;font-weight:600;">
        ${escapeHtml(opts.galleryTitle)}
      </h1>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.55;color:#44403c;">
        ${escapeHtml(greeting)}
      </p>
      <p style="margin:0 0 22px;font-size:15px;line-height:1.55;color:#57534e;">
        Your online gallery is scheduled to move into archival backup on <strong>${escapeHtml(formattedDate)}</strong> (${opts.daysRemaining === 7 ? "less than 7 days away" : "about 30 days away"}). Be sure to download your photos before it archives.
      </p>
      <div style="margin:0 0 16px;">
        <a href="${escapeHtml(opts.galleryUrl)}" style="display:inline-block;padding:12px 22px;border-radius:8px;background:#1c1917;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;">
          Open Gallery &amp; Download
        </a>
      </div>
      ${renewalHtmlBlock}
      <p style="margin:24px 0 0;font-size:12px;line-height:1.5;color:#78716c;">
        Sent by ${escapeHtml(opts.studioName)}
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

  let response: Response;
  try {
    response = await fetchWithTimeout(
      "https://api.resend.com/emails",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      },
      DEFAULT_FETCH_TIMEOUT_MS,
      opts.fetchImpl,
    );
  } catch (err) {
    console.error("Resend expiry reminder failed", err);
    return { delivered: false, mode: "resend" };
  }

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    console.error(
      "Resend expiry reminder failed",
      response.status,
      body.slice(0, 300),
    );
    return { delivered: false, mode: "resend" };
  }

  return { delivered: true, mode: "resend" };
}

export type SendGalleryDeliveryEmailOptions = {
  env: Pick<AppEnv, "RESEND_API_KEY" | "EMAIL_FROM" | "EMAIL_REPLY_TO">;
  to: string;
  recipientName?: string | null;
  galleryTitle: string;
  guestUrl: string;
  clientUrl?: string | null;
  password?: string | null;
  downloadPin?: string | null;
  message?: string | null;
  studioName: string;
  studioContactEmail?: string | null;
  fetchImpl?: typeof fetch;
};

/**
 * Send a standalone gallery delivery notification email via Resend
 * (with console logging fallback when `RESEND_API_KEY` is unset).
 */
export async function sendGalleryDeliveryEmail(
  opts: SendGalleryDeliveryEmailOptions,
): Promise<{ delivered: boolean; mode: "resend" | "console" }> {
  const apiKey = opts.env.RESEND_API_KEY?.trim();

  if (!apiKey) {
    if (!allowDevEmailFallback()) {
      console.error(
        "RESEND_API_KEY is not configured; gallery delivery email was not sent",
      );
      return { delivered: false, mode: "console" };
    }
    const recipient = opts.recipientName?.trim() || opts.to;
    console.info(
      `[DEV DELIVERY] Gallery "${opts.galleryTitle}" (${opts.guestUrl}) -> ${opts.to}${opts.clientUrl?.trim() ? ` [Client: ${opts.clientUrl.trim()}]` : ""} (${recipient})`,
    );
    return { delivered: true, mode: "console" };
  }

  const from =
    opts.env.EMAIL_FROM?.trim() || `${opts.studioName} <onboarding@resend.dev>`;
  const replyTo =
    opts.studioContactEmail?.trim() || opts.env.EMAIL_REPLY_TO?.trim();

  const subject = `Your photos are ready: ${opts.galleryTitle}`;
  const greeting = opts.recipientName?.trim()
    ? `Hi ${opts.recipientName.trim()},`
    : "Hello,";

  const text = [
    greeting,
    "",
    `Your photos from "${opts.galleryTitle}" are ready to view!`,
    "",
    `Visit your gallery:`,
    opts.guestUrl,
    opts.clientUrl?.trim()
      ? [
          "",
          `Private Client Link:`,
          opts.clientUrl.trim(),
        ].join("\n")
      : undefined,
    opts.password?.trim()
      ? [
          "",
          `Password: ${opts.password.trim()}`,
        ].join("\n")
      : undefined,
    opts.downloadPin?.trim()
      ? [
          "",
          `Download PIN: ${opts.downloadPin.trim()}`,
        ].join("\n")
      : undefined,
    opts.message?.trim()
      ? [
          "",
          opts.message.trim(),
        ].join("\n")
      : undefined,
    "",
    `Warmly,\n${opts.studioName}`,
  ]
    .filter((line) => line !== undefined)
    .join("\n");

  const clientLinkBlock = opts.clientUrl?.trim()
    ? `<div style="margin:12px 0 0;"><a href="${escapeHtml(opts.clientUrl.trim())}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#1c1917;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;">Private Client Link</a></div>`
    : "";

  const passwordBlock = opts.password?.trim()
    ? `<p style="margin:12px 0 0;font-size:15px;line-height:1.55;color:#44403c;">Password: <strong>${escapeHtml(opts.password.trim())}</strong></p>`
    : "";

  const downloadPinBlock = opts.downloadPin?.trim()
    ? `<p style="margin:12px 0 0;font-size:15px;line-height:1.55;color:#44403c;">Download PIN: <strong>${escapeHtml(opts.downloadPin.trim())}</strong></p>`
    : "";

  const messageBlock = opts.message?.trim()
    ? `<p style="margin:12px 0 0;font-size:15px;line-height:1.55;color:#57534e;">${escapeHtml(opts.message.trim())}</p>`
    : "";

  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:32px 16px;background:#f7f4ef;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1c1917;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e7e0d5;border-radius:14px;padding:32px;">
      <p style="margin:0;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#57534e;font-weight:600;">
        ${escapeHtml(opts.studioName)}
      </p>
      <h1 style="margin:10px 0 8px;font-size:22px;line-height:1.25;font-weight:600;">
        ${escapeHtml(opts.galleryTitle)}
      </h1>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.55;color:#44403c;">
        ${escapeHtml(greeting)}
      </p>
      <p style="margin:0 0 22px;font-size:15px;line-height:1.55;color:#57534e;">
        Your photos from <strong>${escapeHtml(opts.galleryTitle)}</strong> are ready to view!
      </p>
      <div style="margin:0 0 16px;">
        <a href="${escapeHtml(opts.guestUrl)}" style="display:inline-block;padding:12px 22px;border-radius:8px;background:#1c1917;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;">
          Open Gallery
        </a>
      </div>
      ${clientLinkBlock}
      ${passwordBlock}
      ${downloadPinBlock}
      ${messageBlock}
      <p style="margin:24px 0 0;font-size:12px;line-height:1.5;color:#78716c;">
        Sent by ${escapeHtml(opts.studioName)}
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

  let response: Response;
  try {
    response = await fetchWithTimeout(
      "https://api.resend.com/emails",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      },
      DEFAULT_FETCH_TIMEOUT_MS,
      opts.fetchImpl,
    );
  } catch (err) {
    console.error("Resend delivery email failed", err);
    return { delivered: false, mode: "resend" };
  }

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    console.error(
      "Resend delivery email failed",
      response.status,
      body.slice(0, 300),
    );
    return { delivered: false, mode: "resend" };
  }

  return { delivered: true, mode: "resend" };
}
