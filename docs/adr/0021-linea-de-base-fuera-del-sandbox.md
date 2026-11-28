# ADR 0021 — La línea de base vive fuera del sandbox y el export mira ctime

**Estado:** Aceptada · 2026-11-28 · Refina [ADR 0018](0018-el-sandbox-se-siembra-con-el-repo.md) y [ADR 0019](0019-los-borrados-viajan-aparte.md)

## Contexto

El code review de la cadena de PRs #1 a #6 encontró tres problemas en el export
diferencial del ADR 0018:

1. **El manifest estaba al alcance del agente.** Vivía en `/tmp/.seed-manifest`,
   adentro del container. Un `rm -rf /tmp/*`, algo que los modelos hacen para
   "limpiar", hacía que el export mandara el repo entero como nuevo y sin un
   solo borrado.
2. **Era caro.** Lanzaba cuatro o cinco procesos por archivo del repo, más un
   `grep` del manifest entero por archivo. Medido contra Docker: **48,8 s con
   8.000 archivos**, y todo bajo el timeout de un comando del agente (120 s).
   Un repo mediano terminaba en `no_artifact` con el trabajo hecho.
3. **Perdía el bit de ejecución.** Todo se commiteaba como `100644`. Un script
   que el agente editaba llegaba al PR sin `+x`.

## Decisión

1. **La línea de base vuelve al orquestador.** La siembra emite
   `<sha1><modo> <ruta>\0` por archivo y la hora de la siembra. `DockerSandbox`
   la guarda en memoria, como bytes exactos, y en el export la manda por stdin.
   Adentro del container no queda nada que el agente pueda tocar.
2. **El export solo mira lo que cambió desde la siembra.** `find -newerct
   @<hora>` trae los archivos con ctime posterior, y solo esos se hashean y se
   comparan. El ctime no se puede falsear sin privilegios: `touch -d` cambia el
   mtime pero no el ctime, y un `chmod` también lo actualiza. Un archivo
   reescrito con el mismo contenido se descarta por hash.
3. **La siembra hashea todo en una sola pasada:** `xargs -0 sha1sum -z`.
4. **Los borrados se detectan sin procesos por archivo:** la base es un array
   asociativo de bash indexado por ruta, y el chequeo es `[ -e ]`, que es un
   builtin.
5. **El modo viaja con el archivo.** Va pegado al hash (`x` o `-`), así un
   `chmod +x` cuenta como cambio. `WorkspaceFile.executable` llega hasta el
   commit como `100755`.
6. **La siembra y el export tienen su propio techo** (`workspaceTimeoutMs`,
   5 min). Ya no usan el timeout de un comando del agente. `pipe()` también
   tiene timeout: antes un `docker exec` colgado bloqueaba la corrida para
   siempre.

**Descartadas:**

- *Dejar el manifest adentro con `chmod 0400` o dueño root.* El agente corre
  como root en el container, así que no lo protege.
- *Hacer el export en Node dentro del container.* Funcionaría, pero ata el
  sandbox a una imagen con Node. Bash y coreutils están en cualquier imagen.
- *Comparar por mtime.* El agente lo puede cambiar con `touch -d`.

## Medición (Docker real, `node:22-bookworm-slim`)

| Repo | Antes | Después |
|---|---|---|
| 8.000 archivos, export | 48,8 s | 0,3 s |
| 30.000 archivos, siembra / export | — (pasaba el techo) | 3,3 s / 1,0 s |

Queda en `npm run test:docker` (`docker.workspace.it.ts`), con techos que
fallan si vuelve el costo por archivo.

## Consecuencias

- Un sandbox que se reinicia pierde la línea de base. Hoy un sandbox vive lo
  que dura una corrida, así que no pasa.
- **Deuda conocida:**
  - Si el reloj del container salta hacia atrás durante la corrida, un cambio
    podría quedar con ctime anterior a la siembra. No pasa con el reloj del
    host.
