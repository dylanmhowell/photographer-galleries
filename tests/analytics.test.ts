import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  buildPhotoAnalyticsCsv,
  computeAnalyticsSessionKey,
  computeGalleryAnalyticsReport,
  computeStudioAnalyticsReport,
  dedupePhotoIdBatch,
  parseAnalyticsAudience,
  parseAnalyticsRange,
  parsePhotoAnalyticsSort,
  parseStudioGalleryAnalyticsSort,
  type AnalyticsEventRow,
  type AnalyticsFavoriteRow,
  type AnalyticsGalleryRow,
  type AnalyticsPhotoRow,
  type AnalyticsVisitorRow,
} from "../src/lib/analytics";

const NOW = new Date("2026-06-15T18:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

test("analytics query parsers normalize valid values and fall back safely", () => {
  assert.equal(parseAnalyticsRange("7d"), "7d");
  assert.equal(parseAnalyticsRange("90D"), "90d");
  assert.equal(parseAnalyticsRange("all"), "all");
  assert.equal(parseAnalyticsRange("invalid"), "30d");
  assert.equal(parseAnalyticsRange(null), "30d");

  assert.equal(parseAnalyticsAudience("client"), "client");
  assert.equal(parseAnalyticsAudience("GUEST"), "guest");
  assert.equal(parseAnalyticsAudience("unknown"), "all");

  assert.equal(parseStudioGalleryAnalyticsSort("downloads"), "downloads");
  assert.equal(parseStudioGalleryAnalyticsSort("photo_views"), "photo_views");
  assert.equal(parseStudioGalleryAnalyticsSort("nope"), "activity");

  assert.equal(parsePhotoAnalyticsSort("favorites"), "favorites");
  assert.equal(parsePhotoAnalyticsSort("views"), "views");
  assert.equal(parsePhotoAnalyticsSort("bad"), "engagement");
});

test("computeAnalyticsSessionKey produces deterministic daily HMAC hashes without leaking IP", async () => {
  const keyA1 = await computeAnalyticsSessionKey({
    galleryId: "gal_1",
    ip: "203.0.113.42",
    userAgent: "Mozilla/5.0 Test",
    secret: "test-secret-key",
    now: new Date("2026-06-15T08:00:00.000Z"),
  });
  const keyA2 = await computeAnalyticsSessionKey({
    galleryId: "gal_1",
    ip: "203.0.113.42",
    userAgent: "Mozilla/5.0 Test",
    secret: "test-secret-key",
    now: new Date("2026-06-15T22:00:00.000Z"),
  });
  const keyNextDay = await computeAnalyticsSessionKey({
    galleryId: "gal_1",
    ip: "203.0.113.42",
    userAgent: "Mozilla/5.0 Test",
    secret: "test-secret-key",
    now: new Date("2026-06-16T08:00:00.000Z"),
  });
  const keyOtherGallery = await computeAnalyticsSessionKey({
    galleryId: "gal_2",
    ip: "203.0.113.42",
    userAgent: "Mozilla/5.0 Test",
    secret: "test-secret-key",
    now: new Date("2026-06-15T08:00:00.000Z"),
  });

  assert.equal(keyA1, keyA2);
  assert.notEqual(keyA1, keyNextDay);
  assert.notEqual(keyA1, keyOtherGallery);
  assert.equal(keyA1.length, 24);
  assert.equal(keyA1.includes("203.0.113.42"), false);
});

test("dedupePhotoIdBatch trims, deduplicates, filters empty/oversized values, and caps batch size", () => {
  const input = [
    " p1 ",
    "p2",
    "p1",
    "",
    123,
    "x".repeat(65),
    "p3",
    "p4",
  ];
  assert.deepEqual(dedupePhotoIdBatch(input, 3), ["p1", "p2", "p3"]);
});

function buildFixtureData() {
  const galleries: AnalyticsGalleryRow[] = [
    {
      id: "gal_wedding",
      slug: "hannah-devon",
      title: "Hannah & Devon Wedding",
      status: "active",
      privacyMode: "standard",
      clientName: "Hannah & Devon",
      clientEmail: "hannah@example.com",
      coverPhotoId: "p1",
      eventDate: new Date("2026-06-01T00:00:00.000Z"),
      createdAt: new Date("2026-06-02T00:00:00.000Z"),
      photoCount: 4,
    },
    {
      id: "gal_family",
      slug: "smith-family",
      title: "Smith Family Portraits",
      status: "active",
      privacyMode: "password",
      clientName: "Smith Family",
      clientEmail: "smith@example.com",
      coverPhotoId: "p5",
      eventDate: new Date("2026-05-10T00:00:00.000Z"),
      createdAt: new Date("2026-05-11T00:00:00.000Z"),
      photoCount: 2,
    },
  ];

  const photos: AnalyticsPhotoRow[] = [
    { id: "p1", galleryId: "gal_wedding", sceneId: "s_ceremony", filename: "IMG_001.jpg", sortOrder: 1 },
    { id: "p2", galleryId: "gal_wedding", sceneId: "s_ceremony", filename: "IMG_002.jpg", sortOrder: 2 },
    { id: "p3", galleryId: "gal_wedding", sceneId: "s_portraits", filename: "IMG_003.jpg", sortOrder: 3 },
    { id: "p4", galleryId: "gal_wedding", sceneId: "s_portraits", filename: "IMG_004.jpg", sortOrder: 4 },
    { id: "p5", galleryId: "gal_family", sceneId: null, filename: "FAM_010.jpg", sortOrder: 1 },
    { id: "p6", galleryId: "gal_family", sceneId: null, filename: "FAM_011.jpg", sortOrder: 2 },
  ];

  const visitors: AnalyticsVisitorRow[] = [
    {
      id: "v_client",
      galleryId: "gal_wedding",
      email: "hannah@example.com",
      name: "Hannah",
      role: "client",
      viewCount: 3,
      downloadCount: 2,
      firstViewedAt: new Date(NOW.getTime() - 10 * DAY_MS),
      lastViewedAt: new Date(NOW.getTime() - 1 * DAY_MS),
    },
    {
      id: "v_guest",
      galleryId: "gal_wedding",
      email: "clara@example.com",
      name: "Aunt Clara",
      role: "guest",
      viewCount: 1,
      downloadCount: 1,
      firstViewedAt: new Date(NOW.getTime() - 3 * DAY_MS),
      lastViewedAt: new Date(NOW.getTime() - 3 * DAY_MS),
    },
    // Legacy visitor on family gallery with no analytics events (pre-migration data)
    {
      id: "v_legacy_family",
      galleryId: "gal_family",
      email: "smith@example.com",
      name: "Elena Smith",
      role: "client",
      viewCount: 4,
      downloadCount: 1,
      firstViewedAt: new Date(NOW.getTime() - 40 * DAY_MS),
      lastViewedAt: new Date(NOW.getTime() - 20 * DAY_MS),
    },
  ];

  const events: AnalyticsEventRow[] = [
    // Client visits & views within 7d
    {
      id: "e1",
      galleryId: "gal_wedding",
      photoId: null,
      visitorId: "v_client",
      actorRole: "client",
      eventType: "gallery_view",
      sessionKey: "sk_client_1",
      downloadSize: null,
      downloadScope: null,
      photoCount: 1,
      metadata: null,
      createdAt: new Date(NOW.getTime() - 2 * DAY_MS),
    },
    {
      id: "e2",
      galleryId: "gal_wedding",
      photoId: "p1",
      visitorId: "v_client",
      actorRole: "client",
      eventType: "photo_view",
      sessionKey: "sk_client_1",
      downloadSize: null,
      downloadScope: null,
      photoCount: 1,
      metadata: null,
      createdAt: new Date(NOW.getTime() - 2 * DAY_MS + 10_000),
    },
    {
      id: "e3",
      galleryId: "gal_wedding",
      photoId: "p2",
      visitorId: "v_client",
      actorRole: "client",
      eventType: "photo_view",
      sessionKey: "sk_client_1",
      downloadSize: null,
      downloadScope: null,
      photoCount: 1,
      metadata: null,
      createdAt: new Date(NOW.getTime() - 2 * DAY_MS + 20_000),
    },
    // Client downloads single full-res photo + selection ZIP of p1 & p3
    {
      id: "e4",
      galleryId: "gal_wedding",
      photoId: "p1",
      visitorId: "v_client",
      actorRole: "client",
      eventType: "photo_download",
      sessionKey: "sk_client_1",
      downloadSize: "full",
      downloadScope: "single",
      photoCount: 1,
      metadata: null,
      createdAt: new Date(NOW.getTime() - 1 * DAY_MS),
    },
    {
      id: "e5",
      galleryId: "gal_wedding",
      photoId: null,
      visitorId: "v_client",
      actorRole: "client",
      eventType: "zip_download",
      sessionKey: "sk_client_1",
      downloadSize: "full",
      downloadScope: "selection",
      photoCount: 2,
      metadata: {
        scopeLabel: "Selected photos",
        partNumber: 1,
        totalParts: 1,
        photoIds: ["p1", "p3"],
      },
      createdAt: new Date(NOW.getTime() - 1 * DAY_MS + 5_000),
    },
    // Identified non-client guest views & downloads
    {
      id: "e6",
      galleryId: "gal_wedding",
      photoId: null,
      visitorId: "v_guest",
      actorRole: "guest",
      eventType: "gallery_view",
      sessionKey: "sk_guest_1",
      downloadSize: null,
      downloadScope: null,
      photoCount: 1,
      metadata: null,
      createdAt: new Date(NOW.getTime() - 3 * DAY_MS),
    },
    {
      id: "e7",
      galleryId: "gal_wedding",
      photoId: "p1",
      visitorId: "v_guest",
      actorRole: "guest",
      eventType: "photo_view",
      sessionKey: "sk_guest_1",
      downloadSize: null,
      downloadScope: null,
      photoCount: 1,
      metadata: null,
      createdAt: new Date(NOW.getTime() - 3 * DAY_MS + 10_000),
    },
    {
      id: "e8",
      galleryId: "gal_wedding",
      photoId: "p2",
      visitorId: "v_guest",
      actorRole: "guest",
      eventType: "photo_download",
      sessionKey: "sk_guest_1",
      downloadSize: "web",
      downloadScope: "single",
      photoCount: 1,
      metadata: null,
      createdAt: new Date(NOW.getTime() - 3 * DAY_MS + 20_000),
    },
    // Anonymous non-client visitor (no visitorId!)
    {
      id: "e9",
      galleryId: "gal_wedding",
      photoId: null,
      visitorId: null,
      actorRole: "guest",
      eventType: "gallery_view",
      sessionKey: "sk_anon_1",
      downloadSize: null,
      downloadScope: null,
      photoCount: 1,
      metadata: null,
      createdAt: new Date(NOW.getTime() - 1 * DAY_MS + 60_000),
    },
    {
      id: "e10",
      galleryId: "gal_wedding",
      photoId: "p3",
      visitorId: null,
      actorRole: "guest",
      eventType: "photo_download",
      sessionKey: "sk_anon_1",
      downloadSize: "web",
      downloadScope: "single",
      photoCount: 1,
      metadata: null,
      createdAt: new Date(NOW.getTime() - 1 * DAY_MS + 70_000),
    },
    // Older event (15 days ago) to test 7d vs 30d window
    {
      id: "e_old",
      galleryId: "gal_wedding",
      photoId: "p2",
      visitorId: "v_client",
      actorRole: "client",
      eventType: "photo_view",
      sessionKey: "sk_client_old",
      downloadSize: null,
      downloadScope: null,
      photoCount: 1,
      metadata: null,
      createdAt: new Date(NOW.getTime() - 15 * DAY_MS),
    },
  ];

  const favorites: AnalyticsFavoriteRow[] = [
    {
      galleryId: "gal_wedding",
      listId: "list_client",
      listName: "Album Selects",
      visitorId: "v_client",
      visitorRole: "client",
      visitorName: "Hannah",
      visitorEmail: "hannah@example.com",
      photoId: "p1",
      note: "Print 16x20 framed",
      createdAt: new Date(NOW.getTime() - 2 * DAY_MS),
    },
    {
      galleryId: "gal_wedding",
      listId: "list_guest",
      listName: "Favorites",
      visitorId: "v_guest",
      visitorRole: "guest",
      visitorName: "Aunt Clara",
      visitorEmail: "clara@example.com",
      photoId: "p2",
      note: null,
      createdAt: new Date(NOW.getTime() - 3 * DAY_MS),
    },
  ];

  return { galleries, photos, visitors, events, favorites };
}

test("computeStudioAnalyticsReport aggregates client and non-client metrics across galleries", () => {
  const fixture = buildFixtureData();
  const report7d = computeStudioAnalyticsReport({
    ...fixture,
    range: "7d",
    audience: "all",
    sort: "activity",
    now: NOW,
  });

  // 7d excludes e_old (15d ago) and excludes legacy fallback (only applies on "all")
  assert.equal(report7d.totals.galleryViews.total, 3);
  assert.equal(report7d.totals.galleryViews.client, 1);
  assert.equal(report7d.totals.galleryViews.guest, 2);

  assert.equal(report7d.totals.photoViews.total, 3);
  assert.equal(report7d.totals.photoViews.client, 2);
  assert.equal(report7d.totals.photoViews.guest, 1);

  assert.equal(report7d.totals.favorites.total, 2);
  assert.equal(report7d.totals.favorites.client, 1);
  assert.equal(report7d.totals.favorites.guest, 1);

  assert.equal(report7d.totals.downloads.total, 4); // e4, e5 (ZIP), e8, e10
  assert.equal(report7d.totals.downloads.client, 2);
  assert.equal(report7d.totals.downloads.guest, 2);
  assert.equal(report7d.totals.downloadedPhotos.total, 5); // 1 + 2 + 1 + 1
  assert.equal(report7d.totals.anonymousGuestSessions, 1);
  assert.equal(report7d.dailySeries.length, 7);

  // Wedding gallery ranks first
  assert.equal(report7d.galleries[0]?.id, "gal_wedding");
  assert.equal(report7d.topPhotos[0]?.photoId, "p1");

  // All-time report includes legacy visitor fallback on gal_family without double-counting gal_wedding
  const reportAll = computeStudioAnalyticsReport({
    ...fixture,
    range: "all",
    audience: "all",
    sort: "views",
    now: NOW,
  });
  const familySummary = reportAll.galleries.find((g) => g.id === "gal_family");
  assert.ok(familySummary);
  assert.equal(familySummary.galleryViews.client, 4);
  assert.equal(familySummary.downloads.client, 1);

  const weddingSummary = reportAll.galleries.find((g) => g.id === "gal_wedding");
  assert.ok(weddingSummary);
  // Legacy client viewCount=3 vs 1 event -> max(1, 3) = 3; guest events=2 vs legacy=1 -> max(2, 1) = 2
  assert.equal(weddingSummary.galleryViews.client, 3);
  assert.equal(weddingSummary.galleryViews.guest, 2);
});

test("computeGalleryAnalyticsReport breaks down per-photo views, favorites, downloads, scenes, and anonymous guests", () => {
  const fixture = buildFixtureData();
  const weddingPhotos = fixture.photos.filter((p) => p.galleryId === "gal_wedding");
  const weddingEvents = fixture.events.filter((e) => e.galleryId === "gal_wedding");
  const weddingVisitors = fixture.visitors.filter((v) => v.galleryId === "gal_wedding");
  const weddingFavorites = fixture.favorites.filter((f) => f.galleryId === "gal_wedding");

  const report = computeGalleryAnalyticsReport({
    gallery: { id: "gal_wedding", title: "Hannah & Devon Wedding" },
    scenes: [
      { id: "s_ceremony", name: "Ceremony" },
      { id: "s_portraits", name: "Portraits" },
    ],
    photos: weddingPhotos,
    events: weddingEvents,
    visitors: weddingVisitors,
    favorites: weddingFavorites,
    favoriteListIds: ["list_client", "list_guest"],
    range: "7d",
    audience: "all",
    photoSort: "downloads",
    now: NOW,
  });

  // Client milestone flags
  assert.equal(report.totals.clientHasViewed, true);
  assert.equal(report.totals.clientHasFavorited, true);
  assert.equal(report.totals.clientHasDownloaded, true);

  // Unique photos viewed in lightbox (p1 and p2; p3 & p4 were not viewed in lightbox)
  assert.equal(report.totals.uniquePhotosViewed, 2);
  assert.equal(report.unviewedPhotosCount, 2);

  // Photo p1 has 2 downloads (1 single + 1 via selection ZIP metadata.photoIds)
  const p1 = report.photoStats.find((p) => p.photoId === "p1");
  assert.ok(p1);
  assert.equal(p1.views.client, 1);
  assert.equal(p1.views.guest, 1);
  assert.equal(p1.favorites.client, 1);
  assert.equal(p1.hasNotes, true);
  assert.equal(p1.downloads.client, 2);
  assert.equal(p1.singleDownloads, 1);
  assert.equal(p1.zipSelectionDownloads, 1);
  assert.equal(p1.fullDownloads, 2);

  // Photo p3 was downloaded both by client (selection ZIP) and anonymous guest (single web)
  const p3 = report.photoStats.find((p) => p.photoId === "p3");
  assert.ok(p3);
  assert.equal(p3.downloads.client, 1);
  assert.equal(p3.downloads.guest, 1);
  assert.equal(p3.fullDownloads, 1);
  assert.equal(p3.webDownloads, 1);

  // Anonymous non-client guest summary is tracked separately
  assert.equal(report.anonymousGuests.estimatedSessions, 1);
  assert.equal(report.anonymousGuests.galleryViews, 1);
  assert.equal(report.anonymousGuests.downloadsCount, 1);
  assert.equal(report.anonymousGuests.downloadedPhotos, 1);

  // Download breakdown by scope & size
  assert.equal(report.downloadBreakdown.single.total, 3);
  assert.equal(report.downloadBreakdown.selectionZip.client, 1);
  assert.equal(report.downloadBreakdown.fullRes.client, 2);
  assert.equal(report.downloadBreakdown.webSize.guest, 2);

  // Scene breakdown covers both scenes
  assert.equal(report.sceneStats.length, 2);
  const ceremony = report.sceneStats.find((s) => s.sceneId === "s_ceremony");
  assert.ok(ceremony);
  assert.equal(ceremony.photoCount, 2);
  assert.equal(ceremony.viewedPhotoCount, 2);
});

test("buildPhotoAnalyticsCsv escapes commas, quotes, and neutralizes spreadsheet formulas", () => {
  const csv = buildPhotoAnalyticsCsv([
    {
      photoId: "p1",
      galleryId: "g1",
      galleryTitle: "Test",
      filename: '=HYPERLINK("http://bad"),"hero".jpg',
      sceneId: "s1",
      sceneName: "+Ceremony, Outdoors",
      views: { total: 5, client: 3, guest: 2 },
      favorites: { total: 2, client: 1, guest: 1 },
      favoriteActorNames: ["Hannah"],
      hasNotes: false,
      downloads: { total: 4, client: 2, guest: 2 },
      singleDownloads: 3,
      zipSelectionDownloads: 1,
      fullDownloads: 2,
      webDownloads: 2,
      engagementScore: 33,
      lastActivityAt: NOW,
    },
  ]);

  const lines = csv.trim().split("\r\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0]!, /^Filename,Folder,Total Photo Views,/);
  // Leading '=' and '+' are prefixed with single quote and wrapped in quotes due to commas/quotes
  assert.match(lines[1]!, /^"'=HYPERLINK\(""http:\/\/bad""\),""hero""\.jpg","'\+Ceremony, Outdoors",5,3,2,2,1,1,4,2,2,2,2,33$/);
});

test("0002 migration SQL creates gallery_analytics_events table and analytics_event_type enum", () => {
  const journalPath = path.resolve("drizzle", "meta", "_journal.json");
  const journal = JSON.parse(
    fs.readFileSync(journalPath, "utf8"),
  ) as { entries: Array<{ idx: number; tag: string }> };

  const analyticsEntry = journal.entries.find((e) => e.idx === 2);
  assert.ok(analyticsEntry, "should find idx 2 migration entry");

  const sqlPath = path.resolve("drizzle", `${analyticsEntry.tag}.sql`);
  assert.equal(fs.existsSync(sqlPath), true, `${analyticsEntry.tag}.sql should exist`);
  const sqlText = fs.readFileSync(sqlPath, "utf8");
  assert.match(sqlText, /CREATE TYPE "public"\."analytics_event_type"/);
  assert.match(sqlText, /CREATE TABLE "gallery_analytics_events"/);
  assert.match(sqlText, /analytics_events_studio_created_idx/);
  assert.match(sqlText, /analytics_events_gallery_photo_idx/);
});
