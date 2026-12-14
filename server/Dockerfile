# The API, the app it serves, and the routines worker, in one image.
#
# ONE IMAGE ON PURPOSE. There is no CORS anywhere in the server, so the app must reach `/api` on its
# own origin. Shipping them together means a deployment needs one service and no path rules, and the
# two halves cannot end up disagreeing about which host they are on.
#
# The worker rides along for a smaller version of the same reason: it is the server's own routine
# sweep (`server/src/routines/sweep.ts`) in a loop, importing the server's source rather than a copy
# of it, so a worker built from another commit would be sweeping with somebody else's rules. One
# image runs either process; the command decides which.
#
# Multi-stage so the build's dependencies do not ship. Non-root because nothing here needs to be.

# The Claude adapter is a Node program and the gateway stage is Ubuntu: this gives that stage a
# toolchain to copy from, the same way the root Dockerfile does for its runtime.
FROM node:24.18.1-bookworm-slim AS node-toolchain
FROM oven/bun:1.4.3 AS deps

WORKDIR /app

# Manifests before sources, so a source change does not reinstall the world.
COPY package.json bun.lock ./
# The shared tsconfig, which every package extends. Vite reads it while transforming and fails
# without it, in a stack trace that names esbuild rather than a missing file.
COPY tsconfig.base.json tsconfig.base.json
COPY bunfig.toml bunfig.toml
COPY app/package.json app/package.json
COPY server/package.json server/package.json
COPY worker/package.json worker/package.json
COPY shared/package.json shared/package.json
COPY toolkit/package.json toolkit/package.json
COPY extension/package.json extension/package.json
# The patches `patchedDependencies` names. Without them this install fails: a frozen lockfile still
# has to read the patch it would apply, and the file lives outside every package.json.
COPY patches patches
RUN bun install --frozen-lockfile


FROM deps AS app-build

# `prebuild` generates the app's config, so the app is built through its own script rather than by
# calling vite directly, or the generated file is missing and the build fails on an import.
COPY app app
COPY scripts scripts
COPY shared shared
COPY toolkit toolkit
# The server's source too: `generate-app-config` reads the tenant package through
# `server/src/tenant-package`, so the app cannot be built without it.
COPY server server
COPY examples examples
RUN bun run --cwd app build


# The Hermes runtime the model-account pool runs (see server/scripts/hermes-runtime-install.sh). The
# pin and its archive checksum live in that script alone, so this image and the root Dockerfile (the
# VPS image) cannot disagree about the version. It needs only what the installer calls on the system.
FROM ubuntu:24.04 AS hermes-runtime

# `TARGETARCH` is filled in by the builder, and only becomes a shell variable in a RUN that names it.
ARG TARGETARCH

ENV DEBIAN_FRONTEND=noninteractive
ARG UBUNTU_MIRROR=http://azure.archive.ubuntu.com/ubuntu
RUN sed -i "s#http://archive.ubuntu.com/ubuntu/\?#${UBUNTU_MIRROR}/#; s#http://security.ubuntu.com/ubuntu/\?#${UBUNTU_MIRROR}/#" /etc/apt/sources.list.d/ubuntu.sources \
  && printf 'Acquire::Retries "5";\n' > /etc/apt/apt.conf.d/80-retries \
  && apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl patch xz-utils \
  && rm -rf /var/lib/apt/lists/*
COPY server/scripts/hermes-runtime-install.sh /tmp/scripts/hermes-runtime-install.sh
COPY server/scripts/hermes-patches /tmp/scripts/hermes-patches
RUN OPENBOT_HERMES_RUNTIME=/opt/turno/hermes-runtime bash /tmp/scripts/hermes-runtime-install.sh \
  && . /opt/turno/hermes-runtime/runtime.env \
  && ln -s "$HERMES_MODEL_ACCOUNTS_PYTHON" /opt/turno/hermes-runtime/python3 \
  && chmod -R a+rX /opt/turno/hermes-runtime \
  && rm -rf /tmp/scripts

# A wrapper, not the symlink above: Python decides which venv it is in from argv[0]; a symlink to the
# venv's python resolves to the base interpreter and loses site-packages. exec keeps the venv path.
RUN . /opt/turno/hermes-runtime/runtime.env \
  && rm -f /opt/turno/hermes-runtime/python3 \
  && printf '#!/bin/sh\nexec %s "$@"\n' "$HERMES_MODEL_ACCOUNTS_PYTHON" > /opt/turno/hermes-runtime/python3 \
  && chmod 0755 /opt/turno/hermes-runtime/python3


# Gateway reuses the exact source and runtime pinned above; the normal server target stays the
# default last stage. The API adapter needs aiohttp, pinned to the version in Hermes' pyproject.
FROM hermes-runtime AS hermes-gateway
RUN . /opt/turno/hermes-runtime/runtime.env \
  && "$HERMES_MODEL_ACCOUNTS_PYTHON" -m ensurepip --upgrade \
  && "$HERMES_MODEL_ACCOUNTS_PYTHON" -m pip install --no-cache-dir 'aiohttp==3.14.5' \
  && useradd --system --uid 1001 --create-home turno \
  && mkdir -p /opt/data \
  && chown 1001:1001 /opt/data

# NODE, BECAUSE THE CLAUDE ADAPTER IS A NODE PROGRAM. `@agentclientprotocol/claude-agent-acp` is
# `#!/usr/bin/env node` and declares `engines: { node: ">=22" }`; this stage is Ubuntu and a Python
# runtime, so without this the Hermes gateway spawns the adapter and gets ENOENT for `node`. The
# Hermes runtime image the gateway is built from is not the OpenBot server image, so it cannot
# borrow the toolchain that one copies in.
COPY --from=node-toolchain /usr/local /usr/local

# THE CLAUDE PLAN, the same bytes the server image installs (see the root Dockerfile and
# server/scripts/claude-code-install.sh for why these come from Anthropic rather than from npm).
# The gateway is the process that spawns the ACP adapter, so the pair has to be on this image too.
ARG CLAUDE_CODE_VERSION=2.1.325
ARG CLAUDE_CODE_SHA256_AMD64=0dc4f4a9a165fc60746d7ae8489712e5fc352f1e7ad4eb22e7141bd0812eb0cf
ARG CLAUDE_CODE_SHA256_ARM64=7b6e484b1989a5a14a4b354709ccc8672518a3ec5b9ccd7981fc6254327fde67
COPY server/scripts/claude-code-install.sh /tmp/scripts/claude-code-install.sh
COPY server/claude-agent-acp /tmp/scripts/claude-agent-acp
RUN set -eu; \
    Wanted="CLAUDE_CODE_SHA256_AMD64"; [ "${TARGETARCH:-amd64}" = "arm64" ] && Wanted="CLAUDE_CODE_SHA256_ARM64"; \
    eval "Sha256=\${$Wanted}"; \
    SOURCE_DIR=/tmp/scripts bash /tmp/scripts/claude-code-install.sh \
      /opt/turno/claude "${CLAUDE_CODE_VERSION}" "${Sha256}" "${TARGETARCH:-amd64}"; \
    rm -rf /tmp/scripts
# THE HASH IS PER ARCHITECTURE, WHICH A DOCKERFILE ENV CANNOT EXPRESS. So the installer writes
# /opt/turno/claude/claude-code.sha256 in the build, and the server reads it when
# HERMES_CLAUDE_CODE_SHA256 is unset (server/src/agents/claude-code-sha.ts). Leaving it out is not a
# cosmetic gap: without the hash in the environment the server treats the plan as not installed and
# the route is not even mounted, however correct the binary in the image is.
ENV HERMES_CLAUDE_CODE_EXECUTABLE=/opt/turno/claude/bin/claude \
    HERMES_CLAUDE_CODE_ACP_COMMAND=/opt/turno/claude/claude-agent-acp/node_modules/.bin/claude-agent-acp \
    CLAUDE_CODE_EXECUTABLE=/opt/turno/claude/bin/claude \
    HERMES_CLAUDE_CODE_SHA256_FILE=/opt/turno/claude/claude-code.sha256
ENV HERMES_HOME=/opt/data \
    HOME=/opt/data \
    PYTHONPATH=/opt/turno/hermes-runtime/src \
    API_SERVER_ENABLED=true \
    API_SERVER_HOST=0.0.0.0 \
    API_SERVER_PORT=8642
WORKDIR /opt/turno/hermes-runtime/src
USER 1001:1001
EXPOSE 8642
ENTRYPOINT ["/opt/turno/hermes-runtime/python3", "-c", "from hermes_cli.main import main; main()"]
CMD ["gateway", "run"]


FROM oven/bun:1.4.3 AS runtime

# Not root. The API opens a socket and talks to Postgres; neither needs privileges, and a Chromium
# container is a separate image with its own reasons.
# --create-home: the model-account pool keeps its per-person Hermes homes under this user's home
# (server/src/model-accounts/pool.ts). Without it the home does not exist and every account call fails.
# The account vault lives in /opt/data (server/src/index.ts). Creating it here gives a fresh named
# volume mounted at that path the server user's ownership; a volume Docker creates itself arrives
# root-owned and the server could not write the vault.
RUN groupadd --system --gid 1001 openbot \
  && useradd --system --uid 1001 --gid openbot --create-home openbot \
  && mkdir -p /opt/data \
  && chown openbot:openbot /opt/data

WORKDIR /app

COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/package.json package.json
COPY --from=deps /app/bun.lock bun.lock
COPY --from=deps /app/server/node_modules server/node_modules
COPY --from=deps /app/toolkit/node_modules toolkit/node_modules
# shared files import zod at runtime, and the isolated install resolves it from shared/node_modules
COPY --from=deps /app/shared/node_modules shared/node_modules
# The worker's own `node_modules` holds one thing, the link to `@openbot/shared`, and without it the
# first import in `worker/src/env.ts` fails. The install is isolated: each workspace resolves through
# the folder beside its own manifest, so the server's copy of that link is no use to the worker.
COPY --from=deps /app/worker/node_modules worker/node_modules

# The model-account pool's Hermes runtime. Both variables are paths inside this image, so a deployment
# (the desktop's compose, the VPS) never installs or locates Hermes itself.
COPY --from=hermes-runtime /opt/turno/hermes-runtime /opt/turno/hermes-runtime
ENV HERMES_MODEL_ACCOUNTS_SOURCE=/opt/turno/hermes-runtime/src \
    HERMES_MODEL_ACCOUNTS_PYTHON=/opt/turno/hermes-runtime/python3

COPY server server
COPY shared shared
# The egress rules and their matcher. `server/src/computer/policy-network.ts` imports them from the
# computer's source rather than keeping a copy, so the server checks a navigation against the same
# rules the computer's filter enforces. It needs Node built-ins and `shared/`, nothing installed, so
# the one file is enough. Without it the server exits on its first import.
COPY agent-computer/src/egress.ts agent-computer/src/egress.ts
COPY toolkit toolkit
COPY examples examples
# Its source and manifest, not its tests. Run it with `bun ../worker/src/index.ts` from the working
# directory below; it reaches the server's source by relative import, so it needs `server/` beside
# it, which is already here.
COPY worker/package.json worker/package.json
COPY worker/src worker/src

# The Hermes bridge. The server starts it beside itself when a Hermes gateway is configured
# (server/src/production-entry.ts); it listens on loopback only, so it never leaves this container.
COPY agent-hermes/package.json agent-hermes/package.json
COPY agent-hermes/src agent-hermes/src

# The built app, served by the process below. `APP_DIST_DIR` is what turns that on, so an image
# without this layer is still a working API.
COPY --from=app-build /app/app/dist app/dist
ENV APP_DIST_DIR=/app/app/dist

# The Claude Plan's official CLI. The gateway stage above already downloaded and checksum-verified
# it for this TARGETARCH; the server process is the one that runs `claude auth login`/`auth status`
# for a person's account, so the same bytes have to be here too (#231). The adapter is copied with
# it because the profile the server writes names its path, and the gateway that executes it has the
# same prefix; the server itself only executes `bin/claude`.
COPY --from=hermes-gateway /opt/turno/claude /opt/turno/claude
ENV HERMES_CLAUDE_CODE_EXECUTABLE=/opt/turno/claude/bin/claude \
    HERMES_CLAUDE_CODE_ACP_COMMAND=/opt/turno/claude/claude-agent-acp/node_modules/.bin/claude-agent-acp \
    CLAUDE_CODE_EXECUTABLE=/opt/turno/claude/bin/claude \
    HERMES_CLAUDE_CODE_SHA256_FILE=/opt/turno/claude/claude-code.sha256

USER openbot:openbot

# Public release identity is baked into the final image, independently of installation sidecars.
ARG OPENBOT_BUILD_VERSION
ARG OPENBOT_BUILD_COMMIT
ARG OPENBOT_BUILD_DISTRIBUTION_ID
ARG OPENBOT_BUILD_REPOSITORY
ARG OPENBOT_BUILD_CHANNEL
ENV OPENBOT_BUILD_VERSION=${OPENBOT_BUILD_VERSION} \
    OPENBOT_BUILD_COMMIT=${OPENBOT_BUILD_COMMIT} \
    OPENBOT_BUILD_DISTRIBUTION_ID=${OPENBOT_BUILD_DISTRIBUTION_ID} \
    OPENBOT_BUILD_REPOSITORY=${OPENBOT_BUILD_REPOSITORY} \
    OPENBOT_BUILD_CHANNEL=${OPENBOT_BUILD_CHANNEL}

# Where this server runs, said by the image so no deployment has to. On a single-user OpenBot outside a
# container only callers on this machine are the administrator; in here every caller arrives through
# the container engine's network, so that rule would refuse everybody. See `singleUserAccess` in
# server/src/config.ts.
ENV OPENBOT_IN_CONTAINER=true
ENV NODE_ENV=production
ENV PORT=3001
EXPOSE 3001

WORKDIR /app/server

# Migrations are a release step, not a start step: two replicas starting together would race, and a
# failed migration should stop a deploy rather than leave a half-migrated database serving.
CMD ["bun", "src/production-entry.ts"]
