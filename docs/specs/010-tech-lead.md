# Spec 010 — Tech Lead: épicas partidas en tickets

**Fase:** 4c · **Estado:** Implementada y verificada · [ADR 0028](../adr/0028-epicas-con-plan-aprobado.md)

## Objetivo

Que una tarea grande (una **épica**) la parta un agente Tech Lead en tickets
chicos, que **una persona apruebe ese plan** y que cada ticket hijo recorra
la plataforma como cualquier otro: QA, Developer, Reviewer, PR y CI.

## Comportamiento

1. Se crea un ticket con `kind: EPIC` (dashboard: "Es una épica"; API:
   `POST /tickets { title, task, kind: "EPIC" }`) y se encola.
2. El worker corre al **Tech Lead** en un sandbox sembrado con el repo. Tiene
   `read_file` y `submit_plan`, sin `bash` ni `write_file`. Entrega
   `{ summary, subtickets: [{ key, title, task, dependsOn? }] }`.
3. Se valida el plan: de 1 a 5 subtickets, título y tarea obligatorios y keys
   únicas. `dependsOn` solo puede nombrar a un subticket **anterior**, así que
   no puede haber ciclos. Un plan inválido deja la épica en `FAILED` con el
   motivo: no se acepta "a medias".
4. Con un plan válido, la épica queda en **`PLANNED`** y no se crea ningún
   ticket todavía.
5. Una persona decide:
   - **Aprobar** (`POST /tickets/:id/plan/approve`): se crean los hijos
     (`parentId` y `dependsOnId`) y la épica pasa a **`DELEGATED`**. Se
     encolan los hijos sin dependencia.
   - **Rechazar con un motivo** (`POST /tickets/:id/plan/reject`): la épica
     vuelve a la cola y el Tech Lead replanifica con **todos** los motivos
     de los rechazos anteriores (hasta 5).
   - **Editar el plan** (`POST /tickets/:id/plan`) antes de aprobar: cambiar
     títulos, tareas o dependencias, o sacar subtickets. Se valida igual que
     el plan del Tech Lead, y la historia registra `plan_edited`.
   - El Tech Lead puede usar otro modelo que el Developer (`TECH_LEAD_LLM_*`).
6. Cuando un hijo llega a `DONE`, se encolan los hermanos que dependían de él.
   Esos hermanos arrancan **sobre la rama de su dependencia** y abren el PR
   **contra esa rama** (PRs encadenados).
7. La épica llega a `DONE` cuando todos sus hijos están en `DONE`. Si un hijo
   termina en `FAILED`, la épica pasa a `FAILED` con el nombre del hijo; al
   reintentar **ese hijo**, la épica vuelve a `DELEGATED`.

La reconciliación de la épica corre cuando un hijo termina, ya sea por los
gates (webhook o poller) o al final de la corrida, y también en un barrido
periódico del worker que cubre cualquier aviso perdido.

## Casos

| Caso | Resultado |
|---|---|
| Plan válido | Épica en `PLANNED`, sin hijos |
| Plan inválido (vacío, más de 5, dependencia hacia adelante o inexistente) | Épica en `FAILED` con el motivo |
| Aprobar | Se crean los hijos; los que no tienen dependencia se encolan |
| Aprobar dos veces | La segunda responde 409; los hijos no se duplican |
| Rechazar con motivo | La épica vuelve a la cola; el Tech Lead recibe el motivo |
| Un hijo llega a `DONE` | Se encolan sus dependientes, con `baseBranch` = la rama del hijo |
| Todos los hijos en `DONE` | Épica en `DONE` |
| Un hijo en `FAILED` | Épica en `FAILED` (`statusReason` nombra al hijo) |
| Reintentar el hijo que falló | La épica vuelve a `DELEGATED` |
| Reintentar la épica cuando ya tiene hijos | 409: se reintenta el hijo, no se replanifica |

## Estados nuevos

`IN_PROGRESS → PLANNED → DELEGATED → DONE`, más `PLANNED → ASSIGNED`
(rechazo), `DELEGATED → FAILED` y `FAILED → DELEGATED` (reintento de un
hijo). `canTransitionFor(kind, from, to)` impide que una épica abra un PR o
que un TASK quede en `PLANNED`.

## Verificación real (2026-12-01)

Épica *"módulo de geometría"* (área, perímetro y `esCuadrado`) en el
playground, con todo corriendo en local:

- ✅ **gpt-oss armó un plan razonable en 3 iteraciones y 3.556 tokens.** Leyó
  `package.json` y `src/math.js` y propuso 3 tickets, cada uno con su archivo
  y su test.
- ✅ **La aprobación humana agarró un error real del plan.** `esCuadrado`
  necesita `area` **y** `perimetro`, pero dependía solo de perímetro: su rama
  no habría tenido `area.js`. Lo rechacé con ese motivo.
- ✅ **El rechazo con feedback funciona**: el Tech Lead replanificó con el
  motivo en su tarea.
- ⚠️ **Los dos planes siguientes los hizo `qwen2.5-coder:7b`**, porque Groq
  agotó su cuota diaria (199.157 de 200.000 tokens). qwen no supo usar el
  feedback: primero dio 5 tickets sobre un solo archivo y después repitió la
  dependencia equivocada. No se aprobó ninguno de los dos.

**Segunda épica, *geometría encadenada*, verificada de punta a punta** con
`gpt-oss-20b`, que tiene su propia cuota diaria en Groq:

- `qwen3.8-27b` armó 3 planes y en los 3 perdió las dependencias: escribía
  `dependsOn_key_de_area` en vez de `dependsOn`, y el parser lo ignoraba en
  silencio. Ahora cualquier campo `depends*` cuenta como dependencia y el
  esquema declara `additionalProperties: false`.
- `gpt-oss-20b` armó el plan correcto (1 → 2 → 3), y una persona lo aprobó.
- Los PRs quedaron encadenados: #16 (área) contra `main`, #17 (perímetro)
  contra la rama de área y #18 (esCuadrado) contra la rama de perímetro. Los
  tres en `DONE` por CI, y la épica en `DONE`.
- 🔴 `esCuadrado` falló la primera vez porque **el janitor del otro worker**
  (el que apunta a Railway, en el mismo Docker) destruyó su sandbox. Al
  reintentar el hijo, la épica volvió de `FAILED` a `DELEGATED` sola, y
  después a `DONE`. El bug del janitor está en el backlog (#2, ADR 0029).
- ⚠️ El PR #18 no trajo el test de `esCuadrado` y CI quedó verde igual. QA
  estaba apagado: es el caso que QA existe para agarrar.

De la demo salieron dos cambios: el prompt del Tech Lead ahora pide encadenar
cuando un ticket necesita el código de dos anteriores, y el tablero tiene una
columna "ÉPICAS".

**Tercera épica, *editor del plan* (2026-12-01):** `gpt-oss-20b` volvió a
olvidarse una dependencia (`cuadruple` importa `doble`, pero el plan las
dejaba independientes). Una persona la corrigió con el editor del dashboard
sin replanificar, y aprobó. PR #19 (doble) contra `main` y PR #20
(cuádruple, con su test) contra la rama de doble. El primer intento de
cuádruple terminó sin cambios porque el modelo cortó su turno sin escribir;
al reintentar el hijo, la épica llegó a `DONE`.
