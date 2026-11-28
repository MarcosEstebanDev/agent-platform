# ADR 0016 — La historia del ticket es append-only y la escribe el repositorio

**Estado:** Aceptada · 2026-11-27 · Extiende [ADR 0006](0006-traza-append-only.md)

## Contexto

La traza de `agent_events` ([ADR 0006](0006-traza-append-only.md)) cuenta
cada corrida **por dentro**: qué comando corrió el agente, qué archivo
escribió, qué le devolvió el sandbox.

Desde las fases 2 y 3, un ticket vive mucho **entre** corridas: se abre un
PR, CI lo rechaza, vuelve al agente con feedback, se rinde al tercer rechazo.
Todo eso quedaba solo como el estado *actual* de la fila `tickets`. Cada
cambio pisaba al anterior, así que mirando la base no había forma de saber
por qué un ticket estaba en `FAILED` ni cuántas vueltas había dado.

Lo pidió el uso: una consola en el dashboard que explique, en un solo flujo,
qué le está pasando al ticket. Para eso hace falta su historia, no solo el
último estado.

## Decisión

**Tabla `ticket_events`, append-only, que escribe el repositorio en la misma
transacción que cada cambio.**

| Método del repositorio | Evento |
|---|---|
| `create` | `created { title }` |
| `transition` (si gana el compare-and-set) | `status_changed { from, to }` |
| `updateDelivery` (si cambió algo) | `delivery { changes }` |

- **La escribe el repositorio y no los casos de uso.** Hay siete casos de uso
  que mueven tickets. Si cada uno tuviera que acordarse de registrar, el
  primero que se olvide deja un hueco en la historia, y nadie lo nota hasta
  que hace falta. En el repositorio es imposible olvidarse.
- **En la misma transacción.** Si el compare-and-set pierde, no hay cambio y
  no queda historia. Si el insert del evento falla, el cambio se deshace. No
  puede haber historia de algo que no pasó, ni un cambio sin historia.
- **`id` autoincremental**, no uuid: es el cursor de `GET /tickets/:id/history?after=N`,
  igual que `seq` en la traza.
- El feedback de CI se recorta a 1000 caracteres en la historia. El completo
  sigue en `tickets.gate_feedback`.

La **consola narrada** del dashboard
([narrate.ts](../../apps/dashboard/lib/narrate.ts)) mezcla esta historia con
la traza de todas las corridas, las ordena por hora y traduce cada evento a
una frase. La narración son funciones puras con tests propios. El componente
solo trae datos con cursores y dibuja.

## Consecuencias

- ✅ Cada ticket cuenta su vida entera: cuántos intentos, qué dijo CI, por qué
  terminó como terminó. Sirve para la consola y también para auditar.
- ✅ Los casos de uso no cambiaron ni una línea.
- ⚠️ Cada `transition` y cada `updateDelivery` ahora son una transacción con
  dos escrituras. Al volumen de esta plataforma no se nota.
- ⚠️ Los tickets anteriores a la migración no tienen historia. La consola los
  muestra igual, con lo que haya en la traza de sus corridas.
- Arranque y cierre de una corrida no se duplican en `ticket_events`: ya viven
  en `agent_runs` y la consola los toma de ahí.
