/** HTTP ETag formatting and matching helpers. */

/**
 * Normalise an ETag header value into a strong quoted form.
 *
 * - Trims whitespace.
 * - Strips leading `W/` (weak prefix).
 * - Strips surrounding double quotes.
 * - Returns `"<cleaned>"` or `null` if the result would be empty.
 */
export function formatStrongEtag(
  etag: string | null | undefined,
): string | null {
  if (!etag) return null;
  let cleaned = etag.trim();
  if (cleaned.startsWith("W/")) {
    cleaned = cleaned.slice(2).trim();
  }
  if (cleaned.startsWith('"') && cleaned.endsWith('"')) {
    cleaned = cleaned.slice(1, -1);
  }
  return cleaned ? `"${cleaned}"` : null;
}

/**
 * Check whether `ifNoneMatch` matches the given `etag`.
 *
 * - Returns `false` if either input is falsy.
 * - Returns `true` when `ifNoneMatch.trim() === "*"`.
 * - Otherwise splits on `,`, strips leading `W/` and whitespace from each
 *   candidate and from `etag`, and checks for exact match.
 */
export function etagMatches(
  ifNoneMatch: string | null | undefined,
  etag: string | null | undefined,
): boolean {
  if (!ifNoneMatch || !etag) return false;

  const trimmed = ifNoneMatch.trim();
  if (trimmed === "*") return true;

  const candidates = trimmed.split(",");
  const normalizedEtag = etag.trim().replace(/^W\//, "").trim();

  for (const candidate of candidates) {
    const normalized = candidate.trim().replace(/^W\//, "").trim();
    if (normalized === normalizedEtag) return true;
  }

  return false;
}
