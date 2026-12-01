# ADR 0032 — El costo se calcula por modelo, a precio de lista

**Estado:** Aceptada · 2026-12-01 · Backlog #20 · [Negocio](../NEGOCIO.md)

## Contexto

"¿Cuánto cuesta cada ticket?" es lo primero que pregunta quien paga
([NEGOCIO.md](../NEGOCIO.md)). Cada corrida guardaba un total de tokens y,
como modelo, un texto como `openai/gpt-oss-120b (respaldo: qwen2.5-coder:7b)`.
Con eso no se puede costear bien:

- con respaldos (ADR 0017), parte de los tokens los gasta otro modelo, que
  puede ser local y gratis;
- con roles con modelo propio (`REVIEW_LLM_*`, `QA_LLM_*`, `TECH_LEAD_LLM_*`),
  una misma corrida usa varios modelos.

## Decisión

1. **Cada respuesta del LLM dice qué modelo contestó** (`LlmResponse.model`).
   La cadena de respaldos ya devolvía tal cual la respuesta del que
   contestó, así que alcanza con que el adapter base la etiquete.
2. **La corrida guarda el uso por modelo** (`agent_runs.usage_by_model`,
   JSON), sumado entre todos los roles de la corrida.
3. **Precio de lista, en USD por millón de tokens**, con defaults fechados
   (Groq, leídos el 2026-12-01 en su página de modelos) y modelos locales a
   0. `LLM_PRICES` los pisa o agrega. Se usa el precio de lista aunque la
   demo use el free tier, porque es lo que pagaría un cliente con su key.
4. **Corridas viejas, sin desglose:** se costean con su modelo principal y
   quedan marcadas como **estimadas** (`≈` en el dashboard). Un modelo sin
   precio no suma y se avisa (`unpriced`), en vez de inventar un número.
5. **Costo por corrida, por ticket, por épica (con sus hijos) y por mes**:
   `GET /tickets/:id/cost` y `GET /costs?month=YYYY-MM`, y en el dashboard.

Verificado el 2026-12-01: una corrida nueva guardó
`{"qwen/qwen3.8-27b": {input: 4118, output: 221}}` y costó US$0,00418 sin
estimar. La épica *geometría encadenada* completa (4 planes y 3 hijos) costó
≈ US$0,03 a precio de lista.

## Consecuencias

- ✅ Existe la métrica "costo por ticket" del caso de negocio, y es exacta
  para todas las corridas desde este cambio.
- ✅ Muestra el valor de los respaldos locales: lo que contesta Ollama no
  suma costo.
- ⚠️ **Los precios cambian.** Los defaults quedan viejos; hay que
  revisarlos o configurarlos en `LLM_PRICES`.
- ⚠️ No contempla descuentos por caché ni batch del proveedor: el costo real
  puede ser menor que el de lista.

**Descartadas:**

- *Costear con el total y el modelo principal.* Es lo que hacía falta
  arreglar: le cobra al cliente tokens de un modelo local como si fueran del
  pago.
- *Pedirle el costo al proveedor.* No todos lo exponen, y la plataforma no
  depende de un proveedor (ADR 0017).
- *Guardar el costo en USD en la corrida.* El precio es un dato que cambia;
  se guardan los tokens y el costo se calcula con los precios vigentes.
