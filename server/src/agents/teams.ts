import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "../db/client";
import { agentTeamMembers, agentTeams } from "../db/schema";
import type { AgentProfileStore } from "./profile-store";

export type TeamInput = {
  name: string;
  leaderBotId: string;
  memberBotIds: string[];
};
export class TeamRefusedError extends Error {}

/** Every operation starts with the signed person's id, including administrators. */
export function createAgentTeamStore(
  database: Database,
  profiles: AgentProfileStore,
) {
  async function validate(
    tx: Parameters<AgentProfileStore["getWithin"]>[0],
    owner: string,
    input: TeamInput,
  ) {
    const name = input.name.trim();
    const leader = input.leaderBotId.trim();
    const members = [...new Set(input.memberBotIds.map((id) => id.trim()))];
    if (
      !name ||
      name.length > 100 ||
      !leader ||
      members.some((id) => !id) ||
      members.length > 100 ||
      members.includes(leader)
    )
      throw new TeamRefusedError(
        "Choose a name, a leader and distinct members.",
      );
    for (const id of [leader, ...members].sort()) {
      // Administration does not let a person use another person's private Bot.
      if (!(await profiles.getWithin(tx, { id: owner, role: "user" }, id)))
        throw new TeamRefusedError("One of these Bots is unavailable to you.");
    }
    return { name, leaderBotId: leader, memberBotIds: members };
  }
  return {
    async list(owner: string) {
      const teams = await database
        .select()
        .from(agentTeams)
        .where(eq(agentTeams.ownerUserId, owner));
      if (!teams.length) return [];
      const members = await database
        .select()
        .from(agentTeamMembers)
        .where(
          inArray(
            agentTeamMembers.teamId,
            teams.map((team) => team.id),
          ),
        );
      return teams.map((team) => ({
        ...team,
        memberBotIds: members
          .filter((member) => member.teamId === team.id)
          .map((member) => member.botId),
      }));
    },
    async create(owner: string, input: TeamInput) {
      return database.transaction(async (tx) => {
        const valid = await validate(tx, owner, input);
        const id = `team_${crypto.randomUUID()}`;
        await tx.insert(agentTeams).values({
          id,
          ownerUserId: owner,
          name: valid.name,
          leaderBotId: valid.leaderBotId,
        });
        if (valid.memberBotIds.length)
          await tx
            .insert(agentTeamMembers)
            .values(valid.memberBotIds.map((botId) => ({ teamId: id, botId })));
        return { id, ...valid };
      });
    },
    async update(owner: string, id: string, input: TeamInput) {
      return database.transaction(async (tx) => {
        const [team] = await tx
          .select()
          .from(agentTeams)
          .where(and(eq(agentTeams.id, id), eq(agentTeams.ownerUserId, owner)))
          .for("update");
        if (!team) return null;
        const valid = await validate(tx, owner, input);
        await tx
          .update(agentTeams)
          .set({
            name: valid.name,
            leaderBotId: valid.leaderBotId,
            updatedAt: new Date(),
          })
          .where(eq(agentTeams.id, id));
        await tx
          .delete(agentTeamMembers)
          .where(eq(agentTeamMembers.teamId, id));
        if (valid.memberBotIds.length)
          await tx
            .insert(agentTeamMembers)
            .values(valid.memberBotIds.map((botId) => ({ teamId: id, botId })));
        return { id, ...valid };
      });
    },
    async remove(owner: string, id: string) {
      const rows = await database
        .delete(agentTeams)
        .where(and(eq(agentTeams.id, id), eq(agentTeams.ownerUserId, owner)))
        .returning({ id: agentTeams.id });
      return rows.length > 0;
    },
    async leads(owner: string, leader: string, member: string) {
      const rows = await database
        .select({ id: agentTeams.id })
        .from(agentTeams)
        .innerJoin(agentTeamMembers, eq(agentTeamMembers.teamId, agentTeams.id))
        .where(
          and(
            eq(agentTeams.ownerUserId, owner),
            eq(agentTeams.leaderBotId, leader),
            eq(agentTeamMembers.botId, member),
          ),
        )
        .limit(1);
      if (rows.length === 0) return false;
      const actor = { id: owner, role: "user" as const };
      const [leadProfile, memberProfile] = await Promise.all([
        profiles.get(actor, leader),
        profiles.get(actor, member),
      ]);
      return leadProfile !== null && memberProfile !== null;
    },
  };
}
export type AgentTeamStore = ReturnType<typeof createAgentTeamStore>;
