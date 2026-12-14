import { describe, expect, test } from "bun:test";
import { APIError } from "better-auth/api";
import {
  BETA_INVITE_REFUSAL_REASON,
  betaInviteLocale,
  betaInviteRefusalMessage,
  enforceBetaInvite,
} from "../src/auth/beta-invite";

function refusal(overrides: Parameters<typeof enforceBetaInvite>[0]) {
  return enforceBetaInvite(overrides);
}

describe("the closed-beta gate", () => {
  test("writes the same refusal reason and a pt-BR or English message", async () => {
    const reasons: string[] = [];
    for (const [language, expected] of [
      [
        "pt-BR",
        "O Turno está em beta fechada. Peça acesso em https://turno.test/acesso",
      ],
      [
        "en-US",
        "Turno is in a closed beta. Request access at https://turno.test/acesso",
      ],
    ] as const) {
      let thrown: unknown;
      try {
        await refusal({
          email: "not-invited@example.test",
          inviteOnly: true,
          initialAdminEmails: [],
          isInvited: async () => false,
          requestUrl: "https://turno.test/acesso",
          acceptLanguage: language,
          recordRefusal: async (reason) => reasons.push(reason),
        });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(APIError);
      expect((thrown as Error).message).toBe(expected);
    }
    expect(reasons).toEqual([
      BETA_INVITE_REFUSAL_REASON,
      BETA_INVITE_REFUSAL_REASON,
    ]);
  });

  test("without a request URL it still says clearly to ask an administrator", () => {
    expect(betaInviteRefusalMessage("pt-BR")).toContain("administrador");
    expect(betaInviteRefusalMessage("en")).toContain("administrator");
  });

  test("the provider does not matter: Google, Microsoft and e-mail meet one gate", async () => {
    const refused: string[] = [];
    for (const email of [
      "person@gmail.com",
      "person@outlook.com",
      "person@example.test",
    ]) {
      await expect(
        refusal({
          email,
          inviteOnly: true,
          initialAdminEmails: [],
          isInvited: async () => false,
          recordRefusal: async () => refused.push(email),
        }),
      ).rejects.toBeInstanceOf(APIError);
    }
    expect(refused).toHaveLength(3);
  });

  test("invited people and the configured administrators pass; off means no filter", async () => {
    let asked = 0;
    const passes = async (input: {
      email: string;
      inviteOnly: boolean;
      initialAdminEmails: string[];
      isInvited?: (email: string) => Promise<boolean>;
    }) => {
      await refusal({
        ...input,
        recordRefusal: async () => {
          throw new Error("should not record a refusal");
        },
      });
    };

    await passes({
      email: "invited@example.test",
      inviteOnly: true,
      initialAdminEmails: [],
      isInvited: async () => {
        asked += 1;
        return true;
      },
    });
    await passes({
      email: "Admin@Example.Test",
      inviteOnly: true,
      initialAdminEmails: ["admin@example.test"],
      isInvited: async () => {
        throw new Error("an administrator must not need the guest list");
      },
    });
    await passes({
      email: "anyone@example.test",
      inviteOnly: false,
      initialAdminEmails: [],
      isInvited: async () => {
        throw new Error("off must not read the guest list");
      },
    });
    expect(asked).toBe(1);
  });

  test("reads the browser's language in the usual header order", () => {
    expect(betaInviteLocale("pt-BR,pt;q=0.9,en;q=0.8")).toBe("pt-BR");
    expect(betaInviteLocale("en-US,en;q=0.9,pt;q=0.8")).toBe("en");
    expect(betaInviteLocale("fr-FR,fr;q=0.9")).toBe("en");
    expect(betaInviteLocale(null)).toBe("en");
  });
});
