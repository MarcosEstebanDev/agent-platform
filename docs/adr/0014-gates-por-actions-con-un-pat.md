# ADR 0014 — Con un PAT, los gates se leen de GitHub Actions

**Estado:** Aceptada · 2026-11-27 · Ajusta el adapter de [ADR 0013](0013-el-veredicto-de-los-gates-vive-en-el-dominio.md)

## Contexto

La [spec 004](../specs/004-gates-de-calidad.md) y el README pedían un PAT
fine-grained con *Checks: Read-only*, y `GitHubRestAdapter.fetchChecks` leía
`GET /repos/{repo}/commits/{sha}/check-runs`.

La verificación real contra GitHub (2026-11-27) mostró que ese permiso **no
existe para un PAT fine-grained**: la lista de permisos de repositorio no lo
ofrece, y la API responde

```
403 Resource not accessible by personal access token
x-accepted-github-permissions: checks=read
```

`checks=read` es un permiso de GitHub Apps. Los tests no podían verlo: el
doble HTTP respondía 200. Con el adapter tal como estaba, el poller nunca veía
CI y todo ticket se quedaba en `PR_OPEN` hasta `checks_timeout`.

## Decisión

**`fetchChecks` intenta `check-runs` y, ante un 403, cae a los jobs de
GitHub Actions del mismo commit:**

```
GET /commits/{sha}/check-runs          200 → como antes (token con checks=read)
        │ 403
        ▼
GET /actions/runs?head_sha={sha}       requiere "Actions: Read-only"
GET /actions/runs/{id}/jobs            cada job → CheckRun { name, status, conclusion }
```

- Cada job de Actions publica un check run con su mismo nombre, así que para
  el dominio el resultado es equivalente: `evaluateChecks` no cambia.
- Los estados de job que un check run no tiene (`waiting`, `pending`,
  `requested`) se mapean a `queued`: para el gate es "todavía no terminó".
- Solo un 403 dispara el fallback. Un 5xx sigue siendo `unavailable` y se
  reintenta en el próximo barrido; caer a Actions ahí escondería una caída.
- Si Actions también da 403, el error nombra el permiso que falta.

El PAT pasa a ser: *Contents* y *Pull requests* en Read and write, *Actions*
en Read-only.

## Consecuencias

- ✅ La verificación de las fases 2 y 3 se puede hacer con un PAT, sin crear
  una GitHub App.
- ✅ El permiso extra es de solo lectura y sobre un solo repo.
- ⚠️ Con un PAT **solo se ven los checks de GitHub Actions**. Los de apps
  externas (SonarCloud, Codecov) publican check runs que el PAT no puede leer,
  y `GATES_NON_BLOCKING` sobre ellos no tiene efecto. Para leerlos hace falta
  una GitHub App.
- ~~Los jobs no traen `output.title/summary`~~ **Actualizado 2026-11-27:**
  para los jobs en rojo se baja el log (`/actions/jobs/{id}/logs`, con el mismo
  *Actions: Read-only*) y se extrae el pedazo con el error real
  ([job-log.ts](../../src/infrastructure/github/job-log.ts)). Con solo `✗ test`
  un modelo local de 3B falló 3 veces seguidas sin poder ver la causa.
- Dos o tres requests por barrido en vez de uno (PR + runs + jobs por run).
  Con el poller cada 60 s no pesa.

## Alternativa descartada (por ahora)

**GitHub App.** Es lo correcto a largo plazo: `checks=read`, tokens de
instalación de vida corta y sin atar la plataforma a la cuenta de una
persona. Pero suma JWT, rotación de installation tokens y un paso de
instalación, y nada de eso cambia el veredicto. Queda para después de la
fase 4, como segundo adapter del mismo puerto.
