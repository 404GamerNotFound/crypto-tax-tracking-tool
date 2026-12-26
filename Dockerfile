FROM node:22-bookworm-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
# Die App startet Chromium nur ohne Fenster; dafür genügt die kleinere Headless-Shell.
RUN npx playwright install --with-deps --only-shell chromium && rm -rf /var/lib/apt/lists/*

COPY public ./public
COPY client ./client
RUN npm run build:ledger

COPY server.js ./
COPY lib ./lib
COPY scripts ./scripts

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    CRYPTOBUCH_HTTPS=true

# Programmdateien bleiben für den Dienstbenutzer schreibgeschützt; nur /data ist beschreibbar.
RUN mkdir -p /data && chown node:node /data

USER node
VOLUME ["/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node scripts/healthcheck.js

# Node direkt starten, damit SIGTERM ankommt und SQLite sauber geschlossen wird.
CMD ["node", "--experimental-sqlite", "server.js"]
