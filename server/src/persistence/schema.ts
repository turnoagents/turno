/**
 * Durable local threads, runs and locks.
 *
 * A deployment can run the open CopilotKit runtime in SSE mode with this PostgreSQL database
 * instead of CopilotKit Intelligence. The tables are prefixed `local_` so they cannot be mistaken
 * for upstream tables, and `CREATE TABLE IF NOT EXISTS` keeps the upstream Drizzle journal
 * untouched: a merge from upstream never has to resolve a migration conflict here.
 *
 * The run journal stores the compacted AG-UI events and the message snapshot the runner writes at
 * the end of a turn. The lock row is the same one-at-a-time rule the hosted platform applies.
 *
 * Adapted from jvkassi/synelia-bot (MIT).
 */
export const LOCAL_PERSISTENCE_DDL = `
CREATE TABLE IF NOT EXISTS local_thread (
  id            text PRIMARY KEY,
  user_id       text NOT NULL,
  agent_id      text NOT NULL,
  name          text,
  archived      boolean NOT NULL DEFAULT false,
  deleted_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  last_run_at   timestamptz
);
CREATE INDEX IF NOT EXISTS local_thread_user_agent_idx
  ON local_thread (user_id, agent_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS local_thread_run (
  run_id         text PRIMARY KEY,
  thread_id      text NOT NULL REFERENCES local_thread(id) ON DELETE CASCADE,
  agent_id       text NOT NULL,
  parent_run_id  text,
  seq            bigserial,
  status         text NOT NULL DEFAULT 'done',
  events         jsonb NOT NULL DEFAULT '[]'::jsonb,
  messages       jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS local_thread_run_thread_idx
  ON local_thread_run (thread_id, seq);
/*
 * The learning pass reads "this Bot's runs since the last pass, for this person" (§ LEARN-LOOP, #115).
 * Without this index that query scans a table that grows one row per turn and holds the whole event
 * stream, so it is the most expensive scan in the database. It is here rather than in a Drizzle
 * migration because this table is created by this very script (see the header above), and a migration
 * cannot own a table it did not create.
 */
CREATE INDEX IF NOT EXISTS local_thread_run_agent_time_idx
  ON local_thread_run (agent_id, created_at);

CREATE TABLE IF NOT EXISTS local_thread_lock (
  thread_id   text PRIMARY KEY,
  run_id      text NOT NULL,
  expires_at  timestamptz NOT NULL
);

/*
 * The per-message clock (#490). A sidecar, not a change to the snapshot: the AG-UI message JSON and
 * every model request stay exactly as they are. The first server sighting wins; old messages with no
 * row are honestly timeless. No foreign key because local_thread is created by this very script and
 * cleanup happens with the thread's other rows.
 */
CREATE TABLE IF NOT EXISTS thread_message_time (
  thread_id   text NOT NULL,
  message_id  text NOT NULL,
  at          timestamptz NOT NULL,
  source      text NOT NULL,
  PRIMARY KEY (thread_id, message_id)
);
CREATE INDEX IF NOT EXISTS thread_message_time_thread_idx
  ON thread_message_time (thread_id, at);

/*
 * Append-only per-message store (#249). One row per message in a local conversation so storage
 * grows linearly with the number of messages instead of copying the entire conversation snapshot on
 * every turn. local_thread_run.messages remains readable as a fallback for threads that have not
 * yet been backfilled.
 */
CREATE TABLE IF NOT EXISTS local_thread_message (
  thread_id   text NOT NULL,
  message_id  text NOT NULL,
  ordinal     integer NOT NULL,
  run_id      text NOT NULL,
  user_id     text NOT NULL,
  agent_id    text NOT NULL,
  role        text NOT NULL,
  payload     jsonb NOT NULL,
  payload_hash text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT local_thread_message_thread_id_message_id_pk PRIMARY KEY (thread_id, message_id)
);
ALTER TABLE local_thread_message
  ADD COLUMN IF NOT EXISTS payload_hash text;
CREATE INDEX IF NOT EXISTS local_thread_message_thread_ordinal_idx
  ON local_thread_message (thread_id, ordinal);
`;
