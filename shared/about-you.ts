import { z } from "zod";

export const ABOUT_SEGMENTS = [
  "personal",
  "retail",
  "services",
  "health",
  "education",
  "tech",
  "real_estate",
  "other",
] as const;

export type AboutSegment = (typeof ABOUT_SEGMENTS)[number];

const ABOUT_USAGES = ["solo", "team"] as const;
export type AboutUsage = (typeof ABOUT_USAGES)[number];

export const onboardingAboutInputSchema = z.object({
  segment: z.enum(ABOUT_SEGMENTS).nullable().optional(),
  usage: z.enum(ABOUT_USAGES).nullable().optional(),
  wantsBusiness: z.boolean().optional(),
});

export type OnboardingAboutInput = z.infer<typeof onboardingAboutInputSchema>;

export type OnboardingAboutProfile = {
  segment: AboutSegment | null;
  usage: AboutUsage | null;
  wantsBusiness: boolean;
  updatedAt: string | null;
  centralSyncedAt: string | null;
};

export const EMPTY_ONBOARDING_ABOUT: OnboardingAboutProfile = {
  segment: null,
  usage: null,
  wantsBusiness: false,
  updatedAt: null,
  centralSyncedAt: null,
};

/**
 * Three fixed examples per segment for the "Build my team" / "Montar o meu time" pill (#505/#809).
 */
const SEGMENT_TEAM_EXAMPLES: Record<
  AboutSegment,
  {
    en: readonly [string, string, string];
    pt: readonly [string, string, string];
  }
> = {
  personal: {
    pt: [
      "organizar a minha agenda e compromissos",
      "resumir meus e-mails todos os dias",
      "planejar viagens e contas pessoais",
    ],
    en: [
      "organize my calendar and appointments",
      "summarize my emails every day",
      "plan trips and personal bills",
    ],
  },
  retail: {
    pt: [
      "responder clientes no WhatsApp",
      "acompanhar pedidos, trocas e entregas",
      "controlar o estoque e o caixa da loja",
    ],
    en: [
      "answer customers on WhatsApp",
      "track orders, exchanges and deliveries",
      "keep track of store inventory and cash flow",
    ],
  },
  services: {
    pt: [
      "responder clientes e enviar propostas",
      "acompanhar prazos e entregas dos projetos",
      "organizar cobranças e notas fiscais",
    ],
    en: [
      "reply to clients and send proposals",
      "track project deadlines and deliverables",
      "organize invoices and billing",
    ],
  },
  health: {
    pt: [
      "confirmar consultas e retornos de pacientes",
      "organizar a agenda da clínica",
      "preparar resumos e orientações pós-atendimento",
    ],
    en: [
      "confirm patient appointments and follow-ups",
      "organize the clinic schedule",
      "prepare post-visit summaries and guidance",
    ],
  },
  education: {
    pt: [
      "preparar planos de aula e materiais",
      "responder dúvidas de alunos e responsáveis",
      "acompanhar entregas, notas e calendário",
    ],
    en: [
      "prepare lesson plans and study materials",
      "answer questions from students and parents",
      "track assignments, grades and schedules",
    ],
  },
  tech: {
    pt: [
      "triar chamados e acompanhar deploys",
      "revisar PRs e resumir incidentes",
      "organizar backlog e atualizações de produto",
    ],
    en: [
      "triage tickets and monitor deployments",
      "review PRs and summarize incidents",
      "organize the backlog and product updates",
    ],
  },
  real_estate: {
    pt: [
      "qualificar interessados e agendar visitas",
      "acompanhar contratos e documentação",
      "responder leads no WhatsApp e e-mail",
    ],
    en: [
      "qualify leads and schedule property visits",
      "track contracts and paperwork",
      "reply to inquiries on WhatsApp and email",
    ],
  },
  other: {
    pt: [
      "responder clientes no WhatsApp",
      "organizar a minha agenda",
      "acompanhar as finanças da empresa",
    ],
    en: [
      "answer customers on WhatsApp",
      "organize my calendar",
      "keep track of the company's finances",
    ],
  },
};

export function teamExamplesForSegment(
  segment: AboutSegment | null | undefined,
  locale: string,
): readonly [string, string, string] {
  const entry =
    SEGMENT_TEAM_EXAMPLES[segment ?? "other"] ?? SEGMENT_TEAM_EXAMPLES.other;
  return locale.toLowerCase().startsWith("pt") ? entry.pt : entry.en;
}
