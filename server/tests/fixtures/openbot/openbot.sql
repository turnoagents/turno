CREATE TABLE projection_agents (id TEXT PRIMARY KEY, agent_json TEXT NOT NULL);
CREATE TABLE projection_agent_memories (
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, text TEXT NOT NULL,
  origin TEXT, site TEXT, created_at TEXT
);
CREATE TABLE agent_memory_selections (memory_id TEXT NOT NULL, inclusion TEXT NOT NULL);
CREATE TABLE projection_agent_routines (
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, name TEXT, instruction TEXT NOT NULL,
  active INTEGER NOT NULL, timezone TEXT, limit_policy TEXT, missed_policy TEXT, run_in TEXT
);
CREATE TABLE projection_routine_triggers (routine_id TEXT NOT NULL, schedule_json TEXT NOT NULL);

INSERT INTO projection_agents VALUES
('agent_ana', '{"id":"agent_ana","name":"Ana","title":"Pesquisadora","description":"Ana pesquisa mercados e escreve relatórios longos para a equipe.","model":"opencode-go/deepseek-v4.1-flash","reasoningEffort":"max","avatarUrl":"openbot-avatar://agent_ana/a.webp"}'),
('agent_bia', '{"id":"agent_bia","name":"Bia","title":"Analista","description":"Bia analisa os números do time.","model":"desconhecido/modelo-x","reasoningEffort":null}'),
('agent_cc', '{"id":"agent_cc","name":"Nexus","title":"Backend","description":"Nexus integra.","provider":"commandcode","model":"deepseek/deepseek-v4.1-flash","reasoningEffort":"max","backupModels":["commandcode-claude/claude-haiku-5-5"]}');

INSERT INTO projection_agent_memories VALUES
('m-a-1', 'agent_ana', 'A Ana prefere café sem açúcar.', 'automatic', 'email', '2026-01-01T10:00:00Z'),
('m-a-2', 'agent_ana', 'A Ana acompanha o mercado de energia.', 'manual', 'notes', '2026-01-02T10:00:00Z'),
('m-b-1', 'agent_bia', 'A Bia revisa os números às sextas.', 'automatic', 'calendar', '2026-01-03T10:00:00Z');

INSERT INTO agent_memory_selections VALUES
('m-a-1', 'essential'), ('m-a-2', 'searchable'), ('m-b-1', 'searchable');

INSERT INTO projection_agent_routines VALUES
('r-once-past', 'agent_ana', 'Resumo antigo', 'Resuma o dia.', 1, 'America/Sao_Paulo', 'wait', 'skip', 'chat'),
('r-once-future', 'agent_ana', 'Resumo futuro', 'Resuma o dia futuro.', 1, 'America/Sao_Paulo', 'wait', 'skip', 'chat'),
('r-weekly', 'agent_ana', 'Reunião semanal', 'Prepare a reunião semanal.', 1, 'America/Sao_Paulo', 'wait', 'skip', 'chat'),
('r-unknown', 'agent_ana', 'Agenda estranha', 'Faça algo.', 1, 'America/Sao_Paulo', 'wait', 'skip', 'chat'),
('r-daily-b', 'agent_bia', 'Resumo da Bia', 'Resuma os números.', 0, 'UTC', 'wait', 'skip', 'chat');

INSERT INTO projection_routine_triggers VALUES
('r-once-past', '{"kind":"once","at":"2020-01-01T10:00:00Z"}'),
('r-once-future', '{"kind":"once","at":"2099-01-01T10:00:00Z"}'),
('r-weekly', '{"kind":"weekly","weekday":1,"time":"09:30"}'),
('r-unknown', '{"kind":"monthly-odd"}'),
('r-daily-b', '{"kind":"daily","time":"08:00"}');

-- Phase 2 (#232): the history, the providers and the labels the importer may read.
CREATE TABLE projection_threads (
  thread_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  title TEXT NOT NULL,
  active_turn_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_event_sequence INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE projection_thread_messages (
  thread_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  turn_id TEXT,
  author TEXT NOT NULL,
  status TEXT NOT NULL,
  item_type TEXT,
  created_at TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  message_json TEXT NOT NULL,
  last_event_sequence INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (thread_id, message_id)
);
CREATE TABLE projection_provider_sessions (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  external_session_id TEXT NOT NULL,
  model TEXT NOT NULL,
  effort TEXT NOT NULL,
  state TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE projection_model_accounts (
  provider TEXT NOT NULL,
  label TEXT NOT NULL,
  secret TEXT NOT NULL
);
CREATE TABLE projection_attachments (
  attachment_id TEXT PRIMARY KEY,
  owner_kind TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  metadata_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

INSERT INTO projection_provider_sessions VALUES
('ps-1', 'thread_ana_1', 'opencode-go', 'sess-1', 'deepseek-v4.1-flash', 'max', 'active', '2026-01-10T09:00:00Z', '2026-01-10T09:00:00Z'),
('ps-2', 'thread_ana_2', 'anthropic', 'sess-2', 'claude-sonnet-4-5', 'high', 'active', '2026-02-01T12:00:00Z', '2026-02-01T12:00:00Z');

INSERT INTO projection_model_accounts VALUES
('opencode-go', 'OpenCode Go', 'sk-openbot-THIS-MUST-NEVER-APPEAR'),
('anthropic', 'Claude', 'sk-ant-THIS-MUST-NEVER-APPEAR');

INSERT INTO projection_threads VALUES
('thread_ana_1', 'agent_ana', 'Planejamento do trimestre', NULL, '2026-01-10T09:00:00Z', '2026-01-10T09:20:00Z', 8),
('thread_ana_2', 'agent_ana', 'Revisão longa', NULL, '2026-02-01T12:00:00Z', '2026-02-01T13:00:00Z', 300);

INSERT INTO projection_thread_messages VALUES
('thread_ana_1', 'm-1', 'turn-1', 'user', 'completed', 'message', '2026-01-10T09:00:00Z', 1, '{"role":"user","content":"Vamos planejar o trimestre?"}', 1),
('thread_ana_1', 'm-2', 'turn-1', 'assistant', 'completed', 'message', '2026-01-10T09:01:00Z', 2, '{"role":"assistant","content":[{"type":"text","text":"Claro. Vou levantar os números e as prioridades."}]}', 2),
('thread_ana_1', 'm-3', 'turn-2', 'assistant', 'completed', 'tool_call', '2026-01-10T09:02:00Z', 3, '{"role":"assistant","content":null,"toolCalls":[{"id":"call-1","name":"search","args":{"q":"trimestre"}}]}', 3),
('thread_ana_1', 'm-4', 'turn-2', 'assistant', 'completed', 'message', '2026-01-10T09:03:00Z', 4, '{"role":"assistant","content":"Encontrei três prioridades: receita, margem e contratações."}', 4),
('thread_ana_1', 'm-5', 'turn-3', 'user', 'completed', 'attachment', '2026-01-10T09:10:00Z', 5, '{"role":"user","content":"","attachments":[{"name":"planilha.xlsx"}]}', 5),
('thread_ana_1', 'm-6', 'turn-3', 'user', 'completed', 'message', '2026-01-10T09:11:00Z', 6, '{"role":"user","content":"Segue a planilha. Considere o cenário conservador."}', 6),
('thread_ana_1', 'm-7', 'turn-3', 'assistant', 'completed', 'message', '2026-01-10T09:12:00Z', 7, '{"role":"assistant","content":"Com o cenário conservador, a receita cresce 8% e a margem fica estável."}', 7),
('thread_ana_1', 'm-8', 'turn-3', 'system', 'completed', 'system', '2026-01-10T09:12:30Z', 8, '{"role":"system","content":"Resumo automático da conversa."}', 8);

INSERT INTO projection_attachments VALUES
('att-1', 'thread', 'thread_ana_1', 'planilha.xlsx', '/tmp/planilha.xlsx', '{"token":"ghp_THIS-MUST-NEVER-APPEAR"}', '2026-01-10T09:10:00Z');

WITH RECURSIVE n(i) AS (
  SELECT 1
  UNION ALL
  SELECT i + 1 FROM n WHERE i < 300
)
INSERT INTO projection_thread_messages
  (thread_id, message_id, turn_id, author, status, item_type, created_at, ordinal, message_json, last_event_sequence)
SELECT
  'thread_ana_2',
  'm-long-' || i,
  'turn-long-' || ((i + 1) / 2),
  CASE WHEN i % 2 = 1 THEN 'user' ELSE 'assistant' END,
  'completed',
  'message',
  strftime('%Y-%m-%dT%H:%M:%SZ', '2026-02-01T12:00:00Z', '+' || i || ' minutes'),
  i,
  json_object(
    'role', CASE WHEN i % 2 = 1 THEN 'user' ELSE 'assistant' END,
    'content', 'Mensagem ' || i || ' da revisão longa, com ação, maçã e coração.'
  ),
  i
FROM n;
