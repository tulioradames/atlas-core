FROM node:22-alpine

WORKDIR /app
# package-lock.json versionado: npm ci instala exatamente as versoes travadas.
COPY --chown=node:node server-forms/package.json server-forms/package-lock.json ./server-forms/
RUN cd server-forms && npm ci --omit=dev --ignore-scripts && npm cache clean --force
# Somente o que o servidor de formularios serve em producao.
COPY --chown=node:node server-forms/server.cjs ./server-forms/
COPY --chown=node:node public-forms ./public-forms
COPY --chown=node:node assets/brand ./assets/brand
USER node
EXPOSE 8788
CMD ["node", "server-forms/server.cjs"]
