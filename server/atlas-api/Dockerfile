FROM node:22-alpine

WORKDIR /app
# package-lock.json versionado: npm ci instala exatamente as versoes travadas
# (e falha se o lockfile nao bater com o package.json).
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
# Somente o codigo de producao; testes e scripts ficam fora da imagem.
COPY --chown=node:node src ./src
USER node
EXPOSE 8790
CMD ["node", "src/server.cjs"]
