ALTER TABLE "approval_preferences" DROP CONSTRAINT "approval_preferences_mode_check";--> statement-breakpoint
ALTER TABLE "approval_preferences" ADD COLUMN "agent_modes" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "approval_team_settings" ADD COLUMN "mode_cap" text DEFAULT 'full' NOT NULL;--> statement-breakpoint
ALTER TABLE "approval_preferences" ADD CONSTRAINT "approval_preferences_mode_check" CHECK ("approval_preferences"."mode" IN ('auto', 'manual', 'full'));--> statement-breakpoint
ALTER TABLE "approval_team_settings" ADD CONSTRAINT "approval_team_settings_mode_cap_check" CHECK ("approval_team_settings"."mode_cap" IN ('auto', 'manual', 'full'));