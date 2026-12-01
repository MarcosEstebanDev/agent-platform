# Spec 011 — Usuarios, roles y auditoría

**Fase:** producto · **Estado:** Implementada y verificada · [ADR 0033](../adr/0033-usuarios-y-roles.md)

## Objetivo

Que a la plataforma se entre con un usuario propio, que cada uno pueda hacer
lo que su rol permite, y que quede registrado quién hizo qué.

## Permisos

| | Sin entrar | Viewer | Dev | Tech Lead | API key |
|---|---|---|---|---|---|
| Leer (tablero, trazas, costos) | ✅ | ✅ | ✅ | ✅ | ✅ |
| `ticket:create`: crear tickets y épicas | ❌ 401 | ❌ 403 | ✅ | ✅ | ✅ |
| `ticket:run`: encolar, reintentar el PR, evaluar gates | ❌ 401 | ❌ 403 | ✅ | ✅ | ✅ |
| `plan:decide`: aprobar, editar o rechazar un plan | ❌ 401 | ❌ 403 | ❌ 403 | ✅ | ✅ |
| `users:manage`: invitar, ver usuarios, cambiar roles | ❌ 401 | ❌ 403 | ❌ 403 | ✅ | ✅ |

## Endpoints

| Método y ruta | Permiso |
|---|---|
| `POST /auth/login` `{ email, password }` → `{ token, user, expiresAt }` | público |
| `POST /auth/logout` | público (cierra la sesión del token que viene) |
| `GET /auth/me` → `{ user }` (null sin sesión) | público |
| `POST /auth/invitations` `{ email, role }` → `{ token, expiresAt }` | `users:manage` |
| `POST /auth/invitations/accept` `{ token, name, password }` | público |
| `GET /users` | `users:manage` |
| `POST /users/:id/role` `{ role }` | `users:manage` |

## Casos

| Caso | Resultado |
|---|---|
| Email inexistente o contraseña mal | 401 con el mismo mensaje |
| 5 fallos seguidos | La cuenta se traba 15 min, aun con la contraseña correcta |
| Sesión vencida (7 días) o cerrada | El token ya no resuelve: 401 al escribir |
| Invitación usada, o vencida (3 días) | 409 / 410 |
| Contraseña de menos de 10 caracteres | 400 |
| Bajar de rol al último Tech Lead | 409 |
| Ruta de escritura sin permiso declarado | 403, aun para un Tech Lead |
| Un ticket creado por un usuario | `createdById` y "Ticket creado por <nombre>" en la historia |
| Aprobar, editar o rechazar un plan | `plan_decided` en la historia, con quién y el motivo |

## Primer uso

- **Local:** `npm run seed:dev-users` crea `lead@`, `dev@` y `viewer@acme.test`
  con `DEV_SEED_PASSWORD`. Se niega a correr contra una base que no sea local.
- **Desplegado:** `npm run user:invite:railway -- <email> TECH_LEAD`, con
  `DASHBOARD_URL` apuntando al dashboard. Imprime el link; la contraseña se
  elige en el navegador.

## Verificación real (2026-12-01, en local)

- Contra la API: crear un ticket da 401 sin sesión, 403 con Viewer y 201 con
  Dev y Tech Lead. Aprobar un plan da 403 con Dev y pasa el permiso con Tech
  Lead. Invitar y ver usuarios dan 403 con Dev y 200 con Tech Lead. Los
  tickets guardan `createdById`.
- En la web: el Tech Lead entró, invitó a `ana@acme.test` como Dev, el link
  apareció una vez, Ana creó su cuenta y entró. Ana ve el formulario de
  tickets, no ve "Usuarios", y `/users` le da 404.
