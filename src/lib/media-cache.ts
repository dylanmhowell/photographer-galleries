import { checkEdgeRateLimit, checkRateLimit, type RateLimitKvLike } from "./security";

// ── Types ────────────────────────────────────────────────────────────────────

export type MediaCacheKvLike = RateLimitKvLike & {
  delete?(key: string): Promise<void>;
};

export type CachedGalleryMediaPolicy = {
  id: string;
  studioId: string;
  status: "draft" | "active" | "archived";
  privacyMode: "standard" | "password" | "private";
  requireGuestEmail: boolean;
  allowWebDownload: boolean;
  allowFullResDownload: boolean;
  hasDownloadPin: boolean;
  clientVersion?: string;
  passwordVersion?: string | null;
  pinVersion?: string | null;
};

export type CachedPhotoMediaMeta = {
  id: string;
  r2KeyPrefix: string;
  mimeType: string;
  filename: string;
  hiddenByPhotographer: boolean;
  hiddenByClient: boolean;
};

export type CachedGalleryMediaBundle = {
  policy: CachedGalleryMediaPolicy;
  photosById: Record<string, CachedPhotoMediaMeta>;
};

// ── Constants ────────────────────────────────────────────────────────────────

export const MEDIA_CACHE_TTL_MS = 120_000;
export const MEDIA_CACHE_KV_TTL_SECONDS = 3600;
export const MEDIA_CACHE_MAX_KV_BYTES = 512_000;
export const MEDIA_THUMB_RATE_LIMIT = 1500;
export const MEDIA_THUMB_WINDOW_MS = 5 * 60 * 1000;
export const MEDIA_FULL_RATE_LIMIT = 80;
export const MEDIA_FULL_WINDOW_MS = 15 * 60 * 1000;

// ── In-memory caches ─────────────────────────────────────────────────────────

type CacheEntry<T> = { value: T; expiry: number };

const galleryCache = new Map<string, CacheEntry<CachedGalleryMediaBundle>>();
const adminCache = new Map<string, CacheEntry<string | null>>();
const galleryGeneration = new Map<string, number>();

const GALLERY_CACHE_MAX = 32;
const ADMIN_CACHE_MAX = 128;

const galleryInFlight = new Map<string, Promise<CachedGalleryMediaBundle | null>>();
const adminInFlight = new Map<string, Promise<string | null>>();

// ── Helpers ──────────────────────────────────────────────────────────────────

function evict<T>(
  map: Map<string, CacheEntry<T> | undefined>,
  max: number,
  now: number,
): void {
  for (const [k, entry] of map) {
    if (entry && entry.expiry <= now) map.delete(k);
  }
  if (map.size <= max) return;
  const keysToDelete = [...map.keys()].slice(0, map.size - max);
  for (const k of keysToDelete) map.delete(k);
}

export function mediaGalleryCacheKey(galleryId: string): string {
  return `media:gal:v2:${galleryId}`;
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * Get a gallery media bundle from the cache (memory → KV → loader).
 */
export async function getCachedGalleryMediaBundle(
  galleryId: string,
  kv: MediaCacheKvLike | null | undefined,
  loader: () => Promise<CachedGalleryMediaBundle | null>,
  now = Date.now(),
): Promise<CachedGalleryMediaBundle | null> {
  // Check in-memory cache
  const memEntry = galleryCache.get(galleryId);
  if (memEntry && memEntry.expiry > now) {
    return memEntry.value;
  }

  // Coalesce concurrent in-flight requests
  const existing = galleryInFlight.get(galleryId);
  if (existing) return existing;

  const startGen = galleryGeneration.get(galleryId) ?? 0;
  let promise: Promise<CachedGalleryMediaBundle | null> | null = null;
  promise = (async () => {
    try {
      // Try KV
      if (kv) {
        const key = mediaGalleryCacheKey(galleryId);
        try {
          const raw = await kv.get(key);
          if (raw) {
            const parsed = JSON.parse(raw) as CachedGalleryMediaBundle;
            if (parsed.policy && parsed.photosById) {
              if ((galleryGeneration.get(galleryId) ?? 0) === startGen) {
                galleryCache.set(galleryId, {
                  value: parsed,
                  expiry: now + MEDIA_CACHE_TTL_MS,
                });
                evict(galleryCache, GALLERY_CACHE_MAX, now);
              }
              return parsed;
            }
          }
        } catch {
          // KV read failed — fall through to loader
        }
      }

      // Loader
      const bundle = await loader();
      if (bundle && (galleryGeneration.get(galleryId) ?? 0) === startGen) {
        galleryCache.set(galleryId, { value: bundle, expiry: now + MEDIA_CACHE_TTL_MS });
        evict(galleryCache, GALLERY_CACHE_MAX, now);

        if (kv) {
          const serialized = JSON.stringify(bundle);
          if (serialized.length <= MEDIA_CACHE_MAX_KV_BYTES) {
            try {
              await kv.put(mediaGalleryCacheKey(galleryId), serialized, {
                expirationTtl: MEDIA_CACHE_KV_TTL_SECONDS,
              });
            } catch {
              // KV write failed — memory cache still has it
            }
          }
        }
      }
      return bundle;
    } finally {
      if (galleryInFlight.get(galleryId) === promise) {
        galleryInFlight.delete(galleryId);
      }
    }
  })();

  galleryInFlight.set(galleryId, promise);
  return promise;
}

/**
 * Invalidate a gallery's media cache entries (memory + KV).
 */
export async function invalidateGalleryMediaCache(
  galleryId: string,
  kv?: MediaCacheKvLike | null,
): Promise<void> {
  galleryGeneration.set(galleryId, (galleryGeneration.get(galleryId) ?? 0) + 1);
  galleryCache.delete(galleryId);
  galleryInFlight.delete(galleryId);

  if (kv?.delete) {
    try {
      await kv.delete(mediaGalleryCacheKey(galleryId));
    } catch {
      // KV delete failed — memory cache still cleaned
    }
  }
}

/**
 * Get an admin studio ID from cache (memory → loader).
 */
export async function getCachedAdminStudioId(
  cookieHash: string,
  loader: () => Promise<string | null>,
  now = Date.now(),
): Promise<string | null> {
  // Check in-memory cache
  const memEntry = adminCache.get(cookieHash);
  if (memEntry && memEntry.expiry > now) {
    return memEntry.value;
  }

  // Coalesce concurrent in-flight requests
  const existing = adminInFlight.get(cookieHash);
  if (existing) return existing;

  const promise = (async () => {
    try {
      const studioId = await loader();
      adminCache.set(cookieHash, { value: studioId, expiry: now + 30_000 });
      evict(adminCache, ADMIN_CACHE_MAX, now);
      return studioId;
    } finally {
      adminInFlight.delete(cookieHash);
    }
  })();

  adminInFlight.set(cookieHash, promise);
  return promise;
}

/**
 * Evict a signed-out admin cookie hash from the in-isolate media cache immediately.
 */
export function invalidateAdminStudioCache(cookieHash: string): void {
  adminCache.delete(cookieHash);
  adminInFlight.delete(cookieHash);
}

/**
 * Clear all in-memory caches and in-flight maps (test helper).
 */
export function clearMediaCachesForTest(): void {
  galleryCache.clear();
  adminCache.clear();
  galleryGeneration.clear();
  galleryInFlight.clear();
  adminInFlight.clear();
}

/**
 * Check media rate limits, enforcing stricter full/download limits via KV
 * and looser thumb/web limits without KV writes.
 */
export async function checkMediaRateLimit(
  opts: {
    kv?: RateLimitKvLike | null;
    galleryId: string;
    ip: string;
    variant: "thumb" | "web" | "full";
    isDownload: boolean;
  },
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  if (opts.variant === "full" || opts.isDownload) {
    return checkEdgeRateLimit(
      opts.kv,
      `media-full:${opts.galleryId}:${opts.ip}`,
      MEDIA_FULL_RATE_LIMIT,
      MEDIA_FULL_WINDOW_MS,
    );
  }

  return checkRateLimit(
    `media-view:${opts.galleryId}:${opts.ip}`,
    MEDIA_THUMB_RATE_LIMIT,
    MEDIA_THUMB_WINDOW_MS,
  );
}

/**
 * Build a Cache-Control header string for private media based on privacy mode
 * and request context.
 */
export function buildPrivateMediaCacheControl(
  opts: {
    privacyMode: "standard" | "password" | "private";
    requireGuestEmail: boolean;
    isDownload: boolean;
    variant: "thumb" | "web" | "full";
  },
): string {
  if (opts.isDownload || opts.privacyMode === "private" || opts.variant === "full") {
    return "private, no-store";
  }

  if (opts.privacyMode === "standard" && !opts.requireGuestEmail) {
    return "private, max-age=86400";
  }

  return "private, max-age=3600, must-revalidate";
}
