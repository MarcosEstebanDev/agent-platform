# API de agent-platform (NestJS). El worker NO va aca: necesita un daemon de
# Docker para los sandboxes, y en Railway no hay. Corre en una maquina con
# Docker, apuntando a la misma base y la misma cola (docs/despliegue.md).
FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production

# Primero lo que define las dependencias: si no cambia, la capa se reusa.
# prisma/ va antes del npm ci porque el postinstall genera el cliente.
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
# Con devDependencies: la API corre con tsx y las migraciones con prisma CLI.
# prisma.config.ts exige DATABASE_URL y el postinstall (`prisma generate`) lo
# lee. Generar no se conecta a nada: una URL de mentira, solo en este paso.
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build npm ci --include=dev   && npm cache clean --force

COPY tsconfig.json ./
COPY src ./src

# Las migraciones se aplican al arrancar, no al construir: en build no hay
# base. `migrate deploy` solo aplica las pendientes y nunca resetea.
CMD ["sh", "-c", "npx prisma migrate deploy && node --import tsx src/api/main.ts"]
