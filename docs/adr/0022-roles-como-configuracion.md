# ADR 0022 — Los roles son configuración del mismo loop, y el Reviewer no escribe

**Estado:** Aceptada · 2026-11-28 · Implementa el patrón escritor/verificador anticipado en el [ADR 0007](0007-el-veredicto-no-es-del-agente.md) · [Spec 008](../specs/008-reviewer.md)

## Contexto

La fase 4 promete un equipo: *Tech Lead → Developer / Reviewer / QA*. La
primera pieza es el Reviewer, porque es la que el ADR 0007 dejó anticipada:
**el agente que revisa no es el que escribió**.

Había que decidir tres cosas:

1. Qué es un "agente" nuevo en el código.
2. Qué puede hacer el Reviewer.
3. Cómo encaja con la corrida, el latido, el presupuesto y CI.

## Decisión

### 1. Un rol es configuración, no una clase

`AgentRole` = system prompt + subconjunto de tools + una `finishTool`
opcional, cuyos argumentos son la salida estructurada del rol. El
`AgentRunner` es el mismo para todos. El presupuesto, la traza, el rechazo de
tool calls (ADR 0015) y la barandilla de `write_file` (spec 006) valen igual
para cualquier rol sin copiarlos. QA y Tech Lead van a ser dos roles más.

### 2. El Reviewer no puede escribir

Tiene `read_file`, `show_diff`, `run_tests` y `submit_review`. **No tiene
`bash` ni `write_file`.** El runner rechaza cualquier tool que no sea del rol,
aunque el proveedor la deje pasar: un rol de solo lectura no puede depender de
que el proveedor valide.

`show_diff` compara contra una copia intacta de lo sembrado
(`/opt/.seed-original`), que se hace en la siembra y vive fuera de
`/workspace`. No es una frontera: el Developer, con `bash`, podría tocarla. Lo
peor que pasa es un diff engañoso para el Reviewer, nunca un PR distinto,
porque el PR sale del export (ADR 0018/0021).

### 3. Fases dentro de la misma corrida

Developer y Reviewer corren dentro de **la misma** `agent_run`, marcados con
eventos `phase`. Así el latido, el reaper y el presupuesto de tiempo siguen
siendo uno solo, y cada rol gasta de lo que **queda** del presupuesto de la
corrida.

```
developer#1 ─▶ reviewer#1 ─┬─ approve ──────────────▶ PR
                           └─ request_changes ─▶ developer#2 ─▶ reviewer#2 ─▶ PR (con lo que diga)
```

- El Reviewer solo corre si el Developer terminó (`completed`). Revisar un
  trabajo cortado por presupuesto es gastar más en algo que no va a PR.
- Pedir cambios sin comentarios, un veredicto inventado o no llamar a
  `submit_review` cuentan como aprobado, **y quedan registrados**. El Reviewer
  filtra; no puede trabar el trabajo. *(Modificado por el
  [ADR 0024](0024-la-revision-en-prosa-no-se-pierde.md): si no llama a
  `submit_review` pero escribió una revisión, ahora cuenta como pedido de
  cambios. Y por el [ADR 0027](0027-lo-que-mostro-la-demo-de-qa.md): pedir
  cambios con resumen y sin comentarios sigue siendo pedir cambios.)*
- Con el tope de rondas, el PR se abre igual y lleva los comentarios
  pendientes. **DONE lo sigue decidiendo CI** (ADR 0007).

**Descartadas:**

- *Una corrida (`agent_runs.role`) por rol.* Es lo que proponía la spec en su
  primera versión. Pero obliga a coordinar latido, reaper y presupuesto entre
  varias corridas de un mismo ticket. Las fases dan lo mismo en la traza sin
  tocar eso.
- *Reviewer con `bash`.* Alcanza con un `npm test` para que pueda "arreglar"
  en vez de revisar, y con eso se pierde la separación escritor/verificador.
- *Que el Reviewer apruebe a DONE.* Es un LLM: opina. El veredicto que decide
  es determinístico (ADR 0007).

## Consecuencias

- Apagado por default (`REVIEW_ENABLED`). Suma tokens a cada ticket, y en el
  free tier de Groq (8.000 tokens por minuto) eso son más 429. Se prende
  cuando el eval muestra que mejora lo que llega a CI (spec 008).
- El cuerpo del PR y la consola del dashboard muestran cada ronda y sus
  comentarios.
