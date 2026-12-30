import type { AppEnv } from "./env";
import { sha256Hex, timingSafeEqual } from "./security";

export type PhotoVariant = "thumb" | "web" | "full";

export function photoObjectKey(
  r2KeyPrefix: string,
  variant: PhotoVariant,
): string {
  if (variant === "thumb") return `${r2KeyPrefix}/thumb.webp`;
  if (variant === "web") return `${r2KeyPrefix}/web.jpg`;
  return `${r2KeyPrefix}/full.jpg`;
}

export function photoVariantContentType(variant: PhotoVariant): string {
  return variant === "thumb" ? "image/webp" : "image/jpeg";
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

async function hmacSha256Raw(
  key: Uint8Array | string,
  data: string,
): Promise<Uint8Array> {
  const keyBytes =
    typeof key === "string" ? new TextEncoder().encode(key) : key;
  const keyBuffer = new ArrayBuffer(keyBytes.byteLength);
  new Uint8Array(keyBuffer).set(keyBytes);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBuffer,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    new TextEncoder().encode(data),
  );
  return new Uint8Array(sig);
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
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
  queryParams.sort(([a], [b]) => a.localeCompare(b));

  const canonicalQuery = queryParams
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join("&");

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

  const kDate = await hmacSha256Raw(`AWS4${opts.secretAccessKey}`, dateStamp);
  const kRegion = await hmacSha256Raw(kDate, region);
  const kService = await hmacSha256Raw(kRegion, service);
  const kSigning = await hmacSha256Raw(kService, "aws4_request");
  const signature = toHex(await hmacSha256Raw(kSigning, stringToSign));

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
