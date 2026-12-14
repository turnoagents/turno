CREATE TABLE IF NOT EXISTS "thread_message_time" (
	"thread_id" text NOT NULL,
	"message_id" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"source" text NOT NULL,
	CONSTRAINT "thread_message_time_thread_id_message_id_pk" PRIMARY KEY("thread_id","message_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "thread_message_time_thread_idx" ON "thread_message_time" USING btree ("thread_id","at");--> statement-breakpoint
