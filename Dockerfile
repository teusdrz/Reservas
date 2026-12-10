# syntax=docker/dockerfile:1.7
# Imagem única para os dois processos (api e worker): muda apenas o comando.
ARG NODE_IMAGE=node:22-alpine

# ---- deps: instala dependências (cacheado enquanto o lockfile não muda) --------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts: nenhum script de instalação de terceiros roda no build (supply chain).
RUN --mount=type=cache,target=/root/.npm \
    npm ci --ignore-scripts --no-audit --no-fund

# ---- build: compila TypeScript e remove dependências de desenvolvimento ---------
FROM deps AS build
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts

# ---- runtime: mínimo necessário, usuário sem privilégios ------------------------
FROM ${NODE_IMAGE} AS runtime
# tini como PID 1: repassa SIGTERM ao Node (desligamento gracioso) e coleta zumbis.
RUN apk add --no-cache tini
ENV NODE_ENV=production
WORKDIR /app
# Arquivos pertencem ao root e são somente leitura para o usuário `node`:
# um processo comprometido não consegue alterar o próprio código.
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3000 9464
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--require", "./dist/shared/infrastructure/observability/instrumentation.js", "dist/apps/api/main.js"]
