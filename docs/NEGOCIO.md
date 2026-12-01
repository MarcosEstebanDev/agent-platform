# El negocio

Decidido el 2026-12-01 ([ADR 0031](adr/0031-publico-empresas.md)). Es un
proyecto de portfolio con un caso de negocio creíble: el núcleo se
construye; lo que solo necesitaría un producto en venta (facturación, SSO)
se **diseña** en un ADR, sin construirlo.

## Para quién

**Equipos de desarrollo de 5 a 50 personas, y consultoras o software
factories** que trabajan con los repos de varios clientes.

| Rol | Qué hace en la plataforma |
|---|---|
| **Tech Lead** (decide la compra) | Carga tickets y épicas, aprueba o edita los planes, mira el costo |
| **Dev** | Revisa y mergea los PRs que abren los agentes. Sigue siendo quien decide qué entra al repo |
| **Viewer** (PM, cliente de la consultora) | Ve el tablero y la traza, sin escribir |

## El problema

- Todo equipo tiene un **backlog de tickets chicos** que nadie toma: bugs
  simples, tests que faltan, endpoints CRUD, refactors mecánicos.
- Los agentes de IA de hoy son **individuales**: viven en el editor de un
  dev, que los vigila mientras trabajan. No sirven para **delegar** un
  ticket y volver cuando hay un PR.
- Delegar a un agente sin control da miedo, con razón: qué entra al repo,
  cuánto cuesta, qué código sale hacia un proveedor de LLM, quién aprobó qué.

## La propuesta

> Delegá tickets a agentes de IA **sin perder el control** de tu repo: una
> persona aprueba el plan, CI decide si el trabajo sirve, y queda registrado
> todo lo que hizo el agente.

| Promesa | Cómo se cumple hoy |
|---|---|
| Nada entra al repo sin tu proceso | El agente termina en un PR; DONE lo da CI y mergea una persona (ADR 0007, 0013) |
| Controlás el alcance | El Tech Lead aprueba, edita o rechaza el plan de cada épica (ADR 0028) |
| Sabés qué pasó | Traza de cada corrida, consola narrada, cuerpo del PR armado desde la traza |
| Tu código no queda expuesto | Sandbox sin red y sin credenciales; git fuera del sandbox (ADR 0010, 0020) |
| Elegís el modelo | Cualquier proveedor compatible con OpenAI, o **modelos locales** si el código no puede salir de la empresa |
| Costo acotado | Presupuesto de iteraciones, tokens y tiempo por corrida |

## Qué NO es

- **No es un copiloto ni un IDE.** No compite por el editor del dev.
- **No reemplaza a los devs.** Saca de la cola lo chico para que el equipo
  trabaje en lo que importa, y los devs siguen revisando cada PR.
- **No mergea solo.** Nunca.
- **No es para un dev solo.** La aprobación del plan y la auditoría son
  fricción cuando el que pide y el que revisa son la misma persona.

## Cómo se cobraría (diseño, no se construye)

- **Por organización**, con un tope de repos y de usuarios por plan.
- **El LLM lo paga el cliente:** trae su propia key (BYO key) o usa modelos
  locales. La plataforma no revende tokens, así que el margen no depende del
  proveedor.
- **Self-hosted** para quien no puede sacar el código de su red: es la misma
  arquitectura (API, worker con Docker, Postgres, Redis).

## Cómo se mide si funciona

| Métrica | Por qué |
|---|---|
| % de tickets que llegan a DONE sin intervención humana (más allá de revisar el PR) | Es lo que se compra |
| Costo por ticket en DONE (tokens → USD) | Es lo que pregunta quien paga |
| Tiempo de ticket creado a PR abierto | Es lo que ve el equipo |
| % de PRs mergeados sin cambios | Mide la calidad real, no solo CI verde |

## Qué cambia en el roadmap

Ver [BACKLOG.md](BACKLOG.md). Sube todo lo que necesita una organización con
varios repos y varios roles; baja lo que solo le sirve a un dev solo.
