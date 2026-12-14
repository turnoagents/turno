import type { AuditStore } from "../audit";
import type { Database } from "../db/client";
import type { KnowledgeEmbeddings } from "./embeddings";
import { createKnowledgeIngestion, type KnowledgeIngestion } from "./ingest";
import {
  createKnowledgeScopeResolver,
  type ResolveKnowledgeScope,
} from "./scope";
import { createKnowledgeSearch, type KnowledgeSearch } from "./search";
import { createKnowledgeStorage, type KnowledgeStorage } from "./storage";
import { createKnowledgeStore, type KnowledgeStore } from "./store";
import { knowledgeTools } from "./tool";

export type KnowledgeServicesOptions = {
  database: Database;
  storageDir: string;
  embeddings: KnowledgeEmbeddings;
  audit?: AuditStore;
};

export type KnowledgeServices = {
  store: KnowledgeStore;
  storage: KnowledgeStorage;
  resolveScope: ResolveKnowledgeScope;
  search: KnowledgeSearch;
  ingestion: KnowledgeIngestion;
  /** The tool for one run, or none when the actor reaches no base. */
  toolsFor(input: {
    actorId?: string | null;
    botId?: string | null;
  }): Promise<ReturnType<typeof knowledgeTools>>;
  /** Whether the installation has any base at all, for the MCP catalog. */
  hasAnyBase(): Promise<boolean>;
};

/** Wires the stores, the scope rule, the search and the ingestion around one database. */
export function createKnowledgeServices(
  options: KnowledgeServicesOptions,
): KnowledgeServices {
  const store = createKnowledgeStore(options.database);
  const storage = createKnowledgeStorage(options.storageDir);
  const resolveScope = createKnowledgeScopeResolver({
    isMember: (userId) => store.isMember(userId),
    personalBaseIds: (userId) => store.personalBaseIds(userId),
    companyBaseIds: () => store.companyBaseIds(),
    boundCompanyBaseIds: (agentId) => store.boundCompanyBaseIds(agentId),
  });
  const search = createKnowledgeSearch({
    database: options.database,
    store,
    resolveScope,
    embeddings: options.embeddings,
    audit: options.audit,
  });
  const ingestion = createKnowledgeIngestion({
    store,
    storage,
    embeddings: options.embeddings,
    audit: options.audit,
  });

  return {
    store,
    storage,
    resolveScope,
    search,
    ingestion,
    async toolsFor({ actorId, botId }) {
      const scope = await resolveScope({ actorId, agentId: botId });
      if (scope.baseIds.length === 0) return [];
      return knowledgeTools({
        search,
        actorId: actorId ?? "",
        botId: botId ?? "",
      });
    },
    async hasAnyBase() {
      return store.hasAnyBase();
    },
  };
}
