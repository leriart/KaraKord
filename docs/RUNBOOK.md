# Runbook de incidentes

## El bot no arranca o no responde en Discord

- Si el dashboard está disponible pero el bot no aparece, revisa **Conexiones**:
  token configurado, client id y guild. Si acabas de guardar el token de
  Discord, reinicia el proceso.
- Si el guild no está en la whitelist (**Acceso**), el bot lo ignora por diseño.

1. `docker compose logs karakord` o `journalctl -u karakord -n 100`.
2. Si es `ConfigError`, falta `DISCORD_TOKEN`, `KARAKORD_GATEWAY_TOKEN` o
   `DASHBOARD_PASSWORD` (solo bootstrap).
3. Si es `MODULE_NOT_FOUND`, revisa que ejecutas `node dist/src/index.js` y que
   hiciste `npm run build`.
4. Si SQLite falla, revisa permisos de `data/` y espacio en disco.

## Proveedor de IA caído o lento

- Síntoma: logs `Fallo del puente de IA`; el bot calla (no inventa).
- Usa **Conexiones → Probar IA**. Revisa base URL, modelo, API key y, si es un
servicio local, que esté escuchando. El detalle aparece en `/health`.
- El bot reintenta 2 veces; si persiste, no hay respuesta hasta recuperar.
- El dashboard muestra el check `gateway` en rojo y `/health` devuelve 503.

## Dos bots en el mismo guild

- Desactiva el bot nativo de OpenClaw o KaraKord en ese guild.
- Nunca enciendas dos instancias con el mismo token.
- Verifica `client.user.id` en logs.

## Rate limit de Discord (429)

- La cola de envío limita por canal y globalmente.
- Si Discord devuelve 429, no reintentes en bucle; revisa logs y baja
  `KARAKORD_MAX_RESPONSES`/respuestas por hora.
- Evita respuestas que manden varios mensajes seguidos.

## 2FA o acceso al dashboard

- Si pierdes el TOTP, usa un backup de la DB o crea un owner nuevo con la base
  parada; el secreto TOTP está cifrado con la clave de secretos.
- Si `DASHBOARD_ALLOWED_IPS` bloquea tu IP, entra por el túnel/VPN o cambia la
  lista en `.env` y reinicia.
- Si olvidaste la contraseña y no hay otro owner, restaura un backup o crea un
  owner con un script de mantenimiento.

## La voz queda colgada

- Pídele en el canal «sal del canal de voz» o usa `POST /api/voice/leave {guildId}`.
- Revisa `ffmpeg`, `ffprobe`, `opusscript`, permisos de voz y que el canal no
  esté vacío.
- El manager cierra por inactividad (`KARAKORD_VOICE_IDLE_TIMEOUT_SECONDS`) y por
  sesión (`KARAKORD_VOICE_MAX_SESSION_MINUTES`).
- Si el proceso queda con conexiones zombis, reinicia el bot; no hay estado
  persistente de voz.

## Coste disparado

- Dashboard → Resumen: coste del día y por canal.
- Baja `budget.dailyCents` o sube cooldowns desde ajustes.
- El bot deja de intervenir sin mención cuando se agota el presupuesto; DM,
  mención o respuesta al bot siguen funcionando (decisión consciente).
- Revisa que no haya dos instancias consumiendo.

## Base de datos corrupta

1. Para el bot.
2. Conserva `data/karakord.db` y `-wal`.
3. Restaura el backup más reciente de `data/backups/`:
   `cp data/backups/karakord-<fecha>.db data/karakord.db`
4. Borra `-wal`/`-shm` antiguos si el backup es consistente.
5. Arranca y verifica `/health` y `/api/overview`.

## Migración fallida

- Al arrancar se crea `data/backups/pre-migration-vN-*.bak` antes de migrar.
- Restaura ese archivo sobre `karakord.db` y vuelve a la versión anterior del
  código.
- Nunca edites `schema_migrations` a mano sin backup.

## Token comprometido

1. Rota `KARAKORD_GATEWAY_TOKEN` en OpenClaw y `.env`.
2. Rota `DISCORD_TOKEN` en el portal de Discord.
3. Revisa `audit_log` y logs de acceso al dashboard.
4. El dashboard nunca mostró el token completo; aun así, asume exposición si
   hubo acceso a la máquina.

## Dashboard bloqueado

- Recupera el owner desde la consola del VPS:
  `NEW_DASHBOARD_PASSWORD='...' npm run reset-password -- --username owner`
  (en Docker: `docker compose run --rm -e NEW_DASHBOARD_PASSWORD=... karakord node dist/scripts/reset-password.js`).
  Esto actualiza la contraseña y cierra todas las sesiones.
- Si el owner está deshabilitado y es el último, la API lo impide; usa el script
  anterior (también lo reactiva).
- Si perdiste el 2FA, el script anterior no lo desactiva: restaura un backup o
  limpia `totp_enabled`/`totp_secret` y el secreto `totp:<id>` con la DB parada.
- El dashboard solo escucha en loopback; usa túnel SSH.

## Backups

~~~bash
npm run backup
ls -lah data/backups/
~~~

Retención: `KARAKORD_BACKUP_KEEP` (7 por defecto). El backup diario corre a las
03:00 en `KARAKORD_TIMEZONE`.
