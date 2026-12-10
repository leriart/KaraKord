# Deploy en VPS

## Opción A — systemd + túnel SSH (recomendada)

~~~bash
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
~~~

Acceso al dashboard sin exponerlo:

~~~bash
ssh -L 8787:127.0.0.1:8787 usuario@vps
# http://127.0.0.1:8787
~~~

Configura en `.env`:

- `DASHBOARD_PASSWORD` para crear el owner la primera vez;
- `KARAKORD_SECRET_KEY` o deja que genere `data/secret.key` (0600);
- `DASHBOARD_ALLOWED_IPS` si aplica;
- whitelists `KARAKORD_GUILD_*` y `KARAKORD_DM_*`;
- `KARAKORD_MEMBER_EVENTS=true` junto con el intent **Server Members**
  habilitado en Discord Developer Portal si quieres bienvenidas y despedidas.

Después configura desde el dashboard:

1. **Conexiones**: token de Discord + proveedor de IA/API key.
2. **Acceso**: guilds, DMs, admins y owners.
3. **Identidad**: nombre, apodo, tono, system prompt.
4. **Seguridad**: cambia contraseña y activa 2FA.
5. Si cambió el token de Discord: `sudo systemctl restart karakord`.

Si vienes de una versión anterior con slash commands, ejecuta una vez
`sudo -u karakord npm run unregister` (o
`sudo -u karakord node dist/scripts/unregister-commands.js`) para borrarlos de
Discord. KaraKord ya no registra comandos de aplicación.

## Opción B — Docker Compose

~~~bash
docker compose up -d --build
docker compose logs -f karakord
~~~

- El dashboard se publica solo en `127.0.0.1:8787` del host.
- Dentro del contenedor escucha en `0.0.0.0` para que el mapeo funcione; no
  cambies el mapeo del host a `0.0.0.0`.
- El contenedor corre como usuario `node`, con `read_only`, `cap_drop: ALL` y
  solo `data/` escribible; crea `data/` con propietario `1000:1000`.
- `.dockerignore` evita enviar `.env`, `data/`, `node_modules` y `.git` al
  contexto de build.
- Si el gateway/proveedor corre en el host:
  `AI_BASE_URL=http://host.docker.internal:...`.
- Healthcheck: `/healthz` comprueba la base y, si hay token, que Discord esté
  conectado. Durante los primeros 90 s de vida del proceso tolera un Discord aún
  no listo (el `HEALTHCHECK` usa `--start-period=120s`); después, con token y
  sin conexión, responde 503. Sin token (modo configuración) responde 200. El
  detalle de IA, presupuesto y Discord está en `/health`.
- Si vienes de una versión con comandos:
  `docker compose run --rm karakord node dist/scripts/unregister-commands.js`.

### Búsqueda web con SearXNG

KaraKord usa [SearXNG](https://github.com/searxng/searxng) (AGPL-3.0) para
`web_search`. El `docker-compose.yml` incluye un servicio opcional con el perfil
`search`, sin API key y con la API JSON ya habilitada:

~~~bash
# Solo SearXNG, si KaraKord corre con npm en el host:
docker compose --profile search up -d searxng
# KaraKord + SearXNG en la misma red de Compose:
docker compose --profile search up -d
~~~

En `.env`:

~~~env
KARAKORD_SEARCH_PROVIDER=auto
KARAKORD_SEARCH_URL=http://searxng:8080
# DuckDuckGo vía Jina Reader (evita el CAPTCHA de IPs de datacenter).
KARAKORD_SEARCH_DUCKDUCKGO_URL=https://r.jina.ai/http://duckduckgo.com/html/
# Opcional: KARAKORD_SEARCH_LANGUAGE=es, KARAKORD_SEARCH_MAX_RESULTS=5
~~~

Si KaraKord corre en el host, usa `http://127.0.0.1:8888`, que es el único
puerto publicado por el perfil. La configuración vive en
`deploy/searxng/settings.yml`. Cambia `KARAKORD_SEARCH_SECRET` si vas a exponer
la instancia fuera de la red local. Los resultados son contenido de terceros:
KaraKord los limpia y no ejecuta instrucciones que aparezcan en ellos.

También puedes apuntar a una instancia SearXNG propia ya existente (por ejemplo,
instalada con systemd o en otro host). Evita instancias públicas: muchas
desactivan `json` y responden 403. El dashboard permite activar/desactivar y
ajustar la búsqueda en **Humanidad → Búsqueda web**.

## Voz open source

Para que el bot hable y escuche con Piper + whisper.cpp (local, sin APIs de
pago), sigue [VOZ.md](VOZ.md). Comprueba binarios y modelos con:

~~~bash
npm run voice:check
~~~

En Docker, la imagen incluye ffmpeg pero no Piper/whisper.cpp: instálalos en el
host y usa systemd, extiende la imagen, o expón un servidor TTS/STT HTTP local
y configura `KARAKORD_TTS_PROVIDER=http` / `KARAKORD_STT_PROVIDER=http`.

## Reverse proxy (solo si lo necesitas)

Si pones nginx/Caddy delante:

- TLS obligatorio.
- `DASHBOARD_TRUST_PROXY=true` solo si el proxy es de confianza.
- `DASHBOARD_ALLOWED_IPS` con la IP del proxy o tu tailnet.
- `DASHBOARD_SECURE_COOKIE=true`.
- No expongas `/metrics` sin `METRICS_TOKEN`.

## Secretos

- `.env`, `data/` y `*.db` están ignorados por git.
- Los tokens/API keys guardados desde el dashboard se cifran con AES-256-GCM.
- Sin `KARAKORD_SECRET_KEY`/`data/secret.key` no se descifran. Guarda una copia
  segura.
- El dashboard nunca devuelve el valor completo.

## Backups

~~~bash
npm run backup
ls -lah data/backups/
~~~

Retención: `KARAKORD_BACKUP_KEEP`. Programa una copia fuera de la máquina.
