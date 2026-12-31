import { relations } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const galleryStatusEnum = pgEnum("gallery_status", [
  "draft",
  "active",
  "archived",
]);

export const galleryPrivacyModeEnum = pgEnum("gallery_privacy_mode", [
  "standard",
  "password",
  "private",
]);

export const storageClassEnum = pgEnum("storage_class", [
  "standard",
  "infrequent_access",
]);

export const visitorRoleEnum = pgEnum("visitor_role", ["client", "guest"]);

export const analyticsEventTypeEnum = pgEnum("analytics_event_type", [
  "gallery_view",
  "photo_view",
  "photo_download",
  "zip_download",
  "favorite_add",
  "favorite_remove",
]);

export type AnalyticsEventMetadata = {
  listId?: string;
  listName?: string;
  scopeLabel?: string;
  partNumber?: number;
  totalParts?: number;
  photoIds?: string[];
};

export type GalleryTheme = "light" | "dark";

export type GalleryHeroLayout = "split" | "above" | "overlay";

export type BlogStoryRowLayout =
  | "1-up"
  | "2-up"
  | "3-up"
  | "1-left-2-right"
  | "2-left-1-right";

export type BlogStoryBlock =
  | {
      id: string;
      type: "row";
      layout: BlogStoryRowLayout;
      photoIds: string[];
      caption?: string;
    }
  | {
      id: string;
      type: "heading";
      level: 2 | 3;
      text: string;
    }
  | {
      id: string;
      type: "text";
      markdown: string;
    };

export const studios = pgTable(
  "studios",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    /** Neon Auth user id (neon_auth.user) */
    ownerUserId: text("owner_user_id").notNull(),
    timezone: text("timezone").notNull().default("America/Denver"),
    /** Display studio name (e.g. "Dylan M Howell Photography") */
    businessName: text("business_name"),
    photographerName: text("photographer_name"),
    contactEmail: text("contact_email"),
    websiteUrl: text("website_url"),
    instagramHandle: text("instagram_handle"),
    /** Public HTTPS URL to studio logo (matches photographer-crm brand model) */
    brandLogoUrl: text("brand_logo_url"),
    /** Hex accent color (e.g. #0f766e) */
    brandAccentColor: text("brand_accent_color"),
    /** Hex page background color for client galleries */
    brandBackgroundColor: text("brand_background_color"),
    /** Curated heading font id from src/lib/brand.ts */
    brandHeadingFont: text("brand_heading_font"),
    /** Curated body font id from src/lib/brand.ts */
    brandBodyFont: text("brand_body_font"),
    /** Default client gallery surface theme */
    defaultGalleryTheme: text("default_gallery_theme")
      .$type<GalleryTheme>()
      .notNull()
      .default("light"),
    /** Default client gallery cover hero layout */
    defaultHeroLayout: text("default_hero_layout")
      .$type<GalleryHeroLayout>()
      .notNull()
      .default("split"),
    /** Default months a delivered gallery stays active before archiving */
    defaultExpiryMonths: integer("default_expiry_months").notNull().default(12),
    /** Default privacy level for newly created galleries */
    defaultPrivacyMode: galleryPrivacyModeEnum("default_privacy_mode")
      .notNull()
      .default("standard"),
    /** Whether standard galleries ask guests for their email by default */
    defaultRequireGuestEmail: boolean("default_require_guest_email")
      .notNull()
      .default(true),
    /** Optional annual archive renewal fee in cents (e.g. 3500 = $35/yr) */
    archiveRenewalPriceCents: integer("archive_renewal_price_cents"),
    /** Optional photographer-crm inbound webhook URL (POST /api/webhooks/gallery) */
    crmWebhookUrl: text("crm_webhook_url"),
    /** Optional photographer-crm activity webhook URL (visitor access, favorites, downloads) */
    crmActivityWebhookUrl: text("crm_activity_webhook_url"),
    /** AES-256-GCM encrypted Bearer secret for photographer-crm webhook */
    crmWebhookSecretEnc: text("crm_webhook_secret_enc"),
    /** Optional default HTTPS base URL for decoupled blog exports (e.g. website R2/CDN bucket) */
    blogMediaBaseUrl: text("blog_media_base_url"),
    /** Optional HTTPS deploy hook URL triggered when a blog story is published, updated, or deleted */
    blogDeployHookUrl: text("blog_deploy_hook_url"),
    /** Customizable singular label for photo groups inside galleries (defaults to "Folder") */
    gallerySectionLabel: text("gallery_section_label"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("studios_owner_user_id_idx").on(t.ownerUserId)],
);

export const galleries = pgTable(
  "galleries",
  {
    id: text("id").primaryKey(),
    studioId: text("studio_id")
      .notNull()
      .references(() => studios.id, { onDelete: "cascade" }),
    /** Public URL segment: /g/<slug> */
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    subtitle: text("subtitle"),
    eventDate: timestamp("event_date", { withTimezone: true }),
    location: text("location"),
    status: galleryStatusEnum("status").notNull().default("draft"),
    storageClass: storageClassEnum("storage_class").notNull().default("standard"),
    /** Optional photo id used as the cover hero */
    coverPhotoId: text("cover_photo_id"),
    coverFocalX: integer("cover_focal_x").notNull().default(50),
    coverFocalY: integer("cover_focal_y").notNull().default(50),
    theme: text("theme").$type<GalleryTheme>().notNull().default("light"),
    /** Client gallery cover hero layout preset: split | above | overlay */
    heroLayout: text("hero_layout")
      .$type<GalleryHeroLayout>()
      .notNull()
      .default("split"),
    /** 3-tier privacy preset: standard | password | private (client-only/boudoir) */
    privacyMode: galleryPrivacyModeEnum("privacy_mode")
      .notNull()
      .default("standard"),
    /** Prompt guests for email on standard/password galleries */
    requireGuestEmail: boolean("require_guest_email").notNull().default(true),
    /** Salted PBKDF2 hash of optional gallery password */
    galleryPasswordHash: text("gallery_password_hash"),
    /** Salted PBKDF2 hash of optional guest full-res download PIN */
    downloadPinHash: text("download_pin_hash"),
    allowWebDownload: boolean("allow_web_download").notNull().default(true),
    allowFullResDownload: boolean("allow_full_res_download")
      .notNull()
      .default(true),
    /** Primary client metadata (used for Private OTP, Client Link, and CRM matching) */
    clientName: text("client_name"),
    clientEmail: text("client_email"),
    /** SHA-256 hash of the secret client token used at /g/<slug>/client/<token> */
    clientAccessTokenHash: text("client_access_token_hash").notNull(),
    /** AES-256-GCM ciphertext (v1:<iv>:<ciphertext>) of the raw Client Link token, encrypted with GALLERY_SESSION_SECRET via encryptAtRest. Null for galleries created before this column existed. */
    clientAccessTokenEnc: text("client_access_token_enc"),
    /** Whether the Client tier can hide individual photos from Guests */
    clientCanHidePhotos: boolean("client_can_hide_photos").notNull().default(true),
    /** Optional link back to photographer-crm job id */
    crmJobId: text("crm_job_id"),
    crmDeliveredAt: timestamp("crm_delivered_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    expiryReminder30SentAt: timestamp("expiry_reminder_30_sent_at", {
      withTimezone: true,
    }),
    expiryReminder7SentAt: timestamp("expiry_reminder_7_sent_at", {
      withTimezone: true,
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("galleries_slug_idx").on(t.slug),
    index("galleries_studio_status_idx").on(t.studioId, t.status),
    index("galleries_studio_event_date_idx").on(t.studioId, t.eventDate),
    index("galleries_expires_at_idx").on(t.expiresAt),
  ],
);

export const scenes = pgTable(
  "scenes",
  {
    id: text("id").primaryKey(),
    galleryId: text("gallery_id")
      .notNull()
      .references(() => galleries.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("scenes_gallery_slug_idx").on(t.galleryId, t.slug),
    index("scenes_gallery_sort_idx").on(t.galleryId, t.sortOrder),
  ],
);

export const photos = pgTable(
  "photos",
  {
    id: text("id").primaryKey(),
    galleryId: text("gallery_id")
      .notNull()
      .references(() => galleries.id, { onDelete: "cascade" }),
    sceneId: text("scene_id").references(() => scenes.id, {
      onDelete: "set null",
    }),
    /** Original camera/export filename (used in ZIP downloads & Lightroom copy) */
    filename: text("filename").notNull(),
    /** Private R2 prefix holding /thumb.webp, /web.jpg, and /full.jpg */
    r2KeyPrefix: text("r2_key_prefix").notNull(),
    mimeType: text("mime_type").notNull().default("image/jpeg"),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    /** Exact byte sizes & 8-char hex CRC-32 for zero-CPU streaming ZIP downloads */
    fullBytes: integer("full_bytes").notNull(),
    fullCrc32: text("full_crc32").notNull(),
    webBytes: integer("web_bytes").notNull(),
    webCrc32: text("web_crc32").notNull(),
    thumbBytes: integer("thumb_bytes").notNull(),
    takenAt: timestamp("taken_at", { withTimezone: true }),
    altText: text("alt_text"),
    sortOrder: integer("sort_order").notNull().default(0),
    /** Photographer-controlled visibility (hidden from both client and guests) */
    hiddenByPhotographer: boolean("hidden_by_photographer")
      .notNull()
      .default(false),
    /** Client-controlled visibility (hidden from guests; still visible to client & admin) */
    hiddenByClient: boolean("hidden_by_client").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("photos_gallery_sort_idx").on(t.galleryId, t.sortOrder),
    index("photos_gallery_scene_sort_idx").on(t.galleryId, t.sceneId, t.sortOrder),
  ],
);

export const galleryVisitors = pgTable(
  "gallery_visitors",
  {
    id: text("id").primaryKey(),
    galleryId: text("gallery_id")
      .notNull()
      .references(() => galleries.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    name: text("name"),
    role: visitorRoleEnum("role").notNull().default("guest"),
    notifyOnExpiry: boolean("notify_on_expiry").notNull().default(true),
    viewCount: integer("view_count").notNull().default(1),
    downloadCount: integer("download_count").notNull().default(0),
    firstViewedAt: timestamp("first_viewed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastViewedAt: timestamp("last_viewed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("gallery_visitors_gallery_email_idx").on(t.galleryId, t.email),
    index("gallery_visitors_gallery_last_viewed_idx").on(
      t.galleryId,
      t.lastViewedAt,
    ),
  ],
);

export const galleryOtpCodes = pgTable(
  "gallery_otp_codes",
  {
    id: text("id").primaryKey(),
    galleryId: text("gallery_id")
      .notNull()
      .references(() => galleries.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    /** SHA-256 hash of the 6-digit one-time code */
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("gallery_otp_codes_gallery_email_idx").on(t.galleryId, t.email),
  ],
);

export const favoriteLists = pgTable(
  "favorite_lists",
  {
    id: text("id").primaryKey(),
    galleryId: text("gallery_id")
      .notNull()
      .references(() => galleries.id, { onDelete: "cascade" }),
    visitorId: text("visitor_id")
      .notNull()
      .references(() => galleryVisitors.id, { onDelete: "cascade" }),
    name: text("name").notNull().default("Favorites"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("favorite_lists_gallery_idx").on(t.galleryId),
    index("favorite_lists_visitor_idx").on(t.visitorId),
  ],
);

export const favoriteItems = pgTable(
  "favorite_items",
  {
    id: text("id").primaryKey(),
    listId: text("list_id")
      .notNull()
      .references(() => favoriteLists.id, { onDelete: "cascade" }),
    photoId: text("photo_id")
      .notNull()
      .references(() => photos.id, { onDelete: "cascade" }),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("favorite_items_list_photo_idx").on(t.listId, t.photoId),
    index("favorite_items_photo_idx").on(t.photoId),
  ],
);

export const blogStories = pgTable(
  "blog_stories",
  {
    id: text("id").primaryKey(),
    studioId: text("studio_id")
      .notNull()
      .references(() => studios.id, { onDelete: "cascade" }),
    galleryId: text("gallery_id").references(() => galleries.id, {
      onDelete: "set null",
    }),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    pubDate: timestamp("pub_date", { withTimezone: true }),
    coverPhotoId: text("cover_photo_id").references(() => photos.id, {
      onDelete: "set null",
    }),
    categories: jsonb("categories").$type<string[]>().notNull().default([]),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    blocks: jsonb("blocks").$type<BlogStoryBlock[]>().notNull().default([]),
    published: boolean("published").notNull().default(false),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("blog_stories_slug_idx").on(t.slug),
    index("blog_stories_studio_updated_idx").on(t.studioId, t.updatedAt),
    index("blog_stories_gallery_idx").on(t.galleryId),
  ],
);

export const galleryAnalyticsEvents = pgTable(
  "gallery_analytics_events",
  {
    id: text("id").primaryKey(),
    studioId: text("studio_id")
      .notNull()
      .references(() => studios.id, { onDelete: "cascade" }),
    galleryId: text("gallery_id")
      .notNull()
      .references(() => galleries.id, { onDelete: "cascade" }),
    photoId: text("photo_id").references(() => photos.id, {
      onDelete: "set null",
    }),
    visitorId: text("visitor_id").references(() => galleryVisitors.id, {
      onDelete: "set null",
    }),
    /** "client" for authenticated primary client; "guest" for non-client & anonymous visitors */
    actorRole: visitorRoleEnum("actor_role").notNull().default("guest"),
    eventType: analyticsEventTypeEnum("event_type").notNull(),
    /** Privacy-safe HMAC fingerprint for deduplicating anonymous non-client sessions */
    sessionKey: text("session_key"),
    /** Download size ("web" | "full") for photo_download and zip_download */
    downloadSize: text("download_size"),
    /** Download scope ("single" | "gallery" | "scene" | "favorites" | "selection") */
    downloadScope: text("download_scope"),
    /** Photo count included in a download (1 for single photo, N for ZIP archive part) */
    photoCount: integer("photo_count").notNull().default(1),
    /** Optional structured details (listName, scopeLabel, partNumber, totalParts, photoIds) */
    metadata: jsonb("metadata").$type<AnalyticsEventMetadata | null>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("analytics_events_studio_created_idx").on(t.studioId, t.createdAt),
    index("analytics_events_gallery_created_idx").on(t.galleryId, t.createdAt),
    index("analytics_events_gallery_type_role_idx").on(
      t.galleryId,
      t.eventType,
      t.actorRole,
    ),
    index("analytics_events_gallery_photo_idx").on(t.galleryId, t.photoId),
    index("analytics_events_gallery_session_idx").on(
      t.galleryId,
      t.sessionKey,
      t.createdAt,
    ),
  ],
);

// --- Relations ---

export const studiosRelations = relations(studios, ({ many }) => ({
  galleries: many(galleries),
  blogStories: many(blogStories),
  analyticsEvents: many(galleryAnalyticsEvents),
}));

export const galleriesRelations = relations(galleries, ({ one, many }) => ({
  studio: one(studios, {
    fields: [galleries.studioId],
    references: [studios.id],
  }),
  scenes: many(scenes),
  photos: many(photos),
  visitors: many(galleryVisitors),
  favoriteLists: many(favoriteLists),
  blogStories: many(blogStories),
  analyticsEvents: many(galleryAnalyticsEvents),
}));

export const scenesRelations = relations(scenes, ({ one, many }) => ({
  gallery: one(galleries, {
    fields: [scenes.galleryId],
    references: [galleries.id],
  }),
  photos: many(photos),
}));

export const photosRelations = relations(photos, ({ one, many }) => ({
  gallery: one(galleries, {
    fields: [photos.galleryId],
    references: [galleries.id],
  }),
  scene: one(scenes, {
    fields: [photos.sceneId],
    references: [scenes.id],
  }),
  favoriteItems: many(favoriteItems),
  analyticsEvents: many(galleryAnalyticsEvents),
}));

export const galleryVisitorsRelations = relations(
  galleryVisitors,
  ({ one, many }) => ({
    gallery: one(galleries, {
      fields: [galleryVisitors.galleryId],
      references: [galleries.id],
    }),
    favoriteLists: many(favoriteLists),
    analyticsEvents: many(galleryAnalyticsEvents),
  }),
);

export const favoriteListsRelations = relations(
  favoriteLists,
  ({ one, many }) => ({
    gallery: one(galleries, {
      fields: [favoriteLists.galleryId],
      references: [galleries.id],
    }),
    visitor: one(galleryVisitors, {
      fields: [favoriteLists.visitorId],
      references: [galleryVisitors.id],
    }),
    items: many(favoriteItems),
  }),
);

export const favoriteItemsRelations = relations(favoriteItems, ({ one }) => ({
  list: one(favoriteLists, {
    fields: [favoriteItems.listId],
    references: [favoriteLists.id],
  }),
  photo: one(photos, {
    fields: [favoriteItems.photoId],
    references: [photos.id],
  }),
}));

export const blogStoriesRelations = relations(blogStories, ({ one }) => ({
  studio: one(studios, {
    fields: [blogStories.studioId],
    references: [studios.id],
  }),
  gallery: one(galleries, {
    fields: [blogStories.galleryId],
    references: [galleries.id],
  }),
  coverPhoto: one(photos, {
    fields: [blogStories.coverPhotoId],
    references: [photos.id],
  }),
}));

export const galleryAnalyticsEventsRelations = relations(
  galleryAnalyticsEvents,
  ({ one }) => ({
    studio: one(studios, {
      fields: [galleryAnalyticsEvents.studioId],
      references: [studios.id],
    }),
    gallery: one(galleries, {
      fields: [galleryAnalyticsEvents.galleryId],
      references: [galleries.id],
    }),
    photo: one(photos, {
      fields: [galleryAnalyticsEvents.photoId],
      references: [photos.id],
    }),
    visitor: one(galleryVisitors, {
      fields: [galleryAnalyticsEvents.visitorId],
      references: [galleryVisitors.id],
    }),
  }),
);

export type Studio = typeof studios.$inferSelect;
export type Gallery = typeof galleries.$inferSelect;
export type GalleryStatus = Gallery["status"];
export type GalleryPrivacyMode = Gallery["privacyMode"];
export type Scene = typeof scenes.$inferSelect;
export type Photo = typeof photos.$inferSelect;
export type GalleryVisitor = typeof galleryVisitors.$inferSelect;
export type FavoriteList = typeof favoriteLists.$inferSelect;
export type BlogStory = typeof blogStories.$inferSelect;
export type GalleryAnalyticsEvent = typeof galleryAnalyticsEvents.$inferSelect;
export type AnalyticsEventType = GalleryAnalyticsEvent["eventType"];
