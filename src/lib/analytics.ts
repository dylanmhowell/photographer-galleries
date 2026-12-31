import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm";
import type { Db } from "../db";
import {
  favoriteItems,
  favoriteLists,
  galleries,
  galleryAnalyticsEvents,
  galleryVisitors,
  photos,
  scenes,
  type AnalyticsEventMetadata,
  type AnalyticsEventType,
  type Gallery,
  type GalleryVisitor,
} from "../db/schema";
import { isSyntheticVisitorEmail } from "./gallery-access";
import { createId } from "./id";

export type AnalyticsRange = "7d" | "30d" | "90d" | "all";
export type AnalyticsAudience = "all" | "client" | "guest";
export type StudioGalleryAnalyticsSort =
  | "activity"
  | "views"
  | "photo_views"
  | "favorites"
  | "downloads"
  | "recent";
export type PhotoAnalyticsSort =
  | "engagement"
  | "views"
  | "favorites"
  | "downloads";

export type RoleSplit = {
  total: number;
  client: number;
  guest: number;
};

export const VISIT_DEDUPE_WINDOW_MS = 30 * 60 * 1000; // 30 minutes
export const PHOTO_VIEW_DEDUPE_WINDOW_MS = 30 * 60 * 1000; // 30 minutes
export const MAX_PHOTO_VIEW_BATCH = 25;

export const ANALYTICS_RANGE_OPTIONS: ReadonlyArray<{
  value: AnalyticsRange;
  label: string;
}> = [
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
  { value: "all", label: "All time" },
];

export const ANALYTICS_AUDIENCE_OPTIONS: ReadonlyArray<{
  value: AnalyticsAudience;
  label: string;
}> = [
  { value: "all", label: "All visitors" },
  { value: "client", label: "Clients only" },
  { value: "guest", label: "Non-client guests" },
];

export const STUDIO_GALLERY_SORT_OPTIONS: ReadonlyArray<{
  value: StudioGalleryAnalyticsSort;
  label: string;
}> = [
  { value: "activity", label: "Most engaged" },
  { value: "views", label: "Most visits" },
  { value: "photo_views", label: "Most photo views" },
  { value: "favorites", label: "Most favorites" },
  { value: "downloads", label: "Most downloads" },
  { value: "recent", label: "Most recent" },
];

export const PHOTO_ANALYTICS_SORT_OPTIONS: ReadonlyArray<{
  value: PhotoAnalyticsSort;
  label: string;
}> = [
  { value: "engagement", label: "Most engaged" },
  { value: "views", label: "Most viewed" },
  { value: "favorites", label: "Most favorited" },
  { value: "downloads", label: "Most downloaded" },
];

export function parseAnalyticsRange(
  raw: string | null | undefined,
): AnalyticsRange {
  const val = raw?.trim().toLowerCase();
  if (val === "7d" || val === "30d" || val === "90d" || val === "all") {
    return val;
  }
  return "30d";
}

export function parseAnalyticsAudience(
  raw: string | null | undefined,
): AnalyticsAudience {
  const val = raw?.trim().toLowerCase();
  if (val === "all" || val === "client" || val === "guest") {
    return val;
  }
  return "all";
}

export function parseStudioGalleryAnalyticsSort(
  raw: string | null | undefined,
): StudioGalleryAnalyticsSort {
  const val = raw?.trim().toLowerCase();
  if (
    val === "activity" ||
    val === "views" ||
    val === "photo_views" ||
    val === "favorites" ||
    val === "downloads" ||
    val === "recent"
  ) {
    return val;
  }
  return "activity";
}

export function parsePhotoAnalyticsSort(
  raw: string | null | undefined,
): PhotoAnalyticsSort {
  const val = raw?.trim().toLowerCase();
  if (
    val === "engagement" ||
    val === "views" ||
    val === "favorites" ||
    val === "downloads"
  ) {
    return val;
  }
  return "engagement";
}

export function getAnalyticsRangeDays(range: AnalyticsRange): number | null {
  if (range === "7d") return 7;
  if (range === "30d") return 30;
  if (range === "90d") return 90;
  return null;
}

export function getAnalyticsRangeStart(
  range: AnalyticsRange,
  now = new Date(),
): Date | null {
  const days = getAnalyticsRangeDays(range);
  if (days === null) return null;
  const start = new Date(now.getTime());
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - (days - 1));
  return start;
}

export function createRoleSplit(client = 0, guest = 0): RoleSplit {
  return {
    total: client + guest,
    client,
    guest,
  };
}

export function addToRoleSplit(
  split: RoleSplit,
  role: "client" | "guest",
  amount = 1,
): void {
  if (role === "client") {
    split.client += amount;
  } else {
    split.guest += amount;
  }
  split.total = split.client + split.guest;
}

export function pickAudienceCount(
  split: RoleSplit,
  audience: AnalyticsAudience,
): number {
  if (audience === "client") return split.client;
  if (audience === "guest") return split.guest;
  return split.total;
}

export function toUtcDayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Derive a privacy-preserving daily session fingerprint via HMAC-SHA256.
 * Never persists raw IP addresses or full user agents.
 */
export async function computeAnalyticsSessionKey(opts: {
  galleryId: string;
  ip: string;
  userAgent?: string | null;
  secret: string;
  now?: Date;
}): Promise<string> {
  const dayKey = toUtcDayKey(opts.now ?? new Date());
  const ua = (opts.userAgent ?? "").trim().slice(0, 160);
  const input = `analytics:v1:${opts.galleryId}:${dayKey}:${opts.ip}:${ua}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(opts.secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(input),
  );
  return Array.from(new Uint8Array(sig))
    .slice(0, 12)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function dedupePhotoIdBatch(
  raw: readonly unknown[],
  max = MAX_PHOTO_VIEW_BATCH,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || id.length > 64 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= max) break;
  }
  return out;
}

// --- Event Recording Helpers (safe, non-throwing) ---

export async function recordGalleryViewEvent(
  db: Db,
  opts: {
    studioId: string;
    galleryId: string;
    visitorId?: string | null;
    actorRole: "client" | "guest";
    sessionKey?: string | null;
    now?: Date;
  },
): Promise<{ recorded: boolean }> {
  const now = opts.now ?? new Date();
  const windowStart = new Date(now.getTime() - VISIT_DEDUPE_WINDOW_MS);

  try {
    const actorFilter = opts.visitorId
      ? eq(galleryAnalyticsEvents.visitorId, opts.visitorId)
      : opts.sessionKey
        ? eq(galleryAnalyticsEvents.sessionKey, opts.sessionKey)
        : null;

    if (actorFilter) {
      const recent = await db.query.galleryAnalyticsEvents.findFirst({
        where: and(
          eq(galleryAnalyticsEvents.galleryId, opts.galleryId),
          eq(galleryAnalyticsEvents.eventType, "gallery_view"),
          actorFilter,
          gte(galleryAnalyticsEvents.createdAt, windowStart),
        ),
        columns: { id: true },
      });
      if (recent) {
        return { recorded: false };
      }
    }

    await db.insert(galleryAnalyticsEvents).values({
      id: createId(),
      studioId: opts.studioId,
      galleryId: opts.galleryId,
      visitorId: opts.visitorId ?? null,
      actorRole: opts.actorRole,
      eventType: "gallery_view",
      sessionKey: opts.sessionKey ?? null,
      photoCount: 1,
      createdAt: now,
    });

    // Increment returning visitor view count only when their last recorded visit
    // was outside the 30-minute window (so gate/client-link redirects aren't double-counted).
    if (opts.visitorId) {
      const visitor = await db.query.galleryVisitors.findFirst({
        where: and(
          eq(galleryVisitors.id, opts.visitorId),
          eq(galleryVisitors.galleryId, opts.galleryId),
        ),
        columns: { id: true, lastViewedAt: true },
      });
      if (visitor && visitor.lastViewedAt.getTime() < windowStart.getTime()) {
        await db
          .update(galleryVisitors)
          .set({
            viewCount: sql`${galleryVisitors.viewCount} + 1`,
            lastViewedAt: now,
          })
          .where(eq(galleryVisitors.id, visitor.id));
      }
    }

    return { recorded: true };
  } catch (err) {
    console.error("Failed to record gallery view analytics event", err);
    return { recorded: false };
  }
}

export async function recordPhotoViewEvents(
  db: Db,
  opts: {
    studioId: string;
    galleryId: string;
    photoIds: readonly string[];
    visitorId?: string | null;
    actorRole: "client" | "guest";
    sessionKey?: string | null;
    now?: Date;
  },
): Promise<{ recorded: number }> {
  const uniqueIds = dedupePhotoIdBatch(opts.photoIds);
  if (uniqueIds.length === 0) return { recorded: 0 };

  const now = opts.now ?? new Date();
  const windowStart = new Date(now.getTime() - PHOTO_VIEW_DEDUPE_WINDOW_MS);

  try {
    let idsToInsert = uniqueIds;
    const actorFilter = opts.visitorId
      ? eq(galleryAnalyticsEvents.visitorId, opts.visitorId)
      : opts.sessionKey
        ? eq(galleryAnalyticsEvents.sessionKey, opts.sessionKey)
        : null;

    if (actorFilter) {
      const recentRows = await db
        .select({ photoId: galleryAnalyticsEvents.photoId })
        .from(galleryAnalyticsEvents)
        .where(
          and(
            eq(galleryAnalyticsEvents.galleryId, opts.galleryId),
            eq(galleryAnalyticsEvents.eventType, "photo_view"),
            actorFilter,
            inArray(galleryAnalyticsEvents.photoId, uniqueIds),
            gte(galleryAnalyticsEvents.createdAt, windowStart),
          ),
        );
      const recentlyViewed = new Set(
        recentRows.map((r) => r.photoId).filter((id): id is string => Boolean(id)),
      );
      idsToInsert = uniqueIds.filter((id) => !recentlyViewed.has(id));
    }

    if (idsToInsert.length === 0) return { recorded: 0 };

    await db.insert(galleryAnalyticsEvents).values(
      idsToInsert.map((photoId) => ({
        id: createId(),
        studioId: opts.studioId,
        galleryId: opts.galleryId,
        photoId,
        visitorId: opts.visitorId ?? null,
        actorRole: opts.actorRole,
        eventType: "photo_view" as const,
        sessionKey: opts.sessionKey ?? null,
        photoCount: 1,
        createdAt: now,
      })),
    );

    return { recorded: idsToInsert.length };
  } catch (err) {
    console.error("Failed to record photo view analytics events", err);
    return { recorded: 0 };
  }
}

export async function recordPhotoDownloadEvent(
  db: Db,
  opts: {
    studioId: string;
    galleryId: string;
    photoId: string;
    visitorId?: string | null;
    actorRole: "client" | "guest";
    sessionKey?: string | null;
    downloadSize: "web" | "full";
    now?: Date;
  },
): Promise<void> {
  try {
    await db.insert(galleryAnalyticsEvents).values({
      id: createId(),
      studioId: opts.studioId,
      galleryId: opts.galleryId,
      photoId: opts.photoId,
      visitorId: opts.visitorId ?? null,
      actorRole: opts.actorRole,
      eventType: "photo_download",
      sessionKey: opts.sessionKey ?? null,
      downloadSize: opts.downloadSize,
      downloadScope: "single",
      photoCount: 1,
      createdAt: opts.now ?? new Date(),
    });
  } catch (err) {
    console.error("Failed to record photo download analytics event", err);
  }
}

export async function recordZipDownloadEvent(
  db: Db,
  opts: {
    studioId: string;
    galleryId: string;
    visitorId?: string | null;
    actorRole: "client" | "guest";
    sessionKey?: string | null;
    downloadSize: "web" | "full";
    downloadScope: "gallery" | "scene" | "favorites" | "selection";
    photoCount: number;
    metadata?: AnalyticsEventMetadata | null;
    now?: Date;
  },
): Promise<void> {
  try {
    await db.insert(galleryAnalyticsEvents).values({
      id: createId(),
      studioId: opts.studioId,
      galleryId: opts.galleryId,
      visitorId: opts.visitorId ?? null,
      actorRole: opts.actorRole,
      eventType: "zip_download",
      sessionKey: opts.sessionKey ?? null,
      downloadSize: opts.downloadSize,
      downloadScope: opts.downloadScope,
      photoCount: Math.max(1, opts.photoCount),
      metadata: opts.metadata ?? null,
      createdAt: opts.now ?? new Date(),
    });
  } catch (err) {
    console.error("Failed to record ZIP download analytics event", err);
  }
}

export async function recordFavoriteEvent(
  db: Db,
  opts: {
    studioId: string;
    galleryId: string;
    photoId: string;
    visitorId?: string | null;
    actorRole: "client" | "guest";
    favorited: boolean;
    listId: string;
    listName: string;
    now?: Date;
  },
): Promise<void> {
  try {
    await db.insert(galleryAnalyticsEvents).values({
      id: createId(),
      studioId: opts.studioId,
      galleryId: opts.galleryId,
      photoId: opts.photoId,
      visitorId: opts.visitorId ?? null,
      actorRole: opts.actorRole,
      eventType: opts.favorited ? "favorite_add" : "favorite_remove",
      photoCount: 1,
      metadata: {
        listId: opts.listId,
        listName: opts.listName,
      },
      createdAt: opts.now ?? new Date(),
    });
  } catch (err) {
    console.error("Failed to record favorite analytics event", err);
  }
}

// --- Pure Analytics Aggregation & Reporting ---

export type AnalyticsEventRow = {
  id: string;
  galleryId: string;
  photoId: string | null;
  visitorId: string | null;
  actorRole: "client" | "guest";
  eventType: AnalyticsEventType;
  sessionKey: string | null;
  downloadSize: string | null;
  downloadScope: string | null;
  photoCount: number;
  metadata: AnalyticsEventMetadata | null;
  createdAt: Date;
};

export type AnalyticsVisitorRow = Pick<
  GalleryVisitor,
  | "id"
  | "galleryId"
  | "email"
  | "name"
  | "role"
  | "viewCount"
  | "downloadCount"
  | "firstViewedAt"
  | "lastViewedAt"
>;

export type AnalyticsFavoriteRow = {
  galleryId: string;
  listId: string;
  listName: string;
  visitorId: string;
  visitorRole: "client" | "guest";
  visitorName: string | null;
  visitorEmail: string;
  photoId: string;
  note: string | null;
  createdAt: Date;
};

export type AnalyticsPhotoRow = {
  id: string;
  galleryId: string;
  sceneId: string | null;
  filename: string;
  sortOrder: number;
};

export type AnalyticsGalleryRow = Pick<
  Gallery,
  | "id"
  | "slug"
  | "title"
  | "status"
  | "privacyMode"
  | "clientName"
  | "clientEmail"
  | "coverPhotoId"
  | "eventDate"
  | "createdAt"
> & {
  photoCount: number;
};

export type DailyActivityPoint = {
  dateKey: string;
  label: string;
  galleryViews: number;
  photoViews: number;
  favorites: number;
  downloads: number;
  clientEvents: number;
  guestEvents: number;
  total: number;
};

export type FormattedActivityItem = {
  id: string;
  galleryId: string;
  galleryTitle: string;
  eventType: AnalyticsEventType;
  actorRole: "client" | "guest";
  actorLabel: string;
  actorSubLabel: string | null;
  isAnonymous: boolean;
  actionLabel: string;
  detailLabel: string | null;
  photoId: string | null;
  photoFilename: string | null;
  createdAt: Date;
};

export type StudioGalleryAnalyticsSummary = {
  id: string;
  slug: string;
  title: string;
  status: Gallery["status"];
  privacyMode: Gallery["privacyMode"];
  clientName: string | null;
  coverPhotoId: string | null;
  photoCount: number;
  galleryViews: RoleSplit;
  photoViews: RoleSplit;
  favorites: RoleSplit;
  favoriteListCount: number;
  downloads: RoleSplit;
  downloadedPhotos: RoleSplit;
  uniqueClients: number;
  identifiedGuests: number;
  anonymousGuestSessions: number;
  lastActivityAt: Date | null;
  engagementScore: number;
};

export type PhotoAnalyticsSummary = {
  photoId: string;
  galleryId: string;
  galleryTitle: string;
  filename: string;
  sceneId: string | null;
  sceneName: string | null;
  views: RoleSplit;
  favorites: RoleSplit;
  favoriteActorNames: string[];
  hasNotes: boolean;
  downloads: RoleSplit;
  singleDownloads: number;
  zipSelectionDownloads: number;
  fullDownloads: number;
  webDownloads: number;
  engagementScore: number;
  lastActivityAt: Date | null;
};

export type SceneAnalyticsSummary = {
  sceneId: string | null;
  sceneName: string;
  photoCount: number;
  viewedPhotoCount: number;
  photoViews: RoleSplit;
  favorites: RoleSplit;
  downloads: RoleSplit;
};

export type VisitorAnalyticsSummary = {
  id: string;
  displayName: string;
  email: string;
  isSynthetic: boolean;
  role: "client" | "guest";
  galleryViews: number;
  photoViews: number;
  favoritesCount: number;
  downloadsCount: number;
  downloadedPhotos: number;
  firstSeenAt: Date;
  lastActiveAt: Date;
};

export type AnonymousGuestSummary = {
  estimatedSessions: number;
  galleryViews: number;
  photoViews: number;
  downloadsCount: number;
  downloadedPhotos: number;
  lastActiveAt: Date | null;
};

export type DownloadBreakdown = {
  single: RoleSplit;
  galleryZip: RoleSplit;
  sceneZip: RoleSplit;
  favoritesZip: RoleSplit;
  selectionZip: RoleSplit;
  fullRes: RoleSplit;
  webSize: RoleSplit;
};

export type StudioAnalyticsReport = {
  range: AnalyticsRange;
  audience: AnalyticsAudience;
  sort: StudioGalleryAnalyticsSort;
  totals: {
    galleryViews: RoleSplit;
    photoViews: RoleSplit;
    favorites: RoleSplit;
    downloads: RoleSplit;
    downloadedPhotos: RoleSplit;
    singleDownloads: number;
    zipDownloads: number;
    uniqueClients: number;
    identifiedGuests: number;
    anonymousGuestSessions: number;
    activeGalleriesWithActivity: number;
  };
  dailySeries: DailyActivityPoint[];
  galleries: StudioGalleryAnalyticsSummary[];
  topPhotos: PhotoAnalyticsSummary[];
  recentActivity: FormattedActivityItem[];
};

export type GalleryAnalyticsReport = {
  range: AnalyticsRange;
  audience: AnalyticsAudience;
  photoSort: PhotoAnalyticsSort;
  totals: {
    galleryViews: RoleSplit;
    photoViews: RoleSplit;
    uniquePhotosViewed: number;
    totalPhotos: number;
    favorites: RoleSplit;
    favoriteListsCount: number;
    downloads: RoleSplit;
    downloadedPhotos: RoleSplit;
    singleDownloads: number;
    zipDownloads: number;
    uniqueClients: number;
    identifiedGuests: number;
    anonymousGuestSessions: number;
    clientHasViewed: boolean;
    clientHasFavorited: boolean;
    clientHasDownloaded: boolean;
  };
  dailySeries: DailyActivityPoint[];
  photoStats: PhotoAnalyticsSummary[];
  unviewedPhotosCount: number;
  sceneStats: SceneAnalyticsSummary[];
  visitorStats: VisitorAnalyticsSummary[];
  anonymousGuests: AnonymousGuestSummary;
  downloadBreakdown: DownloadBreakdown;
  recentActivity: FormattedActivityItem[];
};

export function formatVisitorDisplayName(
  visitor: Pick<AnalyticsVisitorRow, "name" | "email" | "role"> | null | undefined,
  role: "client" | "guest",
): { label: string; subLabel: string | null; isAnonymous: boolean } {
  if (!visitor) {
    return {
      label: role === "client" ? "Primary Client" : "Anonymous guest",
      subLabel: role === "client" ? null : "No email required",
      isAnonymous: role !== "client",
    };
  }
  const synthetic = isSyntheticVisitorEmail(visitor.email);
  if (visitor.name && visitor.name.trim()) {
    return {
      label: visitor.name.trim(),
      subLabel: synthetic ? "Client Link" : visitor.email,
      isAnonymous: false,
    };
  }
  if (synthetic) {
    return {
      label: "Primary Client",
      subLabel: "Client Link",
      isAnonymous: false,
    };
  }
  return {
    label: visitor.email,
    subLabel: null,
    isAnonymous: false,
  };
}

function formatDayLabel(dayKey: string): string {
  const [y, m, d] = dayKey.split("-").map((n) => Number.parseInt(n, 10));
  if (!y || !m || !d) return dayKey;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(dt);
}

function buildDailySeries(
  events: readonly AnalyticsEventRow[],
  range: AnalyticsRange,
  audience: AnalyticsAudience,
  now: Date,
): DailyActivityPoint[] {
  const daysCount = getAnalyticsRangeDays(range) ?? 30;
  const endUtc = new Date(now.getTime());
  endUtc.setUTCHours(0, 0, 0, 0);

  const buckets = new Map<string, DailyActivityPoint>();
  const orderedKeys: string[] = [];

  for (let i = daysCount - 1; i >= 0; i -= 1) {
    const dt = new Date(endUtc.getTime());
    dt.setUTCDate(endUtc.getUTCDate() - i);
    const key = toUtcDayKey(dt);
    orderedKeys.push(key);
    buckets.set(key, {
      dateKey: key,
      label: formatDayLabel(key),
      galleryViews: 0,
      photoViews: 0,
      favorites: 0,
      downloads: 0,
      clientEvents: 0,
      guestEvents: 0,
      total: 0,
    });
  }

  for (const ev of events) {
    if (ev.eventType === "favorite_remove") continue;
    if (audience !== "all" && ev.actorRole !== audience) continue;
    const key = toUtcDayKey(ev.createdAt);
    const bucket = buckets.get(key);
    if (!bucket) continue;

    if (ev.eventType === "gallery_view") bucket.galleryViews += 1;
    else if (ev.eventType === "photo_view") bucket.photoViews += 1;
    else if (ev.eventType === "favorite_add") bucket.favorites += 1;
    else if (
      ev.eventType === "photo_download" ||
      ev.eventType === "zip_download"
    ) {
      bucket.downloads += 1;
    }

    if (ev.actorRole === "client") bucket.clientEvents += 1;
    else bucket.guestEvents += 1;
    bucket.total += 1;
  }

  return orderedKeys.map((key) => buckets.get(key)!);
}

function formatActivityItem(
  ev: AnalyticsEventRow,
  galleryTitle: string,
  visitorById: ReadonlyMap<string, AnalyticsVisitorRow>,
  photoById: ReadonlyMap<string, AnalyticsPhotoRow>,
): FormattedActivityItem {
  const visitor = ev.visitorId ? visitorById.get(ev.visitorId) : null;
  const actor = formatVisitorDisplayName(visitor, ev.actorRole);
  const photo = ev.photoId ? photoById.get(ev.photoId) : null;
  const meta = ev.metadata ?? null;

  let actionLabel = "Visited gallery";
  let detailLabel: string | null = null;

  if (ev.eventType === "gallery_view") {
    actionLabel = "Visited gallery";
  } else if (ev.eventType === "photo_view") {
    actionLabel = "Viewed photo";
    detailLabel = photo?.filename ?? null;
  } else if (ev.eventType === "photo_download") {
    const sizeLabel = ev.downloadSize === "full" ? "full-res" : "web-size";
    actionLabel = `Downloaded ${sizeLabel} photo`;
    detailLabel = photo?.filename ?? null;
  } else if (ev.eventType === "zip_download") {
    const sizeLabel = ev.downloadSize === "full" ? "full-res" : "web-size";
    const scopeText =
      ev.downloadScope === "gallery"
        ? "Full gallery ZIP"
        : ev.downloadScope === "scene"
          ? `Folder ZIP${meta?.scopeLabel ? ` (${meta.scopeLabel})` : ""}`
          : ev.downloadScope === "favorites"
            ? `Favorites ZIP${meta?.scopeLabel ? ` (${meta.scopeLabel})` : ""}`
            : "Selected photos ZIP";
    const partText =
      meta?.totalParts && meta.totalParts > 1 && meta.partNumber
        ? ` · Part ${meta.partNumber}/${meta.totalParts}`
        : "";
    actionLabel = `Downloaded ${scopeText}`;
    detailLabel = `${ev.photoCount.toLocaleString()} ${ev.photoCount === 1 ? "photo" : "photos"} · ${sizeLabel}${partText}`;
  } else if (ev.eventType === "favorite_add") {
    actionLabel = meta?.listName
      ? `Favorited in "${meta.listName}"`
      : "Favorited photo";
    detailLabel = photo?.filename ?? null;
  } else if (ev.eventType === "favorite_remove") {
    actionLabel = meta?.listName
      ? `Removed from "${meta.listName}"`
      : "Removed favorite";
    detailLabel = photo?.filename ?? null;
  }

  return {
    id: ev.id,
    galleryId: ev.galleryId,
    galleryTitle,
    eventType: ev.eventType,
    actorRole: ev.actorRole,
    actorLabel: actor.label,
    actorSubLabel: actor.subLabel,
    isAnonymous: actor.isAnonymous,
    actionLabel,
    detailLabel,
    photoId: ev.photoId,
    photoFilename: photo?.filename ?? null,
    createdAt: ev.createdAt,
  };
}

function computeEngagementScore(
  views: number,
  favorites: number,
  downloads: number,
  galleryViews = 0,
): number {
  return galleryViews + views + favorites * 4 + downloads * 5;
}

export function computeStudioAnalyticsReport(opts: {
  galleries: readonly AnalyticsGalleryRow[];
  events: readonly AnalyticsEventRow[];
  visitors: readonly AnalyticsVisitorRow[];
  favorites: readonly AnalyticsFavoriteRow[];
  photos: readonly AnalyticsPhotoRow[];
  range: AnalyticsRange;
  audience: AnalyticsAudience;
  sort: StudioGalleryAnalyticsSort;
  now?: Date;
}): StudioAnalyticsReport {
  const now = opts.now ?? new Date();
  const rangeStart = getAnalyticsRangeStart(opts.range, now);

  const filteredEvents = rangeStart
    ? opts.events.filter((e) => e.createdAt.getTime() >= rangeStart.getTime())
    : [...opts.events];
  const filteredFavorites = rangeStart
    ? opts.favorites.filter((f) => f.createdAt.getTime() >= rangeStart.getTime())
    : [...opts.favorites];

  const galleryById = new Map(opts.galleries.map((g) => [g.id, g]));
  const visitorById = new Map(opts.visitors.map((v) => [v.id, v]));
  const photoById = new Map(opts.photos.map((p) => [p.id, p]));

  type GalleryAccumulator = {
    gallery: AnalyticsGalleryRow;
    galleryViews: RoleSplit;
    photoViews: RoleSplit;
    favorites: RoleSplit;
    favoriteListIds: Set<string>;
    downloads: RoleSplit;
    downloadedPhotos: RoleSplit;
    clientVisitorIds: Set<string>;
    guestVisitorIds: Set<string>;
    anonSessionKeys: Set<string>;
    lastActivityAt: Date | null;
  };

  const accByGallery = new Map<string, GalleryAccumulator>();
  for (const g of opts.galleries) {
    accByGallery.set(g.id, {
      gallery: g,
      galleryViews: createRoleSplit(),
      photoViews: createRoleSplit(),
      favorites: createRoleSplit(),
      favoriteListIds: new Set<string>(),
      downloads: createRoleSplit(),
      downloadedPhotos: createRoleSplit(),
      clientVisitorIds: new Set<string>(),
      guestVisitorIds: new Set<string>(),
      anonSessionKeys: new Set<string>(),
      lastActivityAt: null,
    });
  }

  const updateLast = (acc: GalleryAccumulator, dt: Date) => {
    if (!acc.lastActivityAt || dt.getTime() > acc.lastActivityAt.getTime()) {
      acc.lastActivityAt = dt;
    }
  };

  const globalClientKeys = new Set<string>();
  const globalGuestKeys = new Set<string>();
  const globalAnonKeys = new Set<string>();

  type PhotoAcc = {
    photo: AnalyticsPhotoRow;
    galleryTitle: string;
    views: RoleSplit;
    favorites: RoleSplit;
    downloads: RoleSplit;
    singleDownloads: number;
    zipSelectionDownloads: number;
    fullDownloads: number;
    webDownloads: number;
    lastActivityAt: Date | null;
  };
  const photoAccMap = new Map<string, PhotoAcc>();
  const getPhotoAcc = (photoId: string): PhotoAcc | null => {
    const existing = photoAccMap.get(photoId);
    if (existing) return existing;
    const photo = photoById.get(photoId);
    if (!photo) return null;
    const galleryTitle = galleryById.get(photo.galleryId)?.title ?? "Gallery";
    const created: PhotoAcc = {
      photo,
      galleryTitle,
      views: createRoleSplit(),
      favorites: createRoleSplit(),
      downloads: createRoleSplit(),
      singleDownloads: 0,
      zipSelectionDownloads: 0,
      fullDownloads: 0,
      webDownloads: 0,
      lastActivityAt: null,
    };
    photoAccMap.set(photoId, created);
    return created;
  };

  let singleDownloads = 0;
  let zipDownloads = 0;

  for (const ev of filteredEvents) {
    const acc = accByGallery.get(ev.galleryId);
    if (!acc) continue;
    updateLast(acc, ev.createdAt);

    if (ev.visitorId) {
      if (ev.actorRole === "client") {
        acc.clientVisitorIds.add(ev.visitorId);
        globalClientKeys.add(ev.visitorId);
      } else {
        acc.guestVisitorIds.add(ev.visitorId);
        globalGuestKeys.add(ev.visitorId);
      }
    } else if (ev.actorRole === "guest" && ev.sessionKey) {
      acc.anonSessionKeys.add(ev.sessionKey);
      globalAnonKeys.add(`${ev.galleryId}:${ev.sessionKey}`);
    }

    if (ev.eventType === "gallery_view") {
      addToRoleSplit(acc.galleryViews, ev.actorRole, 1);
    } else if (ev.eventType === "photo_view") {
      addToRoleSplit(acc.photoViews, ev.actorRole, 1);
      if (ev.photoId) {
        const pAcc = getPhotoAcc(ev.photoId);
        if (pAcc) {
          addToRoleSplit(pAcc.views, ev.actorRole, 1);
          if (
            !pAcc.lastActivityAt ||
            ev.createdAt.getTime() > pAcc.lastActivityAt.getTime()
          ) {
            pAcc.lastActivityAt = ev.createdAt;
          }
        }
      }
    } else if (ev.eventType === "photo_download") {
      addToRoleSplit(acc.downloads, ev.actorRole, 1);
      addToRoleSplit(acc.downloadedPhotos, ev.actorRole, 1);
      if (opts.audience === "all" || ev.actorRole === opts.audience) {
        singleDownloads += 1;
      }
      if (ev.photoId) {
        const pAcc = getPhotoAcc(ev.photoId);
        if (pAcc) {
          addToRoleSplit(pAcc.downloads, ev.actorRole, 1);
          pAcc.singleDownloads += 1;
          if (ev.downloadSize === "full") pAcc.fullDownloads += 1;
          else pAcc.webDownloads += 1;
          if (
            !pAcc.lastActivityAt ||
            ev.createdAt.getTime() > pAcc.lastActivityAt.getTime()
          ) {
            pAcc.lastActivityAt = ev.createdAt;
          }
        }
      }
    } else if (ev.eventType === "zip_download") {
      addToRoleSplit(acc.downloads, ev.actorRole, 1);
      addToRoleSplit(acc.downloadedPhotos, ev.actorRole, Math.max(1, ev.photoCount));
      if (opts.audience === "all" || ev.actorRole === opts.audience) {
        zipDownloads += 1;
      }
      const metaPhotoIds = ev.metadata?.photoIds;
      if (Array.isArray(metaPhotoIds) && metaPhotoIds.length > 0) {
        for (const pid of metaPhotoIds) {
          const pAcc = getPhotoAcc(pid);
          if (!pAcc) continue;
          addToRoleSplit(pAcc.downloads, ev.actorRole, 1);
          pAcc.zipSelectionDownloads += 1;
          if (ev.downloadSize === "full") pAcc.fullDownloads += 1;
          else pAcc.webDownloads += 1;
          if (
            !pAcc.lastActivityAt ||
            ev.createdAt.getTime() > pAcc.lastActivityAt.getTime()
          ) {
            pAcc.lastActivityAt = ev.createdAt;
          }
        }
      }
    }
  }

  // Live favorites (covers both newly tracked and historical pre-migration favorites!)
  for (const fav of filteredFavorites) {
    const acc = accByGallery.get(fav.galleryId);
    if (!acc) continue;
    addToRoleSplit(acc.favorites, fav.visitorRole, 1);
    acc.favoriteListIds.add(fav.listId);
    updateLast(acc, fav.createdAt);
    if (fav.visitorRole === "client") {
      acc.clientVisitorIds.add(fav.visitorId);
      globalClientKeys.add(fav.visitorId);
    } else {
      acc.guestVisitorIds.add(fav.visitorId);
      globalGuestKeys.add(fav.visitorId);
    }

    const pAcc = getPhotoAcc(fav.photoId);
    if (pAcc) {
      addToRoleSplit(pAcc.favorites, fav.visitorRole, 1);
      if (
        !pAcc.lastActivityAt ||
        fav.createdAt.getTime() > pAcc.lastActivityAt.getTime()
      ) {
        pAcc.lastActivityAt = fav.createdAt;
      }
    }
  }

  // Legacy visitor fallback for "all" time range so pre-existing galleries show accurate totals
  // without double-counting events already logged in gallery_analytics_events.
  if (opts.range === "all") {
    const legacyViewsByGallery = new Map<string, RoleSplit>();
    const legacyDownloadsByGallery = new Map<string, RoleSplit>();

    for (const v of opts.visitors) {
      const acc = accByGallery.get(v.galleryId);
      if (!acc) continue;
      if (v.viewCount > 0 || v.downloadCount > 0) {
        updateLast(acc, v.lastViewedAt);
      }
      if (v.role === "client") {
        acc.clientVisitorIds.add(v.id);
        globalClientKeys.add(v.id);
      } else {
        acc.guestVisitorIds.add(v.id);
        globalGuestKeys.add(v.id);
      }

      const viewsSplit = legacyViewsByGallery.get(v.galleryId) ?? createRoleSplit();
      addToRoleSplit(viewsSplit, v.role, v.viewCount);
      legacyViewsByGallery.set(v.galleryId, viewsSplit);

      const dlSplit = legacyDownloadsByGallery.get(v.galleryId) ?? createRoleSplit();
      addToRoleSplit(dlSplit, v.role, v.downloadCount);
      legacyDownloadsByGallery.set(v.galleryId, dlSplit);
    }

    for (const [gid, acc] of accByGallery) {
      const legacyViews = legacyViewsByGallery.get(gid);
      if (legacyViews) {
        acc.galleryViews = createRoleSplit(
          Math.max(acc.galleryViews.client, legacyViews.client),
          Math.max(acc.galleryViews.guest, legacyViews.guest),
        );
      }
      const legacyDl = legacyDownloadsByGallery.get(gid);
      if (legacyDl) {
        const nextClientDl = Math.max(acc.downloads.client, legacyDl.client);
        const nextGuestDl = Math.max(acc.downloads.guest, legacyDl.guest);
        acc.downloads = createRoleSplit(nextClientDl, nextGuestDl);
        acc.downloadedPhotos = createRoleSplit(
          Math.max(acc.downloadedPhotos.client, nextClientDl),
          Math.max(acc.downloadedPhotos.guest, nextGuestDl),
        );
      }
    }
  }

  const totalGalleryViews = createRoleSplit();
  const totalPhotoViews = createRoleSplit();
  const totalFavorites = createRoleSplit();
  const totalDownloads = createRoleSplit();
  const totalDownloadedPhotos = createRoleSplit();
  let activeGalleriesWithActivity = 0;

  const gallerySummaries: StudioGalleryAnalyticsSummary[] = [];
  for (const acc of accByGallery.values()) {
    addToRoleSplit(totalGalleryViews, "client", acc.galleryViews.client);
    addToRoleSplit(totalGalleryViews, "guest", acc.galleryViews.guest);
    addToRoleSplit(totalPhotoViews, "client", acc.photoViews.client);
    addToRoleSplit(totalPhotoViews, "guest", acc.photoViews.guest);
    addToRoleSplit(totalFavorites, "client", acc.favorites.client);
    addToRoleSplit(totalFavorites, "guest", acc.favorites.guest);
    addToRoleSplit(totalDownloads, "client", acc.downloads.client);
    addToRoleSplit(totalDownloads, "guest", acc.downloads.guest);
    addToRoleSplit(totalDownloadedPhotos, "client", acc.downloadedPhotos.client);
    addToRoleSplit(totalDownloadedPhotos, "guest", acc.downloadedPhotos.guest);

    const gViews = pickAudienceCount(acc.galleryViews, opts.audience);
    const pViews = pickAudienceCount(acc.photoViews, opts.audience);
    const favs = pickAudienceCount(acc.favorites, opts.audience);
    const dls = pickAudienceCount(acc.downloads, opts.audience);
    const score = computeEngagementScore(pViews, favs, dls, gViews);
    if (score > 0) activeGalleriesWithActivity += 1;

    gallerySummaries.push({
      id: acc.gallery.id,
      slug: acc.gallery.slug,
      title: acc.gallery.title,
      status: acc.gallery.status,
      privacyMode: acc.gallery.privacyMode,
      clientName: acc.gallery.clientName,
      coverPhotoId: acc.gallery.coverPhotoId,
      photoCount: acc.gallery.photoCount,
      galleryViews: acc.galleryViews,
      photoViews: acc.photoViews,
      favorites: acc.favorites,
      favoriteListCount: acc.favoriteListIds.size,
      downloads: acc.downloads,
      downloadedPhotos: acc.downloadedPhotos,
      uniqueClients: acc.clientVisitorIds.size,
      identifiedGuests: acc.guestVisitorIds.size,
      anonymousGuestSessions: acc.anonSessionKeys.size,
      lastActivityAt: acc.lastActivityAt,
      engagementScore: score,
    });
  }

  gallerySummaries.sort((a, b) => {
    if (opts.sort === "views") {
      return (
        pickAudienceCount(b.galleryViews, opts.audience) -
          pickAudienceCount(a.galleryViews, opts.audience) ||
        b.engagementScore - a.engagementScore
      );
    }
    if (opts.sort === "photo_views") {
      return (
        pickAudienceCount(b.photoViews, opts.audience) -
          pickAudienceCount(a.photoViews, opts.audience) ||
        b.engagementScore - a.engagementScore
      );
    }
    if (opts.sort === "favorites") {
      return (
        pickAudienceCount(b.favorites, opts.audience) -
          pickAudienceCount(a.favorites, opts.audience) ||
        b.engagementScore - a.engagementScore
      );
    }
    if (opts.sort === "downloads") {
      return (
        pickAudienceCount(b.downloads, opts.audience) -
          pickAudienceCount(a.downloads, opts.audience) ||
        b.engagementScore - a.engagementScore
      );
    }
    if (opts.sort === "recent") {
      return (
        (b.lastActivityAt?.getTime() ?? 0) - (a.lastActivityAt?.getTime() ?? 0) ||
        b.engagementScore - a.engagementScore
      );
    }
    return (
      b.engagementScore - a.engagementScore ||
      (b.lastActivityAt?.getTime() ?? 0) - (a.lastActivityAt?.getTime() ?? 0)
    );
  });

  const topPhotos: PhotoAnalyticsSummary[] = [];
  for (const pAcc of photoAccMap.values()) {
    const v = pickAudienceCount(pAcc.views, opts.audience);
    const f = pickAudienceCount(pAcc.favorites, opts.audience);
    const d = pickAudienceCount(pAcc.downloads, opts.audience);
    const score = computeEngagementScore(v, f, d);
    if (score <= 0) continue;
    topPhotos.push({
      photoId: pAcc.photo.id,
      galleryId: pAcc.photo.galleryId,
      galleryTitle: pAcc.galleryTitle,
      filename: pAcc.photo.filename,
      sceneId: pAcc.photo.sceneId,
      sceneName: null,
      views: pAcc.views,
      favorites: pAcc.favorites,
      favoriteActorNames: [],
      hasNotes: false,
      downloads: pAcc.downloads,
      singleDownloads: pAcc.singleDownloads,
      zipSelectionDownloads: pAcc.zipSelectionDownloads,
      fullDownloads: pAcc.fullDownloads,
      webDownloads: pAcc.webDownloads,
      engagementScore: score,
      lastActivityAt: pAcc.lastActivityAt,
    });
  }
  topPhotos.sort(
    (a, b) =>
      b.engagementScore - a.engagementScore ||
      (b.lastActivityAt?.getTime() ?? 0) - (a.lastActivityAt?.getTime() ?? 0),
  );

  const recentActivity = filteredEvents
    .filter(
      (ev) =>
        ev.eventType !== "favorite_remove" &&
        (opts.audience === "all" || ev.actorRole === opts.audience),
    )
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 25)
    .map((ev) =>
      formatActivityItem(
        ev,
        galleryById.get(ev.galleryId)?.title ?? "Gallery",
        visitorById,
        photoById,
      ),
    );

  return {
    range: opts.range,
    audience: opts.audience,
    sort: opts.sort,
    totals: {
      galleryViews: totalGalleryViews,
      photoViews: totalPhotoViews,
      favorites: totalFavorites,
      downloads: totalDownloads,
      downloadedPhotos: totalDownloadedPhotos,
      singleDownloads,
      zipDownloads,
      uniqueClients: globalClientKeys.size,
      identifiedGuests: globalGuestKeys.size,
      anonymousGuestSessions: globalAnonKeys.size,
      activeGalleriesWithActivity,
    },
    dailySeries: buildDailySeries(filteredEvents, opts.range, opts.audience, now),
    galleries: gallerySummaries,
    topPhotos: topPhotos.slice(0, 8),
    recentActivity,
  };
}

export function computeGalleryAnalyticsReport(opts: {
  gallery: Pick<Gallery, "id" | "title">;
  scenes: ReadonlyArray<{ id: string; name: string }>;
  photos: readonly AnalyticsPhotoRow[];
  events: readonly AnalyticsEventRow[];
  visitors: readonly AnalyticsVisitorRow[];
  favorites: readonly AnalyticsFavoriteRow[];
  favoriteListIds: readonly string[];
  range: AnalyticsRange;
  audience: AnalyticsAudience;
  photoSort: PhotoAnalyticsSort;
  now?: Date;
}): GalleryAnalyticsReport {
  const now = opts.now ?? new Date();
  const rangeStart = getAnalyticsRangeStart(opts.range, now);

  const filteredEvents = rangeStart
    ? opts.events.filter((e) => e.createdAt.getTime() >= rangeStart.getTime())
    : [...opts.events];
  const filteredFavorites = rangeStart
    ? opts.favorites.filter((f) => f.createdAt.getTime() >= rangeStart.getTime())
    : [...opts.favorites];

  const sceneNameById = new Map(opts.scenes.map((s) => [s.id, s.name]));
  const photoById = new Map(opts.photos.map((p) => [p.id, p]));
  const visitorById = new Map(opts.visitors.map((v) => [v.id, v]));

  const galleryViews = createRoleSplit();
  const photoViews = createRoleSplit();
  const favorites = createRoleSplit();
  const downloads = createRoleSplit();
  const downloadedPhotos = createRoleSplit();

  let singleDownloads = 0;
  let zipDownloads = 0;

  const downloadBreakdown: DownloadBreakdown = {
    single: createRoleSplit(),
    galleryZip: createRoleSplit(),
    sceneZip: createRoleSplit(),
    favoritesZip: createRoleSplit(),
    selectionZip: createRoleSplit(),
    fullRes: createRoleSplit(),
    webSize: createRoleSplit(),
  };

  const clientVisitorIds = new Set<string>();
  const guestVisitorIds = new Set<string>();
  const anonSessions = new Set<string>();
  const viewedPhotoIds = new Set<string>();

  const anonSummary: AnonymousGuestSummary = {
    estimatedSessions: 0,
    galleryViews: 0,
    photoViews: 0,
    downloadsCount: 0,
    downloadedPhotos: 0,
    lastActiveAt: null,
  };

  type PerVisitorAcc = {
    visitor: AnalyticsVisitorRow;
    galleryViews: number;
    photoViews: number;
    favoritesCount: number;
    downloadsCount: number;
    downloadedPhotos: number;
    lastActiveAt: Date;
  };
  const visitorAccMap = new Map<string, PerVisitorAcc>();
  for (const v of opts.visitors) {
    visitorAccMap.set(v.id, {
      visitor: v,
      galleryViews: 0,
      photoViews: 0,
      favoritesCount: 0,
      downloadsCount: 0,
      downloadedPhotos: 0,
      lastActiveAt: v.lastViewedAt,
    });
  }

  type PerPhotoAcc = {
    photo: AnalyticsPhotoRow;
    views: RoleSplit;
    favorites: RoleSplit;
    favoriteActorNames: Set<string>;
    hasNotes: boolean;
    downloads: RoleSplit;
    singleDownloads: number;
    zipSelectionDownloads: number;
    fullDownloads: number;
    webDownloads: number;
    lastActivityAt: Date | null;
  };
  const photoAccMap = new Map<string, PerPhotoAcc>();
  for (const p of opts.photos) {
    photoAccMap.set(p.id, {
      photo: p,
      views: createRoleSplit(),
      favorites: createRoleSplit(),
      favoriteActorNames: new Set<string>(),
      hasNotes: false,
      downloads: createRoleSplit(),
      singleDownloads: 0,
      zipSelectionDownloads: 0,
      fullDownloads: 0,
      webDownloads: 0,
      lastActivityAt: null,
    });
  }

  const touchPhotoTime = (acc: PerPhotoAcc, dt: Date) => {
    if (!acc.lastActivityAt || dt.getTime() > acc.lastActivityAt.getTime()) {
      acc.lastActivityAt = dt;
    }
  };

  for (const ev of filteredEvents) {
    const vAcc = ev.visitorId ? visitorAccMap.get(ev.visitorId) : null;
    if (vAcc && ev.createdAt.getTime() > vAcc.lastActiveAt.getTime()) {
      vAcc.lastActiveAt = ev.createdAt;
    }

    const isAnonGuest = !ev.visitorId && ev.actorRole === "guest";
    if (ev.visitorId) {
      if (ev.actorRole === "client") clientVisitorIds.add(ev.visitorId);
      else guestVisitorIds.add(ev.visitorId);
    } else if (isAnonGuest) {
      if (ev.sessionKey) anonSessions.add(ev.sessionKey);
      if (
        !anonSummary.lastActiveAt ||
        ev.createdAt.getTime() > anonSummary.lastActiveAt.getTime()
      ) {
        anonSummary.lastActiveAt = ev.createdAt;
      }
    }

    if (ev.eventType === "gallery_view") {
      addToRoleSplit(galleryViews, ev.actorRole, 1);
      if (vAcc) vAcc.galleryViews += 1;
      if (isAnonGuest) anonSummary.galleryViews += 1;
    } else if (ev.eventType === "photo_view") {
      addToRoleSplit(photoViews, ev.actorRole, 1);
      if (vAcc) vAcc.photoViews += 1;
      if (isAnonGuest) anonSummary.photoViews += 1;
      if (ev.photoId) {
        if (opts.audience === "all" || ev.actorRole === opts.audience) {
          viewedPhotoIds.add(ev.photoId);
        }
        const pAcc = photoAccMap.get(ev.photoId);
        if (pAcc) {
          addToRoleSplit(pAcc.views, ev.actorRole, 1);
          touchPhotoTime(pAcc, ev.createdAt);
        }
      }
    } else if (ev.eventType === "photo_download") {
      addToRoleSplit(downloads, ev.actorRole, 1);
      addToRoleSplit(downloadedPhotos, ev.actorRole, 1);
      addToRoleSplit(downloadBreakdown.single, ev.actorRole, 1);
      if (ev.downloadSize === "full") {
        addToRoleSplit(downloadBreakdown.fullRes, ev.actorRole, 1);
      } else {
        addToRoleSplit(downloadBreakdown.webSize, ev.actorRole, 1);
      }
      if (opts.audience === "all" || ev.actorRole === opts.audience) {
        singleDownloads += 1;
      }
      if (vAcc) {
        vAcc.downloadsCount += 1;
        vAcc.downloadedPhotos += 1;
      }
      if (isAnonGuest) {
        anonSummary.downloadsCount += 1;
        anonSummary.downloadedPhotos += 1;
      }
      if (ev.photoId) {
        const pAcc = photoAccMap.get(ev.photoId);
        if (pAcc) {
          addToRoleSplit(pAcc.downloads, ev.actorRole, 1);
          pAcc.singleDownloads += 1;
          if (ev.downloadSize === "full") pAcc.fullDownloads += 1;
          else pAcc.webDownloads += 1;
          touchPhotoTime(pAcc, ev.createdAt);
        }
      }
    } else if (ev.eventType === "zip_download") {
      const count = Math.max(1, ev.photoCount);
      addToRoleSplit(downloads, ev.actorRole, 1);
      addToRoleSplit(downloadedPhotos, ev.actorRole, count);
      if (ev.downloadScope === "gallery") {
        addToRoleSplit(downloadBreakdown.galleryZip, ev.actorRole, 1);
      } else if (ev.downloadScope === "scene") {
        addToRoleSplit(downloadBreakdown.sceneZip, ev.actorRole, 1);
      } else if (ev.downloadScope === "favorites") {
        addToRoleSplit(downloadBreakdown.favoritesZip, ev.actorRole, 1);
      } else {
        addToRoleSplit(downloadBreakdown.selectionZip, ev.actorRole, 1);
      }
      if (ev.downloadSize === "full") {
        addToRoleSplit(downloadBreakdown.fullRes, ev.actorRole, 1);
      } else {
        addToRoleSplit(downloadBreakdown.webSize, ev.actorRole, 1);
      }
      if (opts.audience === "all" || ev.actorRole === opts.audience) {
        zipDownloads += 1;
      }
      if (vAcc) {
        vAcc.downloadsCount += 1;
        vAcc.downloadedPhotos += count;
      }
      if (isAnonGuest) {
        anonSummary.downloadsCount += 1;
        anonSummary.downloadedPhotos += count;
      }
      const metaPhotoIds = ev.metadata?.photoIds;
      if (Array.isArray(metaPhotoIds) && metaPhotoIds.length > 0) {
        for (const pid of metaPhotoIds) {
          const pAcc = photoAccMap.get(pid);
          if (!pAcc) continue;
          addToRoleSplit(pAcc.downloads, ev.actorRole, 1);
          pAcc.zipSelectionDownloads += 1;
          if (ev.downloadSize === "full") pAcc.fullDownloads += 1;
          else pAcc.webDownloads += 1;
          touchPhotoTime(pAcc, ev.createdAt);
        }
      }
    }
  }

  const activeFavListIds = new Set<string>();
  for (const fav of filteredFavorites) {
    addToRoleSplit(favorites, fav.visitorRole, 1);
    activeFavListIds.add(fav.listId);
    if (fav.visitorRole === "client") clientVisitorIds.add(fav.visitorId);
    else guestVisitorIds.add(fav.visitorId);

    const vAcc = visitorAccMap.get(fav.visitorId);
    if (vAcc) {
      vAcc.favoritesCount += 1;
      if (fav.createdAt.getTime() > vAcc.lastActiveAt.getTime()) {
        vAcc.lastActiveAt = fav.createdAt;
      }
    }

    const pAcc = photoAccMap.get(fav.photoId);
    if (pAcc) {
      addToRoleSplit(pAcc.favorites, fav.visitorRole, 1);
      const actor = formatVisitorDisplayName(
        {
          name: fav.visitorName,
          email: fav.visitorEmail,
          role: fav.visitorRole,
        },
        fav.visitorRole,
      );
      pAcc.favoriteActorNames.add(actor.label);
      if (fav.note && fav.note.trim()) pAcc.hasNotes = true;
      touchPhotoTime(pAcc, fav.createdAt);
    }
  }

  // Legacy visitor fallback for "all" time range.
  if (opts.range === "all") {
    const legacyViews = createRoleSplit();
    const legacyDl = createRoleSplit();
    for (const vAcc of visitorAccMap.values()) {
      const v = vAcc.visitor;
      if (v.role === "client") clientVisitorIds.add(v.id);
      else guestVisitorIds.add(v.id);

      vAcc.galleryViews = Math.max(vAcc.galleryViews, v.viewCount);
      vAcc.downloadsCount = Math.max(vAcc.downloadsCount, v.downloadCount);
      vAcc.downloadedPhotos = Math.max(
        vAcc.downloadedPhotos,
        vAcc.downloadsCount,
      );
      addToRoleSplit(legacyViews, v.role, v.viewCount);
      addToRoleSplit(legacyDl, v.role, v.downloadCount);
    }

    galleryViews.client = Math.max(galleryViews.client, legacyViews.client);
    galleryViews.guest = Math.max(galleryViews.guest, legacyViews.guest);
    galleryViews.total = galleryViews.client + galleryViews.guest;

    downloads.client = Math.max(downloads.client, legacyDl.client);
    downloads.guest = Math.max(downloads.guest, legacyDl.guest);
    downloads.total = downloads.client + downloads.guest;

    downloadedPhotos.client = Math.max(
      downloadedPhotos.client,
      downloads.client,
    );
    downloadedPhotos.guest = Math.max(downloadedPhotos.guest, downloads.guest);
    downloadedPhotos.total = downloadedPhotos.client + downloadedPhotos.guest;
  }

  anonSummary.estimatedSessions =
    anonSessions.size > 0
      ? anonSessions.size
      : anonSummary.galleryViews > 0 ||
          anonSummary.photoViews > 0 ||
          anonSummary.downloadsCount > 0
        ? 1
        : 0;

  // Build per-photo stats and scene rollups
  const sceneAccMap = new Map<
    string,
    {
      sceneId: string | null;
      sceneName: string;
      photoCount: number;
      viewedPhotoCount: number;
      photoViews: RoleSplit;
      favorites: RoleSplit;
      downloads: RoleSplit;
    }
  >();

  for (const s of opts.scenes) {
    sceneAccMap.set(s.id, {
      sceneId: s.id,
      sceneName: s.name,
      photoCount: 0,
      viewedPhotoCount: 0,
      photoViews: createRoleSplit(),
      favorites: createRoleSplit(),
      downloads: createRoleSplit(),
    });
  }

  const engagedPhotos: PhotoAnalyticsSummary[] = [];
  let unviewedPhotosCount = 0;

  for (const pAcc of photoAccMap.values()) {
    const vCount = pickAudienceCount(pAcc.views, opts.audience);
    const fCount = pickAudienceCount(pAcc.favorites, opts.audience);
    const dCount = pickAudienceCount(pAcc.downloads, opts.audience);
    const score = computeEngagementScore(vCount, fCount, dCount);

    if (vCount === 0) unviewedPhotosCount += 1;

    const sceneKey = pAcc.photo.sceneId ?? "__unassigned__";
    let sAcc = sceneAccMap.get(sceneKey);
    if (!sAcc) {
      sAcc = {
        sceneId: pAcc.photo.sceneId,
        sceneName: pAcc.photo.sceneId
          ? (sceneNameById.get(pAcc.photo.sceneId) ?? "Folder")
          : "Unassigned",
        photoCount: 0,
        viewedPhotoCount: 0,
        photoViews: createRoleSplit(),
        favorites: createRoleSplit(),
        downloads: createRoleSplit(),
      };
      sceneAccMap.set(sceneKey, sAcc);
    }
    sAcc.photoCount += 1;
    if (vCount > 0) sAcc.viewedPhotoCount += 1;
    addToRoleSplit(sAcc.photoViews, "client", pAcc.views.client);
    addToRoleSplit(sAcc.photoViews, "guest", pAcc.views.guest);
    addToRoleSplit(sAcc.favorites, "client", pAcc.favorites.client);
    addToRoleSplit(sAcc.favorites, "guest", pAcc.favorites.guest);
    addToRoleSplit(sAcc.downloads, "client", pAcc.downloads.client);
    addToRoleSplit(sAcc.downloads, "guest", pAcc.downloads.guest);

    if (score > 0) {
      engagedPhotos.push({
        photoId: pAcc.photo.id,
        galleryId: pAcc.photo.galleryId,
        galleryTitle: opts.gallery.title,
        filename: pAcc.photo.filename,
        sceneId: pAcc.photo.sceneId,
        sceneName: pAcc.photo.sceneId
          ? (sceneNameById.get(pAcc.photo.sceneId) ?? null)
          : null,
        views: pAcc.views,
        favorites: pAcc.favorites,
        favoriteActorNames: Array.from(pAcc.favoriteActorNames),
        hasNotes: pAcc.hasNotes,
        downloads: pAcc.downloads,
        singleDownloads: pAcc.singleDownloads,
        zipSelectionDownloads: pAcc.zipSelectionDownloads,
        fullDownloads: pAcc.fullDownloads,
        webDownloads: pAcc.webDownloads,
        engagementScore: score,
        lastActivityAt: pAcc.lastActivityAt,
      });
    }
  }

  engagedPhotos.sort((a, b) => {
    if (opts.photoSort === "views") {
      return (
        pickAudienceCount(b.views, opts.audience) -
          pickAudienceCount(a.views, opts.audience) ||
        b.engagementScore - a.engagementScore
      );
    }
    if (opts.photoSort === "favorites") {
      return (
        pickAudienceCount(b.favorites, opts.audience) -
          pickAudienceCount(a.favorites, opts.audience) ||
        b.engagementScore - a.engagementScore
      );
    }
    if (opts.photoSort === "downloads") {
      return (
        pickAudienceCount(b.downloads, opts.audience) -
          pickAudienceCount(a.downloads, opts.audience) ||
        b.engagementScore - a.engagementScore
      );
    }
    return (
      b.engagementScore - a.engagementScore ||
      pickAudienceCount(b.views, opts.audience) -
        pickAudienceCount(a.views, opts.audience)
    );
  });

  const sceneStats: SceneAnalyticsSummary[] = Array.from(sceneAccMap.values())
    .filter((s) => s.photoCount > 0)
    .sort((a, b) => {
      const scoreB = computeEngagementScore(
        pickAudienceCount(b.photoViews, opts.audience),
        pickAudienceCount(b.favorites, opts.audience),
        pickAudienceCount(b.downloads, opts.audience),
      );
      const scoreA = computeEngagementScore(
        pickAudienceCount(a.photoViews, opts.audience),
        pickAudienceCount(a.favorites, opts.audience),
        pickAudienceCount(a.downloads, opts.audience),
      );
      return scoreB - scoreA || b.photoCount - a.photoCount;
    });

  const visitorStats: VisitorAnalyticsSummary[] = Array.from(
    visitorAccMap.values(),
  )
    .filter((vAcc) => {
      if (opts.audience !== "all" && vAcc.visitor.role !== opts.audience) {
        return false;
      }
      if (opts.range === "all") return true;
      return (
        vAcc.galleryViews > 0 ||
        vAcc.photoViews > 0 ||
        vAcc.favoritesCount > 0 ||
        vAcc.downloadsCount > 0
      );
    })
    .map((vAcc) => {
      const v = vAcc.visitor;
      const actor = formatVisitorDisplayName(v, v.role);
      return {
        id: v.id,
        displayName: actor.label,
        email: v.email,
        isSynthetic: isSyntheticVisitorEmail(v.email),
        role: v.role,
        galleryViews: vAcc.galleryViews,
        photoViews: vAcc.photoViews,
        favoritesCount: vAcc.favoritesCount,
        downloadsCount: vAcc.downloadsCount,
        downloadedPhotos: vAcc.downloadedPhotos,
        firstSeenAt: v.firstViewedAt,
        lastActiveAt: vAcc.lastActiveAt,
      };
    })
    .sort((a, b) => {
      if (a.role !== b.role) return a.role === "client" ? -1 : 1;
      return b.lastActiveAt.getTime() - a.lastActiveAt.getTime();
    });

  const recentActivity = filteredEvents
    .filter(
      (ev) =>
        ev.eventType !== "favorite_remove" &&
        (opts.audience === "all" || ev.actorRole === opts.audience),
    )
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 50)
    .map((ev) =>
      formatActivityItem(ev, opts.gallery.title, visitorById, photoById),
    );

  return {
    range: opts.range,
    audience: opts.audience,
    photoSort: opts.photoSort,
    totals: {
      galleryViews,
      photoViews,
      uniquePhotosViewed: viewedPhotoIds.size,
      totalPhotos: opts.photos.length,
      favorites,
      favoriteListsCount:
        opts.range === "all"
          ? opts.favoriteListIds.length
          : activeFavListIds.size,
      downloads,
      downloadedPhotos,
      singleDownloads,
      zipDownloads,
      uniqueClients: clientVisitorIds.size,
      identifiedGuests: guestVisitorIds.size,
      anonymousGuestSessions: anonSummary.estimatedSessions,
      clientHasViewed: galleryViews.client > 0 || photoViews.client > 0,
      clientHasFavorited: favorites.client > 0,
      clientHasDownloaded: downloads.client > 0,
    },
    dailySeries: buildDailySeries(filteredEvents, opts.range, opts.audience, now),
    photoStats: engagedPhotos,
    unviewedPhotosCount,
    sceneStats,
    visitorStats,
    anonymousGuests: anonSummary,
    downloadBreakdown,
    recentActivity,
  };
}

// --- CSV Export Helper ---

function escapeCsvCell(raw: string | number | null | undefined): string {
  const str = raw === null || raw === undefined ? "" : String(raw);
  // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR)
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function buildPhotoAnalyticsCsv(
  rows: readonly PhotoAnalyticsSummary[],
): string {
  const header = [
    "Filename",
    "Folder",
    "Total Photo Views",
    "Client Views",
    "Non-Client Guest Views",
    "Total Favorites",
    "Client Favorites",
    "Non-Client Guest Favorites",
    "Total Downloads",
    "Client Downloads",
    "Non-Client Guest Downloads",
    "Full-Res Downloads",
    "Web-Size Downloads",
    "Engagement Score",
  ];
  const lines = [header.join(",")];
  for (const row of rows) {
    lines.push(
      [
        row.filename,
        row.sceneName ?? "",
        row.views.total,
        row.views.client,
        row.views.guest,
        row.favorites.total,
        row.favorites.client,
        row.favorites.guest,
        row.downloads.total,
        row.downloads.client,
        row.downloads.guest,
        row.fullDownloads,
        row.webDownloads,
        row.engagementScore,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}

// --- Database Loaders ---

export async function loadStudioAnalytics(
  db: Db,
  studioId: string,
  opts: {
    range: AnalyticsRange;
    audience: AnalyticsAudience;
    sort: StudioGalleryAnalyticsSort;
    now?: Date;
  },
): Promise<StudioAnalyticsReport> {
  const now = opts.now ?? new Date();
  const rangeStart = getAnalyticsRangeStart(opts.range, now);

  const studioGalleries = await db
    .select({
      id: galleries.id,
      slug: galleries.slug,
      title: galleries.title,
      status: galleries.status,
      privacyMode: galleries.privacyMode,
      clientName: galleries.clientName,
      clientEmail: galleries.clientEmail,
      coverPhotoId: galleries.coverPhotoId,
      eventDate: galleries.eventDate,
      createdAt: galleries.createdAt,
    })
    .from(galleries)
    .where(eq(galleries.studioId, studioId))
    .orderBy(desc(galleries.eventDate), desc(galleries.createdAt));

  if (studioGalleries.length === 0) {
    return computeStudioAnalyticsReport({
      galleries: [],
      events: [],
      visitors: [],
      favorites: [],
      photos: [],
      ...opts,
      now,
    });
  }

  const galleryIds = studioGalleries.map((g) => g.id);

  const [photoCountRows, eventsRows, visitorRows, favoriteRows] =
    await Promise.all([
      db
        .select({
          galleryId: photos.galleryId,
          count: sql<number>`count(*)::int`,
        })
        .from(photos)
        .where(inArray(photos.galleryId, galleryIds))
        .groupBy(photos.galleryId),
      db
        .select({
          id: galleryAnalyticsEvents.id,
          galleryId: galleryAnalyticsEvents.galleryId,
          photoId: galleryAnalyticsEvents.photoId,
          visitorId: galleryAnalyticsEvents.visitorId,
          actorRole: galleryAnalyticsEvents.actorRole,
          eventType: galleryAnalyticsEvents.eventType,
          sessionKey: galleryAnalyticsEvents.sessionKey,
          downloadSize: galleryAnalyticsEvents.downloadSize,
          downloadScope: galleryAnalyticsEvents.downloadScope,
          photoCount: galleryAnalyticsEvents.photoCount,
          metadata: galleryAnalyticsEvents.metadata,
          createdAt: galleryAnalyticsEvents.createdAt,
        })
        .from(galleryAnalyticsEvents)
        .where(
          rangeStart
            ? and(
                eq(galleryAnalyticsEvents.studioId, studioId),
                gte(galleryAnalyticsEvents.createdAt, rangeStart),
              )
            : eq(galleryAnalyticsEvents.studioId, studioId),
        )
        .orderBy(desc(galleryAnalyticsEvents.createdAt)),
      db
        .select({
          id: galleryVisitors.id,
          galleryId: galleryVisitors.galleryId,
          email: galleryVisitors.email,
          name: galleryVisitors.name,
          role: galleryVisitors.role,
          viewCount: galleryVisitors.viewCount,
          downloadCount: galleryVisitors.downloadCount,
          firstViewedAt: galleryVisitors.firstViewedAt,
          lastViewedAt: galleryVisitors.lastViewedAt,
        })
        .from(galleryVisitors)
        .where(inArray(galleryVisitors.galleryId, galleryIds)),
      db
        .select({
          galleryId: favoriteLists.galleryId,
          listId: favoriteLists.id,
          listName: favoriteLists.name,
          visitorId: favoriteLists.visitorId,
          visitorRole: galleryVisitors.role,
          visitorName: galleryVisitors.name,
          visitorEmail: galleryVisitors.email,
          photoId: favoriteItems.photoId,
          note: favoriteItems.note,
          createdAt: favoriteItems.createdAt,
        })
        .from(favoriteItems)
        .innerJoin(favoriteLists, eq(favoriteItems.listId, favoriteLists.id))
        .innerJoin(
          galleryVisitors,
          eq(favoriteLists.visitorId, galleryVisitors.id),
        )
        .where(inArray(favoriteLists.galleryId, galleryIds)),
    ]);

  // Only load metadata for photos actually referenced in events or favorites!
  const referencedPhotoIds = new Set<string>();
  for (const ev of eventsRows) {
    if (ev.photoId) referencedPhotoIds.add(ev.photoId);
    if (Array.isArray(ev.metadata?.photoIds)) {
      for (const pid of ev.metadata.photoIds) referencedPhotoIds.add(pid);
    }
  }
  for (const fav of favoriteRows) {
    referencedPhotoIds.add(fav.photoId);
  }

  const referencedPhotos: AnalyticsPhotoRow[] =
    referencedPhotoIds.size > 0
      ? await db
          .select({
            id: photos.id,
            galleryId: photos.galleryId,
            sceneId: photos.sceneId,
            filename: photos.filename,
            sortOrder: photos.sortOrder,
          })
          .from(photos)
          .where(inArray(photos.id, Array.from(referencedPhotoIds)))
      : [];

  const photoCountByGallery = new Map(
    photoCountRows.map((r) => [r.galleryId, Number(r.count || 0)]),
  );

  return computeStudioAnalyticsReport({
    galleries: studioGalleries.map((g) => ({
      ...g,
      photoCount: photoCountByGallery.get(g.id) ?? 0,
    })),
    events: eventsRows,
    visitors: visitorRows,
    favorites: favoriteRows,
    photos: referencedPhotos,
    ...opts,
    now,
  });
}

export async function loadGalleryAnalytics(
  db: Db,
  studioId: string,
  galleryId: string,
  opts: {
    range: AnalyticsRange;
    audience: AnalyticsAudience;
    photoSort: PhotoAnalyticsSort;
    now?: Date;
  },
): Promise<{ gallery: Gallery; report: GalleryAnalyticsReport } | null> {
  const gallery = await db.query.galleries.findFirst({
    where: and(eq(galleries.id, galleryId), eq(galleries.studioId, studioId)),
  });
  if (!gallery) return null;

  const now = opts.now ?? new Date();
  const rangeStart = getAnalyticsRangeStart(opts.range, now);

  const [
    galleryScenes,
    galleryPhotos,
    eventsRows,
    visitorRows,
    listRows,
    favoriteRows,
  ] = await Promise.all([
    db
      .select({ id: scenes.id, name: scenes.name })
      .from(scenes)
      .where(eq(scenes.galleryId, gallery.id))
      .orderBy(asc(scenes.sortOrder), asc(scenes.createdAt)),
    db
      .select({
        id: photos.id,
        galleryId: photos.galleryId,
        sceneId: photos.sceneId,
        filename: photos.filename,
        sortOrder: photos.sortOrder,
      })
      .from(photos)
      .where(eq(photos.galleryId, gallery.id))
      .orderBy(asc(photos.sortOrder), asc(photos.createdAt)),
    db
      .select({
        id: galleryAnalyticsEvents.id,
        galleryId: galleryAnalyticsEvents.galleryId,
        photoId: galleryAnalyticsEvents.photoId,
        visitorId: galleryAnalyticsEvents.visitorId,
        actorRole: galleryAnalyticsEvents.actorRole,
        eventType: galleryAnalyticsEvents.eventType,
        sessionKey: galleryAnalyticsEvents.sessionKey,
        downloadSize: galleryAnalyticsEvents.downloadSize,
        downloadScope: galleryAnalyticsEvents.downloadScope,
        photoCount: galleryAnalyticsEvents.photoCount,
        metadata: galleryAnalyticsEvents.metadata,
        createdAt: galleryAnalyticsEvents.createdAt,
      })
      .from(galleryAnalyticsEvents)
      .where(
        rangeStart
          ? and(
              eq(galleryAnalyticsEvents.galleryId, gallery.id),
              gte(galleryAnalyticsEvents.createdAt, rangeStart),
            )
          : eq(galleryAnalyticsEvents.galleryId, gallery.id),
      )
      .orderBy(desc(galleryAnalyticsEvents.createdAt)),
    db
      .select({
        id: galleryVisitors.id,
        galleryId: galleryVisitors.galleryId,
        email: galleryVisitors.email,
        name: galleryVisitors.name,
        role: galleryVisitors.role,
        viewCount: galleryVisitors.viewCount,
        downloadCount: galleryVisitors.downloadCount,
        firstViewedAt: galleryVisitors.firstViewedAt,
        lastViewedAt: galleryVisitors.lastViewedAt,
      })
      .from(galleryVisitors)
      .where(eq(galleryVisitors.galleryId, gallery.id)),
    db
      .select({ id: favoriteLists.id })
      .from(favoriteLists)
      .where(eq(favoriteLists.galleryId, gallery.id)),
    db
      .select({
        galleryId: favoriteLists.galleryId,
        listId: favoriteLists.id,
        listName: favoriteLists.name,
        visitorId: favoriteLists.visitorId,
        visitorRole: galleryVisitors.role,
        visitorName: galleryVisitors.name,
        visitorEmail: galleryVisitors.email,
        photoId: favoriteItems.photoId,
        note: favoriteItems.note,
        createdAt: favoriteItems.createdAt,
      })
      .from(favoriteItems)
      .innerJoin(favoriteLists, eq(favoriteItems.listId, favoriteLists.id))
      .innerJoin(
        galleryVisitors,
        eq(favoriteLists.visitorId, galleryVisitors.id),
      )
      .where(eq(favoriteLists.galleryId, gallery.id)),
  ]);

  const report = computeGalleryAnalyticsReport({
    gallery,
    scenes: galleryScenes,
    photos: galleryPhotos,
    events: eventsRows,
    visitors: visitorRows,
    favorites: favoriteRows,
    favoriteListIds: listRows.map((l) => l.id),
    ...opts,
    now,
  });

  return { gallery, report };
}
