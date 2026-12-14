import type {
  ExcludedConversation,
  ImportPreview,
  ImportReport,
  ImportSource,
} from "./types";

/**
 * The preview the screen shows until the server's `/api/imports` route lands.
 *
 * #232: the Atlas asked the screen to be built against a simulated answer in the contract agreed
 * with Nexus, not to wait for the route. This file is the only place that knows the answer is not
 * real, and `?mock=1` (dev only) is what turns it on.
 */

export const MOCK_SOURCES: ImportSource[] = [
  { id: "openbot", name: "OpenBot", available: true },
  { id: "hermes", name: "Hermes Agent", available: false },
  { id: "openclaw", name: "OpenClaw", available: false },
];

function excluded(): ExcludedConversation[] {
  return [
    {
      id: "openbot:thread-9",
      title: "Planejamento antigo",
      agentName: "Ana",
      messages: 9,
      reason: "outside_window",
    },
    {
      id: "openbot:thread-12",
      title: "Cliente antigo",
      agentName: "Bruno",
      messages: 5,
      reason: "outside_window",
    },
  ];
}

export function mockPreview(): ImportPreview {
  return {
    counts: {
      agents: 4,
      skills: 6,
      routines: 5,
      memories: 18,
      conversations: 12,
      messages: 186,
    },
    secretsRemoved: 3,
    window: { days: 90, since: "2026-08-19T12:00:00.000Z" },
    excludedConversations: excluded(),
    excludedTotal: 2,
    nextAfter: null,
    warnings: [
      {
        key: "atlas:model",
        label: "claude-sonnet-5.5",
        code: "model_not_in_catalog",
        message:
          "O modelo não está no catálogo do Turno; o agente fica no padrão.",
      },
    ],
  };
}

export function mockEmptyPreview(): ImportPreview {
  return {
    counts: {
      agents: 0,
      skills: 0,
      routines: 0,
      memories: 0,
      conversations: 0,
      messages: 0,
    },
    secretsRemoved: 0,
    window: { days: 90, since: "2026-08-19T12:00:00.000Z" },
    excludedConversations: [],
    excludedTotal: 0,
    nextAfter: null,
    warnings: [],
  };
}

export function mockReport(preview: ImportPreview): ImportReport {
  return {
    applied: true,
    counts: preview.counts,
    created:
      preview.counts.agents +
      preview.counts.skills +
      preview.counts.routines +
      preview.counts.memories +
      preview.counts.conversations +
      preview.counts.messages,
    updated: 0,
    unchanged: 0,
    secretsRemoved: preview.secretsRemoved,
    window: preview.window,
  };
}
