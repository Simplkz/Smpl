FROM node:24-bookworm-slim AS build
ENV NEXT_TELEMETRY_DISABLED=1 SMPL_STANDALONE=1 SMPL_API_URL=http://api:3001
WORKDIR /storefront
COPY apps/storefront/package*.json ./
RUN npm ci
COPY apps/storefront ./
RUN npm run build

FROM node:24-bookworm-slim
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3020
WORKDIR /storefront
COPY --from=build /storefront/.next/standalone ./
COPY --from=build /storefront/.next/static ./.next/static
USER node
EXPOSE 3020
CMD ["node", "server.js"]
