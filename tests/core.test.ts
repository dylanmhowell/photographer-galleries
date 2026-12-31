import assert from "node:assert/strict";
import test from "node:test";
import { buildSecretsUpload } from "../scripts/push-secrets.mjs";
import { createDb } from "../src/db";
import { resolveAppBrand } from "../src/lib/app-brand";
import { selectStudioGalleriesWithStats } from "../src/lib/galleries";
import {
  isLocalDevAuthBypassActive,
  isLoopbackHost,
} from "../src/lib/env";
import {
  brandCssVariables,
  normalizeHexColor,
  resolveBrand,
} from "../src/lib/brand";
import {
  canAccessGalleryMedia,
  createGallerySessionToken,
  gallerySessionCookieName,
  verifyGallerySessionToken,
} from "../src/lib/gallery-session";
import {
  decryptAtRest,
  encryptAtRest,
  hashSecret,
  sanitizePublicHttpsUrl,
  verifySecret,
} from "../src/lib/security";
import { resolveNotice } from "../src/lib/notices";
import {
  countPhotosByOrientation,
  EDITOR_CLEAN_MODE_STORAGE_KEY,
  filterPhotosByOrientation,
  formatOrientationLabel,
  getPhotoOrientation,
  normalizeEditorCleanMode,
  normalizeOrientationFilter,
  normalizeThumbnailFitMode,
} from "../src/lib/photo-orientation";
import {
  normalizeGallerySectionLabel,
  normalizeInstagramHandle,
  normalizeWebsiteUrl,
  pluralizeSectionLabel,
  resolveGallerySectionLabel,
} from "../src/lib/studio";

test("gallery dashboard stats aggregate via grouped LEFT JOIN subqueries", () => {
  const db = createDb("postgresql://user:pass@localhost/test");
  const { sql, params } = selectStudioGalleriesWithStats(db, "studio_1").toSQL();

  assert.match(sql, /left join \(select "gallery_id".*from "photos" group by "photos"\."gallery_id"\) "photo_stats"/i);
  assert.match(sql, /left join \(select "gallery_id".*from "gallery_visitors" group by "gallery_visitors"\."gallery_id"\) "visitor_stats"/i);
  assert.match(sql, /left join "photos" on "photos"\."id" = "galleries"\."cover_photo_id"/i);
  assert.deepEqual(params, ["studio_1"]);
});

test("brand helpers normalize hex colors and resolve defaults", () => {
  assert.equal(normalizeHexColor("#ABC"), "#aabbcc");
  assert.equal(normalizeHexColor("not-a-color"), null);

  const brand = resolveBrand({
    brandLogoUrl: "https://cdn.example.com/logo.svg",
    brandAccentColor: "#123456",
    brandBackgroundColor: "#fff",
    brandHeadingFont: "playfair",
    brandBodyFont: "dm-sans",
  });
  assert.equal(brand.accentColor, "#123456");
  assert.equal(brand.backgroundColor, "#ffffff");
  assert.equal(brand.headingFont.id, "playfair");
  assert.equal(brand.bodyFont.id, "dm-sans");
  assert.match(brandCssVariables(brand), /--color-accent: #123456/);
});

test("app brand resolves defaults and blocks unsafe URLs", () => {
  const brand = resolveAppBrand({
    APP_NAME: "Cedar Galleries",
    APP_LOGO_URL: "javascript:alert(1)",
    APP_FAVICON_URL: "/favicon.svg",
  });
  assert.equal(brand.name, "Cedar Galleries");
  assert.equal(brand.logoUrl, null);
  assert.equal(brand.faviconType, "image/svg+xml");
});

test("PBKDF2 password/PIN hashing verifies valid secrets and rejects mismatches", async () => {
  const hash = await hashSecret("boudoir-secret-42");
  assert.ok(hash.startsWith("pbkdf2:100000:"));
  assert.equal(await verifySecret("boudoir-secret-42", hash), true);
  assert.equal(await verifySecret("wrong-password", hash), false);
  assert.equal(await verifySecret("boudoir-secret-42", "invalid-format"), false);
});

test("AES-256-GCM encryption at rest round-trips secrets safely", async () => {
  const key = "0123456789abcdef0123456789abcdef";
  const ciphertext = await encryptAtRest("whsec_super_secret_crm_token", key);
  assert.ok(ciphertext.startsWith("v1:"));
  assert.equal(await decryptAtRest(ciphertext, key), "whsec_super_secret_crm_token");
  assert.equal(
    await decryptAtRest(ciphertext, "different_key_0123456789abcdefgh"),
    null,
  );
});

test("signed gallery session tokens enforce gallery binding, integrity, and expiry", async () => {
  const secret = "test-gallery-session-secret-with-32-plus-chars";
  const token = await createGallerySessionToken(
    { gid: "gal_123", role: "client", email: "couple@example.com" },
    secret,
    300,
  );

  const verified = await verifyGallerySessionToken(token, "gal_123", secret);
  assert.equal(verified?.role, "client");
  assert.equal(verified?.email, "couple@example.com");

  // Token minted for gal_123 must NOT work on gal_other
  assert.equal(await verifyGallerySessionToken(token, "gal_other", secret), null);

  // Tampered token must fail
  assert.equal(await verifyGallerySessionToken(`${token}x`, "gal_123", secret), null);

  // Expired token must fail
  const expired = await createGallerySessionToken(
    { gid: "gal_123", role: "guest" },
    secret,
    -5,
  );
  assert.equal(await verifyGallerySessionToken(expired, "gal_123", secret), null);
  assert.equal(gallerySessionCookieName("gal_123"), "pg_gs_gal_123");
});

test("3-tier privacy matrix enforces Standard, Password, and Private/Boudoir rules", () => {
  const guestSession = { gid: "g1", role: "guest" as const, exp: 9999999999 };
  const clientSession = { gid: "g1", role: "client" as const, exp: 9999999999 };

  // Private / Boudoir: only Admin or verified Client session
  assert.equal(
    canAccessGalleryMedia({
      isAdmin: false,
      galleryStatus: "active",
      privacyMode: "private",
      requireGuestEmail: false,
      session: null,
    }),
    false,
  );
  assert.equal(
    canAccessGalleryMedia({
      isAdmin: false,
      galleryStatus: "active",
      privacyMode: "private",
      requireGuestEmail: false,
      session: guestSession,
    }),
    false,
  );
  assert.equal(
    canAccessGalleryMedia({
      isAdmin: false,
      galleryStatus: "active",
      privacyMode: "private",
      requireGuestEmail: false,
      session: clientSession,
    }),
    true,
  );

  // Archived galleries block clients/guests but still allow Admin preview
  assert.equal(
    canAccessGalleryMedia({
      isAdmin: false,
      galleryStatus: "archived",
      privacyMode: "standard",
      requireGuestEmail: false,
      session: clientSession,
    }),
    false,
  );
  assert.equal(
    canAccessGalleryMedia({
      isAdmin: true,
      galleryStatus: "archived",
      privacyMode: "private",
      requireGuestEmail: true,
      session: null,
    }),
    true,
  );

  // Standard with email gate off allows direct link viewing
  assert.equal(
    canAccessGalleryMedia({
      isAdmin: false,
      galleryStatus: "active",
      privacyMode: "standard",
      requireGuestEmail: false,
      session: null,
    }),
    true,
  );
});

test("URL and studio contact normalizers reject SSRF/private hosts", () => {
  assert.equal(sanitizePublicHttpsUrl("http://example.com"), null);
  assert.equal(sanitizePublicHttpsUrl("https://127.0.0.1/secret"), null);
  assert.equal(
    normalizeWebsiteUrl("dylanmhowell.com"),
    "https://dylanmhowell.com/",
  );
  assert.equal(
    normalizeInstagramHandle("https://instagram.com/dylanmhowell/"),
    "@dylanmhowell",
  );
});

test("push-secrets strips DATABASE_URL_UNPOOLED and LOCAL_DEV_BYPASS_* before uploading to Cloudflare", () => {
  const { workerName, input } = buildSecretsUpload(
    "CF_WORKER_NAME=my-galleries\nDATABASE_URL=postgres://pooled\nDATABASE_URL_UNPOOLED=postgres://owner\nLOCAL_DEV_BYPASS_AUTH=true\nLOCAL_DEV_BYPASS_EMAIL=me@example.com\n",
    { env: {} },
  );
  assert.equal(workerName, "my-galleries");
  assert.doesNotMatch(input, /DATABASE_URL_UNPOOLED/);
  assert.doesNotMatch(input, /LOCAL_DEV_BYPASS_AUTH/);
  assert.doesNotMatch(input, /LOCAL_DEV_BYPASS_EMAIL/);
  assert.match(input, /DATABASE_URL=postgres:\/\/pooled/);

  const demoUpload = buildSecretsUpload(
    "CF_DEMO_WORKER_NAME=my-demo\nDATABASE_URL=postgres://demo\nLOCAL_DEV_BYPASS_AUTH=true\n",
    { demo: true, env: {} },
  );
  assert.equal(demoUpload.workerName, "my-demo");
  assert.doesNotMatch(demoUpload.input, /LOCAL_DEV_BYPASS_AUTH/);
});

test("local dev auth bypass only activates in dev mode on loopback hosts without public forwarded hosts", () => {
  assert.equal(isLoopbackHost("http://localhost:4321/app"), true);
  assert.equal(isLoopbackHost("http://127.0.0.1:4321/app"), true);
  assert.equal(isLoopbackHost("http://[::1]:4321/app"), true);
  assert.equal(isLoopbackHost("https://galleries.example.com/app"), false);

  // Active only when all 4 guards pass
  assert.equal(
    isLocalDevAuthBypassActive({
      isDev: true,
      requestUrl: "http://localhost:4321/app",
      env: { LOCAL_DEV_BYPASS_AUTH: "true" },
    }),
    true,
  );
  assert.equal(
    isLocalDevAuthBypassActive({
      isDev: true,
      requestUrl: "http://127.0.0.1:4321/app",
      forwardedHost: "localhost:4321",
      env: { LOCAL_DEV_BYPASS_AUTH: "1" },
    }),
    true,
  );

  // Blocked in production builds even on localhost
  assert.equal(
    isLocalDevAuthBypassActive({
      isDev: false,
      requestUrl: "http://localhost:4321/app",
      env: { LOCAL_DEV_BYPASS_AUTH: "true" },
    }),
    false,
  );

  // Blocked when flag is unset or false
  assert.equal(
    isLocalDevAuthBypassActive({
      isDev: true,
      requestUrl: "http://localhost:4321/app",
      env: { LOCAL_DEV_BYPASS_AUTH: "false" },
    }),
    false,
  );
  assert.equal(
    isLocalDevAuthBypassActive({
      isDev: true,
      requestUrl: "http://localhost:4321/app",
      env: {},
    }),
    false,
  );

  // Blocked on non-loopback request hosts or tunneled forwarded hosts
  assert.equal(
    isLocalDevAuthBypassActive({
      isDev: true,
      requestUrl: "https://galleries.example.com/app",
      env: { LOCAL_DEV_BYPASS_AUTH: "true" },
    }),
    false,
  );
  assert.equal(
    isLocalDevAuthBypassActive({
      isDev: true,
      requestUrl: "http://localhost:4321/app",
      forwardedHost: "preview.trycloudflare.com",
      env: { LOCAL_DEV_BYPASS_AUTH: "true" },
    }),
    false,
  );
});

test("gallery section label defaults to Folder and pluralizes custom labels cleanly", () => {
  assert.equal(normalizeGallerySectionLabel(""), null);
  assert.equal(normalizeGallerySectionLabel("  Folder  "), null);
  assert.equal(normalizeGallerySectionLabel("  Chapter  "), "Chapter");

  const defaultLabel = resolveGallerySectionLabel({ gallerySectionLabel: null });
  assert.deepEqual(defaultLabel, {
    singular: "Folder",
    plural: "Folders",
    singularLower: "folder",
    pluralLower: "folders",
  });

  assert.deepEqual(
    resolveGallerySectionLabel({ gallerySectionLabel: "category" }),
    {
      singular: "Category",
      plural: "Categories",
      singularLower: "category",
      pluralLower: "categories",
    },
  );
  assert.equal(pluralizeSectionLabel("Set"), "Sets");
  assert.equal(pluralizeSectionLabel("Batch"), "Batches");
  assert.equal(pluralizeSectionLabel("Series"), "Series");

  assert.equal(resolveNotice("scene_added"), "Folder added.");
  assert.equal(
    resolveNotice("scene_added", resolveGallerySectionLabel({ gallerySectionLabel: "Chapter" })),
    "Chapter added.",
  );
  assert.equal(
    resolveNotice("photos_moved", resolveGallerySectionLabel({ gallerySectionLabel: "Set" })),
    "Selected photos moved to set.",
  );
});

test("photo orientation helpers classify, count, and filter portrait, landscape, and square photos", () => {
  assert.equal(getPhotoOrientation(4000, 6000), "portrait");
  assert.equal(getPhotoOrientation(1080, 1350), "portrait"); // 4:5 Instagram
  assert.equal(getPhotoOrientation(6000, 4000), "landscape");
  assert.equal(getPhotoOrientation(1600, 1200), "landscape");
  assert.equal(getPhotoOrientation(2000, 2000), "square");
  assert.equal(getPhotoOrientation(2000, 2040), "square"); // within 5% tolerance
  assert.equal(getPhotoOrientation(0, 0), "square");

  assert.equal(normalizeOrientationFilter("Portrait"), "portrait");
  assert.equal(normalizeOrientationFilter(" landscape "), "landscape");
  assert.equal(normalizeOrientationFilter("square"), "square");
  assert.equal(normalizeOrientationFilter("panoramic"), "all");
  assert.equal(normalizeOrientationFilter(null), "all");

  assert.equal(normalizeThumbnailFitMode("fit"), "fit");
  assert.equal(normalizeThumbnailFitMode("FIT"), "fit");
  assert.equal(normalizeThumbnailFitMode("fill"), "fill");
  assert.equal(normalizeThumbnailFitMode("unknown"), "fill");

  assert.equal(EDITOR_CLEAN_MODE_STORAGE_KEY, "pg_editor_clean_mode");
  assert.equal(normalizeEditorCleanMode("1"), true);
  assert.equal(normalizeEditorCleanMode("true"), true);
  assert.equal(normalizeEditorCleanMode("  CLEAN  "), true);
  assert.equal(normalizeEditorCleanMode("on"), true);
  assert.equal(normalizeEditorCleanMode("0"), false);
  assert.equal(normalizeEditorCleanMode("false"), false);
  assert.equal(normalizeEditorCleanMode(""), false);
  assert.equal(normalizeEditorCleanMode(null), false);
  assert.equal(normalizeEditorCleanMode(undefined), false);

  assert.equal(formatOrientationLabel("portrait"), "Portrait");
  assert.equal(formatOrientationLabel("landscape"), "Landscape");
  assert.equal(formatOrientationLabel("square"), "Square");

  const sample = [
    { id: "p1", width: 4000, height: 6000 },
    { id: "p2", width: 6000, height: 4000 },
    { id: "p3", width: 2000, height: 3000 },
    { id: "p4", width: 2048, height: 2048 },
  ];

  assert.deepEqual(countPhotosByOrientation(sample), {
    all: 4,
    portrait: 2,
    landscape: 1,
    square: 1,
  });

  assert.deepEqual(
    filterPhotosByOrientation(sample, "portrait").map((p) => p.id),
    ["p1", "p3"],
  );
  assert.deepEqual(
    filterPhotosByOrientation(sample, "landscape").map((p) => p.id),
    ["p2"],
  );
  assert.deepEqual(
    filterPhotosByOrientation(sample, "square").map((p) => p.id),
    ["p4"],
  );
  assert.deepEqual(
    filterPhotosByOrientation(sample, "all").map((p) => p.id),
    ["p1", "p2", "p3", "p4"],
  );
});
