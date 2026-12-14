# OpenBot, whole, in one container.
#
# WHAT THIS IS FOR. Everything a laptop runs, minus the database, in one image on one port. Deploy it
# anywhere that runs a container and you get what `scripts/start.sh` gives you locally: the app, the
# API, and a browser the Bots can drive.
#
# WHAT IS NOT HERE, AND WHY.
#
#   PostgreSQL. A container filesystem does not survive a redeploy and the audit trail is the
#   product. `DATABASE_URL` points at a managed instance, which is one click on every platform this
#   is meant to run on.
#
#   The supervisor. It exists to give each Bot its own container, which needs a Docker socket, which
#   no serverless container platform permits. Without it every Bot shares the browser below, exactly
#   as they do on a laptop with no supervisor configured. Per-Bot isolation is A6.
#
# Chromium comes from Playwright's own installer, but the final image is not Playwright's all-browser
# image. Keep this version matched to `agent-computer/package.json`: bump both or neither.

FROM node:24.18.1-bookworm-slim AS node-toolchain
FROM oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS bun-toolchain

FROM ubuntu:24.04 AS base

# The Bun image digest pins the amd64/arm64 release bytes, including if its tag changes.
ARG PLAYWRIGHT_VERSION=1.62.1
# The computer inside the VPS image is the same one the agent-computer image gives a Bot: git and
# gh at fixed versions, the wrapper that asks the deployment for a per-run TurnoGit token, and no
# host session. Keep these values in step with agent-computer/Dockerfile.
ARG GIT_VERSION=1:2.43.0-1ubuntu7.5
ARG GH_VERSION=2.104.0
# Keep Bun and global installs readable by the runtime's unprivileged user.
ENV BUN_INSTALL=/usr/local
ENV PATH="/usr/local/bin:${PATH}"
ENV DEBIAN_FRONTEND=noninteractive
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
# Ubuntu's primary mirror can serve a package index that disagrees with its own release file for
# hours ("File has unexpected size ... Mirror sync in progress?"), and then every build here fails.
# The Azure mirror is public and kept in step, so apt reads from it unless UBUNTU_MIRROR says
# otherwise (arm64 reads ports.ubuntu.com, which this leaves alone). Retries cover a dropped download.
ARG UBUNTU_MIRROR=http://azure.archive.ubuntu.com/ubuntu
RUN sed -i "s#http://archive.ubuntu.com/ubuntu/\?#${UBUNTU_MIRROR}/#; s#http://security.ubuntu.com/ubuntu/\?#${UBUNTU_MIRROR}/#" /etc/apt/sources.list.d/ubuntu.sources \
  && printf 'Acquire::Retries "5";\n' > /etc/apt/apt.conf.d/80-retries
# The final image needs only the Node binary: the Claude adapter is a Node program, but npm, npx and
# corepack are build tools. The full toolchain lives in `deps` and `hermes-runtime`, where the install
# and the app build use it.
COPY --from=node-toolchain /usr/local/bin/node /usr/local/bin/node
COPY --from=bun-toolchain /usr/local/bin/bun /usr/local/bin/bun
# `--no-shell` and the bunx cache: see agent-computer/Dockerfile, which installs the same browser.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl unzip xz-utils git="${GIT_VERSION}" \
  && curl -fsSL -o /tmp/gh.deb \
      "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_$(dpkg --print-architecture).deb" \
  && apt-get install -y --no-install-recommends /tmp/gh.deb \
  && rm -f /tmp/gh.deb \
  && ln -s bun /usr/local/bin/bunx \
  && bunx --bun "playwright@${PLAYWRIGHT_VERSION}" install --with-deps --no-shell chromium \
  && rm -rf /root/.cache /root/.bun /usr/local/install/cache /tmp/* /var/lib/apt/lists/* \
  # PINNED, BECAUSE THE CHART NAMES THESE NUMBERS. `computers.podSecurityContext` runs a computer
  # pod as 1001, and without `--uid` that is only where these happen to land today: `ubuntu:24.04`
  # ships its own `ubuntu` user at 1000, so the next two are 1001 and 1002. Let the base add one
  # more user ahead of these and every number shifts, the chart keeps asking for 1001, and a Bot's
  # computer starts as a uid that owns none of its files. Pinning makes it a contract.
  && useradd --uid 1001 --create-home --shell /bin/bash pwuser \
  && useradd --uid 1002 --create-home --shell /usr/sbin/nologin apiuser

# `gh` is the release binary above; this wrapper is what asks the deployment for the person's
# TurnoGit token per run. It never prints the token and never falls back to a host session.
COPY agent-computer/gh-wrapper.sh /usr/local/bin/gh
RUN chmod 755 /usr/local/bin/gh


FROM base AS deps

WORKDIR /src

# The app build and the Claude adapter installer need Node and npm; the final runtime only needs the
# node binary, which `base` already copied. Keeping the full toolchain in this stage is what keeps
# npm (and its cache) out of the image that ships.
COPY --from=node-toolchain /usr/local /usr/local

# Manifests first, so editing a source file does not reinstall the world.
COPY package.json bun.lock ./
COPY tsconfig.base.json bunfig.toml ./
COPY app/package.json app/package.json
COPY server/package.json server/package.json
COPY worker/package.json worker/package.json
COPY shared/package.json shared/package.json
COPY toolkit/package.json toolkit/package.json
COPY extension/package.json extension/package.json
# The patches `patchedDependencies` names. Without them this install fails: a frozen
# lockfile still has to read the patch it would apply, and the file lives outside every
# package.json.
COPY patches patches
RUN bun install --frozen-lockfile

# The vendored Baileys bridge has its own Node lockfile; it is not a Bun workspace. Install it here
# so the runtime stage can copy a self-contained tree.
COPY server/vendor/whatsapp-bridge/package.json server/vendor/whatsapp-bridge/package.json
COPY server/vendor/whatsapp-bridge/package-lock.json server/vendor/whatsapp-bridge/package-lock.json
RUN cd server/vendor/whatsapp-bridge && npm ci --omit=dev --no-audit --no-fund

# The lockfile travels with the manifest, because `--frozen-lockfile` with no lockfile in the context
# is not an error: bun resolves afresh, succeeds, and the flag has decorated nothing. With both files
# here, the tree in the image is the tree this repository resolved and committed. Bun is already
# pinned twenty-odd lines above for the same reason; this is the install below it.
COPY agent-computer/package.json agent-computer/package.json
COPY agent-computer/bun.lock agent-computer/bun.lock
RUN cd agent-computer && bun install --frozen-lockfile

# A second tree with the build-time dependencies left out, for the runtime stage to take. Vite,
# biome and the test tooling are a gigabyte that nothing in a running container imports.
# `package.json` names `patchedDependencies`, and `bun install` reads that patch by path. The /prod
# tree needs its own copy: without it the production install fails with "Couldn't find patch file",
# which has nothing to do with the manifest being present.
# THE APP, THE WORKER AND THE EXTENSION DO NOT RUN FROM NODE_MODULES HERE. The app is the prebuilt
# `app/dist` under `APP_DIST_DIR`; the worker is a separate process that this image does not start
# (the VPS runs the server's own scheduler); the extension is a browser artefact. Their production
# dependency trees were most of the 1.47 GB root install — React, the icon sets, Mermaid, the router
# and the editor, all already compiled into `dist`. Leaving those three workspaces out of `/prod`
# lets Bun skip them (it names them in the log) while the server, shared and toolkit trees resolve
# exactly as they did before. The app-build stage still has the full `/src` install.
RUN mkdir -p /prod && cp package.json bun.lock /prod/ \
  && cd /prod && mkdir -p server shared toolkit \
  && cp -r /src/patches ./patches \
  && cp /src/server/package.json server/package.json \
  && cp /src/shared/package.json shared/package.json \
  && cp /src/toolkit/package.json toolkit/package.json \
  && bun install --frozen-lockfile --production

# THE CLAUDE CLI IS INSTALLED WHERE NPM IS A BUILD TOOL, NOT IN THE RUNTIME. The adapter is a Node
# program, so the final image keeps the node binary; npm, npx and the cache are only needed for
# `npm ci` and are removed with this stage. The final stage copies the finished /opt/turno/claude.
ARG TARGETARCH
ARG CLAUDE_CODE_VERSION=2.1.325
ARG CLAUDE_CODE_SHA256_AMD64=0dc4f4a9a165fc60746d7ae8489712e5fc352f1e7ad4eb22e7141bd0812eb0cf
ARG CLAUDE_CODE_SHA256_ARM64=7b6e484b1989a5a14a4b354709ccc8672518a3ec5b9ccd7981fc6254327fde67
COPY server/scripts/claude-code-install.sh /tmp/scripts/claude-code-install.sh
COPY server/claude-agent-acp /tmp/scripts/claude-agent-acp
RUN set -eu; \
    Wanted="CLAUDE_CODE_SHA256_AMD64"; [ "${TARGETARCH}" = "arm64" ] && Wanted="CLAUDE_CODE_SHA256_ARM64"; \
    eval "Sha256=\${$Wanted}"; \
    SOURCE_DIR=/tmp/scripts bash /tmp/scripts/claude-code-install.sh \
      /opt/turno/claude "${CLAUDE_CODE_VERSION}" "${Sha256}" "${TARGETARCH}"; \
    rm -rf /tmp/scripts /root/.npm /root/.cache /tmp/*


FROM deps AS app-build

COPY app app
COPY scripts scripts
COPY shared shared
COPY toolkit toolkit
# The server's source as well: the app's prebuild step reads the tenant package through
# `server/src/tenant-package`, so the app cannot be built without it.
COPY server server
COPY examples examples
# The company package the product ships with: Turno, pt-BR. The app bakes its brand and default
# locale into the generated config, so this has to be set for the build, not only at run time.
ENV TENANT_PACKAGE_DIR=/src/examples/empresa
# THE BUILD RUNS ON NODE, WITH A HEAP CEILING, BECAUSE BUN'S DOES NOT FIT A SMALL DOCKER.
#
# Vite's build holds the whole module graph — 20,113 modules here — in one process. Measured on an
# arm64 machine, limited with `docker run -m`, for this stage's own command:
#
#   bun, as this stage used to run it         4.6 GiB, and killed at 6 GB once Docker's own use
#                                              was counted (the release rehearsal, 15/11)
#   bun with BUN_JSC_forceRAMSize, 2.5–3 GiB  4.3 GiB — the JSC ceiling does not bind here
#   node, no ceiling                          OOM at its default heap, even with 6 GB given
#   node, --max-old-space-size=3072           3.4 GiB, and still builds under `-m 3584m`
#   node, 3072, after the Univer/Tiptap editors (#359, 09/12): OOM at 190 s; 4608 is the new
#   ceiling, so the beta build needs Docker at 7 GB (the release kit raises it for the build)
#
# The last line is the one this uses: Node's V8 ceiling makes it collect instead of growing, so the
# peak follows the limit it is given rather than the machine it is on.
#
# The prebuild is called here rather than left to `bun run build`, because that would pick bun for
# both steps. It is the same script the manifest names, with the same working directory — so KEEP IT
# IN STEP WITH `prebuild` IN app/package.json: a step added there and not here would simply not run
# when this image is built, and nothing would say so.
ENV NODE_OPTIONS=--max-old-space-size=4608
RUN bun run generate:app-config && node app/node_modules/vite/bin/vite.js build app


# The pinned Hermes runtime, built once and copied whole into the final image. It is 2.4 GB of
# source, interpreter and dependency environment; building it here keeps uv, caches and the
# download out of the runtime layers. The path is fixed and identical in both stages because the
# venv's shebangs and pyvenv.cfg name it.
FROM base AS hermes-runtime

# The upstream installer drives its own tool store with npm/Node; this build stage gets the full
# toolchain. Only `/opt/turno/hermes-runtime` is copied to the final image, whose `base` keeps just
# the node binary.
COPY --from=node-toolchain /usr/local /usr/local

# `patch` applies the versioned OpenBot patches to the pinned source in the installer.
RUN apt-get update \
  && apt-get install -y --no-install-recommends patch \
  && rm -rf /var/lib/apt/lists/*
COPY server/scripts/hermes-runtime-install.sh /tmp/scripts/hermes-runtime-install.sh
COPY server/scripts/hermes-patches /tmp/scripts/hermes-patches
RUN OPENBOT_HERMES_RUNTIME=/opt/turno/hermes-runtime bash /tmp/scripts/hermes-runtime-install.sh \
  && . /opt/turno/hermes-runtime/runtime.env \
  && ln -s "$HERMES_MODEL_ACCOUNTS_PYTHON" /opt/turno/hermes-runtime/python3 \
  && chmod -R a+rX /opt/turno/hermes-runtime \
  && rm -rf /tmp/scripts

# A wrapper, not the symlink above: Python decides which venv it is in from argv[0], and a symlink
# pointing at the venv's python resolves to the base interpreter, losing site-packages (ruamel was
# the first import to fail). exec keeps the real venv path as argv[0].
RUN . /opt/turno/hermes-runtime/runtime.env \
  && rm -f /opt/turno/hermes-runtime/python3 \
  && printf '#!/bin/sh\nexec %s "$@"\n' "$HERMES_MODEL_ACCOUNTS_PYTHON" > /opt/turno/hermes-runtime/python3 \
  && chmod 0755 /opt/turno/hermes-runtime/python3

# THE MODEL-ACCOUNT POOL NEEDS PYTHON, THE VENV AND THE SOURCE. It does not need the second browser,
# ffmpeg, Node/npm/pnpm, the computer-use driver or the installer's caches that the upstream runtime
# brings for its own agent UI. The OpenBot computer keeps its Playwright browser at /ms-playwright and
# its git/gh; this trim is only inside the Hermes runtime. The final COPY below ships what remains.
RUN set -eu; \
    rm -rf /opt/turno/hermes-runtime/store/chromium-* \
      /opt/turno/hermes-runtime/store/ffmpeg-* \
      /opt/turno/hermes-runtime/store/node-* \
      /opt/turno/hermes-runtime/store/npm-* \
      /opt/turno/hermes-runtime/store/pnpm-* \
      /opt/turno/hermes-runtime/store/uv-* \
      /opt/turno/hermes-runtime/store/cua-driver-* \
      /opt/turno/hermes-runtime/hermes/cache \
      /opt/turno/hermes-runtime/home/.local \
      /opt/turno/hermes-runtime/home/.cache \
      /opt/turno/hermes-runtime/src/tests \
      /opt/turno/hermes-runtime/src/website \
      /opt/turno/hermes-runtime/src/apps \
      /opt/turno/hermes-runtime/src/optional-skills \
      /opt/turno/hermes-runtime/src/contributors; \
    find /opt/turno/hermes-runtime -type d -name __pycache__ -prune -exec rm -rf {} +; \
    find /opt/turno/hermes-runtime -type f -name '*.pyc' -delete


FROM base AS runtime

# s6 rather than supervisord. The deciding difference is that s6 brings the container down when a
# supervised process exits, which is what makes the platform restart it. supervisord stays alive and
# the container keeps reporting healthy while the API inside it is dead.
ARG S6_OVERLAY_VERSION=3.2.1.0
# `TARGETARCH` is filled in by the builder. s6 names its tarballs by uname, so amd64 and arm64 have
# to be translated. Hardcoding one of them builds fine on the other and then fails at start with an
# exec format error, which reads as a broken image rather than a wrong download.
ARG TARGETARCH
# A GITHUB 504 MUST NOT FAIL THE BUILD. This was `ADD <url>`, and BuildKit works out an ADD's cache key
# by requesting the URL on every build, cache or no cache, retrying only a 429 or a 503. When
# github.com's release downloads answered 504 the build died with "failed to load cache key: invalid
# response status 504" before any cache was read. A RUN's cache key is its own text, so once this
# layer is in the cache the download is not attempted at all. When it does run, curl retries the
# 5xx, and if github.com's download page stays down the same file comes through the REST API's
# release-asset endpoint, which is served separately. Either way the bytes are checked against the
# checksums s6 publishes with the release (`<name>.sha256`), so a bump changes the version, the
# three checksums and the three asset ids together.
ARG S6_OVERLAY_NOARCH_SHA256=42e038a9a00fc0fef70bf0bc42f625a9c14f8ecdfe77d4ad93281edf717e10c5
ARG S6_OVERLAY_X86_64_SHA256=8bcbc2cada58426f976b159dcc4e06cbb1454d5f39252b3bb0c778ccf71c9435
ARG S6_OVERLAY_AARCH64_SHA256=c8fd6b1f0380d399422fc986a1e6799f6a287e2cfa24813ad0b6a4fb4fa755cc
RUN set -eu; \
    case "${TARGETARCH}" in \
      amd64) S6_ARCH=x86_64; S6_ARCH_SHA256="${S6_OVERLAY_X86_64_SHA256}"; S6_ARCH_ASSET=252547925 ;; \
      arm64) S6_ARCH=aarch64; S6_ARCH_SHA256="${S6_OVERLAY_AARCH64_SHA256}"; S6_ARCH_ASSET=252547981 ;; \
      *) echo "unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    fetch() { \
      curl -fsSL --retry 5 --retry-all-errors -o "/tmp/$1" \
        "https://github.com/just-containers/s6-overlay/releases/download/v${S6_OVERLAY_VERSION}/$1" \
      || curl -fsSL --retry 5 --retry-all-errors -H 'Accept: application/octet-stream' -o "/tmp/$1" \
        "https://api.github.com/repos/just-containers/s6-overlay/releases/assets/$2"; \
      echo "$3  /tmp/$1" | sha256sum -c -; \
    }; \
    fetch s6-overlay-noarch.tar.xz 252547954 "${S6_OVERLAY_NOARCH_SHA256}"; \
    fetch "s6-overlay-${S6_ARCH}.tar.xz" "${S6_ARCH_ASSET}" "${S6_ARCH_SHA256}"; \
    tar -C / -Jxpf /tmp/s6-overlay-noarch.tar.xz; \
    tar -C / -Jxpf "/tmp/s6-overlay-${S6_ARCH}.tar.xz"; \
    rm /tmp/s6-overlay-*.tar.xz

# WHAT THE X SERVER EXPECTS TO FIND, made by root. A Bot's computer starts Xvfb as `pwuser` (s6 drops
# to it; a chart computer pod is 1001 from the start, `computers.podSecurityContext`). Xvfb wants
# /tmp/.X11-unix owned by root and sticky, will not make it as anyone else, and said
# `_XSERVTransmkdir: ERROR: euid != 0` at every start though the display worked. Made here with the
# mode it would have made, it is simply there. /tmp is the image's own in every pod the chart runs:
# no volume is mounted over it.
#
# The keysym names Ubuntu 24.04's keyboard data uses and its libX11 does not know yet, which xkbcomp
# warned about once each at every start. See the file.
# Install openssh-client explicitly in the runtime image so SSH server management (#103, #815)
# never fails with ENOENT at runtime.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssh-client \
  && rm -rf /var/lib/apt/lists/*

RUN install -d -m 1777 /tmp/.X11-unix
COPY docker/x11/XKeysymDB /usr/share/X11/XKeysymDB

WORKDIR /app

# THE LICENSES AND NOTICES TRAVEL WITH THE IMAGE (#417). This is a public image: whoever pulls it
# receives the AGPL text of the product, the MIT notice of the upstream it derives from, and the
# third-party notices, among them the GPL-3.0 of `libsignal` and the LGPL-3.0 of the libraries
# embedded in `sharp-libvips`. Without these files the image distributed copyleft components with no
# notice and no way to find the corresponding source.
#
# `/app` and not `/usr/share/doc/turno`: the person who pulls the image looks at `/app`, which is the
# WORKDIR and where the server's source already is.
COPY LICENSE NOTICE LICENSE-MIT-COPILOTKIT THIRD_PARTY_NOTICES.md ./
# The commercial terms are not a license of the code, but the NOTICE points at them and a broken
# pointer in a notice is worse than none.
COPY COMMERCIAL-LICENSE.md ./

# BOTH HALVES OF THE TREE COME FROM /prod. A workspace install is two directories, not one: the
# packages it could hoist go to the root `node_modules`, and a per-workspace `node_modules` sits
# beside each manifest holding the rest. The server's half used to be taken from /src, which is the
# unpruned install, so the prune above bought nothing where the server actually resolves — and
# `@copilotkit/aimock`, a development dependency, shipped as a symlink into a store the prune had
# emptied, along with the two `.bin` shims pointing at it. Every dependency `server/package.json`
# declares resolves from the /prod half; the ones it does not declare are absent now rather than
# present and broken.
COPY --from=deps /prod/node_modules node_modules
COPY --from=deps /prod/server/node_modules server/node_modules
COPY --from=deps /prod/toolkit/node_modules toolkit/node_modules
# shared files import zod at runtime, and the isolated install resolves it from shared/node_modules
COPY --from=deps /prod/shared/node_modules shared/node_modules
COPY --from=deps /src/package.json package.json
COPY --from=deps /src/bun.lock bun.lock
# The browser's tree is a separate install root with its own lockfile rather than a workspace of the
# one above, so there is no /prod half of it to take and it ships as resolved, `typescript` included.
# Pruning it would mean a second `--production` install in the stage above.
COPY --from=deps /src/agent-computer/node_modules agent-computer/node_modules

# THE TESTS STAY OUT OF THE IMAGE (#417). `COPY server server` took the whole tree, and the public
# image was publishing 884 test files, 14 MB — more than `server/src` — with fixtures, expected
# values and the names of internal routes and authorization rules. Nothing in production imports
# them: `server/src` and `server/scripts` never reach into `server/tests`, and the smoke does not run
# that suite. The app build stage reads `server/src` only, through `tenant-package`, so removing the
# suite here takes nothing it needs.
#
# A `RUN rm` AND NOT `COPY --exclude`: this machine's BuildKit accepted `--exclude` and silently
# copied the excluded files anyway (proved with a three-file build), and a licence/test exclusion
# that only works on newer builders is the kind of thing nobody notices until it ships.
COPY server server
# Kept: the files a running deployment needs. Three things leave: `server/tests` whole, the test
# TypeScript config, and the suite's own tooling — `scripts/test-preload.ts` and
# `test-network-guard.ts`, which `bunfig.toml` loads only when running the suite and nothing in
# `server/src` imports. The names were checked against a real copy, not assumed: `*.test.ts` alone
# left `test_policy.py`, `tsconfig.tests.json` and the preload behind.
RUN rm -rf server/tests \
  && rm -f server/tsconfig.tests.json \
  && rm -f server/scripts/test-preload.ts server/scripts/test-network-guard.ts \
  && rm -rf server/scripts/hermes-claude-code-plugin/tests \
  && find server -path server/node_modules -prune -o \
       \( -name '*.test.ts' -o -name '*.test.tsx' -o -name '*.spec.ts' -o -name '*.spec.tsx' \
          -o -name 'test_*.py' -o -name '*_test.py' \) \
       -print0 | xargs -0 -r rm -f
COPY shared shared
COPY toolkit toolkit
COPY examples examples
COPY --from=deps /src/server/vendor/whatsapp-bridge/node_modules server/vendor/whatsapp-bridge/node_modules

# The API runs as apiuser and reads the runtime; the install stage made it world-readable. Both
# variables are paths inside the image, so a deployment never has to install or locate Hermes.
COPY --from=hermes-runtime /opt/turno/hermes-runtime /opt/turno/hermes-runtime
ENV HERMES_MODEL_ACCOUNTS_SOURCE=/opt/turno/hermes-runtime/src \
    HERMES_MODEL_ACCOUNTS_PYTHON=/opt/turno/hermes-runtime/python3

# The company package the image serves. The runner repeats it in the environment for clarity when
# somebody overrides it, but a plain `docker run` of this image is Turno in pt-BR.
ENV TENANT_PACKAGE_DIR=/app/examples/empresa

COPY agent-computer/src agent-computer/src
COPY agent-computer/package.json agent-computer/package.json

# `bun run composio:smoke`, because the manifest copied above carries that entry and the question it
# answers belongs here rather than on a laptop: it asks what THIS deployment's Composio key can see,
# and that key is the one in this container's environment. It reads `server/src/plugins/composio*`,
# which is already in the image, so the file itself was the only thing missing and the entry was an
# instruction that could not be followed where it shipped.
#
# ONE FILE, NOT `scripts/`. The others there are the laptop's. `diagram` and `mock:knowledge` reach
# for `roughjs` and `@copilotkit/aimock`, which the prune above removes; `test:ci` runs a suite that
# is not in the image; `generate:app-config` writes a file the build has already baked into
# `app/dist`. Copying the directory ships four more entries with nothing to do here, to fix one that
# has something to do.
COPY scripts/composio-smoke.ts scripts/composio-smoke.ts

# The built app, served by the API on the same origin. There is no CORS in this server, so this is
# not a convenience: two origins would simply fail.
COPY --from=app-build /src/app/dist app/dist
ENV APP_DIST_DIR=/app/app/dist

COPY docker/s6 /etc/s6-overlay

# THE API'S WRITABLE DIRECTORIES ARE ON THE PERSISTENT /opt/data VOLUME. The API runs as apiuser
# and creates one 0700 home per person under /opt/data/model-accounts, and the Claude/Grok plan
# accounts under /opt/data/profiles. A volume that already existed before these directories did is
# root-owned, and Add account fails with EACCES before the helper even starts; the s6 oneshot
# repeats this install for those volumes. For a new volume Docker copies this directory's ownership
# in, so the same lines belong in the image too. /opt/data itself stays root's because the optional
# Hermes gateway runs as pwuser.
# The app's install secret lives on its own volume, outside the Hermes home and every share root
# (#425). 0700 apiuser: the API reads it, the computer (pwuser) cannot even list the folder.
RUN install -d -m 0755 -o root -g root /opt/data \
  && install -d -m 0700 -o apiuser -g apiuser /opt/data/model-accounts \
  && install -d -m 0700 -o apiuser -g apiuser /opt/data/profiles \
  && install -d -m 0700 -o apiuser -g apiuser /opt/turno-install

# PostgreSQL, for the deployment that wants one thing to run rather than two.
#
# OFF UNLESS ASKED FOR. Set `EMBEDDED_POSTGRES=on` and the container runs its own; leave it and
# `DATABASE_URL` points wherever you like. The trade is the one you would expect: a database inside
# a container lives and dies with that container unless /var/lib/postgresql is a mounted volume, and
# the audit trail is the thing you would be losing.
RUN apt-get update && apt-get install -y --no-install-recommends \
      postgresql-16 postgresql-16-pgvector \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /var/lib/postgresql/data /var/run/postgresql \
  && chown -R postgres:postgres /var/lib/postgresql /var/run/postgresql

# A Bot can install what a task needs, and nothing else as root.
#
# `sudo` without a password, because a package manager that cannot install is not one, and "install a
# tool then use it" is the whole point of giving a Bot a shell.
#
# ONE COMMAND, NOT THE PACKAGE MANAGERS. This was `NOPASSWD: ALL`, then the package managers by name:
# apt-get, apt, dpkg, apt-key and apt-cache, with any arguments. The second read as a narrowing and
# was not one. `sudo apt-get update -o APT::Update::Pre-Invoke::=<command>` runs that command as
# root, and so do a `.deb` handed to dpkg and the pager `apt-get changelog` opens. Root here is not
# a Bot's own business: the supervisor is deliberately not in this image, so every Bot shares one
# computer, and `EMBEDDED_POSTGRES=on` is a documented way to run it. Root reads
# /run/s6/container_environment, which holds BETTER_AUTH_SECRET, KEY_ENCRYPTION_KEY and the
# database's password, and with those every credential, every session and the audit database.
#
# So sudo now runs `openbot-apt` and nothing else. It takes `update`, or `install` and package
# names, and refuses any other argument; `docker/openbot-apt` says what it refuses and why. Root's,
# in a directory that is root's, so the Bot cannot change what sudo runs. `sudo openbot-apt install
# jq` is what the tool description tells a model to run here. `sudo apt-get` is refused.
#
# The environment stays sudo's to reset (`env_reset` in Ubuntu's /etc/sudoers) and the helper
# clears it again, so nothing the Bot exports reaches apt-get. DEBIAN_FRONTEND is set by the
# helper rather than passed through.
#
# WHAT THIS IS NOT. It is a floor, not a boundary. Root is one CVE away and a shared container is not
# an isolation story for code a model wrote: that needs a computer per Bot and a sandbox under it,
# which is why per-Bot computers and gVisor are not optional extras next to this feature. Run the
# image with `--security-opt no-new-privileges` where the platform allows and the Bots need not
# install anything: it turns setuid off, sudo with it, so installing stops too.
COPY docker/openbot-apt /usr/local/sbin/openbot-apt
RUN apt-get update && apt-get install -y --no-install-recommends sudo \
  && rm -rf /var/lib/apt/lists/* \
  && chown root:root /usr/local/sbin /usr/local/sbin/openbot-apt \
  && chmod 0755 /usr/local/sbin /usr/local/sbin/openbot-apt \
  && printf '%s\n' \
    'pwuser ALL=(root) NOPASSWD: /usr/local/sbin/openbot-apt' \
    > /etc/sudoers.d/pwuser \
  && chmod 0440 /etc/sudoers.d/pwuser \
  && visudo -cf /etc/sudoers.d/pwuser

# THE PACKAGE MANAGER AND THE SHELL STAY. Both were removed here once as hardening, which was
# backwards: a Bot being able to open a shell and install what a task needs is a requested feature,
# not an oversight. Removing them hardens the image by deleting the product.
#
# What makes that safe is not their absence. It is that a Bot reaches them the same way it reaches
# anything else, through the gateway: resolve, decide against the policy, write the audit row, then
# act. A command is a decision like a click is.

# Where a Bot's files live. Mount a volume here to keep them across a redeploy; without one they are
# as durable as the container, which for a trial is the honest default.
ENV WORKSPACE_DIR=/workspace
ENV PROFILES_DIR=/profiles

# The browser is on loopback inside this container and reachable from nowhere else.
#
# No private-host allowance is set for it, and none is needed. Reaching the sibling process goes
# through `checkComputerAddress`, which decides on the protocol and the metadata floor and never
# consults `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS`. That switch governs where a *Bot* may browse and
# which endpoint one may be registered against, so setting it here bought nothing for this address
# and let a Bot reach whatever this container's network reaches, which on a default bridge is the
# host's LAN.
ENV AGENT_COMPUTER_URL=http://127.0.0.1:4100

# NOTHING THAT MATTERS RUNS AS ROOT.
#
# s6 stays root because that is the only way it can drop each service to a different user, and they
# genuinely differ: the browser and the Bot's shell run as `pwuser`, the API and migrations as
# `apiuser`, the database as `postgres`. One shared account would put the process that renders the
# open internet in the same skin as the one holding the audit trail.
#
# This matters more than usual here. Chromium is launched with `--no-sandbox` unless the host can
# support its sandbox, and with that flag the process user IS the boundary, so root would mean a
# page exploit lands as root.
#
# The two directories the browser writes are its workspace and its profile, the second being what
# keeps a Bot signed in between turns. Owned here, because a non-root process cannot create them at
# the root of the filesystem and the failure surfaces as EACCES on the first navigation. Its other
# writes go to its home directory and /tmp, which it can write already.
#
# /APP STAYS ROOT'S. It was chowned to `pwuser` along with these two when the API ran as `pwuser`
# too, and stayed that way after the API moved to `apiuser`. Owning it let a Bot's shell rewrite
# the code the API runs on its next start, and `app/dist`, which the API serves from disk on every
# request: a script added to `index.html` runs in the browser of every admin who opens the app.
# Nothing either process runs writes under /app, so both read it and neither owns it.
#
# Root's is not yet read-only to everybody else. Bun's install leaves each package's executable
# (`semver/bin/semver.js`, `typescript/bin/tsc`, fifty-odd of them) at mode 0777, so a Bot could
# still rewrite those. Taking the write bit for group and others off is what makes "root's" true.
RUN mkdir -p /workspace /profiles \
  && chown -R pwuser:pwuser /workspace /profiles \
  && find /app -perm /022 ! -type l -exec chmod go-w {} +

# Where the embedded database answers, when there is one. Overridden by whatever you set, so an
# external database needs no special case: set DATABASE_URL and EMBEDDED_POSTGRES stays off.
ENV EMBEDDED_POSTGRES=off
ENV DATABASE_URL=postgres://openbot@127.0.0.1:5432/openbot

# Public, build-bound identity. Ordinary local builds leave it unknown; release CI supplies all five.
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
# THE TWO INVARIANTS OF #417, CHECKED BY THE BUILD ITSELF. A licence file removed by a later edit, or
# a `COPY server server` that comes back, would otherwise only be visible to whoever audits the
# published image. The build fails here instead.
#
# The tests are counted by kind rather than assumed absent: `server/tests` is gone, and a test file
# anywhere in the server fails this. What must exist is named, because "no licence" is the finding.
#
# `node_modules` IS PRUNED FROM THE WALK, not from a path: the first published beta.3 build failed
# this line on `server/vendor/whatsapp-bridge/node_modules/pino/test/transport/core.test.ts`, a test
# that ships inside a vendored dependency. The suite this is about is Turno's, and the vendor tree is
# a third party's own install. The old form named one exact directory, so every nested install was
# walked; `-name node_modules -prune` stops at any of them.
RUN set -eu; \
    for notice in LICENSE NOTICE LICENSE-MIT-COPILOTKIT THIRD_PARTY_NOTICES.md; do \
      test -s "/app/$notice" || { echo "missing /app/$notice (#417)" >&2; exit 1; }; \
    done; \
    test ! -e /app/server/tests || { echo "/app/server/tests is in the image (#417)" >&2; exit 1; }; \
    leftover=$(find /app/server -name node_modules -prune -o \
      \( -name '*.test.ts' -o -name '*.test.tsx' -o -name '*.spec.ts' -o -name '*.spec.tsx' \) -print); \
    test -z "$leftover" || { echo "test files in the image (#417): $leftover" >&2; exit 1; }; \
    grep -q 'libsignal' /app/THIRD_PARTY_NOTICES.md || { echo "THIRD_PARTY_NOTICES has no libsignal (#417)" >&2; exit 1; }

ENV NODE_ENV=production
ENV PORT=3001
EXPOSE 3001

# One port out. The browser's 4100 is deliberately not exposed: it holds real logins and its only
# caller is the process next to it.
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=5 \
  CMD bun -e "const r = await fetch('http://127.0.0.1:3001/health'); process.exit(r.ok ? 0 : 1)"

# THE CLAUDE PLAN DOES NOT WORK WITHOUT THESE BYTES, and no Ubuntu image ships them. A person
# choosing "Sign in with the plan" gets the official Claude Code CLI's own sign-in, which the ACP
# adapter drives; with neither installed the screen says "O Claude Code não está instalado neste
# computador" on a deployment that could have had it.
#
# INSTALLED FROM ANTHROPIC, NOT FROM NPM. The npm SDK package carries a `claude` binary too, and it
# is not the published one (see server/scripts/claude-code-install.sh, which says how they differ).
# The version and the two checksums come from the release manifest, committed beside the adapter so
# this build can be checked against the source of truth without the network.
#
# BOTH ARCHITECTURES, ONE ARGUMENT EACH: a Dockerfile cannot read a JSON file to find out which
# checksum to want, and `TARGETARCH` is a build argument, so the pair is spelled out and selected
# here. Adding a version means changing four numbers in this file and the manifest.
# The CLI and the adapter are installed in `deps`, where npm and its cache live; the finished tree
# is the only Claude artefact that enters this stage.
COPY --from=deps /opt/turno/claude /opt/turno/claude
# The three variables, from the file the installer wrote, so a deployment needs no configuration.
# Its own file rather than five ENV lines, because the adapter reads CLAUDE_CODE_EXECUTABLE too and
# one place writing them all is one place to change.
# THE HASH IS PER ARCHITECTURE, WHICH A DOCKERFILE ENV CANNOT EXPRESS. So the installer writes
# /opt/turno/claude/claude-code.sha256 in the build, and the server reads it when
# HERMES_CLAUDE_CODE_SHA256 is unset (server/src/agents/claude-code-sha.ts). Leaving it out is not a
# cosmetic gap: without the hash in the environment the server treats the plan as not installed and
# the route is not even mounted, however correct the binary in the image is.

# THE xAI PLAN HAS THE SAME PROBLEM AS CLAUDE'S, WITH A DIFFERENT PUBLISHER. The person connecting a
# plan has no shell in this container, so "install the Grok CLI from the xAI site" is a dead end; the
# image carries it and connecting a plan is only authorizing it (CEO 15/11).
#
# NOTHING IS TAKEN ON TRUST. xAI publishes no checksum beside the download (no manifest, no .sha256,
# no .sig — checked 15/11), so the pinned numbers below are the sha256 of the published npm tarball
# AND of the `grok` binary inside it, for each architecture; the installer checks both and refuses
# either mismatch. Bumping the version means re-measuring four hashes; see
# server/scripts/grok-install.sh.
ARG GROK_VERSION=1.0.77
ARG GROK_TARBALL_SHA256_AMD64=09025f571741742aac83edaeebab934288b0ad816acae05003a85f849b888e51
ARG GROK_TARBALL_SHA256_ARM64=48efe9faba99fb8a9e4675f61e91c81eb2f9dae65e646cca7a85bc15868adbc0
ARG GROK_BINARY_SHA256_AMD64=b702950aa5827d855e493278ab6215a4e0f5bceb5bba6c6243a9f55cdd143b0a
ARG GROK_BINARY_SHA256_ARM64=b30eee14a656124ef3c9da8577b5e783ef2cffabeb2b679c5c49633e77eed574
COPY server/scripts/grok-install.sh /tmp/scripts/grok-install.sh
RUN set -eu; \
    Wanted="AMD64"; [ "${TARGETARCH}" = "arm64" ] && Wanted="ARM64"; \
    eval "Tarball=\${GROK_TARBALL_SHA256_${Wanted}}"; \
    eval "Binary=\${GROK_BINARY_SHA256_${Wanted}}"; \
    bash /tmp/scripts/grok-install.sh \
      /opt/turno/grok "${GROK_VERSION}" "${Tarball}" "${Binary}" "${TARGETARCH}"; \
    rm -rf /tmp/scripts
# The hash is per architecture, so the installer writes it beside the binary and the server reads it
# when HERMES_GROK_SHA256 is unset (server/src/agents/grok-sha.ts). Without it the server treats the
# CLI as absent and the plan screen offers an install that cannot happen here.
ENV HERMES_GROK_EXECUTABLE=/opt/turno/grok/bin/grok \
    HERMES_GROK_SHA256_FILE=/opt/turno/grok/grok.sha256

ENV HERMES_CLAUDE_CODE_EXECUTABLE=/opt/turno/claude/bin/claude \
    HERMES_CLAUDE_CODE_ACP_COMMAND=/opt/turno/claude/claude-agent-acp/node_modules/.bin/claude-agent-acp \
    CLAUDE_CODE_EXECUTABLE=/opt/turno/claude/bin/claude \
    HERMES_CLAUDE_CODE_SHA256_FILE=/opt/turno/claude/claude-code.sha256

ENTRYPOINT ["/init"]
