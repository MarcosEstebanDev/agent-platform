# Dashboard de agent-platform (Next.js).
FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci && npm cache clean --force

COPY . .

# Los rewrites de /api/* se resuelven al construir: API_URL tiene que estar
# en el build, no solo en runtime (next.config.ts).
ARG API_URL
ENV API_URL=${API_URL}
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

ENV NODE_ENV=production
CMD ["sh", "-c", "npx next start -p ${PORT:-4000}"]
