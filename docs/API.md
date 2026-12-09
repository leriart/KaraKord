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
| `GET /api/overview?guildId=` | salud, stats, coste, latencia, identidad, acceso, IA, voz; filtrable por servidor |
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
| `GET /api/audit?limit=` | auditoría (admin) |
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
