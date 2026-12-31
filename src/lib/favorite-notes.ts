import { formatLightroomFilenames } from "./gallery-access";

export const MAX_FAVORITE_NOTE_LENGTH = 300;

/**
 * Normalize a client/guest photo note: trims whitespace, collapses control chars/newlines
 * into single spaces, caps at `MAX_FAVORITE_NOTE_LENGTH`, and returns `null` when empty.
 */
export function normalizeFavoriteNote(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const collapsed = raw.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
  if (!collapsed) return null;
  return collapsed.slice(0, MAX_FAVORITE_NOTE_LENGTH);
}

export type FavoriteNoteItem = {
  filename: string;
  note?: string | null;
};

/**
 * Format only items that have a non-empty note into one-per-line studio instructions
 * (e.g. `IMG_0012.jpg — Album cover`).
 */
export function formatFavoriteNotesText(
  items: readonly FavoriteNoteItem[],
): string {
  const lines: string[] = [];
  for (const item of items) {
    const cleanNote = normalizeFavoriteNote(item.note);
    if (!cleanNote) continue;
    const name = item.filename.trim();
    if (!name) continue;
    lines.push(`${name} — ${cleanNote}`);
  }
  return lines.join("\n");
}

/**
 * Format a combined clipboard block containing both the Lightroom filename filter string
 * and any client retouch/album notes.
 */
export function formatLightroomAndNotesText(
  items: readonly FavoriteNoteItem[],
): string {
  const lightroom = formatLightroomFilenames(items.map((i) => i.filename));
  const notes = formatFavoriteNotesText(items);
  if (!notes) return lightroom;
  if (!lightroom) return notes;
  return `${lightroom}\n\nNotes:\n${notes}`;
}
