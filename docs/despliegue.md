# Despliegue de la plataforma (Railway + worker con Docker)

Cómo se despliega **agent-platform en sí**. No hay que confundirlo con la
[spec 005](specs/005-despliegue.md), que es cómo la plataforma despliega el
código que producen los agentes.

## Topología

```
                 Railway (proyecto agent-platform)
 ┌──────────────────────────────────────────────────────┐
 │  dashboard (Next.js) ──privado──▶ api (NestJS)       │
 │        ▲                            │    │           │
 │        │ público                    ▼    ▼           │
 │   navegador                     Postgres  Redis      │
 └───────────────────────────────────▲───────▲──────────┘
                                     │ TCP proxy público
                         ┌───────────┴───────┴──────────┐
                         │ worker  (una máquina con     │
                         │ Docker: sandboxes + Ollama)  │
                         └──────────────────────────────┘
```

**El worker no va en Railway.** Levanta un container de Docker por corrida
(ADR 0003) y Railway no da acceso a un daemon de Docker. Corre en una máquina
con Docker y apunta a la misma base y la misma cola. Si está apagado, los
tickets esperan en la cola, en `ASSIGNED`, y se procesan cuando vuelve.

## Quién puede hacer qué

Usuarios con roles ([ADR 0033](adr/0033-usuarios-y-roles.md)). Leer sigue siendo
público: es la demo.

| | Sin entrar (demo) | Viewer | Dev | Tech Lead |
|---|---|---|---|---|
| Tablero, calendario, consolas, PRs, costos | ✅ | ✅ | ✅ | ✅ |
| Crear tickets y épicas, encolar corridas | ❌ | ❌ | ✅ | ✅ |
| Aprobar, editar o rechazar el plan de una épica | ❌ | ❌ | ❌ | ✅ |
| Invitar usuarios y cambiar roles | ❌ | ❌ | ❌ | ✅ |

- **API:** cada ruta de escritura declara su permiso y el guard lo compara
  con el rol de la sesión (`Authorization: Bearer <token de sesión>`). Una ruta
  que no declara permiso queda cerrada. La `API_KEY` sigue sirviendo para
  scripts: es un actor con todos los permisos. El webhook de GitHub se
  autentica con su firma HMAC.
- **Dashboard:** `/login` con email y contraseña. La cookie httpOnly guarda un
  token opaco que la API guarda **hasheado**; vence en una semana. A la
  plataforma se entra **por invitación** de un Tech Lead, desde `/users`.
- **El primer Tech Lead** se invita desde la terminal, porque todavía no hay
  nadie que pueda invitar. El link se abre en el navegador y la contraseña la
  elige la persona; nunca pasa por la terminal:

  ```
  DASHBOARD_URL=https://<dashboard> npm run user:invite:railway -- tu@email.com TECH_LEAD
  ```

## Servicios y variables

| Servicio | Build | Variables |
|---|---|---|
| `api` | `Dockerfile` de la raíz | `DATABASE_URL`, `REDIS_URL` (referencias a los plugins), `API_KEY`, `NODE_ENV=production`, `GITHUB_TOKEN`, `GITHUB_REPO`, `GITHUB_BASE`, `GITHUB_WEBHOOK_SECRET` |
| `dashboard` | `apps/dashboard/Dockerfile` (root `apps/dashboard`) | `API_URL=http://api.railway.internal:<PORT del api>` (también en build: los rewrites se resuelven al construir), `DASHBOARD_URL` (para armar los links de invitación) |
| `Postgres`, `Redis` | plugins de Railway | con TCP proxy público para el worker |

El `api` aplica las migraciones al arrancar (`prisma migrate deploy`).

## Worker

En la máquina con Docker, el `.env` de siempre (`LLM_*`, `LLM_FALLBACK_*`,
`GITHUB_*`, `SANDBOX_*`) más un `.env.railway` que pisa solo la base y la cola
(está en `.gitignore`):

```
DATABASE_URL=<URL pública (TCP proxy) del Postgres de Railway>
REDIS_URL=<URL pública (TCP proxy) del Redis de Railway>
```

y `npm run worker:railway`. Así el mismo `.env` sirve para desarrollar en
local (`npm run worker`) y para atender la demo, sin editarlo cada vez. La
decisión y sus riesgos están en el [ADR 0025](adr/0025-worker-local-contra-railway.md). Los secretos del LLM y del PAT los necesitan **los dos**:
la API (preflight y PRs reintentados desde la API) y el worker.

## Webhook de GitHub

Con la API pública, en el repo destino: *Settings → Webhooks*, URL
`https://<api>/webhooks/github`, evento *Check suites* (la API solo lee `check_suite`), y el
mismo secreto que `GITHUB_WEBHOOK_SECRET`. Así el `DONE` llega en segundos en
vez de esperar al poller de 60 s.
