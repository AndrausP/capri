FROM node:24-alpine AS site
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production CAPRI_PASTA=/dados CAPRI_ESCUTA=0.0.0.0
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force && mkdir /dados && chown node:node /dados
COPY core core
COPY servidor servidor
COPY --from=site /app/dist dist
USER node
VOLUME /dados
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --start-interval=1s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8787/api/saude').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--disable-warning=ExperimentalWarning", "servidor/index.ts"]
