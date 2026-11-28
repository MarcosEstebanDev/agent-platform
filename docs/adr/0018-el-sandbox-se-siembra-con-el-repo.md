# ADR 0018 — El sandbox se siembra con el repo y el export es un diff

**Estado:** Aceptada · 2026-11-28 · Refina [ADR 0010](0010-git-fuera-del-sandbox.md) · [Spec 006](../specs/006-el-agente-ve-el-repo.md)

## Contexto

El agente trabajaba en un `/workspace` vacío y el PR llevaba todo lo que
quedaba ahí. En la verificación real reescribió el `package.json` del repo de
prueba de cero, porque para él no existía. El ADR 0010 ya lo anticipaba como
costo ("el agente no puede mirar el historial"), y proponía resolverlo
"montando un repo de sólo lectura, no dándole credenciales".

Había que decidir tres cosas: cómo llega el repo al sandbox, cómo se entera el
modelo de qué hay, y cómo se separa lo que cambió de lo que ya estaba.

## Decisión

### 1. Tarball por la API, sembrado por stdin

El orquestador baja `GET /repos/{repo}/tarball/{ref}` con el PAT y lo pasa al
container por stdin (`tar -xz --strip-components=1`). El puerto lo expresa en
términos de intención: `VcsPort.fetchSnapshot` y `SandboxPort.seedWorkspace`.

**Descartadas:**

- *`git clone` dentro del sandbox.* Exige el token adentro: es justo lo que el
  ADR 0010 prohíbe.
- *Montar un clon del host como volumen.* Obliga a tener git y disco en el host
  del worker, y un bind mount de escritura deja al código no confiable
  tocando el filesystem del host.
- *Bajar archivo por archivo con la Contents API.* Una request por archivo y
  sin binarios. El tarball es una sola request y trae todo.

### 2. El árbol en el prompt, el contenido bajo demanda

La tarea lleva la lista de archivos (con tope). El contenido no: el agente lo
lee con `read_file`, que ya existe. Mandar todo el contenido en el prompt
quemaría el presupuesto de tokens en archivos que la tarea no toca; mandar
nada obliga al agente a gastar iteraciones en `ls -R` para descubrir lo básico.

### 3. Línea de base por hash, filtrada en el shell

Al sembrar se guarda `sha1sum` de cada archivo en `/tmp/.seed-manifest`, fuera
de `/workspace`. El export compara contra eso **dentro del container** y omite
lo que no cambió antes de contar bytes.

**Descartada:** diffear del lado de Node con el contenido del snapshot. Los
archivos sin cambios viajarían igual por el pipe y consumirían el techo de
bytes del export (ADR 0010): un repo mediano dejaría sin lugar al trabajo
real del agente.

### 4. Barandilla en `write_file`

El loop rechaza `write_file` sobre un archivo sembrado que el agente no leyó
en la corrida. Es determinística, barata y apunta al error observado. No es
seguridad (`bash` la saltea) y no pretende serlo.

## Consecuencias

**A favor**

- El agente ve el repo y el PR tiene sólo su diff.
- Ninguna credencial entra al sandbox; la imagen no necesita git.
- En un reintento por gates se siembra desde la rama del ticket, así que el
  agente parte de su propio trabajo anterior y no de la base.

**En contra**

- `SandboxPort` crece otra vez, con una operación que existe por cómo llega el
  código y no por lo que el agente pide.
- El manifest vive en el container: el agente podría borrarlo o editarlo. El
  peor caso es exportar de más (todo el workspace), que es el comportamiento
  anterior, no uno nuevo.
- Los borrados no viajan al PR (deuda anotada en la spec 006).
- El tarball tiene techo: un repo grande falla la corrida en vez de trabajar
  sobre una parte.
