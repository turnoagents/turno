ALTER TABLE "routines" ADD COLUMN "fires_once" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "routines" ALTER COLUMN "next_run_at" DROP NOT NULL;
