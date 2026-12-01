# ADR 0029 — Cada janitor barre solo los sandboxes de su instancia

**Estado:** Aceptada · 2026-12-01 · Corrige el [ADR 0011](0011-identidad-del-container.md) · Lo hizo necesario el [ADR 0025](0025-worker-local-contra-railway.md)

## Contexto

El ADR 0011 le dio identidad a cada container: el label
`agent-platform.run=<runId>`. El janitor lista los containers con ese label
y destruye los que **su base** no tiene como corrida abierta.

Eso asumía, sin decirlo, que hay **un Docker por base**. El ADR 0025 rompió
esa suposición: en la PC de Marcos corren dos workers sobre el mismo Docker,
uno contra la base local y otro contra la de Railway. En la demo de la
fase 4c (2026-12-01), el janitor del worker de Railway vio el sandbox de
`esCuadrado`, no encontró la corrida `8064896e` en su base y lo destruyó
mientras el agente trabajaba. El hijo terminó en FAILED con *"No such
container"*. Antes había pasado lo mismo con otras 3 corridas.

## Decisión

Cada container lleva un segundo label, `agent-platform.instance=<id>`, y el
janitor filtra por los dos.

- El `id` sale de la base a la que apunta el worker: un hash de host, puerto
  y nombre de la base. **Nunca incluye la contraseña**, porque cualquiera con
  acceso a Docker puede leer el label. Dos workers contra la misma base son
  la misma instancia y pueden barrerse entre sí, que es lo correcto.
- `SANDBOX_INSTANCE` lo pisa, para nombrarlo a mano.
- El worker muestra su instancia al arrancar.

Verificado contra Docker real: un sandbox de la instancia A aparece para el
janitor de A y no para el de B.

## Consecuencias

- ✅ Dos workers con bases distintas pueden compartir un Docker sin
  destruirse los sandboxes.
- ⚠️ **Los containers creados antes de este cambio no tienen el label** y
  ningún janitor los barre. Si quedó alguno de un worker que murió antes de
  actualizar, se borra a mano (`docker ps --filter label=agent-platform.run`).
- ⚠️ Si se cambia la URL de la base (otro host o puerto para la misma base),
  cambia la instancia, y los sandboxes vivos de antes quedan fuera del
  barrido hasta que se borran a mano.

**Descartadas:**

- *Que el janitor no destruya lo que no encuentra en su base.* Entonces nunca
  limpiaría un container cuya corrida se borró, que es parte de lo que el
  ADR 0011 quería cubrir.
- *Un Docker por worker* (un contexto de Docker distinto para cada uno).
  Funciona, pero lleva la corrección al entorno, no al código: el próximo que
  levante dos workers vuelve a tropezar.
- *El id de instancia en el nombre del container.* El janitor filtra por
  label; un nombre no se filtra con la misma precisión.
