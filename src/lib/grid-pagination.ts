/** Gallery grid pagination helpers for offset/cursor-based slicing. */

export const DEFAULT_GALLERY_PAGE_SIZE = 60;
export const MAX_GALLERY_PAGE_SIZE = 120;

/** Result of slicing a paginated item list. */
export type PaginationResult<T> = {
  items: T[];
  totalCount: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  nextCursor: number | null;
};

/**
 * Parse pagination query parameters from a `URLSearchParams` object.
 *
 * - Reads `cursor` (preferred) or falls back to `offset`.
 * - Parses a non-negative integer (default 0).
 * - Reads `limit`, clamped to `[1, MAX_GALLERY_PAGE_SIZE]` (default `defaultLimit`).
 */
export function parsePaginationParams(
  searchParams: URLSearchParams,
  defaultLimit = DEFAULT_GALLERY_PAGE_SIZE,
): { offset: number; limit: number } {
  const cursorParam = searchParams.get("cursor");
  const offsetParam = searchParams.get("offset");
  let offset = 0;

  if (cursorParam !== null) {
    const parsed = Number.parseInt(cursorParam, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      offset = parsed;
    }
  } else if (offsetParam !== null) {
    const parsed = Number.parseInt(offsetParam, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      offset = parsed;
    }
  }

  const limitParam = searchParams.get("limit");
  let limit = defaultLimit;

  if (limitParam !== null) {
    const parsed = Number.parseInt(limitParam, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      limit = parsed;
    }
  }

  // Clamp limit regardless of whether it was explicitly set
  limit = Math.max(1, Math.min(MAX_GALLERY_PAGE_SIZE, limit));

  return { offset, limit };
}

/**
 * Slice an items array into a page using the given offset and limit.
 *
 * - Clamps `offset` to `Math.max(0, Math.floor(offset))`.
 * - Clamps `limit` to `[1, MAX_GALLERY_PAGE_SIZE]`.
 * - Returns page slice, `hasMore` flag, and optional `nextCursor`.
 */
export function slicePage<T>(
  items: readonly T[],
  offset: number,
  limit: number,
): PaginationResult<T> {
  const safeOffset = Math.max(0, Math.floor(offset));
  const safeLimit = Math.max(1, Math.min(MAX_GALLERY_PAGE_SIZE, Math.floor(limit)));

  const page = items.slice(safeOffset, safeOffset + safeLimit);
  const hasMore = safeOffset + page.length < items.length;
  const nextCursor = hasMore ? safeOffset + page.length : null;

  return {
    items: page,
    totalCount: items.length,
    offset: safeOffset,
    limit: safeLimit,
    hasMore,
    nextCursor,
  };
}
