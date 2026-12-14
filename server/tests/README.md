# Server tests: default, integration and external suites

The server has three documented commands:

```sh
# Default: no external service. Needs no setup: the command starts a disposable PostgreSQL,
# applies the journal, runs and removes it. Docker and pgvector/pgvector:pg17 are required.
bun run test:server

# Integration: every *.integration.test.ts except the external list. Also provisions the
# disposable PostgreSQL when TEST_DATABASE_URL is absent. The external subset needs Entra/OBO,
# a computer, model catalogues and vendor networks.
bun run test:server:integration

# External only: the files in server/tests/external-suite.txt. Needs those services.
bun run test:server:external
```

`bun run test:server` is self-sufficient on a clean checkout: it generates the app config (which is
gitignored), starts `pgvector/pgvector:pg17` on a free port, creates `openbot_test`, runs
`server/scripts/migrate.ts`, runs the suite, and removes the container. Without Docker it stops
early and says to install Docker, start a database and set `TEST_DATABASE_URL`, or pull the image.

If `TEST_DATABASE_URL` is set, the command uses that database as-is and applies the journal first;
it must be a dedicated test database, never the application one. An empty database is fine; a
database with a newer journal is refused by `migrate.ts` with its own message.

The file selection is an explicit list, not `--path-ignore-patterns`: the default excludes
`*.integration.test.ts` and the external list, and the other commands include exactly what they
name. This works on Bun versions where the flag is ignored. The external files and the reason each
one needs more than a database live in `server/tests/external-suite.txt`, one `path|reason` per
line. Nothing is skipped silently. `bun test` still runs everything and is not the default gate for
this Mac.

Reference counts on the beta.11 candidate `f57239567`: **7.920 pass, 23 skip, 0 fail, 7.943 tests,
634 files** with no `TEST_DATABASE_URL`, and the same with an empty dedicated database.

# Integration tests

These tests talk to a real PostgreSQL. They are skipped unless `TEST_DATABASE_URL` names a
dedicated scratch database; there is deliberately no fallback to the application database.

## Before the first run

Create the scratch database and apply the Drizzle journal to it:

```sh
createdb -h 127.0.0.1 -p 5432 -U openbot nexus_test
DATABASE_URL=postgres://openbot:openbot@127.0.0.1:5432/nexus_test \
  bun run db:migrate
```

Run the suite with the same database in both variables:

```sh
DATABASE_URL=postgres://openbot:openbot@127.0.0.1:5432/nexus_test \
TEST_DATABASE_URL=postgres://openbot:openbot@127.0.0.1:5432/nexus_test \
KEY_ENCRYPTION_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= \
  bun test
```

A fresh database that has not had the journal applied is the usual reason a whole file fails before
its first assertion. `bun run db:migrate` is the supported setup; the test process does not run the
journal itself, because that would apply deployment migrations to whatever database a developer
happened to name.

## Tables that create themselves

Two persistence slices own their DDL and call `CREATE TABLE IF NOT EXISTS` on first use:

- `local_thread`, `local_thread_run`, `local_thread_lock` (`server/src/persistence/schema.ts`);
- `agent_hermes_runs` (`server/src/agents/hermes-runs.ts`).

They are the exception, not the rule. Every other table comes from `server/drizzle`, so a database
with only those slices is not a migrated database.
