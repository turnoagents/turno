# The Bot's computer installs only the Playwright browser it launches, and carries the built OpenBot
# Recorder for the person's browser it opens (the OpenBot Browser).
#
# The image tag and Playwright dependency must be pinned to the same exact version. Bump both or
# neither.
FROM node:24.18.1-bookworm-slim AS node-toolchain
FROM oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS bun-toolchain

# The Recorder, built here from the repository root as the root Dockerfile builds the app: the
# workspace manifests and lockfile first, so a source edit does not reinstall the world, then the
# sources the build reads. It needs the root install because the extension is a workspace and its
# pages are drawn with the app's own components (`app/src`). Only `extension/dist` leaves this stage.
FROM bun-toolchain AS recorder-build
WORKDIR /src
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
COPY app/src app/src
COPY shared shared
COPY extension extension
RUN bun run --cwd extension build

FROM ubuntu:24.04@sha256:73b999393d07f2bf65a40373778a44dc9a6d54ad7718d29247d8ff9413c4d6a8

# The Bun image digest pins the amd64/arm64 release bytes, including if its tag changes. The Ubuntu
# digest above does the same for apt: the git version below is the one that digest's index carries.
ARG PLAYWRIGHT_VERSION=1.62.1
# Fixed, and the same on amd64 and arm64. Bump deliberately, with the image tag.
ARG GIT_VERSION=1:2.43.0-1ubuntu7.5
ARG GH_VERSION=2.104.0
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
COPY --from=node-toolchain /usr/local /usr/local
COPY --from=bun-toolchain /usr/local/bin/bun /usr/local/bin/bun
# `--no-shell`: every launch names a Chromium channel (`browser-runtime.ts`), and Playwright runs
# the full build for a named channel even when headless, so the headless shell is never started. It
# was 340 MB unpacked and about 106 MB of every download. The bunx package cache goes too: Bun
# writes it under both BUN_INSTALL and the home directory, 35 MB the image never reads.
# git and gh are the person's tools, not the host's: no gh config, credential or session is copied
# into the image. The deployment hands the person's TurnoGit token as GH_TOKEN (or GITHUB_TOKEN)
# to the shell; `gh` reads it from there. The .deb is the release asset for this architecture.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl unzip xz-utils git="${GIT_VERSION}" \
  && curl -fsSL -o /tmp/gh.deb \
      "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_$(dpkg --print-architecture).deb" \
  && apt-get install -y --no-install-recommends /tmp/gh.deb \
  && rm -f /tmp/gh.deb \
  && ln -s bun /usr/local/bin/bunx \
  && bunx --bun "playwright@${PLAYWRIGHT_VERSION}" install --with-deps --no-shell chromium \
  && rm -rf /root/.cache /root/.bun /usr/local/install/cache /tmp/* /var/lib/apt/lists/*

# `gh` is the release binary; this wrapper is what asks the deployment for the person's TurnoGit
# token per run. It never prints the token and never falls back to a host session.
COPY agent-computer/gh-wrapper.sh /usr/local/bin/gh
RUN chmod 755 /usr/local/bin/gh

WORKDIR /app
# The lockfile as well as the manifest: `--frozen-lockfile` with no lockfile present resolves afresh
# and exits 0, so the file has to be here for the flag to mean anything.
COPY agent-computer/package.json agent-computer/bun.lock ./
RUN bun install --frozen-lockfile

COPY agent-computer/src ./src
# index.ts imports ../../shared/file-download at runtime (shared/computer-control is type-only and
# erased), and the browser routes import ../../shared/openbot-browser and ../../shared/bot-browser,
# so the files they need go where those paths resolve from /app/src.
COPY shared/file-download.ts /shared/file-download.ts
# The OpenBot Browser's contract and a Bot's browser's, which the browser routes check requests
# against. They import zod, and a module resolves its imports from its own directory upward, which
# from /shared never reaches /app/node_modules: so /shared is given that tree to resolve from, rather
# than a second install.
COPY shared/openbot-browser.ts shared/bot-browser.ts /shared/
COPY shared/recorder-extension.ts shared/recorder-extension.json /shared/
RUN ln -s /app/node_modules /shared/node_modules

# The built Recorder, put into every person's browser this computer opens. Without it the computer
# still serves Bots and refuses to open a person's browser, saying why.
COPY --from=recorder-build /src/extension/dist /recorder
ENV OPENBOT_RECORDER_DIR=/recorder

# The X server's socket directory and the keysym names its keyboard data needs, as the root Dockerfile
# has them: Xvfb as any user but root refuses to make the first, and xkbcomp warns at every start
# without the second. See docker/x11/XKeysymDB.
RUN install -d -m 1777 /tmp/.X11-unix
COPY docker/x11/XKeysymDB /usr/share/X11/XKeysymDB

# Durable working directory. Bot-produced files that must survive replacement live here.
RUN mkdir -p /workspace
ENV WORKSPACE_DIR=/workspace

ENV PORT=4100
EXPOSE 4100
# Readiness is exposed through Docker health so the supervisor need not know the network route.
#
# `curl`, not `bun -e`: the probe used to start a whole Bun process every two seconds, which is a
# measurable share of a small machine and leaves the process table busy. `curl` is already in the
# image for the Playwright dependencies and is a few hundred kilobytes of work, not a runtime.
HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=6 \
  CMD curl -fsS http://127.0.0.1:4100/health >/dev/null || exit 1

CMD ["bun", "src/index.ts"]
