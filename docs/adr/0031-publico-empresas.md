# ADR 0031 — La plataforma es para equipos de desarrollo y consultoras, no para devs individuales

**Estado:** Aceptada · 2026-12-01 · [Negocio](../NEGOCIO.md)

## Contexto

Hasta acá las decisiones fueron técnicas, sin un usuario definido. Con la
fase 4 completa (Reviewer, QA, Tech Lead), el próximo bloque grande —la
épica multi-cliente— depende de para quién es la plataforma: un dev
individual necesita velocidad dentro de su editor; un equipo necesita
control sobre lo que entra al repo.

Además, el proyecto es de portfolio: el caso de negocio tiene que ser
creíble, pero no hace falta construir lo que solo necesita un producto en
venta.

## Decisión

1. **El público son equipos de desarrollo (5 a 50 personas) y consultoras
   o software factories.** Quien decide la compra es el Tech Lead; los devs
   revisan y mergean; un viewer (PM o cliente) mira.
2. **La propuesta es control, no velocidad:** plan aprobado, CI como juez,
   auditoría, sandbox sin credenciales, modelos locales posibles. Ya está
   construido, y es lo que diferencia la plataforma de los agentes que
   viven en el editor.
3. **El núcleo se construye; lo comercial se diseña.** Facturación, SSO y
   planes por organización van a un ADR de diseño, sin código.

## Consecuencias

- ✅ El backlog tiene un criterio: sube lo que necesita una organización
  (multi-tenant, roles, costo por organización, tickets que vienen de
  Jira/Linear) y baja lo que solo le sirve a un dev solo.
- ✅ El pitch para el portfolio es concreto y defendible en una entrevista.
- ⚠️ La épica multi-cliente pasa a ser obligatoria, no opcional: una
  consultora sin aislación entre clientes no puede usar la plataforma.
- ⚠️ El proxy TCP público de la demo (ADR 0025) no sirve para clientes
  reales: hay que reemplazarlo antes de cualquier uso con datos de terceros.

**Descartadas:**

- *Devs individuales.* Es un mercado saturado de herramientas integradas al
  editor, y lo que la plataforma hace distinto (aprobación, auditoría, CI
  como juez) para un dev solo es fricción.
- *Las dos cosas a la vez.* Lleva a un producto que no es bueno para
  ninguno: cada decisión de UX tira para un lado distinto.
- *Construir facturación y SSO.* Es mucho código que no muestra nada nuevo
  en un portfolio. Un ADR de diseño muestra el criterio, que es lo que se
  evalúa.
