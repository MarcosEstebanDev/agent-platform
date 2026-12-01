# ADR 0030 — Toda salida de tool tiene techo, y un turno mudo no cuenta como terminado

**Estado:** Aceptada · 2026-12-01 · Extiende el [ADR 0024](0024-la-revision-en-prosa-no-se-pierde.md) · [Spec 009](../specs/009-qa.md)

## Contexto

Los casos de eval sobre código existente (backlog #10), con `gpt-oss-20b`
como Developer, mostraron dos problemas que no dependen del modelo:

1. **Un turno mudo terminaba la corrida como `completed`.** En `legacy-mover`,
   el Developer cortó su turno sin tool calls, **sin texto** y sin haber
   cambiado nada; los tests ocultos dieron 1/4. Ese mismo día pasó lo mismo
   en el hijo `cuadruple` de una épica. Para la plataforma, un turno sin
   tool calls era "el agente terminó", aunque no hubiera dicho ni hecho nada.
2. **`bash` y `read_file` no tenían techo.** Solo `show_diff` y `run_tests`
   recortaban su salida. En el mismo caso, con Reviewer, el Developer de la
   ronda 2 recibió un **413 Request Entity Too Large** de Groq: el transcript
   creció más de lo que el proveedor acepta. El modelo usa comandos como
   `ls -R`, que entra a `node_modules`.

## Decisión

1. **Aviso por turno mudo.** Si un rol **sin `finishTool`** (el Developer)
   termina su turno sin tool calls y sin texto, recibe **un** aviso: *"si la
   tarea está hecha, decí qué hiciste; si no, seguí con tool calls"*. Queda
   el evento `silence_nudged`. Pasa una vez por corrida del rol y solo si
   queda presupuesto, igual que el aviso del ADR 0024. Los roles con
   `finishTool` ya tienen ese aviso: no se suman dos.
2. **Techo para `bash`:** 8.000 caracteres para stdout y otros tantos para
   stderr, con **las dos puntas** (qué corrió y cómo terminó) y cuántos
   caracteres se cortaron.
3. **Techo para `read_file`:** 40.000 caracteres. Es más alto porque el
   agente necesita archivos enteros para reescribirlos. Si corta, se lo dice
   y le pide que no lo reescriba entero con `write_file`, sino que lea por
   partes con `bash`.

## Consecuencias

- ✅ Un Developer que corta mudo tiene una oportunidad más antes de que la
  corrida termine sin cambios.
- ✅ Un comando ruidoso ya no puede tirar abajo la corrida por tamaño, ni
  quemar el presupuesto de tokens en una sola respuesta.
- ⚠️ Un archivo de más de 40.000 caracteres llega cortado. Si el modelo
  ignora el aviso y lo reescribe entero, pierde contenido. La barandilla de
  `write_file` (spec 006) no lo frena, porque el archivo ya fue "leído".
- ⚠️ El aviso por silencio cuesta como máximo una llamada más por corrida.

**Descartadas:**

- *Que un turno mudo sea un error de la corrida.* Algunos modelos cierran
  así después de un trabajo bien hecho. Un aviso no cuesta casi nada y no
  descarta ese trabajo.
- *Mismo techo de 8.000 para `read_file`.* Cortaría archivos comunes, como un
  `package-lock.json` chico o un módulo de 300 líneas, y el agente los
  reescribiría incompletos.
- *Techo por tokens en vez de caracteres.* Necesita el tokenizer de cada
  proveedor; los caracteres son una cota simple y suficiente.
