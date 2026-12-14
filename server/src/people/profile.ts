import {
  AGENT_ORIGINS,
  type AgentOrigin,
  FOCUS_AREAS,
  type FocusArea,
  MAX_ONBOARDING_OTHER_LENGTH,
  MAX_PROFILE_AVATAR_LENGTH,
  MAX_PROFILE_PHOTO_LENGTH,
  ONBOARDING_AREAS,
  ONBOARDING_GOALS,
  type OnboardingArea,
  type OnboardingGoal,
  PROFILE_MODES,
  type ProfileMode,
} from "@openbot/shared/onboarding-profile";
import { eq, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import { userProfiles, users } from "../db/schema";

export type Profile = {
  name: string;
  needsName: boolean;
  /** The onboarding choice; per person, changeable later. */
  mode: ProfileMode;
  focus: FocusArea[];
  /** A data URL or a hosted image URL, never bytes. */
  photo: string | null;
  /** The seed of a generated face. */
  avatar: string | null;
  origins: AgentOrigin[];
  /** The guided onboarding's area, and the short text behind `other`. */
  area: OnboardingArea | null;
  areaOther: string | null;
  /** Up to three goals, in the person's order, and the short text behind `other`. */
  goals: OnboardingGoal[];
  goalOther: string | null;
};

export type ProfilePatch = {
  name?: string;
  mode?: ProfileMode;
  focus?: FocusArea[];
  photo?: string | null;
  avatar?: string | null;
  origins?: AgentOrigin[];
  area?: OnboardingArea;
  areaOther?: string | null;
  goals?: OnboardingGoal[];
  goalOther?: string | null;
};

export type ProfileStore = {
  read(userId: string): Promise<Profile>;
  save(userId: string, patch: ProfilePatch): Promise<Profile>;
};

type ProfileDatabase = Pick<Database, "select" | "update" | "insert"> & {
  transaction?: Database["transaction"];
};

export function createProfileStore(
  database: ProfileDatabase,
  options: { inTransaction?: boolean } = {},
): ProfileStore {
  const read = async (
    userId: string,
    tx: ProfileDatabase = database,
  ): Promise<Profile> => {
    const [user] = await tx
      .select({
        name: users.name,
        email: users.email,
        preferences: users.preferences,
        mode: userProfiles.mode,
        focus: userProfiles.focus,
        photo: userProfiles.photo,
        avatar: userProfiles.avatar,
        origins: userProfiles.origins,
        area: userProfiles.area,
        areaOther: userProfiles.areaOther,
        goals: userProfiles.goals,
        goalOther: userProfiles.goalOther,
      })
      .from(users)
      .leftJoin(userProfiles, eq(userProfiles.userId, users.id))
      .where(eq(users.id, userId))
      .limit(1);
    if (!user) throw new Error("Your profile could not be found.");
    return {
      name: user.name ?? "",
      needsName:
        user.preferences.profileNameSet !== true &&
        (!user.name?.trim() || user.name === user.email),
      mode: user.mode === "company" ? "company" : "solo",
      focus: user.focus ?? [],
      photo: user.photo ?? null,
      avatar: user.avatar ?? null,
      origins: user.origins ?? [],
      area: user.area ?? null,
      areaOther: user.areaOther ?? null,
      goals: user.goals ?? [],
      goalOther: user.goalOther ?? null,
    };
  };

  const write = async (
    tx: ProfileDatabase,
    userId: string,
    patch: ProfilePatch,
  ) => {
    if (patch.name !== undefined) {
      // Display name only: identity, permissions and conversation ownership never change.
      await tx
        .update(users)
        .set({
          name: patch.name,
          updatedAt: new Date(),
          preferences: sql`coalesce(${users.preferences}, '{}'::jsonb) || '{"profileNameSet":true}'::jsonb`,
        })
        .where(eq(users.id, userId));
    }
    const details = {
      ...(patch.mode === undefined ? {} : { mode: patch.mode }),
      ...(patch.focus === undefined ? {} : { focus: patch.focus }),
      ...(patch.photo === undefined ? {} : { photo: patch.photo }),
      ...(patch.avatar === undefined ? {} : { avatar: patch.avatar }),
      ...(patch.origins === undefined ? {} : { origins: patch.origins }),
      ...(patch.area === undefined ? {} : { area: patch.area }),
      /*
       * A patch that chooses an area also decides its free text: choosing a listed area clears a
       * previous "other" text instead of leaving it attached to a different area.
       */
      ...(patch.area === undefined
        ? patch.areaOther === undefined
          ? {}
          : { areaOther: patch.areaOther }
        : { areaOther: patch.area === "other" ? patch.areaOther : null }),
      ...(patch.goals === undefined ? {} : { goals: patch.goals }),
      ...(patch.goals === undefined
        ? patch.goalOther === undefined
          ? {}
          : { goalOther: patch.goalOther }
        : {
            goalOther: patch.goals.includes("other")
              ? (patch.goalOther ?? null)
              : null,
          }),
    };
    if (Object.keys(details).length > 0) {
      await tx
        .insert(userProfiles)
        .values({ userId, ...details, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: userProfiles.userId,
          set: { ...details, updatedAt: new Date() },
        });
    }
  };

  return {
    read: (userId) => read(userId),
    async save(userId, patch) {
      const run = async (tx: ProfileDatabase) => {
        await write(tx, userId, patch);
        return read(userId, tx);
      };
      /*
       * The name lives on `users` and the rest on `user_profiles`: one failing after the other
       * would leave a person named but without their mode/areas. A transaction makes the save one
       * answer. A caller already inside a transaction (the dev-actor test) has no `.transaction`
       * to open, so it runs on that transaction instead.
       */
      const transaction = options.inTransaction
        ? undefined
        : (database.transaction?.bind(database) as
            | ((
                work: (tx: ProfileDatabase) => Promise<Profile>,
              ) => Promise<Profile>)
            | undefined);
      return transaction ? transaction(run) : run(database);
    },
  };
}

const unique = (values: readonly string[]) =>
  new Set(values).size === values.length;

export const profilePatch = z
  .strictObject({
    name: z.string().trim().min(1).max(100).optional(),
    mode: z.enum(PROFILE_MODES).optional(),
    focus: z
      .array(z.enum(FOCUS_AREAS))
      .max(FOCUS_AREAS.length)
      .refine(unique, "Choose each area once.")
      .optional(),
    photo: z
      .string()
      .max(MAX_PROFILE_PHOTO_LENGTH)
      .refine(
        (value) =>
          value.startsWith("data:image/") || /^https:\/\//i.test(value),
        "Send an image data URL or an https URL.",
      )
      .nullable()
      .optional(),
    avatar: z
      .string()
      .trim()
      .min(1)
      .max(MAX_PROFILE_AVATAR_LENGTH)
      .nullable()
      .optional(),
    origins: z
      .array(z.enum(AGENT_ORIGINS))
      .max(AGENT_ORIGINS.length)
      .refine(unique, "Choose each app once.")
      .optional(),
    area: z.enum(ONBOARDING_AREAS).optional(),
    areaOther: z
      .string()
      .trim()
      .min(1)
      .max(MAX_ONBOARDING_OTHER_LENGTH)
      .nullable()
      .optional(),
    goals: z
      .array(z.enum(ONBOARDING_GOALS))
      .max(3)
      .refine(unique, "Choose each goal once.")
      .optional(),
    goalOther: z
      .string()
      .trim()
      .min(1)
      .max(MAX_ONBOARDING_OTHER_LENGTH)
      .nullable()
      .optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, "Send at least one field.")
  .superRefine((patch, context) => {
    if (patch.area === "other" && !patch.areaOther?.trim())
      context.addIssue({
        code: "custom",
        path: ["areaOther"],
        message: "Tell us the area when you choose Other.",
      });
    if (
      patch.area !== undefined &&
      patch.area !== "other" &&
      patch.areaOther != null
    )
      context.addIssue({
        code: "custom",
        path: ["areaOther"],
        message: "The other-area text only belongs to the Other choice.",
      });
  });

export function createProfileRoutes(
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  store?: ProfileStore,
) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.patch("/", requireUser, async (context) => {
    if (!store)
      return context.json(
        { error: "Profile settings are not available." },
        503,
      );
    const parsed = profilePatch.safeParse(
      await context.req.json().catch(() => undefined),
    );
    if (!parsed.success)
      return context.json(
        {
          error:
            "Enter a name between 1 and 100 characters, a valid mode, unique focus areas and apps, or a valid photo/avatar.",
        },
        400,
      );
    return context.json({
      profile: await store.save(context.var.actor.id, parsed.data),
    });
  });
  return app;
}
