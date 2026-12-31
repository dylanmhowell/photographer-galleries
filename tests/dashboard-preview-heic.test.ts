import assert from "node:assert/strict";
import test from "node:test";
import {
  DASHBOARD_VIEW_STORAGE_KEY,
  normalizeDashboardStatusFilter,
  normalizeDashboardPrivacyFilter,
  normalizeDashboardViewMode,
  filterStudioGalleries,
} from "../src/lib/galleries";
import {
  extractPreviewGuestCookieNames,
  isAdminAppReferer,
  parseGalleryPreviewMode,
  previewGuestCookieName,
  resolveEffectiveMediaPreviewMode,
} from "../src/lib/gallery-access";
import {
  isHeicFile,
  isSupportedUploadImage,
  replaceHeicExtensionWithJpg,
} from "../src/lib/heic";
import {
  normalizeOriginalImageContentType,
} from "../src/lib/r2";

// ── Dashboard status filter ──────────────────────────────────────────────────

test("normalizeDashboardStatusFilter returns 'all' for null/undefined", () => {
  assert.equal(normalizeDashboardStatusFilter(null), "all");
  assert.equal(normalizeDashboardStatusFilter(undefined), "all");
});

test("normalizeDashboardStatusFilter normalises whitespace and case", () => {
  assert.equal(normalizeDashboardStatusFilter("  ACTIVE  "), "active");
  assert.equal(normalizeDashboardStatusFilter("  Draft  "), "draft");
  assert.equal(normalizeDashboardStatusFilter("  ARCHIVED  "), "archived");
});

test("normalizeDashboardStatusFilter falls back to 'all' for invalid values", () => {
  assert.equal(normalizeDashboardStatusFilter(""), "all");
  assert.equal(normalizeDashboardStatusFilter("random"), "all");
  assert.equal(normalizeDashboardStatusFilter("active "), "active");
});

test("normalizeDashboardStatusFilter accepts valid values as-is", () => {
  assert.equal(normalizeDashboardStatusFilter("active"), "active");
  assert.equal(normalizeDashboardStatusFilter("draft"), "draft");
  assert.equal(normalizeDashboardStatusFilter("archived"), "archived");
});

// ── Dashboard privacy filter ─────────────────────────────────────────────────

test("normalizeDashboardPrivacyFilter returns 'all' for null/undefined", () => {
  assert.equal(normalizeDashboardPrivacyFilter(null), "all");
  assert.equal(normalizeDashboardPrivacyFilter(undefined), "all");
});

test("normalizeDashboardPrivacyFilter normalises whitespace and case", () => {
  assert.equal(normalizeDashboardPrivacyFilter("  STANDARD  "), "standard");
  assert.equal(normalizeDashboardPrivacyFilter("  Password  "), "password");
  assert.equal(normalizeDashboardPrivacyFilter("  PRIVATE  "), "private");
});

test("normalizeDashboardPrivacyFilter falls back to 'all' for invalid values", () => {
  assert.equal(normalizeDashboardPrivacyFilter(""), "all");
  assert.equal(normalizeDashboardPrivacyFilter("random"), "all");
});

test("normalizeDashboardPrivacyFilter accepts valid values as-is", () => {
  assert.equal(normalizeDashboardPrivacyFilter("standard"), "standard");
  assert.equal(normalizeDashboardPrivacyFilter("password"), "password");
  assert.equal(normalizeDashboardPrivacyFilter("private"), "private");
});

// ── Dashboard view mode ──────────────────────────────────────────────────────

test("normalizeDashboardViewMode defaults to 'grid' and accepts 'list'", () => {
  assert.equal(DASHBOARD_VIEW_STORAGE_KEY, "pg_dashboard_view_mode");
  assert.equal(normalizeDashboardViewMode(null), "grid");
  assert.equal(normalizeDashboardViewMode(undefined), "grid");
  assert.equal(normalizeDashboardViewMode(""), "grid");
  assert.equal(normalizeDashboardViewMode("grid"), "grid");
  assert.equal(normalizeDashboardViewMode("  GRID  "), "grid");
  assert.equal(normalizeDashboardViewMode("table"), "grid");
  assert.equal(normalizeDashboardViewMode("list"), "list");
  assert.equal(normalizeDashboardViewMode("  LIST  "), "list");
});

// ── filterStudioGalleries ────────────────────────────────────────────────────

const makeGallery = (overrides: Record<string, unknown>) => ({
  title: "Test",
  slug: "test",
  location: undefined,
  clientName: undefined,
  clientEmail: undefined,
  status: "active" as const,
  privacyMode: "standard" as const,
  ...overrides,
});

test("filterStudioGalleries returns all items when no filters provided", () => {
  const items = [
    makeGallery({ title: "A" }),
    makeGallery({ title: "B" }),
    makeGallery({ title: "C" }),
  ];
  assert.deepEqual(filterStudioGalleries(items, {}), items);
});

test("filterStudioGalleries filters by status", () => {
  const items = [
    makeGallery({ title: "Active 1", status: "active" }),
    makeGallery({ title: "Draft 1", status: "draft" }),
    makeGallery({ title: "Archived 1", status: "archived" }),
    makeGallery({ title: "Active 2", status: "active" }),
  ];

  assert.deepEqual(
    filterStudioGalleries(items, { status: "active" }),
    [items[0], items[3]],
  );
  assert.deepEqual(
    filterStudioGalleries(items, { status: "draft" }),
    [items[1]],
  );
  assert.deepEqual(
    filterStudioGalleries(items, { status: "archived" }),
    [items[2]],
  );
});

test("filterStudioGalleries filters by privacyMode", () => {
  const items = [
    makeGallery({ title: "Standard 1", privacyMode: "standard" }),
    makeGallery({ title: "Password 1", privacyMode: "password" }),
    makeGallery({ title: "Private 1", privacyMode: "private" }),
  ];

  assert.deepEqual(
    filterStudioGalleries(items, { privacy: "standard" }),
    [items[0]],
  );
  assert.deepEqual(
    filterStudioGalleries(items, { privacy: "password" }),
    [items[1]],
  );
  assert.deepEqual(
    filterStudioGalleries(items, { privacy: "private" }),
    [items[2]],
  );
});

test("filterStudioGalleries matches search query case-insensitively across fields", () => {
  const items = [
    makeGallery({ title: "Smith Wedding", slug: "smith-wedding", location: "Paris" }),
    makeGallery({ title: "Johnson Birthday", clientName: "Jane Johnson", clientEmail: "jane@example.com" }),
    makeGallery({ title: "Doe Family", slug: "doe-family" }),
  ];

  assert.deepEqual(
    filterStudioGalleries(items, { query: "smith" }),
    [items[0]],
  );
  assert.deepEqual(
    filterStudioGalleries(items, { query: "JOHNSON" }),
    [items[1]],
  );
  assert.deepEqual(
    filterStudioGalleries(items, { query: "jane" }),
    [items[1]],
  );
  assert.deepEqual(
    filterStudioGalleries(items, { query: "jane@example" }),
    [items[1]],
  );
  assert.deepEqual(
    filterStudioGalleries(items, { query: "paris" }),
    [items[0]],
  );
});

test("filterStudioGalleries combines query + status + privacy simultaneously", () => {
  const items = [
    makeGallery({ title: "Active Wedding", status: "active", privacyMode: "standard" }),
    makeGallery({ title: "Active Private", status: "active", privacyMode: "private" }),
    makeGallery({ title: "Draft Wedding", status: "draft", privacyMode: "standard" }),
  ];

  assert.deepEqual(
    filterStudioGalleries(items, {
      query: "wedding",
      status: "active",
      privacy: "standard",
    }),
    [items[0]],
  );
  assert.deepEqual(
    filterStudioGalleries(items, {
      query: "",
      status: "active",
      privacy: "private",
    }),
    [items[1]],
  );
});

test("filterStudioGalleries returns all when filters are empty/default", () => {
  const items = [
    makeGallery({ title: "A", status: "active", privacyMode: "standard" }),
    makeGallery({ title: "B", status: "draft", privacyMode: "private" }),
  ];

  assert.deepEqual(filterStudioGalleries(items, { status: "all" }), items);
  assert.deepEqual(filterStudioGalleries(items, { privacy: "all" }), items);
  assert.deepEqual(filterStudioGalleries(items, { query: null }), items);
  assert.deepEqual(filterStudioGalleries(items, {}), items);
});

// ── parseGalleryPreviewMode ──────────────────────────────────────────────────

test("parseGalleryPreviewMode returns 'guest' for '1'", () => {
  assert.equal(parseGalleryPreviewMode("1"), "guest");
});

test("parseGalleryPreviewMode returns 'guest' for 'guest' and 'GUEST'", () => {
  assert.equal(parseGalleryPreviewMode("guest"), "guest");
  assert.equal(parseGalleryPreviewMode("GUEST"), "guest");
});

test("parseGalleryPreviewMode returns 'client' for 'client'", () => {
  assert.equal(parseGalleryPreviewMode("client"), "client");
});

test("parseGalleryPreviewMode trims whitespace around 'client'", () => {
  assert.equal(parseGalleryPreviewMode(" CLIENT "), "client");
});

test("parseGalleryPreviewMode returns null for empty/null/undefined", () => {
  assert.equal(parseGalleryPreviewMode(""), null);
  assert.equal(parseGalleryPreviewMode(null), null);
  assert.equal(parseGalleryPreviewMode(undefined), null);
});

test("parseGalleryPreviewMode returns null for 'admin' and 'invalid'", () => {
  assert.equal(parseGalleryPreviewMode("admin"), null);
  assert.equal(parseGalleryPreviewMode("invalid"), null);
});

// ── previewGuestCookieName ───────────────────────────────────────────────────

test("previewGuestCookieName returns stable prefixed name", () => {
  assert.equal(previewGuestCookieName("abc123"), "pg_preview_guest_abc123");
  assert.equal(previewGuestCookieName("xyz"), "pg_preview_guest_xyz");
});

// ── extractPreviewGuestCookieNames ───────────────────────────────────────────

test("extractPreviewGuestCookieNames returns matching preview cookies and ignores others", () => {
  const header =
    "__Secure-neon-auth.session_token=abc; pg_preview_guest_gal_1=guest; pg_gs_gal_1=tok; pg_preview_guest_gal-2=client";
  assert.deepEqual(extractPreviewGuestCookieNames(header), [
    "pg_preview_guest_gal_1",
    "pg_preview_guest_gal-2",
  ]);
});

test("extractPreviewGuestCookieNames deduplicates and rejects malformed cookie names", () => {
  const header =
    "pg_preview_guest_gal1=guest; pg_preview_guest_gal1=client; pg_preview_guest_=guest; pg_preview_guest_bad/name=guest";
  assert.deepEqual(extractPreviewGuestCookieNames(header), [
    "pg_preview_guest_gal1",
  ]);
  assert.deepEqual(extractPreviewGuestCookieNames(null), []);
  assert.deepEqual(extractPreviewGuestCookieNames(""), []);
});

// ── isAdminAppReferer ────────────────────────────────────────────────────────

test("isAdminAppReferer matches same-origin /app and /app/* routes only", () => {
  const origin = "https://demo.example.com";
  assert.equal(isAdminAppReferer("https://demo.example.com/app", origin), true);
  assert.equal(
    isAdminAppReferer("https://demo.example.com/app?status=active", origin),
    true,
  );
  assert.equal(
    isAdminAppReferer("https://demo.example.com/app/galleries/gal_1", origin),
    true,
  );
  assert.equal(
    isAdminAppReferer("https://demo.example.com/app/analytics/gal_1", origin),
    true,
  );

  // Client gallery, lookalike prefix, cross-origin, and missing referers must not match
  assert.equal(
    isAdminAppReferer("https://demo.example.com/g/demo-elena-private-studio", origin),
    false,
  );
  assert.equal(
    isAdminAppReferer("https://demo.example.com/application", origin),
    false,
  );
  assert.equal(isAdminAppReferer("https://evil.example.com/app", origin), false);
  assert.equal(isAdminAppReferer("not-a-url", origin), false);
  assert.equal(isAdminAppReferer(null, origin), false);
});

// ── resolveEffectiveMediaPreviewMode ─────────────────────────────────────────

test("resolveEffectiveMediaPreviewMode bypasses preview cookie for studio owner on /app", () => {
  assert.deepEqual(
    resolveEffectiveMediaPreviewMode({
      isStudioOwner: true,
      rawPreviewCookie: "guest",
      refererHeader: "https://demo.example.com/app",
      requestOrigin: "https://demo.example.com",
    }),
    { previewMode: null, bypassedPreviewForAdminApp: true },
  );

  assert.deepEqual(
    resolveEffectiveMediaPreviewMode({
      isStudioOwner: true,
      rawPreviewCookie: "client",
      refererHeader: "https://demo.example.com/app/galleries/gal_1",
      requestOrigin: "https://demo.example.com",
    }),
    { previewMode: null, bypassedPreviewForAdminApp: true },
  );
});

test("resolveEffectiveMediaPreviewMode preserves preview cookie on client gallery or direct media requests", () => {
  assert.deepEqual(
    resolveEffectiveMediaPreviewMode({
      isStudioOwner: true,
      rawPreviewCookie: "guest",
      refererHeader: "https://demo.example.com/g/demo-elena-private-studio",
      requestOrigin: "https://demo.example.com",
    }),
    { previewMode: "guest", bypassedPreviewForAdminApp: false },
  );

  assert.deepEqual(
    resolveEffectiveMediaPreviewMode({
      isStudioOwner: true,
      rawPreviewCookie: "guest",
      refererHeader: null,
      requestOrigin: "https://demo.example.com",
    }),
    { previewMode: "guest", bypassedPreviewForAdminApp: false },
  );
});

test("resolveEffectiveMediaPreviewMode never grants preview or bypass to non-owners", () => {
  assert.deepEqual(
    resolveEffectiveMediaPreviewMode({
      isStudioOwner: false,
      rawPreviewCookie: "client",
      refererHeader: "https://demo.example.com/app",
      requestOrigin: "https://demo.example.com",
    }),
    { previewMode: null, bypassedPreviewForAdminApp: false },
  );
});

// ── isHeicFile ───────────────────────────────────────────────────────────────

test("isHeicFile detects HEIC MIME types", () => {
  assert.equal(isHeicFile({ type: "image/heic", name: "photo.heic" }), true);
  assert.equal(isHeicFile({ type: "image/heif", name: "photo.heif" }), true);
  assert.equal(isHeicFile({ type: "image/heic-sequence", name: "photo.heic" }), true);
  assert.equal(isHeicFile({ type: "image/heif-sequence", name: "photo.heif" }), true);
});

test("isHeicFile detects HEIC/HEIF file extensions", () => {
  assert.equal(isHeicFile({ type: "image/jpeg", name: "photo.heic" }), true);
  assert.equal(isHeicFile({ type: "image/jpeg", name: "photo.HEIC" }), true);
  assert.equal(isHeicFile({ type: "image/jpeg", name: "photo.heif" }), true);
});

test("isHeicFile rejects JPEG/PNG/WebP/PDF", () => {
  assert.equal(isHeicFile({ type: "image/jpeg", name: "photo.jpg" }), false);
  assert.equal(isHeicFile({ type: "image/png", name: "photo.png" }), false);
  assert.equal(isHeicFile({ type: "image/webp", name: "photo.webp" }), false);
  assert.equal(isHeicFile({ type: "application/pdf", name: "doc.pdf" }), false);
});

// ── isSupportedUploadImage ───────────────────────────────────────────────────

test("isSupportedUploadImage accepts JPEG/PNG/WebP/HEIC/HEIF by MIME type", () => {
  assert.equal(isSupportedUploadImage({ type: "image/jpeg", name: "photo.jpg" }), true);
  assert.equal(isSupportedUploadImage({ type: "image/png", name: "photo.png" }), true);
  assert.equal(isSupportedUploadImage({ type: "image/webp", name: "photo.webp" }), true);
  assert.equal(isSupportedUploadImage({ type: "image/heic", name: "photo.heic" }), true);
  assert.equal(isSupportedUploadImage({ type: "image/heif", name: "photo.heif" }), true);
});

test("isSupportedUploadImage accepts JPEG/PNG/WebP/HEIC/HEIF by extension", () => {
  assert.equal(isSupportedUploadImage({ type: "application/octet-stream", name: "photo.jpg" }), true);
  assert.equal(isSupportedUploadImage({ type: "application/octet-stream", name: "photo.png" }), true);
  assert.equal(isSupportedUploadImage({ type: "application/octet-stream", name: "photo.webp" }), true);
  assert.equal(isSupportedUploadImage({ type: "application/octet-stream", name: "photo.heic" }), true);
  assert.equal(isSupportedUploadImage({ type: "application/octet-stream", name: "photo.HEIC" }), true);
  assert.equal(isSupportedUploadImage({ type: "application/octet-stream", name: "photo.heif" }), true);
});

test("isSupportedUploadImage rejects .raw, .pdf, .mp4", () => {
  assert.equal(isSupportedUploadImage({ type: "application/octet-stream", name: "photo.raw" }), false);
  assert.equal(isSupportedUploadImage({ type: "application/octet-stream", name: "doc.pdf" }), false);
  assert.equal(isSupportedUploadImage({ type: "application/octet-stream", name: "video.mp4" }), false);
});

// ── replaceHeicExtensionWithJpg ──────────────────────────────────────────────

test("replaceHeicExtensionWithJpg rewrites .heic/.HEIC/.heif to .jpg", () => {
  assert.equal(replaceHeicExtensionWithJpg("photo.heic"), "photo.jpg");
  assert.equal(replaceHeicExtensionWithJpg("photo.HEIC"), "photo.jpg");
  assert.equal(replaceHeicExtensionWithJpg("photo.heif"), "photo.jpg");
});

test("replaceHeicExtensionWithJpg leaves .jpg/.png/.webp untouched", () => {
  assert.equal(replaceHeicExtensionWithJpg("photo.jpg"), "photo.jpg");
  assert.equal(replaceHeicExtensionWithJpg("photo.png"), "photo.png");
  assert.equal(replaceHeicExtensionWithJpg("photo.webp"), "photo.webp");
});

// ── normalizeOriginalImageContentType ────────────────────────────────────────

test("normalizeOriginalImageContentType recognizes standard image types", () => {
  assert.equal(normalizeOriginalImageContentType("image/jpeg"), "image/jpeg");
  assert.equal(normalizeOriginalImageContentType("image/png"), "image/png");
  assert.equal(normalizeOriginalImageContentType("image/webp"), "image/webp");
});

test("normalizeOriginalImageContentType recognizes HEIC/HEIF MIME types", () => {
  assert.equal(normalizeOriginalImageContentType("image/heic"), "image/heic");
  assert.equal(normalizeOriginalImageContentType("image/heif"), "image/heif");
});

test("normalizeOriginalImageContentType maps heic-sequence/heif-sequence to base types", () => {
  assert.equal(normalizeOriginalImageContentType("image/heic-sequence"), "image/heic");
  assert.equal(normalizeOriginalImageContentType("image/heif-sequence"), "image/heif");
});

test("normalizeOriginalImageContentType falls back to filename extensions for HEIC/HEIF", () => {
  assert.equal(normalizeOriginalImageContentType("", "photo.heic"), "image/heic");
  assert.equal(normalizeOriginalImageContentType("", "photo.HEIC"), "image/heic");
  assert.equal(normalizeOriginalImageContentType("", "photo.heif"), "image/heif");
  assert.equal(normalizeOriginalImageContentType("", "photo.HEIF"), "image/heif");
});

test("normalizeOriginalImageContentType falls back to filename extensions for PNG/WebP", () => {
  assert.equal(normalizeOriginalImageContentType("", "photo.png"), "image/png");
  assert.equal(normalizeOriginalImageContentType("", "photo.PNG"), "image/png");
  assert.equal(normalizeOriginalImageContentType("", "photo.webp"), "image/webp");
  assert.equal(normalizeOriginalImageContentType("", "photo.WEBP"), "image/webp");
});

test("normalizeOriginalImageContentType defaults to image/jpeg for unknown", () => {
  assert.equal(normalizeOriginalImageContentType("application/octet-stream"), "image/jpeg");
  assert.equal(normalizeOriginalImageContentType(null), "image/jpeg");
  assert.equal(normalizeOriginalImageContentType(undefined), "image/jpeg");
  assert.equal(normalizeOriginalImageContentType(""), "image/jpeg");
});
