FROM oven/bun:1.4.3
WORKDIR /app
# The account token module is shared with the server; the build context is the repository root.
COPY shared ./shared
COPY central ./central
WORKDIR /app/central
ENV NODE_ENV=production
EXPOSE 3200
CMD ["bun", "src/index.ts"]
