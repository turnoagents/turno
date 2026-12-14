import { expect, test } from "bun:test";
import { businessLinks } from "@/lib/openbot-for-business";

test("the sales and plans links are Turno's own, in the language on screen", () => {
  expect(businessLinks("pt-BR")).toEqual({
    sales: "https://turnoagents.com/empresas.html#conversa",
    plans: "https://turnoagents.com/precos.html",
  });
  expect(businessLinks("en")).toEqual({
    sales: "https://turnoagents.com/en/empresas.html#conversa",
    plans: "https://turnoagents.com/en/precos.html",
  });
  // Any English locale gets the English site; anything else gets the Portuguese one.
  expect(businessLinks("en-GB").sales).toContain("/en/empresas.html");
  expect(businessLinks("es").plans).toBe("https://turnoagents.com/precos.html");
});
