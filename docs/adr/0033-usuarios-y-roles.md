# ADR 0033 — Usuarios con roles, por invitación, y la API decide

**Estado:** Aceptada · 2026-12-01 · Reemplaza el acceso por contraseña única del despliegue · [Spec 011](../specs/011-usuarios-y-roles.md) · [Negocio](../NEGOCIO.md)

## Contexto

Hasta acá, escribir en la demo pedía **una** contraseña compartida (el
"dueño" del dashboard) y la API pedía **una** API key. Eso no encaja con lo
que define [NEGOCIO.md](../NEGOCIO.md):

- no hay usuarios: quien tiene la contraseña puede todo;
- no hay roles: no se distingue al Tech Lead, que controla el alcance, del
  dev que trabaja ni del viewer que mira;
- no queda registrado **quién** creó un ticket o aprobó un plan, y la
  auditoría es una de las promesas del producto.

## Decisión

1. **Tres roles:** Tech Lead (crea, corre, **decide sobre planes**, invita),
   Dev (crea tickets y épicas, corre; **no** aprueba planes) y Viewer (mira).
   Sin sesión, la demo sigue siendo pública de solo lectura.
2. **Decide la API, no el dashboard.** Un guard global resuelve el actor
   (sesión o API key) y lo compara con el permiso que **declara cada ruta**.
   Una ruta de escritura sin permiso declarado queda cerrada. El dashboard
   solo esconde botones, y las server actions vuelven a chequear.
3. **Email y contraseña.** `scrypt` de `node:crypto`, sin dependencias, con
   sal propia y los parámetros en el hash. Mínimo 10 caracteres. Después de
   5 fallos seguidos, la cuenta se traba 15 minutos. El mismo mensaje para
   "no existe" y "contraseña mal".
4. **Sesiones opacas.** Un token aleatorio de 32 bytes, guardado en una
   cookie httpOnly del dashboard; la base guarda su **sha256**. Vencen en una
   semana.
5. **Alta solo por invitación de un Tech Lead.** El link se muestra una vez,
   vence en 3 días y sirve una vez (compare-and-set). La persona elige su
   contraseña en el navegador. El **primer** Tech Lead se invita con
   `npm run user:invite`, así su contraseña nunca pasa por una terminal.
6. **Nunca sin Tech Lead.** No se puede bajar de rol al último.
7. **Auditoría:** `tickets.created_by_id`, y en la historia `created.by` y
   `plan_decided` (aprobó, editó o rechazó, con el motivo). La consola lo
   narra: *"Lea aprobó el plan"*.
8. **Organizaciones desde ya.** Cada usuario pertenece a una (por ahora,
   `default`), así la épica multi-cliente (16a) no rehace el login.
9. **La API key sigue existiendo**, como actor "servicio" con todos los
   permisos, para scripts y automatizaciones.

## Consecuencias

- ✅ El control y la auditoría de NEGOCIO.md son reales: hay quién decide el
  alcance, y queda escrito.
- ✅ Una ruta nueva que se olvide de declarar su permiso falla cerrada.
- ⚠️ **Sin mail:** el Tech Lead copia el link de invitación y se lo pasa a
  mano. Un servicio de mail es otra integración; para el portfolio alcanza.
- ⚠️ **Sin reset de contraseña** por ahora: un Tech Lead tendría que invitar
  de nuevo con otro email, o habría que borrar al usuario. Va al backlog.
- ⚠️ La traba por intentos es **por usuario**, no por IP: sirve contra fuerza
  bruta sobre una cuenta, no contra probar una contraseña en muchas cuentas.
- ⚠️ En la demo desplegada, hasta que se invite al primer Tech Lead, **nadie**
  puede escribir (falla cerrado), salvo con la API key.

**Descartadas:**

- *GitHub OAuth ya.* Es lo natural para devs, pero exige crear una OAuth App
  y hace que la demo local dependa de GitHub. Queda para la épica
  multi-cliente (16b), sobre este mismo modelo de usuarios.
- *Registro abierto.* Es una herramienta de equipo: entra quien el Tech Lead
  invita.
- *JWT.* Una sesión opaca en la base se puede revocar (logout, cambio de
  rol) sin listas negras; el costo es una consulta por request, que acá no
  pesa.
- *bcrypt o argon2.* Agregan una dependencia nativa; `scrypt` viene en Node y
  es igual de adecuado.
- *Que el dashboard decida.* Una server action o la API se pueden invocar a
  mano: el permiso tiene que vivir donde se escribe.
