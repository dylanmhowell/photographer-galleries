CREATE TYPE "public"."gallery_privacy_mode" AS ENUM('standard', 'password', 'private');--> statement-breakpoint
CREATE TYPE "public"."gallery_status" AS ENUM('draft', 'active', 'archived');--> statement-breakpoint
CREATE TYPE "public"."storage_class" AS ENUM('standard', 'infrequent_access');--> statement-breakpoint
CREATE TYPE "public"."visitor_role" AS ENUM('client', 'guest');--> statement-breakpoint
CREATE TABLE "blog_stories" (
	"id" text PRIMARY KEY NOT NULL,
	"studio_id" text NOT NULL,
	"gallery_id" text,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"pub_date" timestamp with time zone,
	"cover_photo_id" text,
	"categories" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"blocks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"published" boolean DEFAULT false NOT NULL,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "favorite_items" (
	"id" text PRIMARY KEY NOT NULL,
	"list_id" text NOT NULL,
	"photo_id" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "favorite_lists" (
	"id" text PRIMARY KEY NOT NULL,
	"gallery_id" text NOT NULL,
	"visitor_id" text NOT NULL,
	"name" text DEFAULT 'Favorites' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "galleries" (
	"id" text PRIMARY KEY NOT NULL,
	"studio_id" text NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"subtitle" text,
	"event_date" timestamp with time zone,
	"location" text,
	"status" "gallery_status" DEFAULT 'draft' NOT NULL,
	"storage_class" "storage_class" DEFAULT 'standard' NOT NULL,
	"cover_photo_id" text,
	"cover_focal_x" integer DEFAULT 50 NOT NULL,
	"cover_focal_y" integer DEFAULT 50 NOT NULL,
	"theme" text DEFAULT 'light' NOT NULL,
	"privacy_mode" "gallery_privacy_mode" DEFAULT 'standard' NOT NULL,
	"require_guest_email" boolean DEFAULT true NOT NULL,
	"gallery_password_hash" text,
	"download_pin_hash" text,
	"allow_web_download" boolean DEFAULT true NOT NULL,
	"allow_full_res_download" boolean DEFAULT true NOT NULL,
	"client_name" text,
	"client_email" text,
	"client_access_token_hash" text NOT NULL,
	"client_access_token_enc" text,
	"client_can_hide_photos" boolean DEFAULT true NOT NULL,
	"crm_job_id" text,
	"crm_delivered_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"expiry_reminder_30_sent_at" timestamp with time zone,
	"expiry_reminder_7_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gallery_otp_codes" (
	"id" text PRIMARY KEY NOT NULL,
	"gallery_id" text NOT NULL,
	"email" text NOT NULL,
	"code_hash" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gallery_visitors" (
	"id" text PRIMARY KEY NOT NULL,
	"gallery_id" text NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"role" "visitor_role" DEFAULT 'guest' NOT NULL,
	"notify_on_expiry" boolean DEFAULT true NOT NULL,
	"view_count" integer DEFAULT 1 NOT NULL,
	"download_count" integer DEFAULT 0 NOT NULL,
	"first_viewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_viewed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "photos" (
	"id" text PRIMARY KEY NOT NULL,
	"gallery_id" text NOT NULL,
	"scene_id" text,
	"filename" text NOT NULL,
	"r2_key_prefix" text NOT NULL,
	"mime_type" text DEFAULT 'image/jpeg' NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"full_bytes" integer NOT NULL,
	"full_crc32" text NOT NULL,
	"web_bytes" integer NOT NULL,
	"web_crc32" text NOT NULL,
	"thumb_bytes" integer NOT NULL,
	"taken_at" timestamp with time zone,
	"alt_text" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"hidden_by_photographer" boolean DEFAULT false NOT NULL,
	"hidden_by_client" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scenes" (
	"id" text PRIMARY KEY NOT NULL,
	"gallery_id" text NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studios" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"timezone" text DEFAULT 'America/Denver' NOT NULL,
	"business_name" text,
	"photographer_name" text,
	"contact_email" text,
	"website_url" text,
	"instagram_handle" text,
	"brand_logo_url" text,
	"brand_accent_color" text,
	"brand_background_color" text,
	"brand_heading_font" text,
	"brand_body_font" text,
	"default_gallery_theme" text DEFAULT 'light' NOT NULL,
	"default_expiry_months" integer DEFAULT 12 NOT NULL,
	"default_privacy_mode" "gallery_privacy_mode" DEFAULT 'standard' NOT NULL,
	"default_require_guest_email" boolean DEFAULT true NOT NULL,
	"archive_renewal_price_cents" integer,
	"crm_webhook_url" text,
	"crm_webhook_secret_enc" text,
	"blog_media_base_url" text,
	"gallery_section_label" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studios_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "blog_stories" ADD CONSTRAINT "blog_stories_studio_id_studios_id_fk" FOREIGN KEY ("studio_id") REFERENCES "public"."studios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blog_stories" ADD CONSTRAINT "blog_stories_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blog_stories" ADD CONSTRAINT "blog_stories_cover_photo_id_photos_id_fk" FOREIGN KEY ("cover_photo_id") REFERENCES "public"."photos"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "favorite_items" ADD CONSTRAINT "favorite_items_list_id_favorite_lists_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."favorite_lists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "favorite_items" ADD CONSTRAINT "favorite_items_photo_id_photos_id_fk" FOREIGN KEY ("photo_id") REFERENCES "public"."photos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "favorite_lists" ADD CONSTRAINT "favorite_lists_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "favorite_lists" ADD CONSTRAINT "favorite_lists_visitor_id_gallery_visitors_id_fk" FOREIGN KEY ("visitor_id") REFERENCES "public"."gallery_visitors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "galleries" ADD CONSTRAINT "galleries_studio_id_studios_id_fk" FOREIGN KEY ("studio_id") REFERENCES "public"."studios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_otp_codes" ADD CONSTRAINT "gallery_otp_codes_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_visitors" ADD CONSTRAINT "gallery_visitors_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photos" ADD CONSTRAINT "photos_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photos" ADD CONSTRAINT "photos_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scenes" ADD CONSTRAINT "scenes_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "blog_stories_slug_idx" ON "blog_stories" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "blog_stories_studio_updated_idx" ON "blog_stories" USING btree ("studio_id","updated_at");--> statement-breakpoint
CREATE INDEX "blog_stories_gallery_idx" ON "blog_stories" USING btree ("gallery_id");--> statement-breakpoint
CREATE UNIQUE INDEX "favorite_items_list_photo_idx" ON "favorite_items" USING btree ("list_id","photo_id");--> statement-breakpoint
CREATE INDEX "favorite_items_photo_idx" ON "favorite_items" USING btree ("photo_id");--> statement-breakpoint
CREATE INDEX "favorite_lists_gallery_idx" ON "favorite_lists" USING btree ("gallery_id");--> statement-breakpoint
CREATE INDEX "favorite_lists_visitor_idx" ON "favorite_lists" USING btree ("visitor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "galleries_slug_idx" ON "galleries" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "galleries_studio_status_idx" ON "galleries" USING btree ("studio_id","status");--> statement-breakpoint
CREATE INDEX "galleries_studio_event_date_idx" ON "galleries" USING btree ("studio_id","event_date");--> statement-breakpoint
CREATE INDEX "galleries_expires_at_idx" ON "galleries" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "gallery_otp_codes_gallery_email_idx" ON "gallery_otp_codes" USING btree ("gallery_id","email");--> statement-breakpoint
CREATE UNIQUE INDEX "gallery_visitors_gallery_email_idx" ON "gallery_visitors" USING btree ("gallery_id","email");--> statement-breakpoint
CREATE INDEX "gallery_visitors_gallery_last_viewed_idx" ON "gallery_visitors" USING btree ("gallery_id","last_viewed_at");--> statement-breakpoint
CREATE INDEX "photos_gallery_sort_idx" ON "photos" USING btree ("gallery_id","sort_order");--> statement-breakpoint
CREATE INDEX "photos_gallery_scene_sort_idx" ON "photos" USING btree ("gallery_id","scene_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "scenes_gallery_slug_idx" ON "scenes" USING btree ("gallery_id","slug");--> statement-breakpoint
CREATE INDEX "scenes_gallery_sort_idx" ON "scenes" USING btree ("gallery_id","sort_order");--> statement-breakpoint
CREATE INDEX "studios_owner_user_id_idx" ON "studios" USING btree ("owner_user_id");