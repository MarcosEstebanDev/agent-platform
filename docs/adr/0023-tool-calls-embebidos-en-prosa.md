# ADR 0023 — Tool calls embebidos en prosa

**Estado:** Aceptada · 2026-11-28 · Modifica [ADR 0017](0017-respaldo-local-del-llm.md)

## Contexto

El ADR 0017 empezó a leer tool calls escritos como texto, pero con una regla
conservadora: **todo** el mensaje tenía que ser el JSON. Un texto que
mencionara un JSON seguía siendo texto, para no ejecutar algo que el modelo
solo describió.

El eval 2 de la spec 008 corrió `qwen2.5-coder:7b` (el respaldo local) como
Developer: **0/6**, y ninguno por falta de capacidad. qwen responde así:

> Voy a agregar la función `divide(a, b)`… Primero, voy a crear la función.
> `{"name": "write_file", "arguments": {"path": "…", "content": "…"}}`

Con la regla estricta, eso es texto: el agente "termina" sin haber escrito
nada. **El respaldo del ADR 0017, en la práctica, no hacía nada.**

## Decisión

Si el camino estricto no encuentra nada, se buscan objetos JSON **embebidos**
en el texto. Cada uno se acepta solo si:

1. parsea **completo** como JSON (un bloque de código JS con llaves no parsea);
2. tiene `name` con una tool **ofrecida** y `arguments` objeto;
3. ningún otro objeto del mensaje tiene forma de tool call con una tool **no**
   ofrecida. Si alguno la tiene, el modelo está confundido sobre lo que puede
   hacer y no se ejecuta nada del mensaje. Es el mismo criterio que el camino
   estricto.

Se mantiene lo conservador en lo que importa: `{"name": "bash"}` sin
argumentos, un JSON a medias o una tool inventada siguen sin ejecutarse.

**Descartadas:**

- *Dejarlo como estaba.* El respaldo local no sirve, y es justo lo que
  contesta cuando se agota la cuota del proveedor principal.
- *Pedirle al modelo que corrija el formato (un turno más).* Cuesta un turno
  por cada tool call, y un 7B no corrige el formato de manera confiable.
- *Aceptar cualquier `{...}` que nombre una tool, aunque no parsee.* Ejecutar
  argumentos reconstruidos a mano es la forma de ejecutar algo que el modelo
  no pidió.

## Consecuencias

- Riesgo aceptado: un modelo que *describe* una tool call válida completa en
  prosa ("haría `{"name": "bash", "arguments": {"command": "ls"}}`") la
  ejecuta. Dentro del sandbox, sin red y sin credenciales (ADR 0003, 0010), el
  peor caso es una acción que el agente igual podía hacer.
- El test que fijaba la regla vieja ("objetos seguidos con texto suelto en el
  medio siguen siendo texto") cambia de expectativa y queda referenciado acá.
