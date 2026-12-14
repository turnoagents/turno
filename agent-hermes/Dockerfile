# The Hermes bridge. No dependencies beyond Bun and Node's standard library: the AG-UI events are
# written directly, and the only HTTP client is the platform's `fetch`.
FROM oven/bun:1.4-alpine

WORKDIR /app
RUN chown bun:bun /app
USER bun
COPY --chown=bun:bun agent-hermes/package.json ./agent-hermes/
COPY --chown=bun:bun agent-hermes/src ./agent-hermes/src

ENV PORT=47821
EXPOSE 47821
CMD ["bun", "agent-hermes/src/index.ts"]
