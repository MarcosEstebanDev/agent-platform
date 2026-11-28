# Spec 007 — Dependencias sin darle red al agente

**Fase:** 3c · **Estado:** Implementada · [ADR 0020](../adr/0020-red-solo-para-instalar.md)

## Objetivo

Que el agente trabaje sobre un repo **con dependencias instaladas**, sin que
el código que escribe tenga salida a internet.

## Comportamiento

```
start (bridge) ─▶ seed ─▶ ¿package-lock.json? ─sí─▶ npm ci --ignore-scripts ─┐
                                  │                                          │
                                  no                                         │
                                  ▼                                          ▼
                       docker network disconnect ◀───────────────────────────┘
                                  │
                       docker inspect: ¿0 redes? ─no─▶ run_error, el LLM no se llama
                                  │ sí
                                  ▼
                   evento dependencies_installed ─▶ prompt ─▶ loop del agente (sin red)
```

- `SANDBOX_INSTALL=lockfile` (default del worker) u `off`.
  `SANDBOX_INSTALL_TIMEOUT_MS` es el techo de `npm ci` (default 5 min).
- Con `SANDBOX_NETWORK=bridge` explícito se instala igual, pero no se corta
  nada: es el modo inseguro de siempre, y el agente no recibe el aviso de "sin red".

## Casos

| Caso | Resultado |
|---|---|
| Repo con `package-lock.json` | `npm ci`, red cortada, el agente ve "dependencias instaladas, sin red" |
| Repo sin lockfile | No instala, red cortada, el agente ve "sin red" |
| `npm ci` falla | Evento `failed` con la cola de la salida, la corrida sigue, deciden los gates |
| No se puede cortar la red | `run_error`, ticket `FAILED`, el LLM no se llama |
| Alguien ejecuta en el sandbox antes del install | El adapter lanza: falla cerrado |
| `postinstall` de una dependencia | No corre (`--ignore-scripts`) |

## Fuera de alcance (deuda conocida)

- Agregar dependencias durante la corrida (pediría un proxy del registry).
- Cache de paquetes entre corridas.
- pnpm, yarn y pip.

## Criterio de aceptación

1. Casos de uso y prompt cubiertos con dobles.
2. **Contra Docker real** (`npm run test:docker`): instala `is-odd` desde un
   lockfile, `require` anda, y después un `fetch` desde el container falla.
   La sonda se calibró: con red sale 0.
3. **Verificación real** contra `agent-platform-playground` con una
   devDependency: un ticket que la usa en un test termina en `DONE`.

## Verificación real (2026-11-28)

Contra `agent-platform-playground` con `openai/gpt-oss-120b` en Groq, con
`is-odd@3.0.1` y su `package-lock.json` en `main`, y con CI haciendo
`npm ci --ignore-scripts`. El ticket pidió `isEven(n)` usando `is-odd`, con
tests.

- La traza: `workspace_seeded` → `dependencies_installed` (`installed`,
  `offline: true`, 1,6 s). Recién después aparece la primera tool call del
  agente.
- El agente leyó el repo, escribió los dos archivos y corrió `npm test` en
  verde. **No intentó `npm install`**: el aviso del prompt alcanzó.
- [PR #10](https://github.com/MarcosEstebanDev/agent-platform-playground/pull/10):
  el diff toca **sólo** `src/parity.js` y `test/parity.test.js`. Ni
  `node_modules` ni el lockfile.
- CI en verde → `DONE`. `agent_events` sin rastros del PAT (0 filas).
