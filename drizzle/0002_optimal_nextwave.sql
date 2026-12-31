CREATE TYPE "public"."analytics_event_type" AS ENUM('gallery_view', 'photo_view', 'photo_download', 'zip_download', 'favorite_add', 'favorite_remove');--> statement-breakpoint
CREATE TABLE "gallery_analytics_events" (
	"id" text PRIMARY KEY NOT NULL,
	"studio_id" text NOT NULL,
	"gallery_id" text NOT NULL,
	"photo_id" text,
	"visitor_id" text,
	"actor_role" "visitor_role" DEFAULT 'guest' NOT NULL,
	"event_type" "analytics_event_type" NOT NULL,
	"session_key" text,
	"download_size" text,
	"download_scope" text,
	"photo_count" integer DEFAULT 1 NOT NULL,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "gallery_analytics_events" ADD CONSTRAINT "gallery_analytics_events_studio_id_studios_id_fk" FOREIGN KEY ("studio_id") REFERENCES "public"."studios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_analytics_events" ADD CONSTRAINT "gallery_analytics_events_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_analytics_events" ADD CONSTRAINT "gallery_analytics_events_photo_id_photos_id_fk" FOREIGN KEY ("photo_id") REFERENCES "public"."photos"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_analytics_events" ADD CONSTRAINT "gallery_analytics_events_visitor_id_gallery_visitors_id_fk" FOREIGN KEY ("visitor_id") REFERENCES "public"."gallery_visitors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "analytics_events_studio_created_idx" ON "gallery_analytics_events" USING btree ("studio_id","created_at");--> statement-breakpoint
CREATE INDEX "analytics_events_gallery_created_idx" ON "gallery_analytics_events" USING btree ("gallery_id","created_at");--> statement-breakpoint
CREATE INDEX "analytics_events_gallery_type_role_idx" ON "gallery_analytics_events" USING btree ("gallery_id","event_type","actor_role");--> statement-breakpoint
CREATE INDEX "analytics_events_gallery_photo_idx" ON "gallery_analytics_events" USING btree ("gallery_id","photo_id");--> statement-breakpoint
CREATE INDEX "analytics_events_gallery_session_idx" ON "gallery_analytics_events" USING btree ("gallery_id","session_key","created_at");