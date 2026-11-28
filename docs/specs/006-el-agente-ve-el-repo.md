# Spec 006 — El agente ve el repo

**Fase:** 3b · **Estado:** Implementada

## Objetivo

Que el agente trabaje **sobre el repo destino**, no sobre un directorio vacío,
y que el PR contenga **sólo lo que el agente cambió**.

## El problema que lo origina

La verificación real de las fases 2 y 3 (2026-11-27) encontró que, en el camino
verde, el agente reescribió el `package.json` del repo de prueba de cero. No
fue descuido del modelo: el sandbox arrancaba vacío, y para el agente ese
archivo no existía. El PR pisaba el original con una versión inventada.

Dos causas distintas, y la spec ataca las dos:

1. **El agente no ve el repo.** No puede respetar lo que no conoce.
2. **El PR manda todo el workspace.** Aunque el agente viera el repo, exportar
   todo y commitearlo haría que cada PR "tocara" cada archivo.

## Comportamiento

```
preflight ──▶ start sandbox ──▶ snapshot del repo ──▶ sembrar /workspace
                                 (VcsPort, afuera)     (SandboxPort, adentro)
                                                              │
                         árbol en el prompt  ◀────────────────┤
                                                              ▼
                                                      loop del agente
                                                              │
                                                              ▼
                              exportFiles ──▶ sólo archivos nuevos o modificados
```

### 1. Snapshot

- El orquestador baja el repo con `VcsPort.fetchSnapshot(repo, ref)`: un
  tar.gz, del lado de afuera, con el PAT. **El token no entra al sandbox**
  (ADR 0010 sigue vigente).
- `ref` es la rama del ticket si ya existe (reintento por gates: el agente
  tiene que ver lo que hizo la vez anterior) y la base si no.
- El snapshot tiene techo de tamaño. Si lo supera, la corrida falla con
  `run_error` y un motivo claro: un agente trabajando sobre medio repo es el
  mismo bug con otra forma.

### 2. Siembra

- `SandboxPort.seedWorkspace(archive)` extrae el tar en `/workspace` y registra
  una **línea de base** (hash por archivo) fuera de `/workspace`.
- Devuelve la lista de archivos sembrados, podada con los mismos excludes que
  el export (`node_modules`, `.git`, `dist`, `.next`).

### 3. Prompt

- La tarea lleva un bloque con el repo, la rama y el árbol de archivos, con
  tope de entradas (si se pasa, se dice cuántas faltan).
- El system prompt suma una regla: leer un archivo antes de modificarlo y
  cambiar lo mínimo.

### 4. Guarda en `write_file`

- El loop rechaza un `write_file` sobre un archivo **sembrado** que el agente
  **no leyó** en esta corrida. El rechazo vuelve al modelo como error de tool,
  no mata la corrida (mismo criterio que ADR 0015).
- Leerlo con `read_file` o haberlo escrito antes lo habilita.
- No es una frontera de seguridad: con `bash` el agente puede escribir igual.
  Es una barandilla contra el error observado, que fue con `write_file`.

### 5. Export

- `exportFiles` omite los archivos cuyo hash coincide con la línea de base.
  El filtro corre **dentro del shell**, antes de contar presupuesto: un repo
  grande no puede consumir el techo de bytes con archivos que no cambiaron.
- Sin siembra (sandbox suelto, `npm run run`), exporta todo como antes.

### 6. Borrados ([ADR 0019](../adr/0019-los-borrados-viajan-aparte.md))

- Un archivo sembrado que ya no está en `/workspace` sale en
  `WorkspaceExport.deleted`. No consume presupuesto.
- El commit lo borra (`sha: null` en el tree) y el cuerpo del PR lo lista en
  "Archivos borrados".
- Un artefacto con solo borrados abre PR: borrar código muerto es un cambio.

## Casos

| Caso | Resultado |
|---|---|
| Repo sembrado, el agente modifica `src/a.js` y crea `test/a.test.js` | El artefacto tiene esos dos archivos, nada más |
| El agente hace `write_file` sobre `package.json` sin leerlo | Error de tool: "leelo primero"; la corrida sigue |
| El agente lee `package.json` y lo reescribe con un script más | El artefacto incluye `package.json` con los campos originales |
| Reintento por gates (el ticket ya tiene rama) | Se siembra desde la rama del ticket, no desde la base |
| El snapshot supera el techo o GitHub falla | La corrida termina en `error`, ticket en `FAILED`, motivo en `statusReason` |
| El agente borra `src/legacy.js` con `rm` | El PR lo borra y lo lista en "Archivos borrados" |
| El agente solo borra, no escribe nada | Se abre el PR igual: no es `no_artifact` |
| El agente borra `node_modules` | No aparece: lo podado nunca entró a la línea de base |
| El agente no cambia nada | Artefacto vacío → `no_artifact` (spec 003), como hoy |

## Fuera de alcance (deuda conocida)

- ~~**Borrados.**~~ Resuelto por el [ADR 0019](../adr/0019-los-borrados-viajan-aparte.md).
  Siguen afuera los renombres (salen como borrado + nuevo) y reemplazar un
  archivo por un directorio con el mismo nombre.
- **Dependencias.** El sandbox sigue sin red: `npm install` no corre. Un repo
  con dependencias necesita imagen propia o red controlada — es otra spec.
- **Repos enormes.** El techo corta; no hay clon parcial ni sparse.

## Criterio de aceptación

1. Tests del dominio y de los casos de uso cubren los casos de la tabla, con
   dobles.
2. El script de siembra y el filtro del export se prueban contra un bash real,
   sin Docker.
3. **Verificación real** contra `agent-platform-playground`: un ticket que pide
   agregar una función con su test termina en un PR cuyo diff toca sólo los
   archivos necesarios, y si toca `package.json`, conserva los campos
   originales.

## Verificación real (2026-11-28)

Contra `agent-platform-playground` con `openai/gpt-oss-120b` en Groq. El ticket
pidió `multiply(a, b)` con tests y un script `test:watch` en el `package.json`.

- La traza arranca con `workspace_seeded` desde `main`. El agente leyó
  `src/math.js`, `test/math.test.js` y `package.json` antes de escribirlos, y
  corrió `npm test` en verde.
- [PR #8](https://github.com/MarcosEstebanDev/agent-platform-playground/pull/8):
  el diff toca **sólo** `package.json`, `src/math.js` y `test/math.test.js`. En
  `package.json` cambia una línea (el script nuevo); `name`, `description` y
  `license` siguen.
- CI en verde → `DONE`. `agent_events` sin rastros del PAT (0 filas).

La barandilla de `write_file` no se disparó porque el agente leyó todo antes.
Está cubierta por los tests del loop.

### Borrados (2026-11-28, ADR 0019)

Contra el mismo repo y modelo, con `src/legacy.js` y su test agregados a `main`
como código muerto. El ticket pidió borrarlos con `rm` y correr `npm test`.

- El agente corrió `rm -f src/legacy.js test/legacy.test.js` y `npm test` en
  verde, en 7 iteraciones.
- [PR #9](https://github.com/MarcosEstebanDev/agent-platform-playground/pull/9):
  el diff tiene **sólo** los dos borrados (−5 y −7 líneas), 0 archivos
  escritos, y el cuerpo los lista en "Archivos borrados".
- `run_artifacts.deleted` guardó las dos rutas. CI en verde → `DONE`.
  `agent_events` sin rastros del PAT (0 filas).
