import assert from "node:assert/strict";
import test from "node:test";
import {
  buildClientAccessUrl,
  decryptClientAccessToken,
  mintClientAccessCredentials,
  recoverClientAccessUrl,
} from "../src/lib/client-link";
import { buildCrmWebhookPayload } from "../src/lib/crm-webhook";
import { sendGalleryDeliveryEmail } from "../src/lib/email";
import { previewGuestCookieName } from "../src/lib/gallery-access";
import { resolveError, resolveNotice } from "../src/lib/notices";
import { sha256Hex } from "../src/lib/security";

// ─── 1. Client Link credentials ──────────────────────────────────────────────

test("client link credentials can be minted, hashed, encrypted, and recovered", async () => {
  const masterSecret = "a-master-secret-that-is-at-least-thirty-two-chars-long";
  const appUrl = "https://galleries.example.com";
  const slug = "wedding-jane-and-john";

  const creds = await mintClientAccessCredentials(masterSecret);

  // rawToken is non-empty
  assert.ok(creds.rawToken.length > 0, "rawToken should be non-empty");

  // tokenHash is the SHA-256 hex of the raw token
  const expectedHash = await sha256Hex(creds.rawToken);
  assert.equal(creds.tokenHash, expectedHash);

  // tokenEnc starts with the v1: prefix used by encryptAtRest
  assert.ok(
    creds.tokenEnc.startsWith("v1:"),
    "encrypted token should start with v1:",
  );

  // Decrypting the encrypted token recovers the raw token
  const recovered = await decryptClientAccessToken(
    creds.tokenEnc,
    masterSecret,
  );
  assert.equal(recovered, creds.rawToken);

  // recoverClientAccessUrl reconstructs the full URL
  const url = await recoverClientAccessUrl({
    slug,
    clientAccessTokenEnc: creds.tokenEnc,
    appUrl,
    masterSecret,
  });
  assert.equal(url, buildClientAccessUrl({ appUrl, slug, rawToken: creds.rawToken }));

  // Missing encrypted token returns null
  assert.equal(
    await recoverClientAccessUrl({
      slug,
      clientAccessTokenEnc: null,
      appUrl,
      masterSecret,
    }),
    null,
  );
  assert.equal(
    await recoverClientAccessUrl({
      slug,
      clientAccessTokenEnc: undefined,
      appUrl,
      masterSecret,
    }),
    null,
  );

  // Tampered encrypted token returns null
  const tampered = creds.tokenEnc.slice(0, 10) + "tampered";
  assert.equal(
    await recoverClientAccessUrl({
      slug,
      clientAccessTokenEnc: tampered,
      appUrl,
      masterSecret,
    }),
    null,
  );

  // Decrypting with the wrong secret returns null
  assert.equal(
    await decryptClientAccessToken(creds.tokenEnc, "wrong-secret-that-is-32-chars-long!!"),
    null,
  );
});

// ─── 2. CRM webhook payload ──────────────────────────────────────────────────

test("CRM webhook payload keeps guest galleryUrl and optionally includes clientUrl", () => {
  const appUrl = "https://galleries.example.com";
  const slug = "hannah-and-devon";

  // Without clientUrl – galleryUrl is the guest URL, clientUrl is undefined
  const payloadNoClient = buildCrmWebhookPayload({
    gallery: {
      slug,
      crmJobId: "job_42",
      clientEmail: "hannah@example.com",
      expiresAt: new Date("2027-06-15T12:00:00.000Z"),
    },
    appUrl,
    password: "secret123",
    downloadPin: "4821",
    message: "Your gallery is ready!",
  });

  assert.equal(
    payloadNoClient.galleryUrl,
    "https://galleries.example.com/g/hannah-and-devon",
  );
  assert.equal(payloadNoClient.clientUrl, undefined);
  assert.equal(payloadNoClient.jobId, "job_42");
  assert.equal(payloadNoClient.clientEmail, "hannah@example.com");
  assert.equal(payloadNoClient.password, "secret123");
  assert.equal(payloadNoClient.downloadPin, "4821");
  assert.equal(payloadNoClient.message, "Your gallery is ready!");

  // With clientUrl – clientUrl is the trimmed Client Link, galleryUrl stays the guest URL
  const payloadWithClient = buildCrmWebhookPayload({
    gallery: {
      slug,
      crmJobId: "job_42",
      clientEmail: "hannah@example.com",
      expiresAt: new Date("2027-06-15T12:00:00.000Z"),
    },
    appUrl,
    clientUrl: "  https://galleries.example.com/g/hannah-and-devon/client/tok123  ",
    password: "secret123",
  });

  assert.equal(
    payloadWithClient.galleryUrl,
    "https://galleries.example.com/g/hannah-and-devon",
  );
  assert.equal(
    payloadWithClient.clientUrl,
    "https://galleries.example.com/g/hannah-and-devon/client/tok123",
  );

  // Blank / whitespace clientUrl is omitted
  const payloadBlankClient = buildCrmWebhookPayload({
    gallery: {
      slug,
      crmJobId: "job_42",
      clientEmail: "hannah@example.com",
      expiresAt: new Date("2027-06-15T12:00:00.000Z"),
    },
    appUrl,
    clientUrl: "   ",
  });

  assert.equal(payloadBlankClient.clientUrl, undefined);
});

// ─── 3. Standalone delivery email ────────────────────────────────────────────

test("standalone delivery email uses console fallback and Resend", async () => {
  const baseOpts = {
    env: {
      RESEND_API_KEY: undefined,
      EMAIL_FROM: undefined,
      EMAIL_REPLY_TO: undefined,
    },
    to: "client@example.com",
    galleryTitle: "Hannah & Devon",
    guestUrl: "https://galleries.example.com/g/hannah-and-devon",
    studioName: "Test Studio",
  };

  // Missing RESEND_API_KEY returns console mode (dev fallback)
  const consoleResult = await sendGalleryDeliveryEmail(baseOpts);
  assert.deepEqual(consoleResult, { delivered: true, mode: "console" });

  // With RESEND_API_KEY and a successful fetch mock
  let capturedBody: string = "";
  const mockFetchOk = (async (_input: unknown, init?: RequestInit) => {
    capturedBody = String(init?.body ?? "");
    return new Response(
      JSON.stringify({ id: "msg_ok" }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as unknown as typeof fetch;

  const resendOkResult = await sendGalleryDeliveryEmail({
    ...baseOpts,
    env: {
      RESEND_API_KEY: "re_send_api_key_mock",
      EMAIL_FROM: "studio@example.com",
      EMAIL_REPLY_TO: undefined,
    },
    clientUrl: "https://galleries.example.com/g/hannah-and-devon/client/tok",
    password: "pass123",
    downloadPin: "4821",
    message: "View your photos!",
    fetchImpl: mockFetchOk,
  });

  assert.deepEqual(resendOkResult, { delivered: true, mode: "resend" });

  assert.ok(capturedBody.includes("Hannah & Devon"));
  assert.ok(capturedBody.includes("client@example.com"));
  assert.ok(capturedBody.includes("https://galleries.example.com/g/hannah-and-devon"));
  assert.ok(capturedBody.includes("https://galleries.example.com/g/hannah-and-devon/client/tok"));
  assert.ok(capturedBody.includes("pass123"));
  assert.ok(capturedBody.includes("4821"));
  assert.ok(capturedBody.includes("View your photos!"));

  let scriptBody: string = "";
  const mockFetchScript = (async (_input: unknown, init?: RequestInit) => {
    scriptBody = String(init?.body ?? "");
    return new Response(
      JSON.stringify({ id: "msg_ok" }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as unknown as typeof fetch;

  await sendGalleryDeliveryEmail({
    ...baseOpts,
    env: {
      RESEND_API_KEY: "re_send_api_key_mock",
      EMAIL_FROM: "studio@example.com",
      EMAIL_REPLY_TO: undefined,
    },
    message: "<script>alert(1)</script>",
    fetchImpl: mockFetchScript,
  });

  const scriptParsed = JSON.parse(scriptBody);
  assert.ok(scriptParsed.html.includes("&lt;script&gt;"));
  assert.ok(!scriptParsed.html.includes("<script>"));

  // Mock fetch returning 500 yields failed delivery
  const mockFetchFail = (async () => {
    return new Response("Internal Server Error", {
      status: 500,
      headers: { "Content-Type": "text/plain" },
    });
  }) as unknown as typeof fetch;

  const resendFailResult = await sendGalleryDeliveryEmail({
    ...baseOpts,
    env: {
      RESEND_API_KEY: "re_send_api_key_mock",
      EMAIL_FROM: "studio@example.com",
      EMAIL_REPLY_TO: undefined,
    },
    fetchImpl: mockFetchFail,
  });

  assert.deepEqual(resendFailResult, { delivered: false, mode: "resend" });
});

// ─── 4. Guest preview cookie name ────────────────────────────────────────────

test("guest preview cookie name is stable", () => {
  assert.equal(previewGuestCookieName("gal_1"), "pg_preview_guest_gal_1");
  assert.equal(
    previewGuestCookieName("wedding-jane-and-john"),
    "pg_preview_guest_wedding-jane-and-john",
  );
});

// ─── 5. Notice and error copy resolution ─────────────────────────────────────

test("notice and error copy resolves", () => {
  // Notices
  assert.ok(resolveNotice("gallery_emailed"));
  assert.notEqual(resolveNotice("gallery_emailed"), null);
  assert.ok(resolveNotice("cover_focal_saved"));
  assert.notEqual(resolveNotice("cover_focal_saved"), null);

  // Errors – should return non-null, non-generic strings
  const err1 = resolveError("email_missing_recipient");
  assert.ok(err1);
  assert.notEqual(err1, "Something went wrong. Please try again.");

  const err2 = resolveError("email_delivery_failed");
  assert.ok(err2);
  assert.notEqual(err2, "Something went wrong. Please try again.");

  const err3 = resolveError("client_link_unavailable");
  assert.ok(err3);
  assert.notEqual(err3, "Something went wrong. Please try again.");

  // Generic fallback for unknown code
  assert.equal(resolveError("unknown_code"), "Something went wrong. Please try again.");

  // Null code returns null
  assert.equal(resolveNotice(null), null);
  assert.equal(resolveError(null), null);
});
