# Security policy

KaraKord se autoaloja. La seguridad de cada instalación depende de su
configuración: acceso al dashboard, tokens de Discord/IA, whitelists y
consentimiento de los usuarios.

## Reportar una vulnerabilidad

No abras un issue público con detalles explotables. Usa el canal privado del
repositorio (Security → Report a vulnerability en GitHub) o contacta al
mantenedor indicado en el perfil del proyecto.

Incluye:

- versión o commit afectado;
- configuración relevante sin secretos;
- pasos mínimos para reproducir;
- impacto esperado;
- propuesta de mitigación, si la tienes.

## Alcance

Entran en alcance:

- fugas de secretos o sesiones;
- bypass de autenticación, CSRF, roles o allowlists;
- SSRF, path traversal, RCE o lectura de archivos;
- abuso de herramientas del agente, DMs o menciones;
- escalado de permisos desde Discord o desde el dashboard;
- denegación de servicio por entradas no acotadas.

No son vulnerabilidades por sí solos:

- que el bot responda de forma inesperada en un guild sin whitelist (revisa
  `KARAKORD_GUILD_POLICY`);
- exponer el dashboard a Internet sin TLS/proxy (está documentado como
  configuración insegura);
- usar una API key o token ya comprometido por el operador.

## Buenas prácticas para operadores

- Dashboard en `127.0.0.1` y túnel SSH/Tailscale.
- Contraseña única, 2FA, `DASHBOARD_SECURE_COOKIE=true` detrás de TLS.
- `KARAKORD_GUILD_POLICY=whitelist`, DMs en `whitelist` u `off`.
- No publiques `.env`, `data/` ni `secret.key`.
- Presupuesto diario y límites de agente bajos.
- Revisa la auditoría y mantén las dependencias actualizadas.
