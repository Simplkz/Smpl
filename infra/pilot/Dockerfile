FROM node:24-bookworm-slim
WORKDIR /smpl/apps/api
COPY apps/api/package*.json ./
RUN npm ci
COPY apps/api/tsconfig.json ./
COPY apps/api/src ./src
RUN npm run build && npm prune --omit=dev
COPY apps/api/migrations ./migrations
COPY apps/api/legal ./legal
COPY apps/api/test ./test
COPY apps/web ../web
COPY apps/rfq-web ../rfq-web
COPY apps/tap-web/public/fonts ../tap-web/public/fonts
RUN mkdir -p /var/lib/smpl/mail && chown node:node /var/lib/smpl/mail
USER node
CMD ["node", "dist/main.js"]
