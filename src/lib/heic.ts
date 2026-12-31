/** Shared HEIC/HEIF detection and upload filename helpers (browser + CLI). */

const HEIC_MIME_TYPES = new Set([
  "image/heic",
  "image/heif",
  "image/heic-sequence",
  "image/heif-sequence",
]);

const STANDARD_IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

const HEIC_EXT_RE = /\.(?:heic|heif)$/i;
const STANDARD_EXT_RE = /\.(?:jpe?g|png|webp)$/i;

export type UploadFileLike = {
  name?: string | null;
  type?: string | null;
};

export function isHeicFile(file: UploadFileLike): boolean {
  const mime = file.type?.trim().toLowerCase() ?? "";
  if (HEIC_MIME_TYPES.has(mime)) return true;
  const name = file.name?.trim() ?? "";
  return HEIC_EXT_RE.test(name);
}

export function isSupportedUploadImage(file: UploadFileLike): boolean {
  const mime = file.type?.trim().toLowerCase() ?? "";
  if (STANDARD_IMAGE_MIME_TYPES.has(mime) || HEIC_MIME_TYPES.has(mime)) {
    return true;
  }
  const name = file.name?.trim() ?? "";
  return STANDARD_EXT_RE.test(name) || HEIC_EXT_RE.test(name);
}

/**
 * When a `.heic` / `.heif` photo is transcoded to JPEG during ingest, rewrite the
 * extension to `.jpg` so downloaded originals open reliably across browsers and Lightroom.
 */
export function replaceHeicExtensionWithJpg(filename: string): string {
  const trimmed = filename.trim();
  if (!HEIC_EXT_RE.test(trimmed)) return trimmed;
  return trimmed.replace(HEIC_EXT_RE, ".jpg");
}
