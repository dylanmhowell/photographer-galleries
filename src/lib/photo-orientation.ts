export type PhotoOrientation = "portrait" | "landscape" | "square";

export type PhotoOrientationFilter = "all" | PhotoOrientation;

export type ThumbnailFitMode = "fill" | "fit";

export type PhotoOrientationCounts = {
  all: number;
  portrait: number;
  landscape: number;
  square: number;
};

/** Tolerance band around 1:1 treated as square (matches auto-layout orientation logic). */
const SQUARE_RATIO_TOLERANCE = 1.05;

export const THUMB_FIT_STORAGE_KEY = "pg_editor_thumb_fit";

export const EDITOR_CLEAN_MODE_STORAGE_KEY = "pg_editor_clean_mode";

/**
 * Classify a photo's orientation from its stored pixel dimensions.
 * Photos within 5% of a 1:1 aspect ratio are classified as `square`.
 */
export function getPhotoOrientation(
  width: number,
  height: number,
): PhotoOrientation {
  const w = Math.max(1, Number.isFinite(width) && width > 0 ? width : 1);
  const h = Math.max(1, Number.isFinite(height) && height > 0 ? height : 1);
  if (h > w * SQUARE_RATIO_TOLERANCE) return "portrait";
  if (w > h * SQUARE_RATIO_TOLERANCE) return "landscape";
  return "square";
}

export function normalizeOrientationFilter(
  raw: string | null | undefined,
): PhotoOrientationFilter {
  const value = raw?.trim().toLowerCase();
  if (value === "portrait" || value === "landscape" || value === "square") {
    return value;
  }
  return "all";
}

export function normalizeThumbnailFitMode(
  raw: string | null | undefined,
): ThumbnailFitMode {
  return raw?.trim().toLowerCase() === "fit" ? "fit" : "fill";
}

export function normalizeEditorCleanMode(
  raw: string | null | undefined,
): boolean {
  const value = raw?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "on" || value === "clean";
}

export function countPhotosByOrientation<
  T extends { width: number; height: number },
>(photos: readonly T[]): PhotoOrientationCounts {
  const counts: PhotoOrientationCounts = {
    all: photos.length,
    portrait: 0,
    landscape: 0,
    square: 0,
  };
  for (const photo of photos) {
    counts[getPhotoOrientation(photo.width, photo.height)] += 1;
  }
  return counts;
}

export function filterPhotosByOrientation<
  T extends { width: number; height: number },
>(photos: readonly T[], orientation: PhotoOrientationFilter): T[] {
  if (orientation === "all") return [...photos];
  return photos.filter(
    (photo) => getPhotoOrientation(photo.width, photo.height) === orientation,
  );
}

export function formatOrientationLabel(orientation: PhotoOrientation): string {
  if (orientation === "portrait") return "Portrait";
  if (orientation === "landscape") return "Landscape";
  return "Square";
}
