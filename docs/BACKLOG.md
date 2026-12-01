# Backlog

Lo que falta, en el orden en que conviene hacerlo. Cada ítem dice **por qué**
importa y de dónde salió. Las decisiones grandes van a un ADR cuando se toman.

Leyenda: 🔴 bug · 🟡 deuda o límite conocido · 🟢 feature · 👤 lo hace Marcos

## Ahora — cerrar la fase 4c

| # | Ítem | Por qué | Origen |
|---|---|---|---|
| 1 | ~~Terminar la demo de la épica hasta `DONE`~~ ✅ 2026-12-01: PRs #16 → #17 → #18 encadenados, épica en DONE | | Spec 010 |
| 2 | ~~🔴 Janitor multi-instancia~~ ✅ 2026-12-01: label de instancia, verificado contra Docker real ([ADR 0029](adr/0029-janitor-por-instancia.md)) | Dos workers con bases distintas en el mismo Docker se destruyen los sandboxes entre sí. Mató a `esCuadrado` en la demo | Demo 2026-12-01 |
| 3 | 👤 Mergear el PR #17 | | |
| 4 | 👤 Desplegar `api` y `dashboard` juntos en Railway (la API aplica la migración al arrancar) | La demo pública no tiene QA ni épicas | ADR 0025 |

## Después — lo que mostraron las demos

| # | Ítem | Por qué | Origen |
|---|---|---|---|
| 5 | ~~🟢 Editar el plan a mano~~ ✅ 2026-12-01: `POST /tickets/:id/plan` + editor en el dashboard, verificado corrigiendo un `dependsOn` real | Rechazar y replanificar cuesta tokens y un modelo chico puede no corregirlo nunca: hicieron falta 4 rechazos | Demo 4c |
| 6 | ~~🟢 Modelo propio para el Tech Lead~~ ✅ 2026-12-01: `TECH_LEAD_LLM_*` | La calidad de la épica depende del modelo del Tech Lead más que la de cualquier otro rol | ADR 0028 |
| 7 | ~~🟡 Historial de motivos de rechazo~~ ✅ 2026-12-01: se acumulan (máximo 5) | Cada rechazo pisa el anterior y quien rechaza tiene que repetir lo que sigue valiendo | ADR 0028 |
| 8 | ~~🔴 `PrismaTicketRepository.transition` no valida la lista blanca~~ ✅ 2026-12-01: `assertTransition` antes de tocar la base, verificado contra Postgres | Un caso de uso con un bug podría hacer una transición prohibida en producción y los tests no lo verían | Revisión 4c |
| 9 | ~~🔴 Groq 400 `Parsing failed`~~ ✅ ya estaba resuelto: `output_parse_failed` es rechazo no fatal desde el PR #9 (commit `ea4bb2a`, 2026-11-28) | | Eval 2 |
| 10 | 🟡 Casos de eval donde gpt-oss falle — **en curso**: 3 casos sobre código existente; `legacy-mover` falla sin ayuda (spec 009, eval 3). Falta volver a correrlo en los 3 modos con cuota | Sin eso no se puede medir si el Reviewer o QA valen lo que cuestan; hoy los dos están apagados | Specs 008 y 009 |
| 11 | 🟡 Dependencias múltiples (grafos, no solo cadenas) | Un diamante (C necesita A y B) obliga a serializar | ADR 0028 |

## Deuda técnica anotada

| # | Ítem | Por qué |
|---|---|---|
| 12 | 🟡 Renombres y archivo→directorio en el export | Hoy un rename se ve como borrar + crear |
| 13 | 🟡 Sumar dependencias durante la corrida | El agente trabaja sin red: si necesita un paquete nuevo, no puede instalarlo |
| 14 | 🟡 Cache de npm entre corridas | Cada sandbox hace `npm ci` desde cero |
| 15 | 🟡 Soporte para repos que no sean Node | QA (`node:test`) y la instalación (`npm ci`) asumen Node |

## Más adelante — producto

| # | Ítem | Por qué |
|---|---|---|
| 16 | 🟢 **Épica multi-cliente** (E1–E7): RLS como en helpdesk, GitHub OAuth | Pasar de demo de una persona a plataforma con varios clientes. Antes hay que revisar el proxy TCP público (ADR 0025) |
| 17 | 🟢 Fase 5: rúbricas como criterios de aceptación ejecutables | |
| 18 | 🟢 Fase 6: despliegue automático (spec 005); recién ahí tiene sentido la rama `dev` | |
| 19 | 👤 Costos de Railway: apagar el proxy TCP cuando no hay demo | Es lo único pago de la plataforma |
