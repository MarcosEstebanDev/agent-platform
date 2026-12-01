# Documentación

Dos tipos de documento, con propósitos distintos:

- **ADR** (`adr/`) — decisiones ya tomadas, con su contexto y sus consecuencias.
  Son inmutables: si una decisión cambia, se escribe un ADR nuevo que supersede
  al anterior. Responden *por qué esto es así*.
- **Spec** (`specs/`) — el comportamiento que la plataforma debe tener, esté
  implementado o no. Responden *qué tiene que pasar*.

Una spec puede describir algo que todavía no existe; un ADR nunca.

## Decisiones (ADR)

| # | Decisión | Estado |
|---|---|---|
| [0001](adr/0001-arquitectura-hexagonal.md) | Arquitectura hexagonal con dominio puro | Aceptada |
| [0002](adr/0002-proveedor-de-llm-agnostico.md) | El proveedor de LLM es configuración, no código | Aceptada |
| [0003](adr/0003-sandbox-como-unica-frontera.md) | El sandbox es la única frontera de ejecución | Aceptada |
| [0004](adr/0004-maquina-de-estados-lista-blanca.md) | Transiciones por lista blanca | Aceptada |
| [0005](adr/0005-claim-por-compare-and-set.md) | Tomar un ticket es un compare-and-set | Aceptada |
| [0006](adr/0006-traza-append-only.md) | Traza append-only, best-effort | Aceptada |
| [0007](adr/0007-el-veredicto-no-es-del-agente.md) | El veredicto no lo da el agente | Aceptada |
| [0008](adr/0008-liveness-por-latido.md) | La vida de una corrida se mide con latidos | Aceptada |
| [0009](adr/0009-la-api-no-ejecuta.md) | La API no ejecuta agentes; el claim vive en el worker | Aceptada |
| [0010](adr/0010-git-fuera-del-sandbox.md) | Git corre fuera del sandbox | Aceptada |
| [0011](adr/0011-identidad-del-container.md) | El container lleva el id de su corrida | Aceptada |
| [0012](adr/0012-pull-requests-por-la-api-rest.md) | Los PRs se arman con la API REST de GitHub, sin clonar | Aceptada |
| [0013](adr/0013-el-veredicto-de-los-gates-vive-en-el-dominio.md) | El veredicto de los gates vive en el dominio | Aceptada |
| [0014](adr/0014-gates-por-actions-con-un-pat.md) | Con un PAT, los gates se leen de GitHub Actions | Aceptada |
| [0015](adr/0015-tool-calls-rechazados-no-son-fatales.md) | Un tool call rechazado no mata la corrida | Aceptada |
| [0016](adr/0016-historia-del-ticket.md) | La historia del ticket es append-only | Aceptada |
| [0017](adr/0017-respaldo-local-del-llm.md) | Un LLM local de respaldo | Aceptada |
| [0018](adr/0018-el-sandbox-se-siembra-con-el-repo.md) | El sandbox se siembra con el repo y el export es un diff | Aceptada |
| [0019](adr/0019-los-borrados-viajan-aparte.md) | Los borrados viajan como lista aparte | Aceptada |
| [0020](adr/0020-red-solo-para-instalar.md) | Red solo para instalar, cortada antes del agente | Aceptada |
| [0021](adr/0021-linea-de-base-fuera-del-sandbox.md) | La línea de base vive fuera del sandbox y el export mira ctime | Aceptada |
| [0022](adr/0022-roles-como-configuracion.md) | Los roles son configuración del mismo loop, y el Reviewer no escribe | Aceptada |
| [0023](adr/0023-tool-calls-embebidos-en-prosa.md) | Tool calls embebidos en prosa | Aceptada |
| [0024](adr/0024-la-revision-en-prosa-no-se-pierde.md) | La revisión en prosa no se pierde | Aceptada |
| [0025](adr/0025-worker-local-contra-railway.md) | El worker corre en una máquina con Docker, contra la base y la cola de Railway | Aceptada |
| [0026](adr/0026-qa-escribe-antes-y-a-ciegas.md) | QA escribe los tests antes del código, y el Developer no los ve | Aceptada |
| [0027](adr/0027-lo-que-mostro-la-demo-de-qa.md) | Lo que mostró la primera demo con QA y Reviewer juntos | Aceptada |
| [0028](adr/0028-epicas-con-plan-aprobado.md) | Épicas: el Tech Lead propone un plan, una persona lo aprueba, y los hijos encadenan sus PRs | Aceptada |
| [0029](adr/0029-janitor-por-instancia.md) | Cada janitor barre solo los sandboxes de su instancia | Aceptada |
| [0030](adr/0030-techos-de-salida-y-turno-mudo.md) | Toda salida de tool tiene techo, y un turno mudo no cuenta como terminado | Aceptada |
| [0031](adr/0031-publico-empresas.md) | La plataforma es para equipos de desarrollo y consultoras, no para devs individuales | Aceptada |
| [0032](adr/0032-costo-por-ticket.md) | El costo se calcula por modelo, a precio de lista | Aceptada |
| [0033](adr/0033-usuarios-y-roles.md) | Usuarios con roles, por invitación, y la API decide | Aceptada |

## Comportamiento (Spec)

| # | Spec | Fase | Estado |
|---|---|---|---|
| [001](specs/001-ciclo-de-vida-del-ticket.md) | Ciclo de vida del ticket | 1 | Implementada |
| [002](specs/002-ejecucion-asincrona.md) | Ejecución asíncrona y recuperación | 1b | Implementada |
| [003](specs/003-pull-requests.md) | Ramas y pull requests | 2 | Implementada y verificada |
| [004](specs/004-gates-de-calidad.md) | Gates de calidad | 3 | Implementada y verificada |
| [005](specs/005-despliegue.md) | Despliegue | 6 | Especificada |
| [006](specs/006-el-agente-ve-el-repo.md) | El agente ve el repo | 3b | Implementada |
| [007](specs/007-dependencias-sin-red.md) | Dependencias sin darle red al agente | 3c | Implementada |
| [008](specs/008-reviewer.md) | Reviewer antes del PR | 4a | Implementada |
| [009](specs/009-qa.md) | QA: tests de aceptación que el Developer no ve | 4b | Implementada |
| [010](specs/010-tech-lead.md) | Tech Lead: épicas partidas en tickets | 4c | Implementada |
| [011](specs/011-usuarios-y-roles.md) | Usuarios, roles y auditoría | producto | Implementada y verificada |

## Cómo leer esto

Si venís de cero: **spec 001** para entender el modelo, después **ADR 0004** y
**0005** para entender por qué el estado se maneja así, y **0009** para entender
por qué hay dos procesos.

Si vas a implementar la fase siguiente: la spec correspondiente tiene el
criterio de aceptación al final. Eso es lo que tiene que pasar para darla por
cerrada.
