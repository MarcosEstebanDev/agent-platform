# Backlog

Lo que falta, en el orden en que conviene hacerlo. Cada ítem dice **por qué**
importa y de dónde salió. Las decisiones grandes van a un ADR cuando se toman.

**Criterio de prioridad desde el 2026-12-01** ([ADR 0031](adr/0031-publico-empresas.md),
[NEGOCIO.md](NEGOCIO.md)): la plataforma es para **equipos de desarrollo y
consultoras**. Sube lo que necesita una organización con varios repos y
varios roles. Lo comercial (facturación, SSO) se **diseña**, no se construye.

Leyenda: 🔴 bug · 🟡 deuda o límite conocido · 🟢 feature · 📐 solo diseño (ADR) · 👤 lo hace Marcos

## Ahora

| # | Ítem | Por qué | Origen |
|---|---|---|---|
| 10 | 🟡 Cerrar el eval de código existente: volver a correr `legacy-mover` en los 3 modos, con cuota | Decide si el Reviewer y QA se prenden por default. Primer caso donde el Developer falla solo (spec 009, eval 3) | Specs 008 y 009 |

## Siguiente — la épica multi-cliente (obligatoria para el público definido)

Una consultora sin aislación entre clientes no puede usar la plataforma.

| # | Ítem | Por qué |
|---|---|---|
| 16a | 🟢 **Organizaciones y aislación**: `organization_id` en tickets y corridas, RLS como en helpdesk | Los datos de un cliente nunca se mezclan con los de otro |
| 16b | 🟢 **Repos por organización** vía GitHub App (no un PAT global) | Hoy hay un solo `GITHUB_REPO` y un token con acceso a todo |
| 16d | 🔴 **Reemplazar el proxy TCP público** de la demo (ADR 0025) | Base y Redis expuestas a internet no sirven con datos de terceros |
| 16e | 🟢 Tickets que vienen de Jira o Linear (webhook o sync) | Un equipo ya tiene su backlog en otro lado; nadie va a recargar tickets a mano |
| 16f | 📐 Facturación por organización, BYO key del LLM, self-hosted | El modelo de negocio de NEGOCIO.md, en un ADR de diseño |
| 16g | 📐 SSO (SAML/OIDC) | Lo pide cualquier empresa mediana; para el portfolio alcanza con el diseño |
| 22 | 🟢 Reset de contraseña y mail de invitación | Hoy el Tech Lead pasa el link a mano y no hay forma de recuperar una contraseña (ADR 0033) |

## Después

| # | Ítem | Por qué | Origen |
|---|---|---|---|
| 11 | 🟡 Dependencias múltiples (grafos, no solo cadenas) | Un diamante (C necesita A y B) obliga a serializar | ADR 0028 |
| 21 | 🟢 Métricas de producto en el dashboard: % a DONE sin intervención, tiempo a PR, % de PRs mergeados sin cambios | Las métricas de NEGOCIO.md: sin ellas no se puede decir si la plataforma sirve | ADR 0031 |
| 17 | 🟢 Fase 5: rúbricas como criterios de aceptación ejecutables | | |
| 18 | 🟢 Fase 6: despliegue automático (spec 005); recién ahí tiene sentido la rama `dev` | | |

## Deuda técnica anotada

| # | Ítem | Por qué |
|---|---|---|
| 15 | 🟡 Soporte para repos que no sean Node | Sube de prioridad con el público definido: una consultora tiene repos en varios lenguajes. QA (`node:test`) y la instalación (`npm ci`) asumen Node |
| 13 | 🟡 Sumar dependencias durante la corrida | El agente trabaja sin red: si necesita un paquete nuevo, no puede instalarlo |
| 14 | 🟡 Cache de npm entre corridas | Cada sandbox hace `npm ci` desde cero |
| 12 | 🟡 Renombres y archivo→directorio en el export | Hoy un rename se ve como borrar + crear |
| 19 | 👤 Costos de Railway: apagar el proxy TCP cuando no hay demo | Es lo único pago de la plataforma |

## Hecho

| # | Ítem | Cuándo |
|---|---|---|
| 1 | Demo de la épica hasta `DONE`: PRs #16 → #17 → #18 del playground encadenados | 2026-12-01 |
| 2 | 🔴 Janitor por instancia ([ADR 0029](adr/0029-janitor-por-instancia.md)), verificado contra Docker real | 2026-12-01 |
| 3 | Mergear #17, #18, #19 y #20 | 2026-12-01 |
| 4 | Desplegar api y dashboard: migración aplicada, demo pública con QA, épicas y editor | 2026-12-01 |
| 5 | Editar el plan a mano (`POST /tickets/:id/plan` + editor), verificado corrigiendo un `dependsOn` real | 2026-12-01 |
| 6 | Modelo propio para el Tech Lead (`TECH_LEAD_LLM_*`) | 2026-12-01 |
| 7 | Motivos de rechazo acumulados (máximo 5) | 2026-12-01 |
| 8 | 🔴 `PrismaTicketRepository.transition` valida la lista blanca, verificado contra Postgres | 2026-12-01 |
| 9 | 🔴 Groq 400 `Parsing failed`: ya estaba resuelto desde el PR #9 (`ea4bb2a`) | 2026-11-28 |
| 20 | 💰 Costo por ticket, épica y mes, por modelo y a precio de lista ([ADR 0032](adr/0032-costo-por-ticket.md)), verificado con una corrida real | 2026-12-01 |
| 16c | 👥 Usuarios con roles (Tech Lead · Dev · Viewer), login, invitaciones y auditoría ([ADR 0033](adr/0033-usuarios-y-roles.md)), verificado en la API y en la web | 2026-12-01 |
