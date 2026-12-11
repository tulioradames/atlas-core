FROM node:22-alpine

WORKDIR /app
COPY --chown=node:node package.json ./
# Sem package-lock.json versionado ainda: as dependencias usam versoes exatas
# no package.json. Quando o lockfile for adicionado, troque por:
#   COPY --chown=node:node package.json package-lock.json ./
#   RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
RUN npm install --omit=dev --ignore-scripts && npm cache clean --force
# Somente o codigo de producao; testes e scripts ficam fora da imagem.
COPY --chown=node:node src ./src
USER node
EXPOSE 8790
CMD ["node", "src/server.cjs"]
