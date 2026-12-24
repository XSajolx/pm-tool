-- Workspaces that exist today were bucketed in UTC: keep them there. Only new workspaces start on Asia/Dhaka.
ALTER TABLE "organizations" ADD COLUMN "timezone" varchar(64) DEFAULT 'UTC' NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ALTER COLUMN "timezone" SET DEFAULT 'Asia/Dhaka';
