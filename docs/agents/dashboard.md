# Agente del dashboard

> Propósito: documentar el panel Fastify, su autenticación, sus endpoints, la SPA
> sin build, el motor de temas y las reglas de seguridad para tocarlo.

## Propósito

El dashboard permite operar KaraKord sin editar archivos: conexiones, identidad,
humanidad, acceso, canales, memoria, voz, capacidades, logs, auditoría y
playground. Está pensado para escuchar en loopback y accederse por túnel SSH o
VPN. **No es una aplicación pública.**

La referencia completa de la API vive en [`../API.md`](../API.md); si una ruta
nueva aún no está allí, la fuente de verdad es `src/dashboard/server.ts`.

## Arquitectura

```text
src/dashboard/server.ts   Fastify, rutas, validación zod, estáticos, headers
src/dashboard/auth.ts     usuarios dashboard, scrypt, sesiones, roles, 2FA
src/security/secrets.ts   AES-256-GCM para tokens/API keys
dashboard/
  index.html              shell sin build, skip-link, theme.js
  app.js                  SPA vanilla: estado, fetch, render, formularios
  styles.css              design system por tokens CSS
  theme.js                modo auto/claro/oscuro y paletas de acento
  favicon.svg

SQLite
  dashboard_users, dashboard_sessions, settings, audit_log, secrets
```

Fastify sirve una **SPA sin bundler**: `index.html` carga `theme.js` antes de
pintar y `app.js` como módulo. No hay React ni Vue: la UI es vanilla JS con un
design system Material 3 propio basado en tokens CSS. Esto reduce dependencias y
permite auditar todo el frontend.

## Archivos clave

| Archivo | Responsabilidad |
| --- | --- |
| `src/dashboard/server.ts` | Creación de Fastify, rutas, esquemas, estáticos y errores |
| `src/dashboard/auth.ts` | `DashboardAuth`, hash scrypt, sesiones, TOTP, roles |
| `src/security/totp.ts` | TOTP RFC 6238, base32 y `otpauth://` |
| `src/security/secrets.ts` | Secretos cifrados; el dashboard nunca los devuelve |
| `src/settings/service.ts` | Validación y persistencia de settings |
| `dashboard/index.html` | Shell, metadatos, skip-link y carga de assets |
| `dashboard/app.js` | Toda la UI: login, navegación, formularios, fetch, DM, logs |
| `dashboard/styles.css` | Tokens de color, layout, componentes y responsive |
| `dashboard/theme.js` | `window.KaraTheme`: modo y acento persistentes |

## Autenticación y sesiones

- El primer arranque crea el owner con `DASHBOARD_PASSWORD` si no hay usuarios.
- Contraseñas con `scrypt` (`N=16384`, keylen 64, salt aleatorio, comparación
  `timingSafeEqual`). Mínimo 8 caracteres; el cambio de contraseña exige 12.
- La sesión es un token opaco; en la base se guarda su **hash SHA-256**, no el
  token. La cookie `karakord_session` es `HttpOnly`, `SameSite=Strict`,
  `Secure` si `DASHBOARD_SECURE_COOKIE=true` y caduca según
  `DASHBOARD_SESSION_HOURS` (12 por defecto).
- 2FA TOTP opcional: `POST /api/security/2fa/setup` devuelve el secreto/URI;
  `enable` exige código; `disable` exige contraseña. El secreto TOTP se cifra.
- Roles: `owner` (usuarios, reset, borrado de datos de usuario, capacidades
  peligrosas), `admin` (configuración, whitelists, aprobar capacidades) y
  `viewer` (solo lectura de configuración; puede gestionar su propia contraseña,
  sesiones y 2FA).
- Toda mutación autenticada exige `x-csrf-token` además de sesión y rol.
- Rate limit: login 8 intentos / 5 min por IP; API 300 req/min por IP.
- `DASHBOARD_ALLOWED_IPS` bloquea el resto de IPs; `/health` y `/healthz` quedan
  exentos para el healthcheck.
- `DASHBOARD_TRUST_PROXY=true` solo hace caso a `X-Forwarded-For` cuando el
  salto inmediato es loopback. Un cliente directo no puede falsificar su IP
  para saltarse la allowlist ni el rate limit.

## Flujos

- **Login:** `POST /api/login` valida scrypt y TOTP, crea sesión y cookie, y
  devuelve el CSRF.
- **Mutación:** sesión + rol + `x-csrf-token` → zod → servicio → auditoría →
  respuesta sin secretos.
- **Estático:** una ruta del mapa fijo se lee de `publicDir`; no hay serving
  arbitrario.
- **Preview:** `npm run dashboard:preview` levanta el panel con DB temporal y
  datos falsos.

## Endpoints (resumen)

### Públicos

| Ruta | Uso |
| --- | --- |
| `GET /health` | Salud completa: DB + proveedor IA + presupuesto + Discord |
| `GET /healthz` | Liveness para Docker (DB y Discord si hay token) |
| `GET /version` | Versión, uptime y versión de Node |
| `GET /metrics` | Prometheus; loopback o `METRICS_TOKEN` (comparación constante) |
| `GET /` | SPA |

### Autenticación

| Ruta | Uso |
| --- | --- |
| `POST /api/login` | `{username,password,code?}` → usuario + `csrf` |
| `POST /api/logout` | Cierra la sesión (CSRF) |
| `GET /api/me` | Usuario, CSRF y `totpEnabled` |
| `POST /api/security/password` | Cambiar contraseña |
| `GET/DELETE /api/security/sessions` | Listar/revocar sesiones |
| `POST /api/security/2fa/setup|enable|disable` | 2FA |

### Lectura

| Ruta | Uso |
| --- | --- |
| `GET /api/overview?guildId=` | Salud, stats, coste, latencia, identidad, acceso |
| `GET /api/servers` | Guilds con actividad, stats y acceso |
| `GET /api/settings` | Settings efectivos + CSRF |
| `GET /api/connections` | Conexiones sin secretos |
| `GET /api/presence?guildId=` | Miembros conectados, estado y voz |
| `GET /api/channels?guildId=` | Canales y políticas |
| `GET /api/guild-persona?guildId=` | Persona efectiva y override por guild |
| `GET /api/memory/search|facts|users|episodes` | Memoria (admin) |
| `GET /api/gallery` | Galería de dibujos |
| `GET /api/image-references`, `/api/image-references/:id` | Referencias fijas de imagen (owner) |
| `GET /api/self-presentation`, `/api/self-presentation/candidates/:id/image` | Foto, banner y estatus actuales, límites, candidatos y armario (admin) |
| `GET /api/capabilities` | Capacidades, propuestas y ejecuciones |
| `GET /api/voice` | Sesiones y proveedores |
| `GET /api/dms` y `/api/dms/:channelId` | Conversaciones privadas en solo lectura |
| `GET /api/logs`, `/api/audit`, `/api/metrics` | Diagnóstico (admin) |
| `GET /api/system` | Versión, stats y backups (sin rutas absolutas) |
| `GET /api/system/backups/:name` | Descarga de backup (owner) |
| `GET /api/users` | Usuarios dashboard (owner) |
| `GET /api/control` | Estado de la pausa global |
| `GET /api/providers`, `/api/providers/:id/models` | Proveedores de IA, roles y modelos disponibles (admin) |

En Replicate, `GET /api/providers/replicate/models` consulta el catálogo real
por API y acepta `?query=<texto>` y `?refresh=1`. Devuelve `models`, `source`
(`live` o `catalog`), `best`, `recommended`, `updatedAt` y, si falta la clave,
`requiresConnection`. La SPA muestra el origen, permite buscar y ofrece un botón
para usar el modelo recomendado. Detalle en [`../REPLICATE.md`](../REPLICATE.md).
| `GET /api/jobs?status=&limit=` | Tareas programadas y conteos (admin) |
| `GET /api/insights?days=&guildId=` | Serie diaria (zona del bot) de mensajes, respuestas y coste |
| `GET /api/privacy/users/:id` | Consentimientos y contadores de una persona (admin) |
| `GET /api/privacy/users/:id/export` | Descarga de sus datos (owner) |

### Mutaciones principales

| Ruta | Rol |
| --- | --- |
| `PUT /api/settings` | admin (los campos `access.ownerUsers`/`adminUsers` solo owner) |
| `POST /api/settings/reset` | owner |
| `PUT /api/guild-persona` | admin |
| `PUT /api/connections` + tests | admin |
| `PUT /api/channels/:id` | admin |
| `DELETE /api/memory/facts/:id` | admin |
| `DELETE /api/memory/users/:id` | owner |
| `POST /api/memory/summarize` | owner |
| `POST /api/system/backup` | owner |
| `DELETE /api/system/backups/:name` | owner |
| `POST /api/capabilities/proposals` y revisión | admin/owner |
| `POST /api/voice/test`, `/api/voice/leave` | admin |
| `POST /api/playground` | admin |
| `POST /api/users`, `PATCH /api/users/:id` | owner |
| `POST/DELETE /api/dms/allow` | admin/owner |
| `POST /api/control/pause` | admin |
| `POST /api/image-references`, `DELETE /api/image-references/:id` | owner |
| `POST /api/self-presentation/wardrobe`, `DELETE /api/self-presentation/wardrobe/:id`, `POST /api/self-presentation/apply`, `POST /api/self-presentation/status` | owner; aplicar y fijar estatus ignoran los límites propios del bot, no los de Discord |
| `PUT`/`DELETE /api/providers/:id`, `POST /api/providers/:id/test` | admin |
| `PUT /api/model-roles` | admin |
| `POST /api/providers/copilot/device/start`, `/poll` | owner |
| `POST /api/jobs/:id/cancel`, `/retry` | admin |
| `PUT /api/privacy/users/:id/consent` | admin |

`GET /api/audit` acepta filtros `actor`, `action`, `q`, `since` y `until`. Las
consultas de estas rutas viven en `src/dashboard/operations.ts`.

`POST /api/jobs/:id/cancel` acepta jobs `pending` y `running`. Al cancelar uno
en curso se aborta su handler cooperativo (`Scheduler.abort`), que revisa la
señal antes de enviar; la fila queda `cancelled` y no se pisa al terminar. Los
jobs `running` que un reinicio dejó huérfanos se marcan `failed` (salvo los
seguros de reintentar) y el panel permite reintentarlos a mano. `PUT /api/connections` valida `baseUrl` con la misma regla que
`/api/providers`: http/https, sin credenciales y con tamaño acotado. El
histórico agrupa por el día local de `KARAKORD_TIMEZONE`.

La lista exacta, payloads y códigos de error están en [`../API.md`](../API.md).
Si agregas una ruta, actualiza ese documento y las pruebas de dashboard.

## Seguridad HTTP

`applySecurityHeaders()` agrega en todas las respuestas:

- `content-security-policy`: `default-src 'self'`, scripts propios, estilos
  propios + inline, imágenes propias/data/blob y CDN de Discord, sin `object`,
  `base-uri` ni `frame-ancestors`.
- `x-content-type-options: nosniff`
- `x-frame-options: DENY`
- `referrer-policy: no-referrer`
- `cross-origin-opener-policy: same-origin`
- `cross-origin-resource-policy: same-origin`
- `x-permitted-cross-domain-policies: none`
- `x-dns-prefetch-control: off`
- `permissions-policy` restrictiva (cámara, micrófono, geolocalización, pago,
  USB e interest-cohort)
- HSTS solo si hay HTTPS real y `secureCookie`/`trustProxy` de confianza.

Los estáticos se sirven desde un **mapa fijo de archivos** (`index.html`,
`app.js`, `styles.css`, `theme.js`, `favicon.svg`); no se interpola la URL. El
404 no revela rutas internas. El body limit es 1 MB.

## UI, temas y accesibilidad

- La navegación se agrupa en Operación, Contenido, Comportamiento, Sistema y
  Avanzado. `app.js` mantiene el estado de la pestaña y del guild seleccionado.
- `theme.js` aplica `data-tema` y `data-acento` antes del primer render para
  evitar flash. Modos: `auto`, `claro`, `oscuro`; paletas de acento: azul,
  violeta, verde, ámbar y rosa. La preferencia se guarda en `localStorage`
  (`karakord.theme`, `karakord.accent`) y `window.KaraTheme` permite leerla o
  cambiarla.
- La UI es responsive (sidebar con overlay en móvil), tiene `skip-link`, foco
  visible, `aria-label` en acciones iconográficas y `aria-busy` en la carga.
- **No se afirma cumplimiento WCAG completo.** Antes de un rediseño grande,
  revisa contraste, navegación por teclado, etiquetas de formulario y foco dentro
  de modales. No agregues dependencias de UI sin justificarlo.
- No uses `innerHTML` con datos sin `esc()`; el patrón actual escapa texto
  antes de interpolar.

## Comandos de verificación y cómo probar

```bash
npm run typecheck
npm test
npm run build
node --check dashboard/app.js
node --check dashboard/theme.js
npm run dashboard:preview
```

`npm run dashboard:preview` arranca en `127.0.0.1:8899` con base temporal, datos
falsos y cerebro falso. No necesita token de Discord ni toca la base real.
Credenciales por defecto: `owner` / `kara-preview-123` (configurables con
`DASHBOARD_PREVIEW_PASSWORD` y `DASHBOARD_PREVIEW_PORT`).

Pruebas relevantes: `test/dashboard.test.ts` (auth, CSRF, roles, 2FA, galería,
capabilities, secretos, estáticos, headers, HSTS, path traversal). Para cambios
visuales, agrega una prueba de la ruta o del HTML generado si es posible.

## Invariantes

- **El dashboard nunca devuelve secretos.** Solo `apiKeyConfigured` /
  `tokenConfigured`.
- **Toda mutación exige sesión + rol + CSRF.**
- **Los viewers no mutan configuración ni datos**; solo gestionan su propia
  contraseña, sesiones y 2FA.
- **El owner es el único que gestiona usuarios, reset y capacidades peligrosas.**
- **La allowlist de IPs se evalúa antes de autenticar**, salvo healthchecks.
- **Los errores 5xx no exponen stack ni rutas internas.**
- **Los estáticos son una lista cerrada.** No agregues serving arbitrario.
- **El HTML escapa datos de usuario** antes de insertarlos.
- **Cambiar el token de Discord requiere reiniciar**; el resto de conexiones se
  recargan sin reinicio.

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Exponer el panel a Internet | loopback, túnel, TLS, allowlist de IPs |
| Robo de cookie | HttpOnly, SameSite, Secure, sesión opaca hasheada |
| CSRF | token por sesión en cabecera |
| Fuerza bruta | scrypt, rate limit, 2FA |
| XSS | CSP, escape de HTML, sin scripts inline |
| Path traversal | mapa fijo y `resolveStaticPath` |
| Fuga de secretos en logs/audit | `redactSecrets` y respuestas de estado |
| Métricas públicas | loopback o bearer token |

## Convenciones

- Valida el body con zod y devuelve un mensaje legible, sin datos sensibles.
- Usa `requireMutation(request, reply, auth, 'admin'|'owner')` para mutaciones.
- Audita cada cambio con `memory.audit({actor, action, target, detail, ip})`.
- No escribas HTML con concatenación de datos sin `esc()`.
- Si agregas una pestaña, actualiza `TABS`, `TAB_GROUPS`, `TAB_META`, el render
  y las pruebas.
- Si agregas un archivo estático, actualiza el mapa de `staticFiles` y el test de
  cabeceras.
