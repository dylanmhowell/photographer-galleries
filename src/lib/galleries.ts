import { eq } from "drizzle-orm";
import type { Db } from "../db";
import { galleries } from "../db/schema";
import { createId, slugify } from "./id";

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const digits = idx >= 2 ? 1 : 0;
  return `${value.toFixed(digits)} ${units[idx]}`;
}

/**
 * Clean up Lightroom folder names into readable scene labels
 * (e.g. `01_Getting_Ready` -> `Getting Ready`, `02 - Ceremony` -> `Ceremony`).
 */
export function normalizeSceneNameFromFolder(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^\d+[\s._-]+/, "")
    .replace(/[_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || raw.trim() || "Gallery").slice(0, 80);
}

export async function generateUniqueGallerySlug(
  db: Db,
  desired: string,
): Promise<string> {
  const base = slugify(desired, 56) || `gallery-${createId(6).toLowerCase()}`;
  const existing = await db.query.galleries.findFirst({
    where: eq(galleries.slug, base),
    columns: { id: true },
  });
  if (!existing) return base;
  return `${base}-${createId(4).toLowerCase()}`;
}

export function addMonths(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  result.setMonth(result.getMonth() + months);
  return result;
}
