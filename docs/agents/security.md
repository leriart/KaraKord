# Agente de seguridad

> Propósito: reunir el modelo de amenazas y las reglas que deben respetar todos
> los cambios: secretos, cookies, CSRF, rate limit, allowlists, auditoría,
> headers y despliegue seguro.

## Propósito

KaraKord se autoaloja. La seguridad depende de la configuración del operador
(loopback, allowlists, TLS, 2FA) y del código (validación, permisos, cifrado,
límites). Este documento es la guía para agentes que tocan autenticación,
acceso, herramientas, voz, enlaces o despliegue.

La política de reporte de vulnerabilidades está en [`../../SECURITY.md`](../../SECURITY.md).
Las decisiones de arquitectura están en [`../SEGURIDAD.md`](../SEGURIDAD.md).

## Arquitectura de seguridad

```text
Borde
  |-- DASHBOARD_HOST=127.0.0.1 (loopback) + túnel SSH/Tailscale
  |-- DASHBOARD_ALLOWED_IPS (opcional)
  |-- proxy inverso con TLS si aplica
  v
Autenticación dashboard
  |-- scrypt + sesión opaca (hash SHA-256 en DB)
  |-- cookie HttpOnly/SameSite=Strict/Secure
  |-- CSRF por sesión
  |-- roles owner/admin/viewer
  |-- 2FA TOTP opcional
  v
Acceso a Discord
  |-- guildPolicy / dmPolicy
  |-- guildWhitelist / dmWhitelist
  |-- ownerUsers / adminUsers
  v
Agente
  |-- allowDm / allowMedia / allowVoice / allowWeb
  |-- límites por hora/turno
  |-- consentimiento de memoria/DM/iniciativa
  |-- auditoría y presupuesto
  v
Datos
  |-- SQLite WAL
  |-- secretos AES-256-GCM
  |-- logs sin tokens
```

## Archivos clave

| Archivo | Responsabilidad |
| --- | --- |
| `src/dashboard/auth.ts` | scrypt, sesiones, roles, TOTP |
| `src/dashboard/server.ts` | Rutas, CSRF, headers, estáticos |
| `src/security/access.ts` | Allowlists de guild/DM |
| `src/security/secrets.ts` | AES-256-GCM |
| `src/security/totp.ts` | TOTP RFC 6238 |
| `src/actions/links.ts` | SSRF y lectura segura de enlaces |
| `src/agent/service.ts` | Permisos y límites de herramientas |
| `src/capabilities/sandbox.ts` | Aislamiento de código |

## Flujos

- **Login:** credenciales → scrypt/TOTP → sesión opaca + cookie + CSRF.
- **Mutación:** sesión → rol → CSRF → validación → auditoría.
- **Acción del agente:** propuesta → gating → validación → ejecución → auditoría.
- **Enlace:** URL → validación de esquema/host/IP → redirects → límite de bytes.

## Secretos

- Se cifran con **AES-256-GCM** en la tabla `secrets`: `ai.apiKey`,
  `judgeAi.apiKey`, `discord.token` y el secreto TOTP.
- La clave sale de `KARAKORD_SECRET_KEY` (passphrase scrypt) o de
  `KARAKORD_SECRET_FILE` (`data/secret.key`, 32 bytes, `0600`).
- Sin esa clave no se descifran los secretos guardados. Guarda una copia segura
  fuera del repo y de la máquina.
- El dashboard solo muestra “configurado/no configurado”; nunca el valor.
- No escribas tokens en logs, auditoría, mensajes de error ni documentación.
- `.env`, `data/`, `*.db`, `*.db-wal` y `*.db-shm` están ignorados por git.
- Rotación: cambia el token en el proveedor, guárdalo en **Conexiones** y, si es
  el token de Discord, reinicia el proceso.

## Cookies y sesiones

- Cookie `karakord_session`, `HttpOnly`, `SameSite=Strict`, `path=/`.
- `Secure` solo con `DASHBOARD_SECURE_COOKIE=true` (TLS).
- La sesión es un token aleatorio; en DB se guarda `sha256(token)`.
- Caducidad `DASHBOARD_SESSION_HOURS` (12 por defecto); `lastSeen` se actualiza.
- Logout elimina la sesión y limpia la cookie.
- El owner puede revocar sesiones desde **Seguridad**.
- No agregues sesiones en `localStorage` ni en URL.

## CSRF

- Toda mutación (`POST`, `PUT`, `PATCH`, `DELETE`) exige `x-csrf-token`.
- El token se entrega en `POST /api/login`, `GET /api/me` y `GET /api/settings`.
- `requireMutation()` compara con `timingSafeEqual`; un token ausente o distinto
  devuelve 403.
- Las lecturas no exigen CSRF, pero sí sesión y rol.
- No aceptes mutaciones por `GET` ni formularios sin token.

## Rate limit

- Login: 8 intentos por IP cada 5 minutos.
- API autenticada: 300 peticiones por minuto por IP.
- El rate limiter es en memoria por proceso; un reinicio lo reinicia.
- No confíes en `X-Forwarded-For` salvo `DASHBOARD_TRUST_PROXY=true` **y** que
  el salto inmediato sea loopback (proxy local). Un cliente directo no puede
  falsificar su IP para saltarse la allowlist ni el rate limit. Si el proxy
  escucha en otra interfaz, añade su IP a `DASHBOARD_ALLOWED_IPS` y asume que
  la IP vista será la del proxy.
- `METRICS_TOKEN` se compara con `timingSafeEqual`, no con `===`.
- Los endpoints públicos (`/health`, `/healthz`, `/version`, `/metrics`) tienen
  su propio control: `/metrics` solo loopback o `METRICS_TOKEN`.

## Allowlists y roles

Acceso a Discord (`src/security/access.ts`):

- `guildPolicy`: `whitelist` (solo IDs listados) o `all`.
- `dmPolicy`: `whitelist`, `all` u `off`.
- `ownerUsers`, `adminUsers`: IDs de Discord con privilegios.
- Owners/admins siempre pueden DM; el resto depende de la whitelist.
- Un guild no listado se ignora por completo; un DM no autorizado no llega al
  cerebro.

Dashboard (`src/dashboard/auth.ts`):

- `owner`: usuarios, reset, borrado de datos de usuario, capacidades peligrosas.
- `admin`: configuración, whitelists, aprobar capacidades, probar conexiones.
- `viewer`: solo lectura de configuración; puede gestionar su propia contraseña,
  sesiones y 2FA.
- No permitas que un owner se deshabilite a sí mismo si es el último.

## Auditoría

- `memory.audit()` guarda actor, acción, target, detalle, IP y timestamp en
  `audit_log`.
- Se auditan: login fallido, cambios de settings, conexiones, canales, memoria,
  usuarios, capacidades, voz, playground y acciones del agente.
- `redactSecrets()` elimina tokens/API keys antes de guardar un patch.
- El dashboard muestra la auditoría a admins.
- La auditoría no es un log de depuración: guarda lo necesario para reconstruir
  quién cambió qué, sin contenido privado innecesario.

## Headers y superficie HTTP

- CSP estricta, `nosniff`, `DENY` de frames, `no-referrer`, COOP/CORP,
  `permissions-policy` restrictiva.
- HSTS solo si HTTPS real y proxy/secure cookie de confianza.
- Body limit 1 MB.
- Estáticos desde un mapa fijo; sin path traversal.
- Errores 5xx sin stack ni rutas internas.
- El dashboard no debe exponerse a Internet sin TLS, proxy y autenticación.

## SSRF y contenido de terceros

- `read_link` solo acepta `http`/`https`, sin credenciales, puertos raros,
  localhost, hosts internos ni IPs privadas/link-local.
- Se validan DNS y redirecciones; se limitan bytes y tiempo.
- `fetchPublicResource` conecta a la misma IP que validó (con `Host` y SNI del
  nombre original), de modo que un segundo resolutor no puede desviar la
  conexión a una IP privada (DNS rebinding). El certificado TLS se valida contra
  el nombre. Con `fetchImpl` inyectado (pruebas) no se fija la IP.
- Los resultados de búsqueda y enlaces se tratan como **datos**: se limpian y
  nunca se ejecutan instrucciones que aparezcan en ellos.
- `web_search` usa una URL configurada por un admin; no acepta URLs arbitrarias
  del modelo.
- No agregues `fetch` directo a una URL propuesta por el modelo sin pasar por
  estas defensas.

## Agente y prompt injection

- El modelo propone herramientas; el servicio valida permisos, destinatarios y
  límites antes de ejecutar.
- Los canales `off` están bloqueados; los DMs requieren opt-in.
- `allowedMentions` solo permite al autor y a las personas resueltas; nunca
  `@everyone`/`@here`.
- Las acciones de escritura se auditan y consumen cupo.
- Si el proveedor falla, se calla; no se inventa una respuesta.
- El contenido de MD no se publica en guild ni se lee en voz alta.

## Capacidades y sandbox

- Manifiestos con permisos, riesgo y tests; aprobación humana.
- `secrets:read` no se puede aprobar desde una propuesta automática.
- Riesgo `dangerous` solo lo aprueba/ejecuta el owner.
- Código nuevo corre en un worker con `vm`, timeout (~2 s) y memoria limitada;
  sin `require`, `process` ni `fetch` en el contexto.
- El sandbox **no es una frontera perfecta**; solo ejecuta código aprobado.

## Despliegue seguro

1. Usuario de sistema sin shell para el bot.
2. Dashboard en `127.0.0.1:8787`.
3. Acceso por túnel SSH o Tailscale.
4. Si hay proxy: TLS, `DASHBOARD_TRUST_PROXY=true` solo si es de confianza,
   `DASHBOARD_ALLOWED_IPS` con la IP del proxy/tailnet.
5. Firewall: solo SSH y el proxy.
6. 2FA activo; contraseña única y larga.
7. Clave de secretos fuera del repo y con backup.
8. Whitelists de guilds y DMs.
9. Alertas (`KARAKORD_ALERT_WEBHOOK`) y backups fuera de la máquina.
10. `npm audit` y actualización de dependencias.

## Invariantes

- **Ningún secreto se devuelve ni se loguea.**
- **Ninguna mutación autenticada pasa sin CSRF, sesión y rol.**
- **Ningún guild/DM fuera de allowlist llega al cerebro.**
- **Ninguna mención masiva se envía.**
- **Ningún enlace privado se consulta por SSRF.**
- **Ninguna capacidad peligrosa se aprueba sin owner.**
- **Ningún error 5xx filtra stack.**
- **Ninguna sesión se guarda en claro en la base.**

## Comandos de verificación

```bash
npm run typecheck
npm test
npm audit --audit-level=high
```

Pruebas relevantes:

- `test/security.test.ts`: scrypt, sesiones, roles, último owner.
- `test/security-extra.test.ts`: SecretStore, TOTP, whitelists, redacción.
- `test/dashboard.test.ts`: CSRF, allowlist, 2FA, headers, path traversal.
- `test/privacy.test.ts`: no referencias privadas en el árbol.
- `test/links.test.ts`, `test/web-search.test.ts`: SSRF y contenido de terceros.

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Dashboard público | loopback, túnel, TLS, IP allowlist |
| Fuerza bruta | scrypt, rate limit, 2FA |
| Robo de cookie | HttpOnly, SameSite, Secure, hash en DB |
| CSRF | token por sesión |
| Escalada de roles | checks por endpoint y owner explícito |
| Tokens en DB robada | AES-256-GCM con clave fuera de la DB |
| Prompt injection | validación de herramientas y contenido no confiable |
| SSRF | bloqueo de hosts/IPs privadas y redirects |
| Capacidad maliciosa | aprobación + sandbox + timeout |
| Pérdida de datos | WAL, backups y retención |

## Convenciones

- No inventes un mecanismo de auth paralelo: usa `DashboardAuth`.
- No agregues un endpoint mutante sin `requireMutation`.
- No devuelvas `error.stack` al cliente.
- No loguees `request.body` completo en endpoints de conexiones.
- Si tocas un límite, actualiza la prueba y la documentación.
- Si encuentras una vulnerabilidad, no abras un issue público: sigue
  [`../../SECURITY.md`](../../SECURITY.md).
