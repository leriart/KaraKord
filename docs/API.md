# API del dashboard

Base: `http://127.0.0.1:8787` (por defecto, solo loopback).

## Autenticación

- `POST /api/login` `{ username, password, code? }` → usuario + `csrf`; cookie
  `karakord_session` HttpOnly.
- Si el usuario tiene 2FA activo, sin `code` devuelve `401` con
  `{ totpRequired: true }`.
- `POST /api/logout` (CSRF) → borra la sesión.
- `GET /api/me` → usuario, `csrf`, `totpEnabled`.
- Mutaciones requieren `x-csrf-token`.
- Roles: `viewer` lectura, `admin` configuración, `owner` usuarios/borrado
  total/capacidades peligrosas.
- `DASHBOARD_ALLOWED_IPS` bloquea el resto de IPs (health siempre permitido).
- Rate limit: login 8/5 min por IP; API 300/min.

## Público

| Método | Ruta | Notas |
| --- | --- | --- |
| GET | `/health` | healthcheck completo (DB + proveedor IA + presupuesto) |
| GET | `/healthz` | liveness (DB) para Docker |
| GET | `/version` | versión, uptime, Node |
| GET | `/metrics` | Prometheus; loopback o `METRICS_TOKEN` |
| GET | `/` | dashboard |

## Lectura

| Ruta | Contenido |
| --- | --- |
| `GET /api/overview?guildId=` | salud, stats, coste, latencia, identidad, acceso, IA, voz y `paused`; filtrable por servidor |
| `GET /api/control` | estado de la pausa global (`{ paused }`) |
| `GET /api/jobs?status=&limit=` | tareas programadas y contadores (admin); `status` ∈ pending/running/done/failed/cancelled, `limit` 1-200 |
| `GET /api/insights?days=&guildId=` | serie diaria UTC de mensajes, respuestas y coste, totales y canales con más actividad; `days` 1-90 |
| `GET /api/privacy/users/:id?guildId=` | perfil, consentimiento y contadores de una persona (admin) |
| `GET /api/privacy/users/:id/export` | export JSON de los datos de una persona (owner) |
| `GET /api/servers` | lista de guilds con estado, actividad, stats y acceso |
| `GET /api/settings` | settings efectivos (identidad, participación, acceso, conexiones, búsqueda web) |
| `GET /api/connections` | conexión IA/Discord sin secretos + estado de seguridad |
| `GET /api/channels?guildId=&limit=` | canales y políticas, filtrable por servidor |
| `GET /api/capabilities` | capacidades, propuestas y ejecuciones |
| `GET /api/voice` | disponibilidad, sesiones, TTS/STT |
| `GET /api/discord/guilds` | guilds en caché (admin) |
| `GET /api/discord/users` | usuarios vistos por el bot (admin) |
| `GET /api/memory/search?q=&limit=&guildId=` | recall (admin), filtrable por servidor |
| `GET /api/memory/facts?userId=&guildId=` | hechos (admin), filtrable por servidor |
| `GET /api/memory/users?guildId=` | personas (admin), filtrable por servidor |
| `GET /api/memory/episodes?guildId=` | resúmenes (admin), filtrable por servidor |
| `GET /api/logs?limit=&level=` | logs (admin) |
| `GET /api/audit?limit=&actor=&action=&q=&since=&until=` | auditoría (admin); `q` busca en acción/actor/target, `since`/`until` en ms |
| `GET /api/security/sessions` | sesiones propias + allowlist/trust proxy |
| `GET /api/metrics` | snapshot JSON (admin) |
| `GET /api/system` | versión, uptime, Node, stats de DB y backups (sin rutas absolutas) |
| `GET /api/system/backups/:name` | descarga de una copia (owner) |
| `GET /api/users` | usuarios dashboard (owner) |

## Mutaciones (auth + CSRF)

| Método | Ruta | Rol |
| --- | --- | --- |
| PUT | `/api/settings` | admin (owners/admins solo owner) |
| POST | `/api/settings/reset` | owner |
| POST | `/api/control/pause` `{paused}` | admin |
| POST | `/api/jobs/:id/cancel` | admin |
| POST | `/api/jobs/:id/retry` | admin |
| PUT | `/api/privacy/users/:id/consent` `{guildId?,memory?,dm?,proactive?}` | admin |
| PUT | `/api/connections` | admin |
| POST | `/api/connections/test/ai` | admin |
| POST | `/api/connections/test/discord` | admin |
| POST | `/api/connections/reload` | admin |
| POST | `/api/connections/discord/nickname` | admin |
| POST | `/api/connections/discord/username` | admin |
| PUT | `/api/channels/:id` `{policy}` | admin |
| DELETE | `/api/memory/facts/:id` | admin |
| DELETE | `/api/memory/users/:id` | owner |
| POST | `/api/system/backup` | owner |
| DELETE | `/api/system/backups/:name` | owner |
| POST | `/api/capabilities/proposals` | admin |
| POST | `/api/capabilities/proposals/:id/approve` | admin/owner (dangerous: owner) |
| POST | `/api/capabilities/proposals/:id/reject` | admin |
| POST | `/api/capabilities/:id/enable` | admin |
| POST | `/api/capabilities/:id/disable` | admin |
| POST | `/api/capabilities/:id/rollback` | admin |
| POST | `/api/capabilities/:id/invoke` `{input}` | admin |
| POST | `/api/voice/test` `{text,speak?,guildId?}` | admin |
| POST | `/api/voice/leave` `{guildId}` | admin |
| POST | `/api/playground` `{message,session?}` | admin |
| POST | `/api/security/password` | auth |
| DELETE | `/api/security/sessions/:id` | auth |
| POST | `/api/security/2fa/setup` | auth |
| POST | `/api/security/2fa/enable` `{code}` | auth |
| POST | `/api/security/2fa/disable` `{password}` | auth |
| POST | `/api/users` | owner |
| PATCH | `/api/users/:id` `{disabled}` | owner |

## Conexiones

`PUT /api/connections` acepta:

~~~json
{
  "ai": {
    "provider": "openai-compatible",
    "baseUrl": "https://api.deepseek.com",
    "model": "deepseek-chat",
    "agentId": "default",
    "temperature": 0.7,
    "maxTokens": 1024,
    "timeoutMs": 30000,
    "maxRetries": 2,
    "streaming": true,
    "apiKey": "sk-...",
    "apiKeyAction": "set"
  },
  "discord": {
    "clientId": "123",
    "guildId": "456",
    "token": "discord-token",
    "tokenAction": "set"
  }
}
~~~

- `apiKeyAction` / `tokenAction`: `keep`, `set`, `clear`.
- Las claves se guardan cifradas; la respuesta solo indica
  `apiKeyConfigured` / `tokenConfigured`.
- Cambiar el token de Discord devuelve `restartRequired: true`; reinicia el
  proceso.

## Operación, privacidad y auditoría

Formas de respuesta de las rutas nuevas (todas las mutaciones exigen
`x-csrf-token` y quedan en `audit_log`):

- `GET /api/control` → `{ "paused": false }`.
- `GET /api/jobs?status=&limit=` → `{ jobs: [{ id, type, runAt, status, attempts,
  lastError, createdAt, updatedAt, summary }], counts: { pending, running, done,
  failed, cancelled } }`. `summary` deriva de `text`, `goal` o `channelId` del
  payload (máx. 140 caracteres); el payload completo nunca se devuelve.
- `POST /api/jobs/:id/cancel` y `POST /api/jobs/:id/retry` → `{ "ok": true }`;
  `404` si la tarea no existe o no está en un estado aplicable (`cancel` solo
  para `pending`; `retry` solo para `failed`/`cancelled`, que vuelve a
  `pending` con `runAt = ahora`, `attempts = 0` y `lastError = null`).
- `GET /api/insights?days=&guildId=` → `{ days, series: [{ day: "YYYY-MM-DD",
  messages, replies, costCents }], totals: { messages, replies, costCents },
  topChannels: [{ channelId, name, messages }] }`. Serie en UTC, una fila por día
  (incluidos ceros), de más antiguo a más reciente.
- `GET /api/privacy/users/:id?guildId=` → `{ userId, username, displayName,
  consent: { memory, dm, proactive }, counts: { messages, facts, commitments },
  lastSeen }`. `displayName` puede ser `null`.
- `PUT /api/privacy/users/:id/consent` → `{ consent: { memory, dm, proactive } }`.
  Sin `guildId` se actualiza el perfil que resuelve la lectura (global o el más
  reciente); con `guildId` se crea/actualiza el perfil de ese servidor.
- `GET /api/privacy/users/:id/export` (owner) → descarga JSON con `{ user,
  profiles, facts, commitments, relationships, exportedAt }`, `content-type:
  application/json`, `content-disposition: attachment; filename="karakord-user-<id>.json"`
  y `cache-control: no-store`. No incluye mensajes ni secretos.

## Errores

`400` validación, `401` sin sesión/2FA, `403` rol/CSRF/IP, `404` no encontrado,
`429` rate limit, `5xx` error interno sin stack.

## Ejemplo

~~~bash
curl -s -c cookies.txt -X POST http://127.0.0.1:8787/api/login \
  -H 'content-type: application/json' \
  -d '{"username":"owner","password":"..."}'
CSRF=$(curl -s -b cookies.txt http://127.0.0.1:8787/api/me | jq -r .csrf)
curl -s -b cookies.txt http://127.0.0.1:8787/api/overview
~~~
