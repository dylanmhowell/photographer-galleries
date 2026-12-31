import { desc, eq, sql } from "drizzle-orm";
import type { Db } from "../db";
import { galleries, galleryVisitors, photos } from "../db/schema";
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

/**
 * Studio galleries with per-gallery photo, storage, and visitor totals, plus
 * cover photo `r2KeyPrefix` so the dashboard can emit presigned cover thumbs.
 * Uses pre-aggregated LEFT JOIN subqueries (one grouped pass per table) instead
 * of correlated per-row subqueries.
 */
export function selectStudioGalleriesWithStats(db: Db, studioId: string) {
  const photoStats = db
    .select({
      galleryId: photos.galleryId,
      photoCount: sql<number>`count(*)::int`.as("photo_count"),
      totalBytes: sql<number>`coalesce(sum(${photos.fullBytes} + ${photos.webBytes} + ${photos.thumbBytes}), 0)::bigint`.as(
        "total_bytes",
      ),
    })
    .from(photos)
    .groupBy(photos.galleryId)
    .as("photo_stats");

  const visitorStats = db
    .select({
      galleryId: galleryVisitors.galleryId,
      visitorCount: sql<number>`count(*)::int`.as("visitor_count"),
    })
    .from(galleryVisitors)
    .groupBy(galleryVisitors.galleryId)
    .as("visitor_stats");

  return db
    .select({
      id: galleries.id,
      slug: galleries.slug,
      title: galleries.title,
      subtitle: galleries.subtitle,
      location: galleries.location,
      clientName: galleries.clientName,
      clientEmail: galleries.clientEmail,
      coverPhotoId: galleries.coverPhotoId,
      coverFocalX: galleries.coverFocalX,
      coverFocalY: galleries.coverFocalY,
      coverR2KeyPrefix: photos.r2KeyPrefix,
      eventDate: galleries.eventDate,
      status: galleries.status,
      privacyMode: galleries.privacyMode,
      storageClass: galleries.storageClass,
      expiresAt: galleries.expiresAt,
      photoCount: sql<number>`coalesce(${photoStats.photoCount}, 0)::int`,
      totalBytes: sql<number>`coalesce(${photoStats.totalBytes}, 0)::bigint`,
      visitorCount: sql<number>`coalesce(${visitorStats.visitorCount}, 0)::int`,
    })
    .from(galleries)
    .leftJoin(photoStats, eq(photoStats.galleryId, galleries.id))
    .leftJoin(visitorStats, eq(visitorStats.galleryId, galleries.id))
    .leftJoin(photos, eq(photos.id, galleries.coverPhotoId))
    .where(eq(galleries.studioId, studioId))
    .orderBy(desc(galleries.eventDate), desc(galleries.createdAt));
}

export function addMonths(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  result.setMonth(result.getMonth() + months);
  return result;
}

export type DashboardStatusFilter = "all" | "active" | "draft" | "archived";
export type DashboardPrivacyFilter = "all" | "standard" | "password" | "private";
export type DashboardViewMode = "grid" | "list";

export const DASHBOARD_VIEW_STORAGE_KEY = "pg_dashboard_view_mode";

export function normalizeDashboardViewMode(
  raw: string | null | undefined,
): DashboardViewMode {
  return raw?.trim().toLowerCase() === "list" ? "list" : "grid";
}

export function normalizeDashboardStatusFilter(
  raw: string | null | undefined,
): DashboardStatusFilter {
  const val = raw?.trim().toLowerCase();
  if (val === "active" || val === "draft" || val === "archived") return val;
  return "all";
}

export function normalizeDashboardPrivacyFilter(
  raw: string | null | undefined,
): DashboardPrivacyFilter {
  const val = raw?.trim().toLowerCase();
  if (val === "standard" || val === "password" || val === "private") return val;
  return "all";
}

export type FilterableDashboardGallery = {
  title: string;
  slug: string;
  location?: string | null;
  clientName?: string | null;
  clientEmail?: string | null;
  status: "draft" | "active" | "archived";
  privacyMode: "standard" | "password" | "private";
};

export function filterStudioGalleries<T extends FilterableDashboardGallery>(
  items: readonly T[],
  opts: {
    query?: string | null;
    status?: DashboardStatusFilter;
    privacy?: DashboardPrivacyFilter;
  },
): T[] {
  const needle = opts.query?.trim().toLowerCase() ?? "";
  const status = opts.status ?? "all";
  const privacy = opts.privacy ?? "all";

  return items.filter((item) => {
    if (status !== "all" && item.status !== status) return false;
    if (privacy !== "all" && item.privacyMode !== privacy) return false;
    if (!needle) return true;
    const haystack = [
      item.title,
      item.slug,
      item.location ?? "",
      item.clientName ?? "",
      item.clientEmail ?? "",
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  });
}
