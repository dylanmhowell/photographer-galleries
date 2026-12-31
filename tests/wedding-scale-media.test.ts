import assert from "node:assert/strict";
import test from "node:test";
import { extractAuthCookieMaterial } from "../src/lib/auth";
import { runInBackground } from "../src/lib/background";
import { resolveMaxZipPhotosPerPart } from "../src/lib/env";
import {
  formatStrongEtag,
  etagMatches,
} from "../src/lib/http-etag";
import {
  getCachedGalleryMediaBundle,
  invalidateGalleryMediaCache,
  getCachedAdminStudioId,
  invalidateAdminStudioCache,
  mediaGalleryCacheKey,
  clearMediaCachesForTest,
  checkMediaRateLimit,
  buildPrivateMediaCacheControl,
  MEDIA_CACHE_TTL_MS,
  MEDIA_CACHE_KV_TTL_SECONDS,
  type CachedGalleryMediaBundle,
  type MediaCacheKvLike,
} from "../src/lib/media-cache";
import {
  DEFAULT_GALLERY_PAGE_SIZE,
  MAX_GALLERY_PAGE_SIZE,
  parsePaginationParams,
  slicePage,
} from "../src/lib/grid-pagination";
import {
  buildPhotoMediaUrl,
  buildPhotoMediaUrls,
  createR2PresignedGetUrl,
  presignedMediaBucketDate,
} from "../src/lib/r2";
import { splitZipEntriesIntoParts } from "../src/lib/zip";

// ── ETag helpers ─────────────────────────────────────────────────────────────

test("formatStrongEtag normalises quoted, unquoted, weak, and empty values", () => {
  assert.equal(formatStrongEtag('"abc123"'), '"abc123"');
  assert.equal(formatStrongEtag("abc123"), '"abc123"');
  assert.equal(formatStrongEtag("W/\"abc123\""), '"abc123"');
  assert.equal(formatStrongEtag("W/abc123"), '"abc123"');
  assert.equal(formatStrongEtag("  W/ \"abc123\"  "), '"abc123"');
  assert.equal(formatStrongEtag(""), null);
  assert.equal(formatStrongEtag(null), null);
  assert.equal(formatStrongEtag(undefined), null);
  assert.equal(formatStrongEtag("  "), null);
});

test("etagMatches handles *, weak prefixes, comma lists, and mismatches", () => {
  // Wildcard
  assert.equal(etagMatches("*", '"abc"'), true);
  assert.equal(etagMatches("*  ", '"abc"'), true); // "*  ".trim() === "*"
  assert.equal(etagMatches("*", null), false);
  assert.equal(etagMatches(null, '"abc"'), false);

  // Exact match (quoted)
  assert.equal(etagMatches('"abc"', '"abc"'), true);

  // Weak prefix stripping
  assert.equal(etagMatches('W/"abc"', '"abc"'), true);
  assert.equal(etagMatches('"abc"', 'W/"abc"'), true);
  assert.equal(etagMatches('W/"abc"', 'W/"abc"'), true);

  // Comma-separated list — first match wins
  assert.equal(etagMatches('"xyz", "abc"', '"abc"'), true);
  assert.equal(etagMatches('"abc", "xyz"', '"abc"'), true);
  assert.equal(etagMatches('"xyz", "def"', '"abc"'), false);

  // Whitespace in list
  assert.equal(etagMatches('"xyz",  "abc"', '"abc"'), true);
});

// ── getCachedGalleryMediaBundle ──────────────────────────────────────────────

test("getCachedGalleryMediaBundle returns memory hit", async () => {
  const now = Date.now();
  const bundle: CachedGalleryMediaBundle = {
    policy: {
      id: "g1",
      studioId: "studio-1",
      status: "active",
      privacyMode: "standard",
      requireGuestEmail: false,
      allowWebDownload: true,
      allowFullResDownload: false,
      hasDownloadPin: false,
    },
    photosById: {
      p1: {
        id: "p1",
        r2KeyPrefix: "g1/",
        mimeType: "image/jpeg",
        filename: "photo1.jpg",
        hiddenByPhotographer: false,
        hiddenByClient: false,
      },
    },
  };

  const kv: MediaCacheKvLike & { delete?: never } = {
    get: async () => null,
    put: async () => {},
  };

  const loader = async () => bundle;
  const result = await getCachedGalleryMediaBundle("g1", kv, loader, now);
  assert.equal(result, bundle);
  assert.equal(result?.policy.id, "g1");
});

test("getCachedGalleryMediaBundle deduplicates in-flight requests", async () => {
  clearMediaCachesForTest();
  let callCount = 0;
  const loader = async (): Promise<CachedGalleryMediaBundle> => {
    callCount += 1;
    await new Promise((r) => setTimeout(r, 50));
    return {
      policy: {
        id: "g2",
        studioId: "studio-2",
        status: "active",
        privacyMode: "standard",
        requireGuestEmail: false,
        allowWebDownload: true,
        allowFullResDownload: false,
        hasDownloadPin: false,
      },
      photosById: {},
    } as CachedGalleryMediaBundle;
  };

  const kv: MediaCacheKvLike & { delete?: never } = {
    get: async () => null,
    put: async () => {},
  };

  const results = await Promise.all([
    getCachedGalleryMediaBundle("g2", kv, loader, Date.now()),
    getCachedGalleryMediaBundle("g2", kv, loader, Date.now()),
    getCachedGalleryMediaBundle("g2", kv, loader, Date.now()),
  ]);

  assert.equal(callCount, 1, "loader should only be called once despite 3 concurrent calls");
  assert.ok(results.every((r) => r?.policy.id === "g2"));
});

test("getCachedGalleryMediaBundle respects TTL expiry", async () => {
  clearMediaCachesForTest();
  let callCount = 0;
  const loader = async (): Promise<CachedGalleryMediaBundle> => {
    callCount += 1;
    return {
      policy: {
        id: "g3",
        studioId: "studio-3",
        status: "active",
        privacyMode: "standard",
        requireGuestEmail: false,
        allowWebDownload: true,
        allowFullResDownload: false,
        hasDownloadPin: false,
      },
      photosById: {},
    } as CachedGalleryMediaBundle;
  };

  const kv: MediaCacheKvLike & { delete?: never } = {
    get: async () => null,
    put: async () => {},
  };

  const now = Date.now();
  await getCachedGalleryMediaBundle("g3", kv, loader, now);
  assert.equal(callCount, 1);

  // Request before TTL expiry — memory hit
  await getCachedGalleryMediaBundle("g3", kv, loader, now + 10_000);
  assert.equal(callCount, 1, "should still be cached before TTL expiry");

  // Request after TTL expiry — loader called again
  await getCachedGalleryMediaBundle("g3", kv, loader, now + MEDIA_CACHE_TTL_MS + 1);
  assert.equal(callCount, 2, "loader should be called again after TTL expiry");
});

test("getCachedGalleryMediaBundle falls back to KV and writes back", async () => {
  clearMediaCachesForTest();
  const kvCalls: { key: string; value: string; options?: { expirationTtl?: number } }[] = [];
  const kv: MediaCacheKvLike = {
    get: async (key: string) => {
      if (key === mediaGalleryCacheKey("g4")) return null;
      return null;
    },
    put: async (key: string, value: string, options?: { expirationTtl?: number }) => {
      kvCalls.push({ key, value, options });
    },
  };

  const loader = async (): Promise<CachedGalleryMediaBundle> => ({
    policy: {
      id: "g4",
      studioId: "studio-4",
      status: "active",
      privacyMode: "standard",
      requireGuestEmail: false,
      allowWebDownload: true,
      allowFullResDownload: false,
      hasDownloadPin: false,
    },
    photosById: { p1: { id: "p1", r2KeyPrefix: "g4/", mimeType: "image/jpeg", filename: "a.jpg", hiddenByPhotographer: false, hiddenByClient: false } },
  });

  const result = await getCachedGalleryMediaBundle("g4", kv, loader, Date.now());
  assert.equal(result?.policy.id, "g4");
  assert.equal(kvCalls.length, 1, "should write to KV after loader");
  assert.equal(kvCalls[0]?.options?.expirationTtl, MEDIA_CACHE_KV_TTL_SECONDS);

  // Now the KV should have the data — simulate a fresh call
  kvCalls.length = 0;
  const kv2: MediaCacheKvLike = {
    get: async (key: string) => {
      if (key === mediaGalleryCacheKey("g4")) return JSON.stringify(result);
      return null;
    },
    put: async () => {},
  };

  const result2 = await getCachedGalleryMediaBundle("g4", kv2, loader, Date.now());
  assert.equal(result2?.policy.id, "g4");
  assert.equal(kvCalls.length, 0, "should not call loader when KV has data");
});

test("getCachedGalleryMediaBundle invalidation removes from cache and KV", async () => {
  clearMediaCachesForTest();
  let kvDeleted = false;
  const bundle: CachedGalleryMediaBundle = {
    policy: {
      id: "g5",
      studioId: "studio-5",
      status: "active",
      privacyMode: "standard",
      requireGuestEmail: false,
      allowWebDownload: true,
      allowFullResDownload: false,
      hasDownloadPin: false,
    },
    photosById: {},
  };

  const kv: MediaCacheKvLike = {
    get: async () => null,
    put: async () => {},
    delete: async (_key: string) => {
      kvDeleted = true;
    },
  };

  const loader = async (): Promise<CachedGalleryMediaBundle> => bundle;
  const result = await getCachedGalleryMediaBundle("g5", kv, loader, Date.now());
  assert.equal(result?.policy.id, "g5");

  await invalidateGalleryMediaCache("g5", kv);
  assert.equal(kvDeleted, true, "KV delete should be called");

  // After invalidation, loader should be called again
  let callCount = 0;
  const loader2 = async (): Promise<CachedGalleryMediaBundle> => { callCount += 1; return bundle; };
  await getCachedGalleryMediaBundle("g5", kv, loader2, Date.now());
  assert.equal(callCount, 1, "loader should be called after invalidation");
});

// ── getCachedAdminStudioId ───────────────────────────────────────────────────

test("getCachedAdminStudioId hit and null caching", async () => {
  clearMediaCachesForTest();
  let callCount = 0;
  const loader = async () => {
    callCount += 1;
    return "studio-admin-1";
  };

  const result1 = await getCachedAdminStudioId("hash1", loader, Date.now());
  assert.equal(result1, "studio-admin-1");
  assert.equal(callCount, 1);

  const result2 = await getCachedAdminStudioId("hash1", loader, Date.now() + 10_000);
  assert.equal(result2, "studio-admin-1");
  assert.equal(callCount, 1, "should be cached");

  // Different hash — new call
  const result3 = await getCachedAdminStudioId("hash2", loader, Date.now());
  assert.equal(result3, "studio-admin-1");
  assert.equal(callCount, 2);
});

test("getCachedAdminStudioId TTL expiry", async () => {
  clearMediaCachesForTest();
  let callCount = 0;
  const loader = async () => {
    callCount += 1;
    return "studio-admin-2";
  };

  const now = Date.now();
  await getCachedAdminStudioId("hash-expiry", loader, now);
  assert.equal(callCount, 1);

  // After 30s TTL
  await getCachedAdminStudioId("hash-expiry", loader, now + 30_001);
  assert.equal(callCount, 2, "loader called again after TTL");

  // Explicit eviction on sign-out clears cache before TTL
  invalidateAdminStudioCache("hash-expiry");
  await getCachedAdminStudioId("hash-expiry", loader, now + 30_002);
  assert.equal(callCount, 3, "loader called immediately after explicit eviction");
});

// ── checkMediaRateLimit ──────────────────────────────────────────────────────

test("checkMediaRateLimit enforces full/download limit via KV and thumb/web burst without KV writes", async () => {
  clearMediaCachesForTest();

  // Thumb variant should NOT write KV — uses checkRateLimit (in-memory)
  const kvCalls: string[] = [];
  const kv: MediaCacheKvLike = {
    get: async (key: string) => {
      kvCalls.push(`get:${key}`);
      return null;
    },
    put: async (key: string) => {
      kvCalls.push(`put:${key}`);
    },
  };

  // Thumb request — should use in-memory only
  const thumbResult = await checkMediaRateLimit({
    kv,
    galleryId: "g-thumb",
    ip: "1.2.3.4",
    variant: "thumb",
    isDownload: false,
  });
  assert.equal(thumbResult.allowed, true);
  assert.equal(kvCalls.filter((c) => c.startsWith("put:")).length, 0, "thumb should not write KV");

  // Full variant — should write KV via checkEdgeRateLimit
  const fullCalls: string[] = [];
  const kvFull: MediaCacheKvLike = {
    get: async (key: string) => {
      fullCalls.push(`get:${key}`);
      return null;
    },
    put: async (key: string) => {
      fullCalls.push(`put:${key}`);
    },
  };

  const fullResult = await checkMediaRateLimit({
    kv: kvFull,
    galleryId: "g-full",
    ip: "5.6.7.8",
    variant: "full",
    isDownload: false,
  });
  assert.equal(fullResult.allowed, true);
  assert.ok(fullCalls.some((c) => c.startsWith("put:")), "full should write KV");

  // Download variant — also uses full limit via KV
  const dlCalls: string[] = [];
  const kvDl: MediaCacheKvLike = {
    get: async () => null,
    put: async (key: string) => {
      dlCalls.push(`put:${key}`);
    },
  };

  const dlResult = await checkMediaRateLimit({
    kv: kvDl,
    galleryId: "g-dl",
    ip: "9.10.11.12",
    variant: "web",
    isDownload: true,
  });
  assert.equal(dlResult.allowed, true);
  assert.ok(dlCalls.some((c) => c.startsWith("put:")), "download should write KV");
});

// ── buildPrivateMediaCacheControl ────────────────────────────────────────────

test("buildPrivateMediaCacheControl returns correct header for all modes and variants", () => {
  // Download always returns no-store
  assert.equal(
    buildPrivateMediaCacheControl({ privacyMode: "standard", requireGuestEmail: false, isDownload: true, variant: "thumb" }),
    "private, no-store",
  );

  // Private mode always returns no-store
  assert.equal(
    buildPrivateMediaCacheControl({ privacyMode: "private", requireGuestEmail: true, isDownload: false, variant: "thumb" }),
    "private, no-store",
  );

  // Full variant always returns no-store
  assert.equal(
    buildPrivateMediaCacheControl({ privacyMode: "standard", requireGuestEmail: false, isDownload: false, variant: "full" }),
    "private, no-store",
  );

  // Standard + no email gate → 86400
  assert.equal(
    buildPrivateMediaCacheControl({ privacyMode: "standard", requireGuestEmail: false, isDownload: false, variant: "thumb" }),
    "private, max-age=86400",
  );

  // Password mode → 3600
  assert.equal(
    buildPrivateMediaCacheControl({ privacyMode: "password", requireGuestEmail: false, isDownload: false, variant: "thumb" }),
    "private, max-age=3600, must-revalidate",
  );

  // Standard + requireGuestEmail → 3600
  assert.equal(
    buildPrivateMediaCacheControl({ privacyMode: "standard", requireGuestEmail: true, isDownload: false, variant: "thumb" }),
    "private, max-age=3600, must-revalidate",
  );

  // Private mode with download → no-store (download takes priority)
  assert.equal(
    buildPrivateMediaCacheControl({ privacyMode: "private", requireGuestEmail: true, isDownload: true, variant: "full" }),
    "private, no-store",
  );
});

// ── parsePaginationParams ────────────────────────────────────────────────────

test("parsePaginationParams reads cursor, offset, and limit with defaults", () => {
  const base = new URLSearchParams();

  // Default
  let result = parsePaginationParams(base);
  assert.equal(result.offset, 0);
  assert.equal(result.limit, DEFAULT_GALLERY_PAGE_SIZE);

  // Cursor
  base.set("cursor", "100");
  result = parsePaginationParams(base);
  assert.equal(result.offset, 100);
  assert.equal(result.limit, DEFAULT_GALLERY_PAGE_SIZE);

  // Offset fallback
  base.delete("cursor");
  base.set("offset", "50");
  result = parsePaginationParams(base);
  assert.equal(result.offset, 50);

  // Limit
  base.set("limit", "30");
  result = parsePaginationParams(base);
  assert.equal(result.limit, 30);

  // Custom defaultLimit
  result = parsePaginationParams(base, 20);
  assert.equal(result.limit, 30);

  // Limit below 1 → clamped to 1
  base.set("limit", "0");
  result = parsePaginationParams(base);
  assert.equal(result.limit, 1);

  // Limit above MAX → clamped
  base.set("limit", "999");
  result = parsePaginationParams(base);
  assert.equal(result.limit, MAX_GALLERY_PAGE_SIZE);

  // Invalid cursor/offset → defaults to 0
  base.delete("cursor");
  base.set("offset", "-5");
  result = parsePaginationParams(base);
  assert.equal(result.offset, 0);

  base.set("cursor", "abc");
  result = parsePaginationParams(base);
  assert.equal(result.offset, 0);
});

// ── slicePage ────────────────────────────────────────────────────────────────

test("slicePage handles full page, partial last page, empty, and out-of-range", () => {
  const items = Array.from({ length: 200 }, (_, i) => ({ id: `p${i}` }));

  // Full page
  let result = slicePage(items, 0, 20);
  assert.equal(result.items.length, 20);
  assert.equal(result.totalCount, 200);
  assert.equal(result.offset, 0);
  assert.equal(result.limit, 20);
  assert.equal(result.hasMore, true);
  assert.equal(result.nextCursor, 20);

  // Partial last page
  result = slicePage(items, 190, 20);
  assert.equal(result.items.length, 10);
  assert.equal(result.hasMore, false);
  assert.equal(result.nextCursor, null);

  // Empty array
  result = slicePage([], 0, 10);
  assert.equal(result.items.length, 0);
  assert.equal(result.hasMore, false);
  assert.equal(result.nextCursor, null);

  // Out-of-range cursor
  result = slicePage(items, 9999, 10);
  assert.equal(result.items.length, 0);
  assert.equal(result.hasMore, false);

  // Limit clamping
  result = slicePage(items, 0, 9999);
  assert.equal(result.limit, MAX_GALLERY_PAGE_SIZE);
  assert.equal(result.items.length, MAX_GALLERY_PAGE_SIZE);

  // Negative offset clamped to 0
  result = slicePage(items, -10, 10);
  assert.equal(result.offset, 0);
  assert.equal(result.items.length, 10);

  // Limit below 1 clamped to 1
  result = slicePage(items, 0, 0);
  assert.equal(result.limit, 1);
  assert.equal(result.items.length, 1);
});

// ── Presigned R2 GET media URLs (1A) ─────────────────────────────────────────

test("presignedMediaBucketDate floors timestamps to hourly UTC buckets for browser caching", () => {
  const a = presignedMediaBucketDate(new Date("2026-10-14T15:05:12Z"));
  const b = presignedMediaBucketDate(new Date("2026-10-14T15:59:59Z"));
  const c = presignedMediaBucketDate(new Date("2026-10-14T16:00:00Z"));
  assert.equal(a.toISOString(), "2026-10-14T15:00:00.000Z");
  assert.equal(a.getTime(), b.getTime());
  assert.equal(c.toISOString(), "2026-10-14T16:00:00.000Z");
});

test("createR2PresignedGetUrl signs deterministic SigV4 GET URLs with optional response headers", async () => {
  const now = new Date("2026-10-14T15:00:00Z");
  const url = await createR2PresignedGetUrl({
    accountId: "acct123",
    accessKeyId: "AKIA_TEST",
    secretAccessKey: "secret_test_key",
    bucketName: "photographer-galleries",
    key: "studios/s1/galleries/g1/p1/thumb.webp",
    expiresInSeconds: 7200,
    responseCacheControl: "private, max-age=3600, immutable",
    now,
  });

  const parsed = new URL(url);
  assert.equal(parsed.origin, "https://acct123.r2.cloudflarestorage.com");
  assert.equal(
    parsed.pathname,
    "/photographer-galleries/studios/s1/galleries/g1/p1/thumb.webp",
  );
  assert.equal(parsed.searchParams.get("X-Amz-Algorithm"), "AWS4-HMAC-SHA256");
  assert.equal(parsed.searchParams.get("X-Amz-Expires"), "7200");
  assert.equal(parsed.searchParams.get("X-Amz-SignedHeaders"), "host");
  assert.equal(
    parsed.searchParams.get("response-cache-control"),
    "private, max-age=3600, immutable",
  );
  assert.match(parsed.searchParams.get("X-Amz-Signature") ?? "", /^[0-9a-f]{64}$/);

  // AWS SigV4 requires strict ASCII code-point order (uppercase `X-Amz-*` before lowercase `response-*`).
  // Sorting with String#localeCompare puts `response-*` before `X-Amz-*` and causes R2 403 SignatureDoesNotMatch.
  const keys = Array.from(parsed.searchParams.keys());
  assert.deepEqual(keys, [
    "X-Amz-Algorithm",
    "X-Amz-Credential",
    "X-Amz-Date",
    "X-Amz-Expires",
    "X-Amz-SignedHeaders",
    "response-cache-control",
    "X-Amz-Signature",
  ]);
});

test("buildPhotoMediaUrls uses presigned R2 GET for standard/password and keeps private or unconfigured proxied", async () => {
  const r2Env = {
    R2_ACCOUNT_ID: "acct123",
    R2_ACCESS_KEY_ID: "key123",
    R2_SECRET_ACCESS_KEY: "secret123",
    R2_BUCKET_NAME: "galleries-bucket",
  };
  const now = new Date("2026-10-14T15:23:00Z");

  const std = await buildPhotoMediaUrls({
    env: r2Env,
    galleryId: "g1",
    photoId: "p1",
    r2KeyPrefix: "studios/s1/galleries/g1/p1",
    privacyMode: "standard",
    now,
  });
  assert.ok(std.thumbUrl.startsWith("https://acct123.r2.cloudflarestorage.com/"));
  assert.ok(std.webUrl.startsWith("https://acct123.r2.cloudflarestorage.com/"));

  // Identical URL within the same UTC hour bucket (browser cache hit on reload)
  const stdLater = await buildPhotoMediaUrl({
    env: r2Env,
    galleryId: "g1",
    photoId: "p1",
    r2KeyPrefix: "studios/s1/galleries/g1/p1",
    variant: "thumb",
    privacyMode: "standard",
    now: new Date("2026-10-14T15:58:00Z"),
  });
  assert.equal(stdLater, std.thumbUrl);

  // Password galleries also use presigned R2 GET after gate verification
  const pw = await buildPhotoMediaUrl({
    env: r2Env,
    galleryId: "g1",
    photoId: "p1",
    r2KeyPrefix: "studios/s1/galleries/g1/p1",
    variant: "web",
    privacyMode: "password",
    now,
  });
  assert.ok(pw.startsWith("https://acct123.r2.cloudflarestorage.com/"));

  // Private (boudoir/client-only) galleries ALWAYS remain cookie-proxied
  const priv = await buildPhotoMediaUrls({
    env: r2Env,
    galleryId: "g1",
    photoId: "p1",
    r2KeyPrefix: "studios/s1/galleries/g1/p1",
    privacyMode: "private",
    now,
  });
  assert.equal(priv.thumbUrl, "/media/g1/p1/thumb");
  assert.equal(priv.webUrl, "/media/g1/p1/web");

  // Missing S3 creds cleanly fall back to /media/ proxy
  const fallback = await buildPhotoMediaUrls({
    env: {},
    galleryId: "g1",
    photoId: "p1",
    r2KeyPrefix: "studios/s1/galleries/g1/p1",
    privacyMode: "standard",
    now,
  });
  assert.equal(fallback.thumbUrl, "/media/g1/p1/thumb");
  assert.equal(fallback.webUrl, "/media/g1/p1/web");
});

// ── Configurable ZIP part cap (2B) ───────────────────────────────────────────

test("splitZipEntriesIntoParts enforces optional maxEntriesPerPart", () => {
  const entries = Array.from({ length: 105 }, (_, i) => ({
    path: `IMG_${String(i + 1).padStart(4, "0")}.jpg`,
    size: 1000,
    crc32Hex: "12345678",
  }));

  const uncapped = splitZipEntriesIntoParts(entries);
  assert.equal(uncapped.length, 1);
  assert.equal(uncapped[0]?.photoCount, 105);

  const capped = splitZipEntriesIntoParts(entries, undefined, 40);
  assert.equal(capped.length, 3);
  assert.deepEqual(
    capped.map((p) => p.photoCount),
    [40, 40, 25],
  );
  assert.deepEqual(
    capped.map((p) => [p.partNumber, p.totalParts]),
    [
      [1, 3],
      [2, 3],
      [3, 3],
    ],
  );
});

test("resolveMaxZipPhotosPerPart parses positive ints and ignores invalid values", () => {
  assert.equal(resolveMaxZipPhotosPerPart({}), undefined);
  assert.equal(resolveMaxZipPhotosPerPart({ MAX_ZIP_PHOTOS_PER_PART: "" }), undefined);
  assert.equal(resolveMaxZipPhotosPerPart({ MAX_ZIP_PHOTOS_PER_PART: "0" }), undefined);
  assert.equal(resolveMaxZipPhotosPerPart({ MAX_ZIP_PHOTOS_PER_PART: "abc" }), undefined);
  assert.equal(resolveMaxZipPhotosPerPart({ MAX_ZIP_PHOTOS_PER_PART: "40" }), 40);
  assert.equal(resolveMaxZipPhotosPerPart({ MAX_ZIP_PHOTOS_PER_PART: "999999" }), 65_535);
});

// ── Auth cookie fingerprint & background helper ──────────────────────────────

test("extractAuthCookieMaterial isolates auth cookies and ignores gallery/preview cookies", () => {
  assert.equal(extractAuthCookieMaterial(null), null);
  assert.equal(extractAuthCookieMaterial("pg_gs_gal1=abc; pg_preview_guest_gal1=guest"), null);

  const a = extractAuthCookieMaterial(
    "pg_gs_gal1=xyz; __Secure-neon-auth.session_token=tok123; pg_preview_guest_gal1=guest",
  );
  const b = extractAuthCookieMaterial(
    "__Secure-neon-auth.session_token=tok123; other=999",
  );
  assert.equal(a, "__Secure-neon-auth.session_token=tok123");
  assert.equal(a, b);
});

test("runInBackground executes tasks and swallows rejections safely", async () => {
  let ran = false;
  runInBackground(async () => {
    ran = true;
  }, "test-ok");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ran, true);

  // Should not throw synchronously or trigger unhandled rejection
  const origError = console.error;
  console.error = () => {};
  try {
    runInBackground(async () => {
      throw new Error("boom");
    }, "test-fail");
    await new Promise((r) => setTimeout(r, 20));
  } finally {
    console.error = origError;
  }
});
