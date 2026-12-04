# Image de l'application (construite et démarrée avec docker-compose.yml le 2026-12-04).
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/api/sante || exit 1
CMD ["node", "server/index.js"]
