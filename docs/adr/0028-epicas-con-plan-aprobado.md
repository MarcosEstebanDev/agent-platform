# ADR 0028 — Épicas: el Tech Lead propone un plan, una persona lo aprueba, y los hijos encadenan sus PRs

**Estado:** Aceptada · 2026-12-01 · Extiende el [ADR 0022](0022-roles-como-configuracion.md) · [Spec 010](../specs/010-tech-lead.md)

## Contexto

La primera línea del README promete *"un agente coordinador que organiza
tickets y delega implementación"*. Hasta la fase 4b, cada ticket era una
unidad: una tarea, una corrida y un PR. Una épica tiene varias partes y un
orden, y había que decidir tres cosas:

1. Quién convierte el plan en tickets.
2. Cómo arranca un ticket que necesita el código de otro que todavía no está
   mergeado.
3. Qué es "terminado" para algo que no tiene un PR propio.

## Decisión

1. **El Tech Lead es un rol más** (ADR 0022): `read_file` y `submit_plan`,
   sin escritura. Corre en el mismo sandbox sembrado, para planificar sobre
   el repo real.
2. **Una persona aprueba el plan antes de que exista un solo ticket.** La
   épica queda en `PLANNED`. Aprobar crea los hijos; rechazar con un motivo
   la devuelve al Tech Lead, que recibe el motivo por `gateFeedback`, el mismo
   canal que el feedback de CI. Un plan malo multiplica su costo por N
   tickets: es el lugar más barato para que alguien diga que no.
3. **Un plan inválido no se acepta.** A diferencia del Reviewer (ADR 0024),
   no hay "aceptar igual": de 1 a 5 subtickets y dependencias solo hacia
   atrás, así que no puede haber ciclos.
4. **PRs encadenados.** Un hijo depende de **un** hermano como máximo. Cuando
   ese hermano llega a `DONE`, el hijo arranca sobre su rama (`baseBranch`) y
   abre el PR contra ella. Es lo mismo que se hizo a mano con los PRs #1–#6 de
   esta plataforma.
5. **La épica no tiene CI.** Su `DONE` sale de los hijos (`epicVerdict`):
   `DONE` si todos lo están y `FAILED` si alguno falló. Reintentar ese hijo la
   devuelve a `DELEGATED`. Reintentar la épica cuando ya tiene hijos se
   rechaza: se reintenta el hijo.
6. **Se reconcilia por aviso y por barrido.** Los gates y el final de cada
   corrida avisan; un barrido periódico del worker cubre lo que se pierda.
   Encolar es compare-and-set y `jobId = ticketId`, así que reconciliar dos
   veces no duplica nada.

## Consecuencias

- ✅ La plataforma hace lo que promete el README: coordina, no solo ejecuta.
- ✅ Cada hijo recorre el camino ya probado (QA, Developer, Reviewer, PR,
  CI). La épica no agrega otro.
- ✅ La aprobación humana tiene valor medible. En la demo del 2026-12-01
  detectó un plan con una dependencia insuficiente antes de gastar un token
  en los hijos.
- ⚠️ **Una sola dependencia no alcanza para un "diamante".** Si C necesita A
  y B, el plan tiene que encadenar A → B → C. Eso serializa trabajo que
  podría ir en paralelo. El prompt del Tech Lead lo pide de forma explícita,
  porque la demo mostró que sin eso el modelo no lo ve.
- ⚠️ **Los PRs encadenados se mergean en orden.** Si se mergea el de C antes
  que el de B, GitHub lo mergea contra la rama de B y no contra `main`. Es el
  mismo cuidado que pidieron los PRs #1–#6.
- ~~Cada rechazo pisa el motivo anterior.~~ Resuelto el 2026-12-01: los
  motivos se acumulan. Además, una persona puede **editar el plan** antes de
  aprobarlo: en la demo hicieron falta 4 rechazos para algo que se arreglaba
  cambiando un `dependsOn`.
- ⚠️ **Un modelo chico planifica mal.** Con qwen 7B, el rechazo con motivo
  no corrigió el plan. La calidad de la épica depende del modelo del Tech
  Lead más que la de cualquier otro rol.

**Descartadas:**

- *Crear los hijos sin aprobación.* Es más rápido, pero un plan malo se
  ejecuta entero antes de que alguien lo mire.
- *Que el hijo espere a que la dependencia esté mergeada.* Es más simple,
  pero frena toda la cadena hasta que una persona mergea, y la plataforma
  nunca mergea sola (ADR 0007).
- *Grafos de dependencias (varias por hijo).* Necesitaría combinar varias
  ramas antes de sembrar, o sea merges con conflictos posibles fuera del
  sandbox. Para la v1 alcanza con cadenas.
- *Una tabla aparte para los planes.* El plan es un JSON que se lee entero:
  una columna en `tickets` alcanza.
