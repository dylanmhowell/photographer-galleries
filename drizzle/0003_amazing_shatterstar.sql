ALTER TABLE "galleries" ADD COLUMN "hero_layout" text DEFAULT 'split' NOT NULL;--> statement-breakpoint
ALTER TABLE "studios" ADD COLUMN "default_hero_layout" text DEFAULT 'split' NOT NULL;