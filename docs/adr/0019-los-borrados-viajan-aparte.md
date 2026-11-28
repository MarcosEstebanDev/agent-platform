# ADR 0019 — Los borrados viajan como lista aparte

**Estado:** Aceptada · 2026-11-28 · Completa [ADR 0018](0018-el-sandbox-se-siembra-con-el-repo.md) · [Spec 006](../specs/006-el-agente-ve-el-repo.md)

## Contexto

Desde el ADR 0018 el export es un diff contra la línea de base de la siembra,
pero un diff con una sola dirección: trae lo nuevo y lo modificado, y lo que
el agente borra se pierde. Si el agente hace `rm src/legacy.js`, el PR no lo
borra y el que lo revisa ve un cambio incompleto sin ninguna pista. La spec 006
lo dejó como deuda conocida.

El manifest de la siembra ya tiene lo necesario: un archivo que está ahí y ya
no está en `/workspace` es un borrado. Faltaba decidir cómo viaja hasta el
commit.

## Decisión

1. **El export emite `<ruta-b64> 0 deleted` por cada archivo del manifest que
   ya no existe.** Corre dentro del shell, después del recorrido y sin tocar el
   presupuesto de bytes: un borrado no tiene contenido.
2. **`WorkspaceExport.deleted: string[]`, una lista aparte de `files`.** Se
   persiste en `run_artifacts.deleted` (`Json`, default `[]`, así las filas
   viejas siguen siendo válidas).
3. **`VcsPort.commitFiles` recibe `deletions`.** El adapter de GitHub las manda
   al tree como `{ path, sha: null }`, que es como la Git Data API saca una
   entrada del `base_tree`.
4. **Un artefacto con solo borrados abre PR.** `no_artifact` pasa a ser "ni
   archivos ni borrados".
5. **El cuerpo del PR y la consola del dashboard los cuentan y los listan.**

**Descartadas:**

- *Una marca `deleted: true` en cada `WorkspaceFile`.* Todo lo que hoy lee
  `files` (commit, cuerpo del PR, conteos) lo trata como contenido. Un
  consumidor que se olvide de filtrar commitearía un archivo vacío en vez de
  borrarlo, sin error. Con una lista aparte, olvidarse es no borrar, que se ve
  en el PR.
- *Detectar borrados del lado de Node comparando listas.* Obliga a sacar el
  manifest del container o a mandar el árbol entero. El shell ya lo tiene a
  mano.
- *Un techo de borrados.* Un `rm -rf src` del agente aparecería entero en el
  PR, que siempre lo revisa una persona. Sin un caso real que lo pida, un tope
  sería un número inventado.

## Consecuencias

- En un reintento por gates, la siembra sale de la rama del ticket y el commit
  usa esa misma rama como padre: los borrados se calculan y se aplican sobre el
  mismo árbol.
- Lo podado (`node_modules`, `.git`, `dist`, `.next`) nunca entra al manifest,
  así que borrarlo no es un cambio del PR.
- **Deuda conocida:**
  - Un renombre sale como borrado + archivo nuevo. El PR lo muestra bien, pero
    el historial de git no lo ve como un `mv`.
  - Si el agente reemplaza un archivo por un directorio con el mismo nombre, no
    se reporta como borrado y el commit probablemente falla en GitHub.
