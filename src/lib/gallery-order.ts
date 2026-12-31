export const GALLERY_SORT_MODES = [
  "default",
  "filename_asc",
  "filename_desc",
  "taken_asc",
  "taken_desc",
] as const;

export type GallerySortMode = (typeof GALLERY_SORT_MODES)[number];

export const GALLERY_SORT_OPTIONS: ReadonlyArray<{
  value: GallerySortMode;
  label: string;
}> = [
  { value: "default", label: "Gallery order" },
  { value: "filename_asc", label: "Filename (A → Z)" },
  { value: "filename_desc", label: "Filename (Z → A)" },
  { value: "taken_asc", label: "Shoot time (Oldest first)" },
  { value: "taken_desc", label: "Shoot time (Newest first)" },
];

export type SortableGalleryPhoto = {
  id: string;
  filename: string;
  sortOrder: number;
  takenAt?: Date | string | null;
  createdAt?: Date | string | null;
};

const naturalCollator = new Intl.Collator("en", {
  numeric: true,
  sensitivity: "base",
});

export function parseGallerySortMode(
  raw: string | null | undefined,
): GallerySortMode {
  const value = raw?.trim() ?? "";
  if ((GALLERY_SORT_MODES as readonly string[]).includes(value)) {
    return value as GallerySortMode;
  }
  return "default";
}

export function compareFilenamesNatural(a: string, b: string): number {
  const cmp = naturalCollator.compare(a, b);
  if (cmp !== 0) return cmp;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function toTimestampMs(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function compareDefaultOrder(
  a: SortableGalleryPhoto,
  b: SortableGalleryPhoto,
): number {
  if (a.sortOrder !== b.sortOrder) {
    return a.sortOrder - b.sortOrder;
  }
  const aCreated = toTimestampMs(a.createdAt);
  const bCreated = toTimestampMs(b.createdAt);
  if (aCreated !== null && bCreated !== null && aCreated !== bCreated) {
    return aCreated - bCreated;
  }
  const nameCmp = compareFilenamesNatural(a.filename, b.filename);
  if (nameCmp !== 0) return nameCmp;
  return a.id.localeCompare(b.id);
}

/**
 * Sort gallery photos without mutating the input array.
 * For shoot-time sorting, photos with a valid EXIF `takenAt` appear first
 * (chronologically or reverse-chronologically), and photos missing `takenAt`
 * fall back cleanly to natural filename / gallery order at the end.
 */
export function sortGalleryPhotos<T extends SortableGalleryPhoto>(
  items: readonly T[],
  mode: GallerySortMode,
): T[] {
  const copy = items.slice();
  copy.sort((a, b) => {
    if (mode === "default") {
      return compareDefaultOrder(a, b);
    }

    if (mode === "filename_asc") {
      const cmp = compareFilenamesNatural(a.filename, b.filename);
      return cmp !== 0 ? cmp : compareDefaultOrder(a, b);
    }

    if (mode === "filename_desc") {
      const cmp = compareFilenamesNatural(b.filename, a.filename);
      return cmp !== 0 ? cmp : compareDefaultOrder(a, b);
    }

    const aTaken = toTimestampMs(a.takenAt);
    const bTaken = toTimestampMs(b.takenAt);
    if (aTaken !== null && bTaken === null) return -1;
    if (aTaken === null && bTaken !== null) return 1;

    if (aTaken !== null && bTaken !== null && aTaken !== bTaken) {
      return mode === "taken_asc" ? aTaken - bTaken : bTaken - aTaken;
    }

    const nameCmp =
      mode === "taken_desc"
        ? compareFilenamesNatural(b.filename, a.filename)
        : compareFilenamesNatural(a.filename, b.filename);
    if (nameCmp !== 0) return nameCmp;
    return compareDefaultOrder(a, b);
  });
  return copy;
}

/**
 * Normalize a requested scene/folder order against the gallery's existing scene IDs.
 * Unknown or duplicate IDs are ignored, and any unmentioned existing IDs are
 * appended at the end in their current order so no folder is ever dropped.
 */
export function computeReorderedSceneIds(
  existingIds: readonly string[],
  requestedIds: readonly string[],
): string[] {
  const validSet = new Set(existingIds);
  const seen = new Set<string>();
  const ordered: string[] = [];

  for (const raw of requestedIds) {
    const id = raw.trim();
    if (!id || !validSet.has(id) || seen.has(id)) continue;
    seen.add(id);
    ordered.push(id);
  }

  for (const id of existingIds) {
    if (!seen.has(id)) {
      seen.add(id);
      ordered.push(id);
    }
  }

  return ordered;
}

/**
 * Shift a single folder one slot earlier ("up") or later ("down").
 */
export function moveSceneId(
  existingIds: readonly string[],
  sceneId: string,
  direction: "up" | "down",
): string[] {
  const idx = existingIds.indexOf(sceneId);
  if (idx === -1) return existingIds.slice();
  const targetIdx = direction === "up" ? idx - 1 : idx + 1;
  if (targetIdx < 0 || targetIdx >= existingIds.length) {
    return existingIds.slice();
  }
  const next = existingIds.slice();
  const [moved] = next.splice(idx, 1);
  next.splice(targetIdx, 0, moved!);
  return next;
}

/**
 * Reorder a subset of photos (e.g. inside one folder, or the visible page) while preserving
 * the exact slots of all photos outside the subset.
 *
 * - Unknown or duplicate IDs in `requestedOrderedIds` are ignored.
 * - Any subset members not listed in `requestedOrderedIds` (e.g. on later pages) remain
 *   immediately after the explicitly ordered subset members in their prior order.
 */
export function computeReorderedPhotoIds(
  allOrderedIds: readonly string[],
  requestedOrderedIds: readonly string[],
  subsetMemberIds?: ReadonlySet<string>,
): string[] {
  const allSet = new Set(allOrderedIds);
  const memberSet = subsetMemberIds ?? allSet;

  const subsetOriginal: string[] = [];
  for (const id of allOrderedIds) {
    if (memberSet.has(id)) subsetOriginal.push(id);
  }
  if (subsetOriginal.length <= 1) {
    return allOrderedIds.slice();
  }

  const subsetOriginalSet = new Set(subsetOriginal);
  const seen = new Set<string>();
  const subsetNext: string[] = [];

  for (const raw of requestedOrderedIds) {
    const id = raw.trim();
    if (!id || !subsetOriginalSet.has(id) || seen.has(id)) continue;
    seen.add(id);
    subsetNext.push(id);
  }
  for (const id of subsetOriginal) {
    if (!seen.has(id)) {
      seen.add(id);
      subsetNext.push(id);
    }
  }

  let subsetCursor = 0;
  return allOrderedIds.map((id) =>
    subsetOriginalSet.has(id) ? subsetNext[subsetCursor++]! : id,
  );
}
