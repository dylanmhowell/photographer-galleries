import type { AppEnv } from "./env";
import {
  DEFAULT_FETCH_TIMEOUT_MS,
  fetchWithTimeout,
  sha256Hex,
  timingSafeEqual,
} from "./security";

export type PhotoVariant = "thumb" | "web" | "full";

export const ORIGINAL_IMAGE_CONTENT_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
] as const;

export type OriginalImageContentType =
  (typeof ORIGINAL_IMAGE_CONTENT_TYPES)[number];

const ORIGINAL_IMAGE_CONTENT_TYPE_SET = new Set<string>(
  ORIGINAL_IMAGE_CONTENT_TYPES,
);

export function normalizeOriginalImageContentType(
  raw: string | null | undefined,
  filename?: string | null,
): OriginalImageContentType {
  const value = raw?.trim().toLowerCase() ?? "";
  if (ORIGINAL_IMAGE_CONTENT_TYPE_SET.has(value)) {
    return value as OriginalImageContentType;
  }
  if (value === "image/heic-sequence") return "image/heic";
  if (value === "image/heif-sequence") return "image/heif";
  const name = filename?.trim() ?? "";
  if (/\.png$/i.test(name)) return "image/png";
  if (/\.webp$/i.test(name)) return "image/webp";
  if (/\.heic$/i.test(name)) return "image/heic";
  if (/\.heif$/i.test(name)) return "image/heif";
  return "image/jpeg";
}

export function photoObjectKey(
  r2KeyPrefix: string,
  variant: PhotoVariant,
): string {
  if (variant === "thumb") return `${r2KeyPrefix}/thumb.webp`;
  if (variant === "web") return `${r2KeyPrefix}/web.jpg`;
  // Keep the historical `full.jpg` object key so existing galleries keep working.
  return `${r2KeyPrefix}/full.jpg`;
}

export function photoVariantContentType(
  variant: PhotoVariant,
  originalMimeType?: string | null,
): string {
  if (variant === "thumb") return "image/webp";
  if (variant === "web") return "image/jpeg";
  return normalizeOriginalImageContentType(originalMimeType);
}

export function maxUploadBytesForObjectKey(key: string): number {
  if (key.endsWith("/thumb.webp")) return 10_000_000;
  if (key.endsWith("/web.jpg")) return 50_000_000;
  return 200_000_000;
}

export function buildPhotoKeyPrefix(
  studioId: string,
  galleryId: string,
  photoId: string,
): string {
  return `studios/${studioId}/galleries/${galleryId}/${photoId}`;
}

export function hasPresignedR2Config(
  env: Pick<
    AppEnv,
    "R2_ACCOUNT_ID" | "R2_ACCESS_KEY_ID" | "R2_SECRET_ACCESS_KEY" | "R2_BUCKET_NAME"
  >,
): boolean {
  return Boolean(
    env.R2_ACCOUNT_ID?.trim() &&
      env.R2_ACCESS_KEY_ID?.trim() &&
      env.R2_SECRET_ACCESS_KEY?.trim() &&
      env.R2_BUCKET_NAME?.trim(),
  );
}

function compareAsciiCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeObjectPath(key: string): string {
  return key
    .split("/")
    .map((segment) => encodeRfc3986(segment))
    .join("/");
}

async function importHmacKey(
  key: Uint8Array | string,
): Promise<CryptoKey> {
  const keyBytes =
    typeof key === "string" ? new TextEncoder().encode(key) : key;
  const keyBuffer = new ArrayBuffer(keyBytes.byteLength);
  new Uint8Array(keyBuffer).set(keyBytes);
  return crypto.subtle.importKey(
    "raw",
    keyBuffer,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

async function hmacSha256Raw(
  key: Uint8Array | string | CryptoKey,
  data: string,
): Promise<Uint8Array> {
  const cryptoKey =
    key instanceof CryptoKey ? key : await importHmacKey(key);
  const sig = await crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    new TextEncoder().encode(data),
  );
  return new Uint8Array(sig);
}

const sigV4SigningKeyCache = new Map<string, Promise<CryptoKey>>();

function getR2SigningKey(
  secretAccessKey: string,
  dateStamp: string,
): Promise<CryptoKey> {
  const cacheKey = `${dateStamp}:${secretAccessKey}`;
  let cached = sigV4SigningKeyCache.get(cacheKey);
  if (!cached) {
    if (sigV4SigningKeyCache.size >= 8) sigV4SigningKeyCache.clear();
    cached = (async () => {
      const kDate = await hmacSha256Raw(`AWS4${secretAccessKey}`, dateStamp);
      const kRegion = await hmacSha256Raw(kDate, "auto");
      const kService = await hmacSha256Raw(kRegion, "s3");
      const kSigning = await hmacSha256Raw(kService, "aws4_request");
      return importHmacKey(kSigning);
    })();
    sigV4SigningKeyCache.set(cacheKey, cached);
  }
  return cached;
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const PRESIGNED_GET_BUCKET_SECONDS = 3600;
export const PRESIGNED_GET_TTL_SECONDS = 7200;

/**
 * Floor `now` to a fixed UTC bucket boundary (default 1 hour) so presigned R2 GET
 * URLs stay identical across reloads within the bucket window and hit browser cache.
 */
export function presignedMediaBucketDate(
  now: Date = new Date(),
  bucketSeconds = PRESIGNED_GET_BUCKET_SECONDS,
): Date {
  const stepMs = Math.max(60, Math.floor(bucketSeconds)) * 1000;
  return new Date(Math.floor(now.getTime() / stepMs) * stepMs);
}

/**
 * Pure Web Crypto AWS SigV4 presigned GET URL generator for Cloudflare R2.
 * Allows browsers to fetch private R2 media directly without invoking the Worker.
 */
export async function createR2PresignedGetUrl(opts: {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  key: string;
  expiresInSeconds?: number;
  responseContentDisposition?: string;
  responseCacheControl?: string;
  now?: Date;
}): Promise<string> {
  const expires = Math.max(
    60,
    Math.min(86_400, opts.expiresInSeconds ?? PRESIGNED_GET_TTL_SECONDS),
  );
  const now = opts.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const region = "auto";
  const service = "s3";
  const host = `${opts.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${encodeRfc3986(opts.bucketName)}/${encodeObjectPath(opts.key)}`;
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

  const queryParams: [string, string][] = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${opts.accessKeyId}/${credentialScope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expires)],
    ["X-Amz-SignedHeaders", "host"],
  ];
  if (opts.responseContentDisposition) {
    queryParams.push([
      "response-content-disposition",
      opts.responseContentDisposition,
    ]);
  }
  if (opts.responseCacheControl) {
    queryParams.push(["response-cache-control", opts.responseCacheControl]);
  }
  const encodedParams: [string, string][] = queryParams
    .map(([k, v]): [string, string] => [encodeRfc3986(k), encodeRfc3986(v)])
    .sort(([ka, va], [kb, vb]) =>
      compareAsciiCodePoint(ka, kb) || compareAsciiCodePoint(va, vb),
    );

  const canonicalQuery = encodedParams.map(([k, v]) => `${k}=${v}`).join("&");

  const canonicalHeaders = `host:${host}\n`;
  const canonicalRequest = [
    "GET",
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const canonicalRequestHash = await sha256Hex(canonicalRequest);
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    canonicalRequestHash,
  ].join("\n");

  const signingKey = await getR2SigningKey(opts.secretAccessKey, dateStamp);
  const signature = toHex(await hmacSha256Raw(signingKey, stringToSign));

  return `https://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

export function canUseDirectPresignedMedia(
  env: Pick<
    AppEnv,
    "R2_ACCOUNT_ID" | "R2_ACCESS_KEY_ID" | "R2_SECRET_ACCESS_KEY" | "R2_BUCKET_NAME"
  >,
  privacyMode: "standard" | "password" | "private",
): boolean {
  return privacyMode !== "private" && hasPresignedR2Config(env);
}

/**
 * Resolve a photo's `thumb` or `web` delivery URL:
 * - For `standard` and `password` galleries when R2 S3 credentials are configured,
 *   returns a time-bucketed presigned R2 GET URL (0 Worker requests per image).
 * - For `private` galleries or zero-config setups without S3 credentials,
 *   falls back to the cookie-gated Worker proxy `/media/<galleryId>/<photoId>/<variant>`.
 */
export async function buildPhotoMediaUrl(opts: {
  env: Pick<
    AppEnv,
    "R2_ACCOUNT_ID" | "R2_ACCESS_KEY_ID" | "R2_SECRET_ACCESS_KEY" | "R2_BUCKET_NAME"
  >;
  galleryId: string;
  photoId: string;
  r2KeyPrefix: string;
  variant: "thumb" | "web";
  privacyMode: "standard" | "password" | "private";
  now?: Date;
}): Promise<string> {
  if (!canUseDirectPresignedMedia(opts.env, opts.privacyMode)) {
    return `/media/${encodeURIComponent(opts.galleryId)}/${encodeURIComponent(opts.photoId)}/${opts.variant}`;
  }
  const bucketNow = presignedMediaBucketDate(opts.now);
  return createR2PresignedGetUrl({
    accountId: opts.env.R2_ACCOUNT_ID!.trim(),
    accessKeyId: opts.env.R2_ACCESS_KEY_ID!.trim(),
    secretAccessKey: opts.env.R2_SECRET_ACCESS_KEY!.trim(),
    bucketName: opts.env.R2_BUCKET_NAME!.trim(),
    key: photoObjectKey(opts.r2KeyPrefix, opts.variant),
    expiresInSeconds: PRESIGNED_GET_TTL_SECONDS,
    responseCacheControl: "private, max-age=3600, immutable",
    now: bucketNow,
  });
}

export async function buildPhotoMediaUrls(opts: {
  env: Pick<
    AppEnv,
    "R2_ACCOUNT_ID" | "R2_ACCESS_KEY_ID" | "R2_SECRET_ACCESS_KEY" | "R2_BUCKET_NAME"
  >;
  galleryId: string;
  photoId: string;
  r2KeyPrefix: string;
  privacyMode: "standard" | "password" | "private";
  now?: Date;
}): Promise<{ thumbUrl: string; webUrl: string }> {
  const [thumbUrl, webUrl] = await Promise.all([
    buildPhotoMediaUrl({ ...opts, variant: "thumb" }),
    buildPhotoMediaUrl({ ...opts, variant: "web" }),
  ]);
  return { thumbUrl, webUrl };
}

/**
 * Pure Web Crypto AWS SigV4 presigned PUT URL generator for Cloudflare R2.
 * Zero external SDK dependencies — works identically in Cloudflare Workers and Node.
 */
export async function createR2PresignedPutUrl(opts: {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  key: string;
  contentType: string;
  expiresInSeconds?: number;
  now?: Date;
}): Promise<string> {
  const expires = Math.max(60, Math.min(3600, opts.expiresInSeconds ?? 900));
  const now = opts.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const region = "auto";
  const service = "s3";
  const host = `${opts.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${encodeRfc3986(opts.bucketName)}/${encodeObjectPath(opts.key)}`;
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

  const queryParams: [string, string][] = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${opts.accessKeyId}/${credentialScope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expires)],
    ["X-Amz-SignedHeaders", "content-type;host"],
  ];
  const encodedParams: [string, string][] = queryParams
    .map(([k, v]): [string, string] => [encodeRfc3986(k), encodeRfc3986(v)])
    .sort(([ka, va], [kb, vb]) =>
      compareAsciiCodePoint(ka, kb) || compareAsciiCodePoint(va, vb),
    );

  const canonicalQuery = encodedParams.map(([k, v]) => `${k}=${v}`).join("&");

  const canonicalHeaders = `content-type:${opts.contentType}\nhost:${host}\n`;
  const canonicalRequest = [
    "PUT",
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    "content-type;host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const canonicalRequestHash = await sha256Hex(canonicalRequest);
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    canonicalRequestHash,
  ].join("\n");

  const signingKey = await getR2SigningKey(opts.secretAccessKey, dateStamp);
  const signature = toHex(await hmacSha256Raw(signingKey, stringToSign));

  return `https://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

/**
 * Signed token for the zero-config Worker R2 binding upload fallback
 * (`PUT /api/galleries/:id/uploads/object`).
 */
export async function signWorkerUploadToken(opts: {
  galleryId: string;
  key: string;
  contentType: string;
  exp: number;
  secret: string;
}): Promise<string> {
  const message = `${opts.galleryId}|${opts.key}|${opts.contentType}|${opts.exp}`;
  return toHex(await hmacSha256Raw(opts.secret, message));
}

export async function verifyWorkerUploadToken(opts: {
  galleryId: string;
  key: string;
  contentType: string;
  exp: number;
  sig: string;
  secret: string;
}): Promise<boolean> {
  if (!opts.sig || opts.exp <= Math.floor(Date.now() / 1000)) {
    return false;
  }
  const expected = await signWorkerUploadToken(opts);
  return timingSafeEqual(opts.sig, expected);
}

export type DbStorageClass = "standard" | "infrequent_access";
export type R2S3StorageClass = "STANDARD" | "STANDARD_IA";

const EMPTY_PAYLOAD_SHA256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

export function dbStorageClassToS3Header(
  storageClass: DbStorageClass,
): R2S3StorageClass {
  return storageClass === "infrequent_access" ? "STANDARD_IA" : "STANDARD";
}

/**
 * Pure Web Crypto AWS SigV4 S3 CopyObject request builder for transitioning
 * an existing Cloudflare R2 object between STANDARD and STANDARD_IA in-place.
 */
export async function createR2CopyStorageClassRequest(opts: {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  key: string;
  storageClass: R2S3StorageClass;
  now?: Date;
}): Promise<{
  url: string;
  method: "PUT";
  headers: Record<string, string>;
}> {
  const now = opts.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const region = "auto";
  const service = "s3";
  const host = `${opts.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${encodeRfc3986(opts.bucketName)}/${encodeObjectPath(opts.key)}`;
  const copySource = canonicalUri;
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

  const signedHeaderPairs: [string, string][] = [
    ["host", host],
    ["x-amz-content-sha256", EMPTY_PAYLOAD_SHA256],
    ["x-amz-copy-source", copySource],
    ["x-amz-date", amzDate],
    ["x-amz-metadata-directive", "COPY"],
    ["x-amz-storage-class", opts.storageClass],
  ];
  signedHeaderPairs.sort(([a], [b]) => compareAsciiCodePoint(a, b));

  const canonicalHeaders = signedHeaderPairs
    .map(([k, v]) => `${k}:${v}\n`)
    .join("");
  const signedHeaders = signedHeaderPairs.map(([k]) => k).join(";");

  const canonicalRequest = [
    "PUT",
    canonicalUri,
    "",
    canonicalHeaders,
    signedHeaders,
    EMPTY_PAYLOAD_SHA256,
  ].join("\n");

  const canonicalRequestHash = await sha256Hex(canonicalRequest);
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    canonicalRequestHash,
  ].join("\n");

  const kDate = await hmacSha256Raw(`AWS4${opts.secretAccessKey}`, dateStamp);
  const kRegion = await hmacSha256Raw(kDate, region);
  const kService = await hmacSha256Raw(kRegion, service);
  const kSigning = await hmacSha256Raw(kService, "aws4_request");
  const signature = toHex(await hmacSha256Raw(kSigning, stringToSign));

  const authorization = `AWS4-HMAC-SHA256 Credential=${opts.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    url: `https://${host}${canonicalUri}`,
    method: "PUT",
    headers: {
      Authorization: authorization,
      "x-amz-content-sha256": EMPTY_PAYLOAD_SHA256,
      "x-amz-copy-source": copySource,
      "x-amz-date": amzDate,
      "x-amz-metadata-directive": "COPY",
      "x-amz-storage-class": opts.storageClass,
    },
  };
}

export async function setR2ObjectStorageClass(opts: {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  key: string;
  storageClass: R2S3StorageClass;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; status: number; error?: string }> {
  const req = await createR2CopyStorageClassRequest(opts);

  try {
    const res = await fetchWithTimeout(
      req.url,
      {
        method: req.method,
        headers: req.headers,
      },
      DEFAULT_FETCH_TIMEOUT_MS,
      opts.fetchImpl,
    );
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return {
        ok: false,
        status: res.status,
        error: body.slice(0, 200) || `HTTP ${res.status}`,
      };
    }
    return { ok: true, status: res.status };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : "Network error",
    };
  }
}

export type R2StorageTransitionResult = {
  configured: boolean;
  targetClass: DbStorageClass;
  attempted: number;
  succeeded: number;
  failed: number;
  skipped: number;
};

const ALL_VARIANTS: readonly PhotoVariant[] = ["thumb", "web", "full"];

/**
 * Transition all photo variants (`thumb`, `web`, `full`) for a gallery between
 * R2 `STANDARD` and `STANDARD_IA` using bounded concurrency.
 * Gracefully reports `configured: false` / `skipped` when S3 credentials are unset.
 */
export async function transitionGalleryR2StorageClass(opts: {
  env: Pick<
    AppEnv,
    "R2_ACCOUNT_ID" | "R2_ACCESS_KEY_ID" | "R2_SECRET_ACCESS_KEY" | "R2_BUCKET_NAME"
  >;
  photoKeyPrefixes: readonly string[];
  targetClass: DbStorageClass;
  concurrency?: number;
  fetchImpl?: typeof fetch;
}): Promise<R2StorageTransitionResult> {
  const keys: string[] = [];
  for (const prefix of opts.photoKeyPrefixes) {
    for (const variant of ALL_VARIANTS) {
      keys.push(photoObjectKey(prefix, variant));
    }
  }

  if (!hasPresignedR2Config(opts.env)) {
    return {
      configured: false,
      targetClass: opts.targetClass,
      attempted: 0,
      succeeded: 0,
      failed: 0,
      skipped: keys.length,
    };
  }

  if (keys.length === 0) {
    return {
      configured: true,
      targetClass: opts.targetClass,
      attempted: 0,
      succeeded: 0,
      failed: 0,
      skipped: 0,
    };
  }

  const s3StorageClass = dbStorageClassToS3Header(opts.targetClass);
  // Cloudflare Workers allows at most 6 simultaneous outgoing connections per invocation.
  const concurrency = Math.max(1, Math.min(6, opts.concurrency ?? 6));
  let cursor = 0;
  let succeeded = 0;
  let failed = 0;

  async function worker() {
    while (cursor < keys.length) {
      const key = keys[cursor++]!;
      const result = await setR2ObjectStorageClass({
        accountId: opts.env.R2_ACCOUNT_ID!.trim(),
        accessKeyId: opts.env.R2_ACCESS_KEY_ID!.trim(),
        secretAccessKey: opts.env.R2_SECRET_ACCESS_KEY!.trim(),
        bucketName: opts.env.R2_BUCKET_NAME!.trim(),
        key,
        storageClass: s3StorageClass,
        fetchImpl: opts.fetchImpl,
      });
      if (result.ok) {
        succeeded += 1;
      } else {
        failed += 1;
        console.error(
          `R2 storage-class transition failed for ${key} -> ${s3StorageClass}:`,
          result.status,
          result.error,
        );
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, keys.length) }, () => worker()),
  );

  return {
    configured: true,
    targetClass: opts.targetClass,
    attempted: keys.length,
    succeeded,
    failed,
    skipped: 0,
  };
}
