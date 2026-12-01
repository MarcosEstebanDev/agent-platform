# ADR 0024 — La revisión en prosa no se pierde

**Estado:** Aceptada · 2026-11-30 · Modifica [ADR 0022](0022-roles-como-configuracion.md) · [Spec 008](../specs/008-reviewer.md)

## Contexto

El ADR 0022 decidió que un Reviewer que no llama a `submit_review` cuenta
como aprobado, y queda registrado. La idea era que el Reviewer filtra pero
no puede trabar el trabajo.

La segunda mitad del eval 2 (2026-11-30: `qwen2.5-coder:7b` como Developer y
`gpt-oss-120b` como Reviewer) mostró el costo de esa regla. En 3 de las 4
revisiones sin veredicto, gpt-oss **sí** había revisado. Escribió algo así:

> **Problemas encontrados**
> 1. Exportación incorrecta: `src/slugify.js` exporta la función con nombre…
> 2. No se eliminan acentos ni la ñ…

Pero lo escribió como texto y terminó el turno sin llamar a la tool. Esas
objeciones eran correctas: `slugify` falló justamente en los tests ocultos de
acentos. Se tiraron y el trabajo siguió como aprobado. Para peor, el log del
eval imprimía `review approve`, y así el problema quedaba tapado.

## Decisión

Son dos pasos, en este orden.

### 1. Un aviso, una sola vez (en el `AgentRunner`)

Si un rol con `finishTool` termina su turno sin llamarla, y su texto tampoco
es el JSON de la salida, se le agrega un mensaje: *"Terminaste sin llamar a
submit_review… llamala ahora"*. Después sigue el mismo loop y se emite el
evento `finish_nudged`.

- Pasa **una vez** por corrida del rol. Un modelo que insiste no puede
  loopear.
- Solo si queda presupuesto de iteraciones y de tokens. El aviso no puede
  convertir un turno terminado en uno cortado por presupuesto.
- Vale para cualquier rol con `finishTool`. Hoy es solo el Reviewer, y van a
  ser QA y Tech Lead. El Developer no tiene `finishTool`, así que no cambia.

### 2. Si igual no la llama, la prosa es un pedido de cambios

Se toma `parseReview(null, prosa)`, donde prosa son los textos con los que el
Reviewer cerró cada turno: antes y después del aviso, sin la narración que
acompaña a una tool call. Si hay texto, el resultado es `request_changes` con
la prosa como un único comentario (hasta 2.000 caracteres) y `fromProse:
true`. El Developer lo recibe como cualquier pedido de cambios.

Sin texto, todo sigue como en el ADR 0022: aprobado, con `missing: true`.

El PR, la consola del dashboard y el eval muestran la diferencia. Por
ejemplo, el PR dice *"pidió cambios (revisión escrita como texto, sin
submit_review)"*.

## Consecuencias

- ✅ Las objeciones reales del Reviewer llegan al Developer.
- ✅ El aviso suele resolverlo sin heurística: el modelo entrega el veredicto
  estructurado.
- ⚠️ Una prosa que en realidad aprueba ("todo bien") pasa a pedir cambios.
  Cuesta una ronda más del Developer, nunca un PR trabado: con el tope de
  rondas el PR se abre igual y **CI decide** (ADR 0007). Que un Reviewer
  indeciso cueste una ronda es mejor que perder objeciones reales.
- ⚠️ El aviso cuesta como máximo una llamada más por ronda de revisión.

**Descartadas:**

- *Dejarlo como estaba.* El eval mostró que se pierden objeciones correctas.
- *Solo el aviso.* Si el modelo vuelve a escribir prosa, se pierde lo mismo.
- *Solo la prosa como pedido de cambios.* Funciona, pero le da al Developer
  texto libre cuando un aviso barato consigue comentarios por archivo.
- *Clasificar la prosa (¿aprueba o pide cambios?) con heurísticas o con otro
  LLM.* Es frágil y caro para un caso que el aviso ya achica, y el error que
  queda está acotado por el tope de rondas.
