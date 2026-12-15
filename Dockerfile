FROM node:22-bookworm-slim

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    DATA_DIR=/data \
    PORT=3900 \
    CHROME_NO_SANDBOX=1 \
    NODE_ENV=production

WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev

# Chromium + its system libraries, plus ffmpeg for MP4 replays and fonts for non-Latin pages
RUN npx playwright-core install --with-deps chromium \
 && apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg fonts-noto fonts-noto-cjk fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data && chown -R node:node /data /ms-playwright

COPY src ./src
COPY public ./public

USER node
EXPOSE 3900
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:3900/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.js"]
