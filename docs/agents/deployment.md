# Agente de despliegue

> Propósito: documentar cómo desplegar y actualizar KaraKord en un VPS con
> systemd o Docker, con secretos, backups y verificaciones seguras.

## Propósito

KaraKord está diseñado para un VPS pequeño, un solo proceso Node y SQLite. No
necesita Postgres, Redis ni colas externas. La guía canónica de operación está en
[`../DEPLOY.md`](../DEPLOY.md) y el runbook en [`../RUNBOOK.md`](../RUNBOOK.md).
Este documento resume las decisiones y los pasos que un agente debe respetar.

## Arquitectura de despliegue

```text
VPS
  |-- systemd (recomendado) o Docker Compose
  |-- /opt/karakord o /app
  |-- data/ (SQLite, backups, voz, música, imágenes)
  |-- .env o EnvironmentFile
  |-- dashboard 127.0.0.1:8787
  `-- túnel SSH / Tailscale / proxy TLS
```

## Archivos clave

| Archivo | Uso |
| --- | --- |
| `Dockerfile` | Build multi-stage Node 22, ffmpeg, usuario `node` |
| `docker-compose.yml` | Bot + SearXNG opcional, loopback, `read_only`, volumen `data/` |
| `.dockerignore` | Excluye `.env`, `data/`, `node_modules`, `.git` |
| `deploy/karakord.service` | Unidad systemd endurecida |
| `deploy/searxng/settings.yml` | SearXNG con API JSON |
| `deploy/sherpa`, `deploy/supertonic`, `deploy/vosk` | Servicios locales de voz |
| `.env.example` | Variables y valores por defecto |
| `docs/DEPLOY.md` | Guía paso a paso |
| `docs/RUNBOOK.md` | Operación e incidentes |

## Flujo de despliegue

1. Instalar/actualizar código y dependencias.
2. Configurar `.env`/`EnvironmentFile` y `data/` con permisos correctos.
3. Compilar (`npm run build`) y arrancar el servicio.
4. Verificar `/healthz`, logs y dashboard por túnel.
5. Configurar conexiones, acceso, identidad y 2FA desde el panel.
6. Programar backups y probar una restauración.

## Opción A: systemd (recomendada)

```bash
sudo useradd --system --home /opt/karakord --shell /usr/sbin/nologin karakord
sudo mkdir -p /opt/karakord /etc/karakord
sudo rsync -a --delete ./ /opt/karakord/ --exclude node_modules --exclude data
cd /opt/karakord
sudo -u karakord npm ci
sudo -u karakord npm run build
sudo -u karakord npm prune --omit=dev
sudo install -m 600 .env /etc/karakord/karakord.env
sudo cp deploy/karakord.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now karakord
```

La unidad usa `ProtectSystem=strict`, `NoNewPrivileges`, `PrivateTmp`,
`RestrictAddressFamilies`, `ReadWritePaths=/opt/karakord/data` y
`EnvironmentFile=/etc/karakord/karakord.env`. `TimeoutStopSec=45` deja margen
al cierre ordenado (respuestas en curso, scheduler y SQLite).

Acceso al dashboard:

```bash
ssh -L 8787:127.0.0.1:8787 usuario@vps
# http://127.0.0.1:8787
```

## Opción B: Docker Compose

```bash
docker compose up -d --build
docker compose logs -f karakord
```

Detalles:

- El host publica `127.0.0.1:8787:8787`; **no** cambies a `0.0.0.0`.
- Dentro del contenedor el dashboard escucha en `0.0.0.0` para que el mapeo
  funcione.
- El contenedor corre como `node`, con `read_only: true`, `cap_drop: ALL`,
  `no-new-privileges` y solo `./data:/app/data` escribible.
- Crea `data/` con propietario `1000:1000` para que el usuario `node` pueda
  escribir.
- `DASHBOARD_PUBLIC_DIR=/app/dashboard` y `NODE_ENV=production` ya están en la
  imagen.
- Healthcheck: `/healthz` (DB + Discord). En modo configuración sin token
  responde 200; con token y sin conexión, 503. Durante los primeros 90 s tras
  arrancar tolera un Discord aún no listo para no reiniciar en bucle (el
  contenedor usa `--start-period=120s`). El detalle de IA está en
  `/health`.
- `stop_grace_period` es 45 s: el cierre interno espera hasta 15 s respuestas en
  curso y 3 s al scheduler, con margen para I/O.
- Si el proveedor corre en el host: `AI_BASE_URL=http://host.docker.internal:...`.
- La imagen incluye ffmpeg, pero **no** Piper ni whisper.cpp. Para voz local usa
  systemd, extiende la imagen o configura TTS/STT HTTP.

SearXNG opcional:

```bash
docker compose --profile search up -d
```

Configura `KARAKORD_SEARCH_URL=http://searxng:8080` si el bot está en la misma
red de Compose, o `http://127.0.0.1:8888` si corre en el host.

## Variables de arranque

Mínimas:

```env
DISCORD_TOKEN=<token>
DISCORD_CLIENT_ID=<application-id>
DASHBOARD_PASSWORD=<password-larga>
AI_PROVIDER=openai-compatible
AI_BASE_URL=<url>
AI_MODEL=<modelo>
AI_API_KEY=<api-key>
KARAKORD_SECRET_KEY=<passphrase-o-deja-que-genere-secret.key>
KARAKORD_GUILD_POLICY=whitelist
KARAKORD_GUILD_WHITELIST=<guild-id>
KARAKORD_DM_POLICY=whitelist
KARAKORD_OWNER_IDS=<user-id>
```

`assertRuntimeConfig()` falla si falta el token de Discord o la contraseña
inicial del dashboard (salvo que ya existan usuarios o se permita modo
configuración). Si `KARAKORD_VOICE_ENABLED=true`, exige TTS y STT configurados.

## Primer arranque

1. Copia `.env.example` a `.env` y completa lo mínimo.
2. Arranca el proceso o `docker compose up -d --build`.
3. Abre el dashboard por túnel y entra como `owner`.
4. **Conexiones:** token de Discord, proveedor de IA y API key.
5. **Acceso:** guilds, DMs, admins y owners.
6. **Identidad:** nombre, apodo, tono y prompt.
7. **Seguridad:** cambia la contraseña y activa 2FA.
8. Si cambió el token de Discord: reinicia el servicio.

## Actualización

```bash
# systemd
cd /opt/karakord
sudo -u karakord git pull --ff-only
sudo -u karakord npm ci
sudo -u karakord npm run build
sudo systemctl restart karakord
sudo journalctl -u karakord -f

# Docker
docker compose pull
docker compose up -d --build
docker compose logs -f karakord
```

Las migraciones de SQLite se aplican al abrir la base; antes de migrar se crea
`pre-migration-vN-<timestamp>.bak`. Haz un backup manual antes de actualizar si
el cambio toca datos:

```bash
npm run backup
ls -lah data/backups/
```

## Backups

- Automático diario a las 03:00 (zona del bot).
- Manual: `npm run backup`.
- Directorio: `KARAKORD_BACKUP_DIR` (`./data/backups`).
- Retención: `KARAKORD_BACKUP_KEEP`.
- Copia el backup fuera de la máquina; el mismo disco no protege de pérdida
  total.
- Sin `KARAKORD_SECRET_KEY`/`secret.key`, los tokens cifrados del backup no se
  pueden descifrar. Guarda la clave por separado.

## Reverse proxy (opcional)

Si pones nginx/Caddy delante:

- TLS obligatorio.
- `DASHBOARD_TRUST_PROXY=true` solo si el proxy es de confianza **y su salto es
  loopback**; con otro salto la cabecera se ignora y se ve la IP del proxy.
- `DASHBOARD_ALLOWED_IPS` con la IP del proxy o tailnet.
- `DASHBOARD_SECURE_COOKIE=true`.
- No expongas `/metrics` sin `METRICS_TOKEN`.
- No publiques el puerto del dashboard directamente.

## Invariantes

- **Un solo proceso escribe la SQLite.** No escales horizontalmente sin rediseñar.
- **`data/` es el único volumen persistente.**
- **El dashboard no se publica en `0.0.0.0` del host.**
- **Los secretos no van en la imagen ni en el repositorio.**
- **El backup se hace antes de migrar.**
- **El token de Discord requiere reinicio**; los demás cambios de conexión no.
- **El apagado ordenado cabe en la gracia de 45 s** y SQLite se cierra siempre.
- **La voz local necesita binarios/modelos dentro del entorno** donde corre el
  proceso.

## Comandos de verificación

```bash
npm run typecheck
npm run build
npm run smoke
curl -fsS http://127.0.0.1:8787/healthz
curl -fsS http://127.0.0.1:8787/health
docker compose config
```

En systemd:

```bash
systemctl status karakord
journalctl -u karakord -n 100 --no-pager
```

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Dashboard expuesto | loopback, túnel, TLS, firewall |
| Pérdida de datos | backup diario + copia externa |
| Permisos de `data/` en Docker | `chown 1000:1000` |
| Token inválido tras actualizar | reiniciar el servicio |
| Migración fallida | backup pre-migración y backup manual |
| Voz sin binarios | `npm run voice:check`; systemd o HTTP |
| `read_only` rompe escritura | solo `data/` es escribible |

## Convenciones

- No agregues un servicio externo obligatorio (Postgres, Redis) sin una decisión
  de arquitectura del Maestro.
- Documenta toda variable nueva en `.env.example` y en este archivo.
- Los cambios de despliegue deben mantener el dashboard en loopback.
- No incluyas rutas absolutas de una instalación concreta en docs; usa
  `/opt/karakord` como ejemplo.
