# ADR 0015 — Un tool call rechazado por el proveedor no mata la corrida

**Estado:** Aceptada · 2026-11-27

## Contexto

En la verificación real del camino rojo (spec 004), los dos tickets que
debían llegar a `gates_exhausted` murieron antes. En los dos casos, el
reintento con feedback de CI falló en la **primera** llamada al LLM:

```
400 {"error":{"code":"tool_use_failed",
     "message":"Failed to parse tool call arguments as JSON", ...}}
400 {"error":{"code":"tool_use_failed",
     "message":"Tool call validation failed: attempted to call tool 'exec'
                which was not in request.tools"}}
```

Groq valida los tool calls del lado del servidor y, si el modelo
(`gpt-oss-120b`) genera JSON roto o inventa una tool, rechaza la respuesta
entera con un 400. El adapter lo convertía en una excepción genérica, el
loop la propagaba, la corrida terminaba en `error` y el ticket en `FAILED`.

Pero esto no es una falla del proveedor: es **el modelo equivocándose**,
igual que cuando corre un comando que da exit 1. Y el loop ya tiene una regla
para eso: los errores de tool se le devuelven al modelo como texto para que
corrija ([agent-runner.ts](../../src/domain/agent-runner.ts), `executeTool`).
El rechazo del proveedor se escapaba de esa regla solo porque ocurre un paso
antes, en el servidor.

## Decisión

- El puerto define **`LlmToolCallRejectedError`**: el proveedor rechazó un
  tool call mal generado.
- El adapter OpenAI-compatible la lanza **solo** ante un 400 con
  `error.code === "tool_use_failed"`. Cualquier otro 400 (un request mal
  armado por nosotros), 429 o 5xx sigue siendo un error de verdad.
- El loop la atrapa, emite el evento `tool_call_rejected` a la traza, agrega
  un mensaje `user` con el motivo y la lista de tools que existen, y sigue.
- **El rechazo consume la iteración.** Un modelo que insiste en el mismo
  error termina en `max_iterations` dentro del presupuesto, no en un loop.
- El motivo se recorta a 500 caracteres, porque el proveedor puede devolver
  la generación entera en `failed_generation`.

Se agrega además (mismo cambio) que una corrida que no completa **pisa
`statusReason`** con `run_error: <detalle>` o el presupuesto agotado. Antes,
un reintento por gates que moría por el LLM quedaba en `FAILED` mostrando
`checks_failed`, el motivo del rechazo anterior.

## Consecuencias

- ✅ Un error puntual del modelo ya no tira a la basura el trabajo del ticket
  ni los intentos de gates acumulados.
- ✅ La traza muestra cada rechazo (`⚠ tool call rechazado…` en el
  dashboard): si un modelo se equivoca seguido, se ve.
- ⚠️ El rechazo no trae `usage`, así que esos tokens no cuentan en el
  presupuesto de tokens. Los acotan el de iteraciones y el de tiempo.
- ⚠️ El criterio depende de un código de Groq. Otro proveedor que rechace
  tool calls con otro formato va a seguir siendo fatal hasta que su adapter
  lo traduzca: es responsabilidad del adapter, no del loop.

## Adenda (2026-11-28)

Groq con `gpt-oss-120b` también responde `400 code: "output_parse_failed"`
cuando el modelo escribe prosa donde iba un tool call. Es el mismo caso
(el modelo generó algo inválido, el request estaba bien) y se trata igual:
vuelve al modelo como error de tool, ahora con lo que escribió
(`failed_generation`, recortado) para que sepa qué corregir.

En el mismo adapter, un `429` que pide esperar hasta 20 s
(`retry-after` o el "try again in 8.25s" del cuerpo) se espera y se
reintenta **una** vez antes de pasarle la posta al respaldo (ADR 0017).
