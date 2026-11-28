# ADR 0017 — Un LLM local de respaldo cuando el principal no está disponible

**Estado:** Aceptada · 2026-11-27 · Se apoya en [ADR 0002](0002-proveedor-de-llm-agnostico.md)

## Contexto

Durante la verificación real, un ticket murió por un **429** de Groq: muchas
corridas seguidas agotaron el límite de tokens por minuto del free tier. El
error es transitorio, pero el loop lo trataba como fatal y el ticket quedaba
en `FAILED` con todo su trabajo perdido.

Ollama ya corre en la máquina de desarrollo y el adapter OpenAI-compatible
le habla sin cambios. Probado como **único** LLM, `qwen2.5:3b` no alcanzó: en
3 intentos no logró un import ESM correcto y el ticket terminó en
`gates_exhausted`. Como reemplazo no sirve. Como red de seguridad, para que
un 429 no tire el ticket a la basura, sí.

## Decisión

**`FallbackLlmAdapter`: dos `LlmPort` detrás de uno.**

- El adapter OpenAI-compatible distingue ahora **`LlmUnavailableError`**:
  429, 5xx o sin respuesta. Es lo único que dispara el respaldo.
- Una key inválida, un modelo inexistente o un tool call rechazado
  ([ADR 0015](0015-tool-calls-rechazados-no-son-fatales.md)) **no** caen al
  respaldo. Otro proveedor no los arregla, y taparlos escondería la falla.
- Después de una falla, el principal queda **en pausa** (`LLM_FALLBACK_COOLDOWN_MS`,
  60 s por defecto) y contesta el respaldo. Volver a pegarle en cada
  iteración a un proveedor que acaba de decir 429 suma latencia y, en algunos
  proveedores, alarga el castigo.
- Si el respaldo también falla, el error que se propaga es el suyo.
- Es **opcional**: sin `LLM_FALLBACK_MODEL` el worker usa solo el principal,
  como antes.
- El loop del agente no se entera: sigue hablando con un `LlmPort`. El worker
  deja constancia en su log (`[llm] … sigue qwen2.5-coder:7b`).

Modelo de respaldo recomendado: **`qwen2.5-coder:7b`**, entrenado para código
y tool calls, y que en 16 GB de RAM corre en CPU.

## Consecuencias

- ✅ Un rate limit ya no mata tickets: la corrida sigue, más lenta.
- ✅ Hexagonal puro: un adapter que compone dos adapters, sin tocar el
  dominio ni los casos de uso.
- ⚠️ Una misma corrida puede mezclar dos modelos. El transcript es el mismo
  formato, así que funciona, pero la calidad de esas iteraciones es la del
  modelo local.
- ⚠️ `agent_runs.model` dice `principal (respaldo: X)`, no cuál contestó cada
  iteración. Si hace falta saberlo, el próximo paso es un evento en la traza.
- ⚠️ **Verificado el 2026-11-27/28:** el respaldo toma la posta (principal
  caído → `[llm] … sigue qwen2.5-coder:7b`). Ese modelo en Ollama devuelve los
  tool calls **como texto** (`{"name": "write_file", ...}` en `content`, a veces
  varios seguidos, uno por línea), así que el adapter los reconoce
  (`parseTextToolCalls`). Es conservador: todo el contenido tiene que ser
  tool calls de tools ofrecidas, o sigue siendo texto. Con eso, qwen-coder 7B
  abrió un PR real (#7 del repo de prueba). En el reintento, en cambio,
  respondió con un plan en prosa sin actuar, y la corrida cerró vacía. Como
  respaldo de emergencia sirve; como agente principal, no todavía.
- ⚠️ En una máquina sin GPU soportada (como una RX 570), el respaldo corre en
  CPU: segundos o minutos por iteración en vez de milisegundos.
