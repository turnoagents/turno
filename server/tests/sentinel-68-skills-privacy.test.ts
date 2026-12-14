import { describe, expect, test } from "bun:test";
import {
  isValidCnpj,
  isValidCpf,
  scanAndCleanSkillPrivacy,
} from "../../shared/skill-privacy";

describe("Sentinel 68 — skill privacy scanner (#795)", () => {
  test("detects unmasked and loosely separated Brazilian phones, CPFs, and CNPJs", () => {
    const privateSamples = [
      {
        label: "unseparated mobile",
        text: "Telefone: 11988887777",
        raw: "11988887777",
        token: "[TELEFONE]",
      },
      {
        label: "DDD + 9 digits without hyphen",
        text: "Contato: (11) 988887777",
        raw: "(11) 988887777",
        token: "[TELEFONE]",
      },
      {
        label: "DDD + spaced 9 + hyphen",
        text: "WhatsApp: 11 9 8888-7777",
        raw: "11 9 8888-7777",
        token: "[TELEFONE]",
      },
      {
        label: "space-separated CPF",
        text: "CPF: 123 456 789 09",
        raw: "123 456 789 09",
        token: "[CPF]",
      },
      {
        label: "missing-hyphen CPF",
        text: "CPF: 123.456.78909",
        raw: "123.456.78909",
        token: "[CPF]",
      },
      {
        label: "space-separated CNPJ",
        text: "CNPJ: 11 222 333 0001 81",
        raw: "11 222 333 0001 81",
        token: "[CNPJ]",
      },
      // An order number is a private identifier: the client_id rule must catch it, not a phone/CPF rule.
      {
        label: "order id",
        text: "Pedido #119888877 confirmado pelo fornecedor.",
        raw: "Pedido #119888877",
        token: "[ID]",
      },
    ];

    expect(isValidCpf("123 456 789 09")).toBe(true);
    expect(isValidCpf("123.456.78909")).toBe(true);
    expect(isValidCnpj("11 222 333 0001 81")).toBe(true);

    for (const sample of privateSamples) {
      const result = scanAndCleanSkillPrivacy(sample.text);
      expect(result.achados.length).toBeGreaterThan(0);
      expect(result.textoLimpo).not.toContain(sample.raw);
      expect(result.textoLimpo).toContain(sample.token);
    }
  });

  test("zero false positives on 12 safe non-sensitive samples (values, dates, short IDs, invalid digits)", () => {
    const safeSamples = [
      "O orçamento mensal é de R$ 12.500,00 para infraestrutura.",
      "Reunião trimestral marcada para 2026-12-09 às 14:30.",
      "Código interno do lote: 482910.",
      "Versão 2.14.0 lançada com 128 testes passando.",
      "Tempo médio de resposta: 350ms em 99.95% das requisições.",
      "Taxa de conversão subiu de 12.4% para 18.7% no trimestre.",
      "Sequência de controle inválida: 00123456789 (DDD 00 não existe).",
      "Número de 12 dígitos de inventário: 998877665544.",
      "Data de referência: 09/12/2026 e prazo de 30 dias úteis.",
      "Resumo semanal do produto com 42 tarefas concluídas.",
      "O valor fechado ficou em R$ 11.988,87 no mês.",
      "A entrega está prevista para 11/09/2026.",
    ];

    for (const safe of safeSamples) {
      const result = scanAndCleanSkillPrivacy(safe);
      expect(result.achados).toEqual([]);
      expect(result.limpoSemAchados).toBe(true);
      expect(result.textoLimpo).toBe(safe);
    }
  });
});
