import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  PluginConflictError,
  type SkillRecord,
} from "../src/plugins/plugin-store/model";
import { mountSkillRoutes } from "../src/plugins/route-groups/skills";
import { selectTools } from "../src/plugins/selection";
import { revisionVersion } from "../src/plugins/skill-revision";

describe("sentinel 125 — #821 selection with broker aliases", () => {
  test("matches Arcade and Composio granted tools against first-party skill declarations", async () => {
    const tools = [
      { ref: "arcade-GoogleDrive/SearchFiles" },
      { ref: "arcade-NotionToolkit/SearchByTitle" },
      { ref: "composio-googledrive/GOOGLEDRIVE_GET_FILE_CONTENT" },
      { ref: "arcade-Dropbox/SearchFiles" },
      { ref: "slack/post_message" },
      { ref: "slack/list_channels" },
      { ref: "linear/create_issue" },
      { ref: "linear/list_issues" },
      { ref: "github/list_prs" },
      { ref: "github/get_pr" },
      { ref: "calendar/list_events" },
      { ref: "calendar/create_event" },
      { ref: "gmail/send_email" },
    ];
    const skills = [
      {
        slug: "find-docs",
        title: "Find docs",
        summary: "Search Drive and Notion",
        tools: [
          "google-drive/search_files",
          "google-drive/read_file_content",
          "notion/notion-search",
        ],
      },
      {
        slug: "team-chat",
        title: "Team chat",
        summary: "Use Slack",
        tools: ["slack/post_message", "slack/list_channels"],
      },
    ];

    const result = await selectTools({
      tools,
      skills,
      text: "Find our Q4 doc in Drive",
      choose: () => '{"skills": ["find-docs"]}',
    });

    expect(result.reason).toBe("selected");
    expect(result.chosen.map((t) => t.ref)).toEqual([
      "arcade-GoogleDrive/SearchFiles",
      "arcade-NotionToolkit/SearchByTitle",
      "composio-googledrive/GOOGLEDRIVE_GET_FILE_CONTENT",
    ]);
    // Dropbox is NOT aliased to Google Drive and must not be pulled into chosen
    expect(result.chosen.map((t) => t.ref)).not.toContain(
      "arcade-Dropbox/SearchFiles",
    );
  });
});

describe("sentinel 125 — #824 optimistic concurrency on skill edits", () => {
  function makeInMemoryApp() {
    const db = new Map<string, SkillRecord>();
    const initial: SkillRecord = {
      id: "weekly-report",
      slug: "weekly-report",
      ownerUserId: "user-1",
      title: "Weekly report",
      summary: "Summarize weekly metrics",
      instructions: "Original instructions v1",
      readable: true,
      status: "active",
      origin: "yours",
      installedBy: "alice@example.com",
      grantedTo: [],
      tools: [],
    };
    initial.revision = revisionVersion(initial);
    db.set(initial.slug, initial);

    const routes = new Hono();
    const store = {
      async listSkills() {
        return [...db.values()];
      },
      async installSkill(input: {
        slug: string;
        title: string;
        summary: string;
        instructions: string;
        ownerUserId: string | null;
        tools?: string[];
        expectedRevision?: string;
        by: string;
      }) {
        const current = db.get(input.slug) ?? null;
        if (input.expectedRevision && current) {
          if (current.revision !== input.expectedRevision) {
            throw new PluginConflictError(
              "This skill changed while you were editing it.",
              current,
            );
          }
        }
        const next: SkillRecord = {
          id: input.slug,
          slug: input.slug,
          ownerUserId: current?.ownerUserId ?? input.ownerUserId,
          title: input.title,
          summary: input.summary,
          instructions: input.instructions,
          readable: true,
          status: "active",
          origin: "yours",
          installedBy: current?.installedBy ?? input.by,
          grantedTo: current?.grantedTo ?? [],
          tools: input.tools ?? current?.tools ?? [],
        };
        next.revision = revisionVersion(next);
        db.set(input.slug, next);
      },
    };

    mountSkillRoutes({
      routes,
      store: store as never,
      requireUser: async (_c, next) => {
        await next();
      },
      actorEmail: () => "alice@example.com",
      skillActor: () => ({ id: "user-1", isAdmin: false }),
      skillRefusal: async () => null,
    } as never);

    return { routes, db, initialRevision: initial.revision! };
  }

  test("second tab saving with stale expectedRevision gets 409 with latest version and does not overwrite first tab", async () => {
    const { routes, db, initialRevision } = makeInMemoryApp();

    // Tab 1 saves first with the initial revision -> 200 OK
    const res1 = await routes.request("/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: "weekly-report",
        title: "Weekly report",
        summary: "Summarize weekly metrics",
        instructions: "Tab 1 updated instructions",
        expectedRevision: initialRevision,
      }),
    });
    expect(res1.status).toBe(200);
    const revAfterTab1 = db.get("weekly-report")!.revision!;
    expect(revAfterTab1).not.toBe(initialRevision);

    // Tab 2 still holds initialRevision and tries to save -> 409 Conflict
    const res2 = await routes.request("/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: "weekly-report",
        title: "Weekly report",
        summary: "Summarize weekly metrics",
        instructions: "Tab 2 conflicting instructions",
        expectedRevision: initialRevision,
      }),
    });
    expect(res2.status).toBe(409);
    const conflictBody = (await res2.json()) as {
      code: string;
      current: SkillRecord;
    };
    expect(conflictBody.code).toBe("skill_conflict");
    expect(conflictBody.current.instructions).toBe(
      "Tab 1 updated instructions",
    );
    expect(conflictBody.current.revision).toBe(revAfterTab1);
    // First tab's edit was NOT silently overwritten
    expect(db.get("weekly-report")!.instructions).toBe(
      "Tab 1 updated instructions",
    );

    // Tab 2 clicks "Keep mine" -> resubmits with the new revision -> 200 OK
    const res3 = await routes.request("/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: "weekly-report",
        title: "Weekly report",
        summary: "Summarize weekly metrics",
        instructions: "Tab 2 conflicting instructions",
        expectedRevision: conflictBody.current.revision,
      }),
    });
    expect(res3.status).toBe(200);
    expect(db.get("weekly-report")!.instructions).toBe(
      "Tab 2 conflicting instructions",
    );
  });
});
