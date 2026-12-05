# Seguridad

Diseño para un bot que corre en un VPS y se administra desde un dashboard. El
objetivo es que **solo los administradores** puedan entrar y que los tokens no
se filtren. Para reportar vulnerabilidades, usa [SECURITY.md](../SECURITY.md).

## Modelo de amenazas

| Amenaza | Mitigación |
| --- | --- |
| Acceso público al dashboard | bind a `127.0.0.1`, túnel SSH/Tailscale, `DASHBOARD_ALLOWED_IPS`, firewall |
| Fuerza bruta de contraseña | scrypt, rate limit de login, contraseña mínima, 2FA TOTP |
| Robo de cookie | HttpOnly, SameSite=Strict, `Secure` con TLS, sesión opaca hasheada en DB |
| CSRF | token por sesión en `x-csrf-token`, obligatorio en mutaciones |
| Robo de tokens desde la DB | AES-256-GCM con clave fuera de la DB (`KARAKORD_SECRET_KEY` o archivo 0600) |
| Escalada de privilegios | roles owner/admin, checks por endpoint, whitelist de Discord |
| Abuso del bot en otros guilds | whitelist de guilds; los no listados se ignoran |
| Spam/coste por DMs | whitelist de DMs o `off`; admins/owners siempre permitidos |
| Prompt injection | contenido no confiable; el agente valida herramientas, permisos, canales y consentimiento antes de actuar |
| Resultados de búsqueda maliciosos | la URL de SearXNG la define un admin; los títulos/fragmentos se limpian, se tratan como datos y nunca se ejecutan ni se siguen sus instrucciones |
| SSRF | solo http/https, sin credenciales/puertos raros, bloqueo de hosts/IP privadas, DNS validado en enlaces, límites de bytes/tiempo y redirecciones |
| Abuso del agente | límites por hora/turno, canales `off` bloqueados, DMs con opt-in, acciones auditadas y tools de escritura acotadas |
| Datos por servidor | persona y contexto local separados por guild; búsqueda de mensajes limitada al canal para no-admins |
| Código de capacidad malicioso | aprobación humana + sandbox worker + timeout + permisos/riesgo |
| Menciones masivas | `allowedMentions` controlado y allowlist solo del autor |
| Pérdida de datos | WAL, backups diarios, retención y restauración documentada |
| Dependencias vulnerables | `npm audit` (0 vulnerabilidades en la verificación actual) |

## Despliegue seguro en VPS

1. Crea un usuario de sistema sin shell para el bot.
2. Mantén el dashboard en `127.0.0.1:8787`.
3. Accede por túnel:
   `ssh -L 8787:127.0.0.1:8787 usuario@vps`.
4. Si necesitas acceso directo, pon nginx/Caddy con TLS y autenticación delante,
   activa `DASHBOARD_TRUST_PROXY=true` solo si el proxy es de confianza y define
   `DASHBOARD_ALLOWED_IPS` con la IP del proxy o tu tailnet.
5. Firewall: SSH y el proxy; nada más.
6. Activa 2FA desde **Seguridad**.
7. Guarda la clave de secretos fuera del repo y haz backup. Sin ella no se
   descifran los tokens guardados.
8. Whitelist de servidores y DMs.
9. Configura alertas (`KARAKORD_ALERT_WEBHOOK`) y backups fuera de la máquina.

## Secretos

- `.env` y `data/` están ignorados por git.
- `KARAKORD_SECRET_KEY` (passphrase) o `data/secret.key` (32 bytes, 0600).
- Se cifran: `ai.apiKey`, `judgeAi.apiKey`, `discord.token` y los secretos TOTP.
- El dashboard solo muestra “configurado/no configurado”, nunca el valor.
- Rotación: cambia el token en el proveedor, guárdalo en **Conexiones** y, si
  es el token de Discord, reinicia el proceso.

## Roles

| Rol | Dashboard | Discord |
| --- | --- | --- |
| owner | usuarios, reset, borrado total, capacidades peligrosas | owner de Discord (`access.ownerUsers`) |
| admin | configuración, whitelists, aprobar capacidades, probar conexiones | admin de Discord (`access.adminUsers`) |
| viewer | solo lectura (no se crea desde la UI) | no aplica |

Los viewers legacy no pueden mutar nada; para una instalación nueva crea solo
owners/admins.

## Verificación

- Tests de auth, CSRF, roles, 2FA, sesiones, IP allowlist y secretos cifrados:
  `npm test`.
- `npm audit` sin vulnerabilidades en la última ejecución.
- Revisa `audit_log` en el dashboard para cada cambio.
