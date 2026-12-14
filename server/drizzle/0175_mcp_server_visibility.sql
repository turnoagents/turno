ALTER TABLE "mcp_servers" ADD COLUMN "visibility" text;--> statement-breakpoint
ALTER TABLE "mcp_servers" ADD COLUMN "owner_user_id" text;--> statement-breakpoint
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_visibility_check" CHECK ("mcp_servers"."visibility" IS NULL OR "mcp_servers"."visibility" IN ('private', 'public'));