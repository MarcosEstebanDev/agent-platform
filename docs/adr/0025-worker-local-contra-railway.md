# ADR 0025 — El worker corre en una máquina con Docker, contra la base y la cola de Railway

**Estado:** Aceptada · 2026-12-01 · [Despliegue](../despliegue.md) · [ADR 0014](0014-gates-por-actions-con-un-pat.md)

## Contexto

Desde el 2026-11-28 la API y el dashboard están en Railway, pero la demo no
podía ejecutar nada. Los tickets se encolaban y nadie los tomaba. El worker
levanta un container de Docker por corrida (sandbox del agente), y Railway no
da acceso a un daemon de Docker. La base y Redis solo eran accesibles por la
red privada de Railway.

El webhook de GitHub tampoco estaba configurado. Sin él, los gates dependen
solo del poller de 60 s del worker.

## Decisión

1. **Proxy TCP público** en los plugins `Postgres` y `Redis` de Railway.
2. **El worker corre en una máquina con Docker** (hoy, la PC de Marcos) con
   `npm run worker:railway`. Carga el `.env` de siempre y después un
   `.env.railway`, que pisa solo `DATABASE_URL` y `REDIS_URL`. El
   `.env.railway` está en `.gitignore`.
3. **Webhook `check_suite`** en el repo destino, apuntando a
   `/webhooks/github` de la API pública y firmado con `GITHUB_WEBHOOK_SECRET`.
4. Los logs no muestran contraseñas de URLs de conexión (`redactUrl`). Antes
   no hacía falta, pero ahora la URL de Redis lleva una contraseña real.

Verificado el 2026-12-01: se creó un ticket por la API pública, el worker
local lo tomó y abrió el PR #14 en el playground. CI falló, el webhook
`check_suite` llegó (202) y en 2 s el ticket volvió a la cola con los logs
de CI como feedback, sin esperar al poller. El segundo intento pasó CI y el
webhook lo cerró en `DONE`.

## Consecuencias

- ✅ La demo pública funciona de punta a punta sin pagar un host con Docker.
- ✅ El mismo `.env` sirve para desarrollar en local y para atender la demo.
- ⚠️ **La base y Redis quedan expuestas a internet**, protegidas solo por
  contraseñas largas que genera Railway. Es aceptable para una demo sin datos
  sensibles, pero no para datos de clientes. La épica multi-cliente tiene que
  revisar esto.
- ⚠️ La demo **solo ejecuta mientras el worker local está prendido**. Los
  tickets encolados con el worker apagado esperan en Redis y no se pierden.
- ⚠️ Hay latencia contra Postgres por internet en cada evento de la consola.
  No afecta para el volumen de una demo.
- ⚠️ El proxy TCP cuenta como tráfico de salida en el plan Hobby.

**Descartadas:**

- *Worker en Railway.* No hay Docker adentro, y Docker-in-Docker privilegiado
  no está disponible.
- *Un VPS con Docker (Hetzner, Fly Machines).* Es la solución de fondo, pero
  agrega costo y otro lugar que operar para una demo de portfolio. Habría que
  revisarlo si la demo tiene que estar siempre disponible.
- *Túnel privado (Tailscale o WireGuard) hasta la red de Railway.* Evita
  exponer la base, pero Railway no lo ofrece en el plan Hobby sin un servicio
  extra que haga de puente. Es más infraestructura que la que justifica hoy.
- *Webhook con `check_run` además de `check_suite`.* La API solo lee
  `check_suite`, así que `check_run` agregaría tráfico sin dar información
  nueva.
