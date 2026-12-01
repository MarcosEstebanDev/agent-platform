# Spec 008 — Reviewer antes del PR

**Fase:** 4a · **Estado:** Implementada · [ADR 0022](../adr/0022-roles-como-configuracion.md)

## Objetivo

Que un segundo agente, **que no escribió el cambio**, lo revise contra la
tarea antes de gastar un ciclo de CI. Si encuentra que falta algo, se lo
devuelve al Developer.

## Comportamiento

1. El Developer termina (`completed`).
2. Se exporta el workspace (sin destruirlo) para saber qué cambió.
3. El Reviewer recibe la tarea y la lista de archivos cambiados y borrados.
   Revisa con `show_diff`, `read_file` y `run_tests`, y entrega
   `submit_review { verdict, summary, comments[] }`.
4. `approve` → PR. `request_changes` → el Developer corre otra vez, sobre el
   mismo workspace, con los comentarios agregados a la tarea.
5. Hasta `REVIEW_MAX_ROUNDS` (default 2). Después, PR con lo que haya y con
   los comentarios pendientes en el cuerpo.

## Casos

| Caso | Resultado |
|---|---|
| Reviewer aprueba | PR, con "Revisión: Ronda 1: aprobado" en el cuerpo |
| Reviewer pide cambios | Developer ronda 2 con los comentarios, Reviewer ronda 2 |
| Tope de rondas con cambios pendientes | PR igual, comentarios en el cuerpo; CI decide |
| Reviewer no llama a `submit_review` | Cuenta como aprobado, evento `review` con `missing` (ADR 0024: si escribió prosa, pide cambios) |
| Reviewer pide cambios con resumen y sin comentarios | Sigue siendo pedir cambios; el resumen va al Developer (ADR 0027) |
| Reviewer pide cambios sin resumen ni comentarios | Cuenta como aprobado |
| Developer cortado por presupuesto | No hay review |
| Reviewer pide `bash` | No se ejecuta: error de tool |
| `REVIEW_ENABLED` apagado | La corrida de siempre, sin fases |

## Eval

"Pasa CI al primer intento" **no sirve como métrica**: el CI del playground
corre los tests que escribió el mismo agente, y esos casi siempre pasan. Lo
que mide si el Reviewer agarra lo que el Developer se salteó son **tests de
aceptación ocultos**: el agente no los ve, y el eval los corre sobre la rama
del PR.

`npm run eval:review` corre cada ticket de `eval/review/` dos veces, con y sin
Reviewer. Por cada corrida reporta:

- si pasan los tests ocultos,
- tokens,
- duración,
- rondas de revisión.

**Criterio:** el Reviewer se prende por default si mejora la tasa de tests
ocultos sin más que duplicar los tokens.

## Resultado del eval (2026-11-28)

`openai/gpt-oss-120b` en Groq, una corrida por caso y modo. Detalle en
[eval/review/RESULTS.md](../../eval/review/RESULTS.md).

| | Sin Reviewer | Con Reviewer |
|---|---|---|
| Pasan los tests ocultos | 5/5 | 5/5 |
| Tokens | 59.490 | 89.868 (+51 %) |
| Tiempo | 275 s | 499 s (+81 %) |

- `slugify` no corrió: se agotó la cuota diaria de Groq (200.000 tokens). El
  eval es reanudable y lo retoma al día siguiente.
- El Reviewer **aprobó las 5 veces**: el Developer ya cumplía todos los
  requisitos, incluidos los casos borde.

**Decisión: `REVIEW_ENABLED` queda apagado por default.** Con este modelo y
estos casos, el Reviewer no cambia el resultado y cuesta la mitad más.

**Lo que el eval no muestra:** que el Reviewer no sirva. Muestra que este
conjunto es fácil para `gpt-oss-120b`. Para medir su valor hacen falta casos
donde el Developer falle: tareas más largas, o un Developer más chico (por
ejemplo `qwen2.5-coder:7b` local) revisado por uno más grande. Ese es el
próximo eval.

## Eval 2: Developer chico (2026-11-28, primera mitad)

Perfil `qwen-dev`: `qwen2.5-coder:7b` local como Developer, sin Reviewer.
Detalle en [eval/review/RESULTS-qwen-dev.md](../../eval/review/RESULTS-qwen-dev.md).

| Parser | Pasan los tests ocultos | Tokens | Qué pasó |
|---|---|---|---|
| Estricto (ADR 0017) | 0/6 | 7.594 | Nunca actuó: la tool call venía en medio de prosa |
| Embebido (ADR 0023) | 0/6 | 21.737 | Actúa y crea archivos, pero sin `export`, en CommonJS, o deja el código en un bloque de texto sin escribirlo |

**Lectura:** el ADR 0023 arregló el formato (el respaldo ahora trabaja), pero
un 7B no alcanza como Developer autónomo: falla en requisitos explícitos de
la tarea ("exportá..."). Es justo lo que un Reviewer grande debería agarrar:
la segunda mitad (qwen + Reviewer `gpt-oss`) corre cuando vuelva la cuota de
Groq. Y refuerza que el primer respaldo sea un proveedor con un modelo
grande, con Ollama como último nivel.

## Eval 2: segunda mitad, Developer chico + Reviewer grande (2026-11-30)

Perfil `qwen-dev`: `qwen2.5-coder:7b` como Developer y `gpt-oss-120b` (Groq)
como Reviewer. Detalle en [eval/review/RESULTS-qwen-dev.md](../../eval/review/RESULTS-qwen-dev.md).

| | Sin Reviewer | Con Reviewer, antes del ADR 0024 | Con Reviewer, con ADR 0024 |
|---|---|---|---|
| Pasan los tests ocultos | 0/6 | 1/6 (`clamp`) | 0/6 |
| Tokens | 21.737 | 80.929 | 101.966 |

- **Bug encontrado:** en 3 de 4 revisiones sin veredicto, gpt-oss había
  revisado bien, pero en prosa y sin llamar a `submit_review`. Sus objeciones
  se tiraban y el trabajo seguía como aprobado. El ✅ de `clamp` fue así: el
  Reviewer escribió *"Problemas detectados"* y contó como aprobación. Lo
  arregla el [ADR 0024](../adr/0024-la-revision-en-prosa-no-se-pierde.md).
- **Con el fix** (re-corridos `clamp` y `slugify`), el aviso funcionó: gpt-oss
  entregó `request_changes` estructurado con los problemas correctos. Igual
  qwen no los supo corregir en la ronda 2, y `clamp` no repitió el pase de
  suerte.
- `average` y `palindrome`: qwen deja el código en un bloque de texto y no lo
  escribe, el diff queda vacío y el Reviewer ni corre.
- La tabla de RESULTS mezcla corridas: `divide`, `duration`, `average` y
  `palindrome` son de antes del fix (estos dos últimos no llegan al Reviewer).

**Decisión: `REVIEW_ENABLED` sigue apagado por default.** El Reviewer detecta
bien los problemas, pero **no rescata a un Developer débil**: el cuello de
botella es que el 7B no actúa o no sabe corregir lo que le piden. Con un
Developer grande (eval 1) aprueba siempre y suma un 50 % de costo. Para la
fase 4b (QA), el eval se mide con `gpt-oss` como Developer y casos más
difíciles, no con qwen.
