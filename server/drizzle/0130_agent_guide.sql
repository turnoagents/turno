ALTER TABLE "agent_profiles" ADD COLUMN "guide" boolean DEFAULT false NOT NULL;--> statement-breakpoint
/*
 * Backfill for accounts that already exist. The personal starter is one; a package that shipped
 * exactly one agent is the other, which is the company package the app serves. A package with
 * several differently named agents has no guide to infer, and its screen keeps the old choice.
 */
UPDATE "agent_profiles" AS "profile"
SET "guide" = true
FROM "agents" AS "agent"
WHERE "profile"."agent_id" = "agent"."id"
AND "profile"."owner_user_id" IS NULL
AND (
	(
		CASE
			WHEN jsonb_typeof("agent"."configuration") = 'string'
			THEN ("agent"."configuration" #>> '{}')::jsonb
			ELSE "agent"."configuration"
		END
	) ->> 'personalStarter' = 'true'
	OR (
		"agent"."package_id" IS NOT NULL
		AND (
			SELECT count(*)
			FROM "agents" AS "sibling"
			WHERE "sibling"."package_id" = "agent"."package_id"
		) = 1
	)
);
