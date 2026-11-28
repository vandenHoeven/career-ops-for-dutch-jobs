FROM node:22-bookworm AS build

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
COPY tests ./tests
COPY web ./web
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm AS runtime

ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    PATH=/opt/jobspy/bin:$PATH

WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/jobspy

COPY requirements-jobspy.txt ./
RUN pip install --no-cache-dir -r requirements-jobspy.txt

COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
RUN npx playwright install --with-deps chromium \
    && chmod -R a+rX /ms-playwright

COPY --from=build /app/dist ./dist
COPY --from=build /app/web/dist ./web/dist
COPY config ./config
RUN mkdir -p /app/data && chown -R node:node /app/data /app/config

USER node
EXPOSE 4310
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4310/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node", "dist/src/cli.js", "serve"]
