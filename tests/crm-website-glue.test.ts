import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  resolveBlogDeployHookUrl,
  shouldTriggerStoryDeployHook,
  resolveStoryDeployEvent,
  triggerBlogDeployHook,
} from "../src/lib/deploy-hook";
import {
  provisionGalleryWebhookSchema,
  resolveCrmActivityWebhookConfig,
  buildCrmActivityPayload,
  dispatchCrmActivityWebhook,
} from "../src/lib/crm-webhook";
import { encryptAtRest } from "../src/lib/security";

// ─── resolveBlogDeployHookUrl ────────────────────────────────────────────────

test("resolveBlogDeployHookUrl prefers studio URL over env", () => {
  const env = { BLOG_DEPLOY_HOOK_URL: "https://env-hook.example.com" };
  const studio = { blogDeployHookUrl: "https://studio-hook.example.com" };
  assert.equal(
    resolveBlogDeployHookUrl(studio, env),
    "https://studio-hook.example.com/",
  );
});

test("resolveBlogDeployHookUrl falls back to env when studio is empty", () => {
  const env = { BLOG_DEPLOY_HOOK_URL: "https://env-hook.example.com" };
  const studio = { blogDeployHookUrl: null };
  assert.equal(
    resolveBlogDeployHookUrl(studio, env),
    "https://env-hook.example.com/",
  );
});

test("resolveBlogDeployHookUrl rejects non-HTTPS URLs", () => {
  const env = { BLOG_DEPLOY_HOOK_URL: "http://insecure.example.com" };
  const studio = { blogDeployHookUrl: "" };
  assert.equal(resolveBlogDeployHookUrl(studio, env), null);
});

test("resolveBlogDeployHookUrl rejects localhost URLs", () => {
  const env = { BLOG_DEPLOY_HOOK_URL: "http://localhost:3000/hook" };
  const studio = { blogDeployHookUrl: "" };
  assert.equal(resolveBlogDeployHookUrl(studio, env), null);
});

test("resolveBlogDeployHookUrl rejects private IP URLs", () => {
  const env = { BLOG_DEPLOY_HOOK_URL: "https://192.168.1.1/hook" };
  const studio = { blogDeployHookUrl: "" };
  assert.equal(resolveBlogDeployHookUrl(studio, env), null);
});

test("resolveBlogDeployHookUrl rejects 10.x.x.x URLs", () => {
  const env = { BLOG_DEPLOY_HOOK_URL: "https://10.0.0.1/hook" };
  const studio = { blogDeployHookUrl: "" };
  assert.equal(resolveBlogDeployHookUrl(studio, env), null);
});

test("resolveBlogDeployHookUrl rejects 172.16-31.x.x URLs", () => {
  const env = { BLOG_DEPLOY_HOOK_URL: "https://172.16.0.1/hook" };
  const studio = { blogDeployHookUrl: "" };
  assert.equal(resolveBlogDeployHookUrl(studio, env), null);
});

test("resolveBlogDeployHookUrl rejects empty strings and nulls", () => {
  const env = { BLOG_DEPLOY_HOOK_URL: "" };
  const studio = { blogDeployHookUrl: "" };
  assert.equal(resolveBlogDeployHookUrl(studio, env), null);
});

test("resolveBlogDeployHookUrl accepts valid HTTPS URLs", () => {
  const env = { BLOG_DEPLOY_HOOK_URL: "" };
  const studio = { blogDeployHookUrl: "https://hooks.example.com/deploy" };
  assert.equal(
    resolveBlogDeployHookUrl(studio, env),
    "https://hooks.example.com/deploy",
  );
});

// ─── shouldTriggerStoryDeployHook ────────────────────────────────────────────

test("shouldTriggerStoryDeployHook: draft -> draft returns false", () => {
  assert.equal(shouldTriggerStoryDeployHook(false, false), false);
});

test("shouldTriggerStoryDeployHook: draft -> published returns true", () => {
  assert.equal(shouldTriggerStoryDeployHook(false, true), true);
});

test("shouldTriggerStoryDeployHook: published -> published returns true", () => {
  assert.equal(shouldTriggerStoryDeployHook(true, true), true);
});

test("shouldTriggerStoryDeployHook: published -> draft returns true", () => {
  assert.equal(shouldTriggerStoryDeployHook(true, false), true);
});

// ─── resolveStoryDeployEvent ────────────────────────────────────────────────

test("resolveStoryDeployEvent: draft -> draft returns null", () => {
  assert.equal(resolveStoryDeployEvent(false, false), null);
});

test("resolveStoryDeployEvent: draft -> published returns story.published", () => {
  assert.equal(resolveStoryDeployEvent(false, true), "story.published");
});

test("resolveStoryDeployEvent: published -> published returns story.updated", () => {
  assert.equal(resolveStoryDeployEvent(true, true), "story.updated");
});

test("resolveStoryDeployEvent: published -> draft returns story.unpublished", () => {
  assert.equal(resolveStoryDeployEvent(true, false), "story.unpublished");
});

// ─── triggerBlogDeployHook ──────────────────────────────────────────────────

test("triggerBlogDeployHook returns { triggered: false } when URL is null", async () => {
  const result = await triggerBlogDeployHook({
    url: null,
    event: "story.published",
  });
  assert.equal(result.triggered, false);
  assert.equal(result.ok, false);
  assert.equal(result.status, 0);
});

test("triggerBlogDeployHook returns { triggered: false } when URL is undefined", async () => {
  const result = await triggerBlogDeployHook({
    url: undefined,
    event: "story.published",
  });
  assert.equal(result.triggered, false);
  assert.equal(result.ok, false);
  assert.equal(result.status, 0);
});

test("triggerBlogDeployHook returns { triggered: false } when URL is unsafe (localhost)", async () => {
  const result = await triggerBlogDeployHook({
    url: "http://localhost:3000/deploy",
    event: "story.published",
  });
  assert.equal(result.triggered, false);
  assert.equal(result.ok, false);
  assert.equal(result.status, 0);
});

test("triggerBlogDeployHook returns { triggered: false } when URL is non-HTTPS", async () => {
  const result = await triggerBlogDeployHook({
    url: "http://hooks.example.com/deploy",
    event: "story.published",
  });
  assert.equal(result.triggered, false);
  assert.equal(result.ok, false);
  assert.equal(result.status, 0);
});

test("triggerBlogDeployHook POSTs JSON body on 2xx response", async () => {
  let capturedBody = "";
  const mockFetch = (async (_input: unknown, init?: RequestInit) => {
    capturedBody = String(init?.body ?? "");
    return new Response("", { status: 200 });
  }) as unknown as typeof fetch;

  const result = await triggerBlogDeployHook({
    url: "https://hooks.example.com/deploy",
    event: "story.published",
    storySlug: "my-story",
    storyTitle: "My Story",
    fetchImpl: mockFetch,
  });

  assert.equal(result.triggered, true);
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);

  const parsed = JSON.parse(capturedBody);
  assert.equal(parsed.event, "story.published");
  assert.equal(parsed.storySlug, "my-story");
  assert.equal(parsed.storyTitle, "My Story");
  assert.ok(typeof parsed.triggeredAt === "string");
});

test("triggerBlogDeployHook omits storySlug/storyTitle when not provided", async () => {
  let capturedBody = "";
  const mockFetch = (async (_input: unknown, init?: RequestInit) => {
    capturedBody = String(init?.body ?? "");
    return new Response("", { status: 200 });
  }) as unknown as typeof fetch;

  await triggerBlogDeployHook({
    url: "https://hooks.example.com/deploy",
    event: "story.deleted",
    fetchImpl: mockFetch,
  });

  const parsed = JSON.parse(capturedBody);
  assert.equal(parsed.event, "story.deleted");
  assert.equal(parsed.storySlug, undefined);
  assert.equal(parsed.storyTitle, undefined);
});

test("triggerBlogDeployHook returns error on non-2xx response", async () => {
  const mockFetch = (async () => {
    return new Response("", { status: 500 });
  }) as unknown as typeof fetch;

  const result = await triggerBlogDeployHook({
    url: "https://hooks.example.com/deploy",
    event: "story.updated",
    fetchImpl: mockFetch,
  });

  assert.equal(result.triggered, true);
  assert.equal(result.ok, false);
  assert.equal(result.status, 500);
  assert.ok(result.error?.includes("HTTP 500"));
});

test("triggerBlogDeployHook handles network errors without throwing", async () => {
  const mockFetch = (async () => {
    throw new Error("ENOTFOUND");
  }) as unknown as typeof fetch;

  const result = await triggerBlogDeployHook({
    url: "https://hooks.example.com/deploy",
    event: "story.unpublished",
    fetchImpl: mockFetch,
  });

  assert.equal(result.triggered, true);
  assert.equal(result.ok, false);
  assert.equal(result.status, 0);
  assert.equal(result.error, "ENOTFOUND");
});

test("triggerBlogDeployHook handles non-Error network errors without throwing", async () => {
  const mockFetch = (async () => {
    throw new TypeError("Network error");
  }) as unknown as typeof fetch;

  const result = await triggerBlogDeployHook({
    url: "https://hooks.example.com/deploy",
    event: "story.published",
    fetchImpl: mockFetch,
  });

  assert.equal(result.triggered, true);
  assert.equal(result.ok, false);
  assert.equal(result.status, 0);
  assert.equal(result.error, "Network error");
});

test("triggerBlogDeployHook uses custom timeout (minimum 500ms)", async () => {
  let abortFired = false;
  const mockFetch = (async (_input: unknown, init?: RequestInit) => {
    const signal = init?.signal as AbortSignal | undefined;
    // Check if already aborted (shouldn't happen, but be safe)
    if (signal?.aborted) {
      throw new DOMException("The operation was aborted.", "AbortError");
    }
    // Wait for abort to fire, then throw
    await new Promise<void>((_resolve, reject) => {
      const abortHandler = () => {
        abortFired = true;
        reject(new DOMException("The operation was aborted.", "AbortError"));
      };
      signal?.addEventListener("abort", abortHandler);
      // Never resolve on its own - only abort or external signal
    });
    return new Response("", { status: 200 });
  }) as unknown as typeof fetch;

  const result = await triggerBlogDeployHook({
    url: "https://hooks.example.com/deploy",
    event: "story.published",
    fetchImpl: mockFetch,
    timeoutMs: 100,
  });

  assert.equal(abortFired, true, "AbortController should have been triggered");
  assert.equal(result.triggered, true);
  assert.equal(result.ok, false);
  assert.equal(result.status, 0);
});

// ─── provisionGalleryWebhookSchema ──────────────────────────────────────────

test("provisionGalleryWebhookSchema validates required crmJobId and title", () => {
  const valid = provisionGalleryWebhookSchema.safeParse({
    crmJobId: "job_123",
    title: "Wedding Gallery",
  });
  assert.equal(valid.success, true);
});

test("provisionGalleryWebhookSchema rejects missing crmJobId", () => {
  const invalid = provisionGalleryWebhookSchema.safeParse({
    title: "Wedding Gallery",
  });
  assert.equal(invalid.success, false);
});

test("provisionGalleryWebhookSchema rejects missing title", () => {
  const invalid = provisionGalleryWebhookSchema.safeParse({
    crmJobId: "job_123",
  });
  assert.equal(invalid.success, false);
});

test("provisionGalleryWebhookSchema rejects empty crmJobId", () => {
  const invalid = provisionGalleryWebhookSchema.safeParse({
    crmJobId: "",
    title: "Wedding Gallery",
  });
  assert.equal(invalid.success, false);
});

test("provisionGalleryWebhookSchema rejects empty title", () => {
  const invalid = provisionGalleryWebhookSchema.safeParse({
    crmJobId: "job_123",
    title: "",
  });
  assert.equal(invalid.success, false);
});

test("provisionGalleryWebhookSchema trims whitespace on crmJobId and title", () => {
  const valid = provisionGalleryWebhookSchema.safeParse({
    crmJobId: "  job_456  ",
    title: "  Bridal Gallery  ",
  });
  assert.equal(valid.success, true);
  assert.equal(valid.data.crmJobId, "job_456");
  assert.equal(valid.data.title, "Bridal Gallery");
});

test("provisionGalleryWebhookSchema accepts optional clientEmail when valid", () => {
  const valid = provisionGalleryWebhookSchema.safeParse({
    crmJobId: "job_123",
    title: "Wedding Gallery",
    clientEmail: "client@example.com",
  });
  assert.equal(valid.success, true);
  assert.equal(valid.data.clientEmail, "client@example.com");
});

test("provisionGalleryWebhookSchema rejects invalid clientEmail", () => {
  const invalid = provisionGalleryWebhookSchema.safeParse({
    crmJobId: "job_123",
    title: "Wedding Gallery",
    clientEmail: "not-an-email",
  });
  assert.equal(invalid.success, false);
});

test("provisionGalleryWebhookSchema allows clientEmail to be omitted", () => {
  const valid = provisionGalleryWebhookSchema.safeParse({
    crmJobId: "job_123",
    title: "Wedding Gallery",
  });
  assert.equal(valid.success, true);
  assert.equal(valid.data.clientEmail, undefined);
});

test("provisionGalleryWebhookSchema accepts valid privacyMode enum values", () => {
  for (const mode of ["standard", "password", "private"] as const) {
    const valid = provisionGalleryWebhookSchema.safeParse({
      crmJobId: "job_123",
      title: "Wedding Gallery",
      privacyMode: mode,
    });
    assert.equal(valid.success, true);
    assert.equal(valid.data.privacyMode, mode);
  }
});

test("provisionGalleryWebhookSchema rejects invalid privacyMode", () => {
  const invalid = provisionGalleryWebhookSchema.safeParse({
    crmJobId: "job_123",
    title: "Wedding Gallery",
    privacyMode: "invalid-mode",
  });
  assert.equal(invalid.success, false);
});

test("provisionGalleryWebhookSchema allows privacyMode to be omitted", () => {
  const valid = provisionGalleryWebhookSchema.safeParse({
    crmJobId: "job_123",
    title: "Wedding Gallery",
  });
  assert.equal(valid.success, true);
  assert.equal(valid.data.privacyMode, undefined);
});

test("provisionGalleryWebhookSchema accepts all optional fields", () => {
  const valid = provisionGalleryWebhookSchema.safeParse({
    crmJobId: "job_123",
    title: "Wedding Gallery",
    subtitle: "Reception & Portraits",
    location: "Central Park, NYC",
    eventDate: "2026-06-15",
    clientName: "Jane Doe",
    clientEmail: "jane@example.com",
    privacyMode: "password",
    studioSlug: "my-studio",
  });
  assert.equal(valid.success, true);
  assert.equal(valid.data.subtitle, "Reception & Portraits");
  assert.equal(valid.data.location, "Central Park, NYC");
  assert.equal(valid.data.eventDate, "2026-06-15");
  assert.equal(valid.data.clientName, "Jane Doe");
  assert.equal(valid.data.clientEmail, "jane@example.com");
  assert.equal(valid.data.privacyMode, "password");
  assert.equal(valid.data.studioSlug, "my-studio");
});

test("provisionGalleryWebhookSchema rejects crmJobId exceeding max length", () => {
  const longId = "a".repeat(121);
  const invalid = provisionGalleryWebhookSchema.safeParse({
    crmJobId: longId,
    title: "Wedding Gallery",
  });
  assert.equal(invalid.success, false);
});

test("provisionGalleryWebhookSchema rejects title exceeding max length", () => {
  const longTitle = "a".repeat(161);
  const invalid = provisionGalleryWebhookSchema.safeParse({
    crmJobId: "job_123",
    title: longTitle,
  });
  assert.equal(invalid.success, false);
});

// ─── resolveCrmActivityWebhookConfig ────────────────────────────────────────

test("resolveCrmActivityWebhookConfig returns config when studio URL + encrypted secret provided", async () => {
  const secret = "test-webhook-secret-with-at-least-32-chars";
  const encrypted = await encryptAtRest(secret, "gallery-session-secret-that-is-at-least-32-chars-long");

  const config = await resolveCrmActivityWebhookConfig(
    {
      crmActivityWebhookUrl: "https://crm.example.com/webhook",
      crmWebhookSecretEnc: encrypted,
    },
    {
      CRM_ACTIVITY_WEBHOOK_URL: "",
      CRM_WEBHOOK_SECRET: "",
      GALLERY_SESSION_SECRET: "gallery-session-secret-that-is-at-least-32-chars-long",
    },
  );

  assert.ok(config !== null);
  assert.equal(config.url, "https://crm.example.com/webhook");
  assert.equal(config.secret, secret);
});

test("resolveCrmActivityWebhookConfig falls back to env URL when studio URL is empty", async () => {
  const secret = "env-webhook-secret-with-at-least-32-chars";
  const encrypted = await encryptAtRest(secret, "gallery-session-secret-that-is-at-least-32-chars-long");

  const config = await resolveCrmActivityWebhookConfig(
    {
      crmActivityWebhookUrl: "",
      crmWebhookSecretEnc: encrypted,
    },
    {
      CRM_ACTIVITY_WEBHOOK_URL: "https://env-crm.example.com/webhook",
      CRM_WEBHOOK_SECRET: "",
      GALLERY_SESSION_SECRET: "gallery-session-secret-that-is-at-least-32-chars-long",
    },
  );

  assert.ok(config !== null);
  assert.equal(config.url, "https://env-crm.example.com/webhook");
});

test("resolveCrmActivityWebhookConfig falls back to env secret when studio secret decrypts to null", async () => {
  const config = await resolveCrmActivityWebhookConfig(
    {
      crmActivityWebhookUrl: "https://crm.example.com/webhook",
      crmWebhookSecretEnc: null,
    },
    {
      CRM_ACTIVITY_WEBHOOK_URL: "",
      CRM_WEBHOOK_SECRET: "env-secret-with-at-least-32-chars",
      GALLERY_SESSION_SECRET: "gallery-session-secret-that-is-at-least-32-chars-long",
    },
  );

  assert.ok(config !== null);
  assert.equal(config.secret, "env-secret-with-at-least-32-chars");
});

test("resolveCrmActivityWebhookConfig returns null when URL is missing", async () => {
  const config = await resolveCrmActivityWebhookConfig(
    {
      crmActivityWebhookUrl: "",
      crmWebhookSecretEnc: null,
    },
    {
      CRM_ACTIVITY_WEBHOOK_URL: "",
      CRM_WEBHOOK_SECRET: "env-secret-with-at-least-32-chars",
      GALLERY_SESSION_SECRET: "gallery-session-secret-that-is-at-least-32-chars-long",
    },
  );

  assert.equal(config, null);
});

test("resolveCrmActivityWebhookConfig returns null when secret is missing", async () => {
  const config = await resolveCrmActivityWebhookConfig(
    {
      crmActivityWebhookUrl: "https://crm.example.com/webhook",
      crmWebhookSecretEnc: null,
    },
    {
      CRM_ACTIVITY_WEBHOOK_URL: "",
      CRM_WEBHOOK_SECRET: "",
      GALLERY_SESSION_SECRET: "gallery-session-secret-that-is-at-least-32-chars-long",
    },
  );

  assert.equal(config, null);
});

test("resolveCrmActivityWebhookConfig rejects localhost URL", async () => {
  const config = await resolveCrmActivityWebhookConfig(
    {
      crmActivityWebhookUrl: "http://localhost:3000/webhook",
      crmWebhookSecretEnc: null,
    },
    {
      CRM_ACTIVITY_WEBHOOK_URL: "",
      CRM_WEBHOOK_SECRET: "env-secret-with-at-least-32-chars",
      GALLERY_SESSION_SECRET: "gallery-session-secret-that-is-at-least-32-chars-long",
    },
  );

  assert.equal(config, null);
});

test("resolveCrmActivityWebhookConfig rejects non-HTTPS URL", async () => {
  const config = await resolveCrmActivityWebhookConfig(
    {
      crmActivityWebhookUrl: "http://crm.example.com/webhook",
      crmWebhookSecretEnc: null,
    },
    {
      CRM_ACTIVITY_WEBHOOK_URL: "",
      CRM_WEBHOOK_SECRET: "env-secret-with-at-least-32-chars",
      GALLERY_SESSION_SECRET: "gallery-session-secret-that-is-at-least-32-chars-long",
    },
  );

  assert.equal(config, null);
});

test("resolveCrmActivityWebhookConfig prefers studio URL over env when both present", async () => {
  const secret = "studio-secret-with-at-least-32-chars";
  const encrypted = await encryptAtRest(secret, "gallery-session-secret-that-is-at-least-32-chars-long");

  const config = await resolveCrmActivityWebhookConfig(
    {
      crmActivityWebhookUrl: "https://studio-crm.example.com/webhook",
      crmWebhookSecretEnc: encrypted,
    },
    {
      CRM_ACTIVITY_WEBHOOK_URL: "https://env-crm.example.com/webhook",
      CRM_WEBHOOK_SECRET: "env-secret-with-at-least-32-chars",
      GALLERY_SESSION_SECRET: "gallery-session-secret-that-is-at-least-32-chars-long",
    },
  );

  assert.ok(config !== null);
  assert.equal(config.url, "https://studio-crm.example.com/webhook");
  assert.equal(config.secret, secret);
});

// ─── buildCrmActivityPayload ────────────────────────────────────────────────

test("buildCrmActivityPayload builds correct payload for gallery.visitor_accessed", () => {
  const payload = buildCrmActivityPayload({
    event: "gallery.visitor_accessed",
    gallery: {
      id: "gal_123",
      slug: "hannah-and-devon",
      title: "Hannah & Devon Wedding",
      crmJobId: "job_99",
      clientEmail: "hannah@example.com",
    },
    appUrl: "https://galleries.example.com",
    visitor: {
      id: "vis_1",
      email: "hannah@example.com",
      name: "Hannah",
      role: "client",
    },
    occurredAt: new Date("2026-12-31T12:00:00.000Z"),
  });

  assert.equal(payload.event, "gallery.visitor_accessed");
  assert.equal(payload.occurredAt, "2026-12-31T12:00:00.000Z");
  assert.equal(payload.galleryId, "gal_123");
  assert.equal(payload.slug, "hannah-and-devon");
  assert.equal(payload.title, "Hannah & Devon Wedding");
  assert.equal(payload.galleryUrl, "https://galleries.example.com/g/hannah-and-devon");
  assert.equal(payload.crmJobId, "job_99");
  assert.equal(payload.clientEmail, "hannah@example.com");
  assert.deepEqual(payload.visitor, {
    id: "vis_1",
    email: "hannah@example.com",
    name: "Hannah",
    role: "client",
  });
  assert.equal(payload.favorite, undefined);
  assert.equal(payload.download, undefined);
});

test("buildCrmActivityPayload builds correct payload for gallery.favorite_updated", () => {
  const payload = buildCrmActivityPayload({
    event: "gallery.favorite_updated",
    gallery: {
      id: "gal_123",
      slug: "hannah-and-devon",
      title: "Hannah & Devon Wedding",
      crmJobId: "job_99",
      clientEmail: "hannah@example.com",
    },
    appUrl: "https://galleries.example.com",
    visitor: {
      id: "vis_1",
      role: "client",
    },
    favorite: {
      listId: "list_1",
      listName: "Favorites",
      photoId: "pho_1",
      favorited: true,
      note: "Love this one!",
    },
  });

  assert.equal(payload.event, "gallery.favorite_updated");
  assert.deepEqual(payload.favorite, {
    listId: "list_1",
    listName: "Favorites",
    photoId: "pho_1",
    favorited: true,
    note: "Love this one!",
  });
});

test("buildCrmActivityPayload builds correct payload for gallery.downloaded", () => {
  const payload = buildCrmActivityPayload({
    event: "gallery.downloaded",
    gallery: {
      id: "gal_123",
      slug: "hannah-and-devon",
      title: "Hannah & Devon Wedding",
      crmJobId: "job_99",
      clientEmail: "hannah@example.com",
    },
    appUrl: "https://galleries.example.com",
    visitor: {
      id: "vis_1",
      role: "client",
    },
    download: {
      scope: "all",
      size: "full",
      photoCount: 150,
    },
  });

  assert.equal(payload.event, "gallery.downloaded");
  assert.deepEqual(payload.download, {
    scope: "all",
    size: "full",
    photoCount: 150,
  });
});

test("buildCrmActivityPayload omits optional fields when not provided", () => {
  const payload = buildCrmActivityPayload({
    event: "gallery.visitor_accessed",
    gallery: {
      id: "gal_123",
      slug: "simple-gallery",
      title: "Simple",
      crmJobId: "",
      clientEmail: "",
    },
    appUrl: "https://galleries.example.com",
  });

  assert.equal(payload.event, "gallery.visitor_accessed");
  assert.equal(payload.crmJobId, undefined);
  assert.equal(payload.clientEmail, undefined);
  assert.equal(payload.visitor, undefined);
  assert.equal(payload.favorite, undefined);
  assert.equal(payload.download, undefined);
});

test("buildCrmActivityPayload trims crmJobId and clientEmail before including", () => {
  const payload = buildCrmActivityPayload({
    event: "gallery.visitor_accessed",
    gallery: {
      id: "gal_123",
      slug: "simple-gallery",
      title: "Simple",
      crmJobId: "  job_456  ",
      clientEmail: "  client@example.com  ",
    },
    appUrl: "https://galleries.example.com",
  });

  assert.equal(payload.crmJobId, "job_456");
  assert.equal(payload.clientEmail, "client@example.com");
});

test("buildCrmActivityPayload uses current Date when occurredAt not provided", () => {
  const before = new Date();
  const payload = buildCrmActivityPayload({
    event: "gallery.visitor_accessed",
    gallery: {
      id: "gal_123",
      slug: "simple-gallery",
      title: "Simple",
      crmJobId: "",
      clientEmail: "",
    },
    appUrl: "https://galleries.example.com",
  });
  const after = new Date();

  const occurred = new Date(payload.occurredAt);
  assert.ok(occurred >= before && occurred <= after, "occurredAt should be near now");
});

// ─── dispatchCrmActivityWebhook ─────────────────────────────────────────────

test("dispatchCrmActivityWebhook returns { sent: false } when unconfigured", async () => {
  const result = await dispatchCrmActivityWebhook({
    studio: {
      crmActivityWebhookUrl: "",
      crmWebhookSecretEnc: null,
    },
    env: {
      CRM_ACTIVITY_WEBHOOK_URL: "",
      CRM_WEBHOOK_SECRET: "",
      GALLERY_SESSION_SECRET: "gallery-session-secret-that-is-at-least-32-chars-long",
      APP_URL: "https://galleries.example.com",
    },
    event: "gallery.visitor_accessed",
    gallery: {
      id: "gal_123",
      slug: "test-gallery",
      title: "Test",
      crmJobId: "",
      clientEmail: "",
    },
  });

  assert.equal(result.sent, false);
  assert.equal(result.ok, false);
  assert.equal(result.status, 0);
});

test("dispatchCrmActivityWebhook POSTs with Bearer auth when configured", async () => {
  const secret = "test-webhook-secret-32-char-minimum";
  const encrypted = await encryptAtRest(secret, "gallery-session-secret-that-is-at-least-32-chars-long");

  let capturedHeaders: Record<string, string> = {};
  let capturedBody = "";
  const mockFetch = (async (_input: unknown, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    capturedHeaders["authorization"] = headers.get("authorization") ?? "";
    capturedHeaders["content-type"] = headers.get("content-type") ?? "";
    capturedBody = String(init?.body ?? "");
    return new Response(
      JSON.stringify({ ok: true }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as unknown as typeof fetch;

  const result = await dispatchCrmActivityWebhook({
    studio: {
      crmActivityWebhookUrl: "https://crm.example.com/activity",
      crmWebhookSecretEnc: encrypted,
    },
    env: {
      CRM_ACTIVITY_WEBHOOK_URL: "",
      CRM_WEBHOOK_SECRET: "",
      GALLERY_SESSION_SECRET: "gallery-session-secret-that-is-at-least-32-chars-long",
      APP_URL: "https://galleries.example.com",
    },
    event: "gallery.favorite_updated",
    gallery: {
      id: "gal_123",
      slug: "test-gallery",
      title: "Test Gallery",
      crmJobId: "job_99",
      clientEmail: "client@example.com",
    },
    fetchImpl: mockFetch,
  });

  assert.equal(result.sent, true);
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(capturedHeaders["authorization"], `Bearer ${secret}`);
  assert.equal(capturedHeaders["content-type"], "application/json");

  const parsed = JSON.parse(capturedBody);
  assert.equal(parsed.event, "gallery.favorite_updated");
  assert.equal(parsed.crmJobId, "job_99");
  assert.equal(parsed.clientEmail, "client@example.com");
});

test("dispatchCrmActivityWebhook handles HTTP failure without throwing", async () => {
  const secret = "test-webhook-secret-32-char-minimum";
  const encrypted = await encryptAtRest(secret, "gallery-session-secret-that-is-at-least-32-chars-long");

  const mockFetch = (async () => {
    return new Response("", { status: 500 });
  }) as unknown as typeof fetch;

  const result = await dispatchCrmActivityWebhook({
    studio: {
      crmActivityWebhookUrl: "https://crm.example.com/activity",
      crmWebhookSecretEnc: encrypted,
    },
    env: {
      CRM_ACTIVITY_WEBHOOK_URL: "",
      CRM_WEBHOOK_SECRET: "",
      GALLERY_SESSION_SECRET: "gallery-session-secret-that-is-at-least-32-chars-long",
      APP_URL: "https://galleries.example.com",
    },
    event: "gallery.downloaded",
    gallery: {
      id: "gal_123",
      slug: "test-gallery",
      title: "Test",
      crmJobId: "",
      clientEmail: "",
    },
    fetchImpl: mockFetch,
  });

  assert.equal(result.sent, true);
  assert.equal(result.ok, false);
  assert.equal(result.status, 500);
  assert.ok(result.error?.includes("HTTP 500"));
});

test("dispatchCrmActivityWebhook handles network errors without throwing", async () => {
  const secret = "test-webhook-secret-32-char-minimum";
  const encrypted = await encryptAtRest(secret, "gallery-session-secret-that-is-at-least-32-chars-long");

  const mockFetch = (async () => {
    throw new Error("ECONNREFUSED");
  }) as unknown as typeof fetch;

  const result = await dispatchCrmActivityWebhook({
    studio: {
      crmActivityWebhookUrl: "https://crm.example.com/activity",
      crmWebhookSecretEnc: encrypted,
    },
    env: {
      CRM_ACTIVITY_WEBHOOK_URL: "",
      CRM_WEBHOOK_SECRET: "",
      GALLERY_SESSION_SECRET: "gallery-session-secret-that-is-at-least-32-chars-long",
      APP_URL: "https://galleries.example.com",
    },
    event: "gallery.visitor_accessed",
    gallery: {
      id: "gal_123",
      slug: "test-gallery",
      title: "Test",
      crmJobId: "",
      clientEmail: "",
    },
    fetchImpl: mockFetch,
  });

  assert.equal(result.sent, true);
  assert.equal(result.ok, false);
  assert.equal(result.status, 0);
  assert.equal(result.error, "ECONNREFUSED");
});

test("dispatchCrmActivityWebhook counts 0 fetch calls when unconfigured", async () => {
  let fetchCallCount = 0;
  const mockFetch = (async () => {
    fetchCallCount++;
    return new Response("", { status: 200 });
  }) as unknown as typeof fetch;

  const result = await dispatchCrmActivityWebhook({
    studio: {
      crmActivityWebhookUrl: "",
      crmWebhookSecretEnc: null,
    },
    env: {
      CRM_ACTIVITY_WEBHOOK_URL: "",
      CRM_WEBHOOK_SECRET: "",
      GALLERY_SESSION_SECRET: "gallery-session-secret-that-is-at-least-32-chars-long",
      APP_URL: "https://galleries.example.com",
    },
    event: "gallery.visitor_accessed",
    gallery: {
      id: "gal_123",
      slug: "test-gallery",
      title: "Test",
      crmJobId: "",
      clientEmail: "",
    },
    fetchImpl: mockFetch,
  });

  assert.equal(result.sent, false);
  assert.equal(fetchCallCount, 0, "fetch should not be called when unconfigured");
});

test("dispatchCrmActivityWebhook includes visitor info in payload", async () => {
  let capturedBody = "";
  const mockFetch = (async (_input: unknown, init?: RequestInit) => {
    capturedBody = String(init?.body ?? "");
    return new Response("", { status: 200 });
  }) as unknown as typeof fetch;

  const secret = "test-webhook-secret-32-char-minimum";
  const encrypted = await encryptAtRest(secret, "gallery-session-secret-that-is-at-least-32-chars-long");

  await dispatchCrmActivityWebhook({
    studio: {
      crmActivityWebhookUrl: "https://crm.example.com/activity",
      crmWebhookSecretEnc: encrypted,
    },
    env: {
      CRM_ACTIVITY_WEBHOOK_URL: "",
      CRM_WEBHOOK_SECRET: "",
      GALLERY_SESSION_SECRET: "gallery-session-secret-that-is-at-least-32-chars-long",
      APP_URL: "https://galleries.example.com",
    },
    event: "gallery.visitor_accessed",
    gallery: {
      id: "gal_123",
      slug: "test-gallery",
      title: "Test",
      crmJobId: "",
      clientEmail: "",
    },
    visitor: {
      id: "vis_1",
      email: "visitor@example.com",
      name: null,
      role: "guest",
    },
    fetchImpl: mockFetch,
  });

  const parsed = JSON.parse(capturedBody);
  assert.deepEqual(parsed.visitor, {
    id: "vis_1",
    email: "visitor@example.com",
    name: null,
    role: "guest",
  });
});

// ─── Drizzle migration journal check ────────────────────────────────────────

test("drizzle/meta/_journal.json includes baseline 0000 and 0001 CRM/blog hook migrations", () => {
  const journalPath = path.resolve("drizzle", "meta", "_journal.json");
  assert.equal(fs.existsSync(journalPath), true, "_journal.json should exist");

  const journal = JSON.parse(
    fs.readFileSync(journalPath, "utf8"),
  ) as { entries: Array<{ idx: number; tag: string }> };

  assert.ok(journal.entries.length >= 2, "should have at least 2 migrations");

  // Baseline migration
  assert.equal(journal.entries[0]!.idx, 0);
  assert.ok(journal.entries[0]!.tag.startsWith("0000_"));

  // Migration adding CRM activity webhook + blog deploy hook columns
  assert.equal(journal.entries[1]!.idx, 1);
  assert.ok(journal.entries[1]!.tag.startsWith("0001_"));
});

test("0001 migration SQL file contains crm_activity_webhook_url and blog_deploy_hook_url", () => {
  const journalPath = path.resolve("drizzle", "meta", "_journal.json");
  const journal = JSON.parse(
    fs.readFileSync(journalPath, "utf8"),
  ) as { entries: Array<{ idx: number; tag: string }> };

  const newMigrationTag = journal.entries.find((e) => e.idx === 1)?.tag;
  assert.ok(newMigrationTag, "should find idx 1 migration tag");

  const sqlPath = path.resolve("drizzle", `${newMigrationTag}.sql`);
  assert.equal(fs.existsSync(sqlPath), true, `${newMigrationTag}.sql should exist`);

  const sql = fs.readFileSync(sqlPath, "utf8");
  assert.match(sql, /crm_activity_webhook_url/, "should contain crm_activity_webhook_url column");
  assert.match(sql, /blog_deploy_hook_url/, "should contain blog_deploy_hook_url column");
});
