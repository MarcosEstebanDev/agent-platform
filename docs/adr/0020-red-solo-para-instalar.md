# ADR 0020 — Red solo para instalar, cortada antes del agente

**Estado:** Aceptada · 2026-11-28 · Refina [ADR 0003](0003-sandbox-como-unica-frontera.md) · [Spec 007](../specs/007-dependencias-sin-red.md)

## Contexto

El ADR 0003 dejó el sandbox con `--network none` y anotó el costo: sin red,
`npm install` no corre, y la única salida era `SANDBOX_NETWORK=bridge`, que
"levanta el techo de seguridad". Desde la spec 006 el agente trabaja sobre
el repo real, y un repo con dependencias no pasa sus propios tests sin
`node_modules`.

Prender `bridge` resuelve eso, pero deja internet abierto toda la corrida
mientras se ejecuta código que escribió un modelo. El token no está adentro
(ADR 0010), pero el código del repo sí, y el repo puede ser privado.

Lo que hace falta tiene forma de embudo: red para bajar lo que dice el
lockfile, y nada más.

## Decisión

1. **El container nace con red solo si va a instalar.** Si `SANDBOX_NETWORK=none`
   y `SANDBOX_INSTALL=lockfile` (el default del worker), arranca en `bridge`.
2. **`SandboxPort.installDependencies()` va después de sembrar y antes del
   agente.** Si hay `package-lock.json`, corre
   `npm ci --ignore-scripts --no-audit --no-fund`. Si no hay, no instala.
3. **La red se corta en un `finally` y se verifica.** `docker network
   disconnect`, y después `docker inspect` tiene que dar cero redes. Si da
   otra cosa, el método lanza, la corrida falla con `run_error` y el LLM no
   se llama nunca.
4. **El adapter falla cerrado.** Mientras el container tiene la red del install,
   `exec`, `writeFile` y `readFile` (lo que usa el agente) lanzan. Un caller
   que se olvide de instalar no le da red al agente: no le da nada.
5. **Un `npm ci` fallido no corta la corrida.** Se registra con la cola de la
   salida, se le avisa al agente, y los gates deciden. Puede que la tarea no
   necesite las dependencias.
6. **El agente sabe en qué entorno está.** La tarea le dice si las
   dependencias están instaladas y que no tiene red, para que no gaste
   iteraciones en un `npm install` que va a tardar hasta el timeout.

**Descartadas:**

- *`bridge` toda la corrida.* Es lo que había. El código del modelo tiene
  salida a internet: puede mandar el repo afuera o bajar cualquier cosa.
- *Una imagen con las dependencias de cada repo.* Una imagen por repo y por
  versión del lockfile, con un pipeline para construirlas. Es caro y queda
  vieja con el primer bump.
- *Un proxy que solo deje pasar el registry.* Es lo más fino y permitiría que
  el agente sume dependencias. También es otra pieza de infraestructura que
  operar y asegurar. Queda como evolución si aparece ese caso.
- *Instalar con scripts.* Los `postinstall` de terceros correrían en el único
  momento con red. Es el vector clásico de supply chain. Si un repo los
  necesita, es una decisión explícita, no un default.
- *Instalar en un container aparte y copiar `node_modules`.* Dos containers por
  corrida y un `node_modules` viajando por stdin. El corte de red sobre el
  mismo container da la misma garantía con menos movimiento.

## Consecuencias

- El install cuenta contra el presupuesto de tiempo de la corrida: el reloj
  arranca antes del container (spec 002) y no se lo excluye.
- `node_modules` ya estaba podado del manifest y del export (ADR 0018): no
  viaja al PR.
- Un sandbox suelto (`npm run run`) no instala por default: no tiene repo.
- La garantía se prueba contra Docker real (`npm run test:docker`): después
  del install, un `fetch` desde el container falla, y la misma sonda sale 0
  con red.
- **Deuda conocida:**
  - El agente no puede sumar dependencias nuevas durante la corrida.
  - Sin cache entre corridas: cada una baja todo de nuevo.
  - Solo npm con `package-lock.json`. Quedan afuera pnpm, yarn y pip.
