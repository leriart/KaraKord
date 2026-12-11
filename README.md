<p align="center">
  <img src="docs/assets/banner.png" alt="KaraKord" width="100%">
</p>

# KaraKord

KaraKord es un bot de Discord autocontenido escrito en Node.js y TypeScript, con
persistencia en SQLite y un panel local servido con Fastify. Lee el contexto del
servidor, decide si intervenir, recuerda a las personas con consentimiento,
ejecuta herramientas, participa en voz y genera imágenes. Está pensado para
correr 24/7 en un VPS pequeño y para que cada operador defina su propia
identidad, personalidad y límites.

El repositorio no incluye una persona fija ni datos de una instalación concreta:
la identidad, el tono, los límites y los recuerdos se definen en la configuración
y en el panel.

`Node.js 22 o superior` | `Licencia MIT` | `Versión 0.3.0`

## Contenido

- [Características](#características)
- [Requisitos](#requisitos)
- [Inicio rápido](#inicio-rápido)
- [Configuración](#configuración)
- [Uso](#uso)
- [Herramientas del agente](#herramientas-del-agente)
- [Arquitectura](#arquitectura)
- [Panel de control](#panel-de-control)
- [Despliegue](#despliegue)
- [Desarrollo y pruebas](#desarrollo-y-pruebas)
- [Seguridad y privacidad](#seguridad-y-privacidad)
- [Limitaciones conocidas](#limitaciones-conocidas)
- [Licencia](#licencia)

## Características

### Conversación y participación

- Responde a menciones, respuestas y mensajes directos permitidos; también puede
  intervenir sin mención si el juez de participación lo considera útil.
- Agrupa ráfagas del mismo autor, espera un silencio breve y cancela respuestas
  obsoletas cuando llega un mensaje nuevo.
- Aplica cooldowns, máximo de respuestas por hora, horario silencioso,
  presupuesto diario y política por canal: `social`, `on-topic` u `off`.
- Elige entre responder, reaccionar o callar, y puede acompañar con stickers,
  GIFs, memes o notas de voz.
- Separa el modelo que decide (juez) del que redacta (respuesta). Ambos son
  configurables y pueden usar conexiones distintas.
- Detecta el idioma dominante entre español e inglés y adapta la respuesta.

### Medios y comunidad

- Lee imágenes, stickers, emojis personalizados y GIFs; convierte animaciones al
  primer frame cuando hay `ffmpeg`.
- Busca GIFs en la biblioteca local u Openverse y memes en memegen.link o
  plantillas locales. Tenor es opcional con clave.
- Crea hilos, encuestas, pins, reenvíos e invitaciones cuando los permisos y los
  ajustes lo permiten.

### Memoria

- SQLite en modo WAL con FTS5: mensajes, hechos con confianza y caducidad,
  perfiles, relaciones, compromisos, episodios, notas y vínculos sociales.
- Recall híbrido con búsqueda por texto, embeddings opcionales y expansión por
  persona o relación.
- Memoria aislada por servidor. Los hechos globales requieren consentimiento; el
  contexto privado de los MD no se expone en canales.
- El control de privacidad (consentimiento, exportación y borrado) vive en el
  dashboard, por persona.
- Resúmenes diarios por canal, consolidación de hechos duplicados y retención
  configurable.

### Agente y herramientas

- Function calling nativo cuando el proveedor lo soporta, con un formato JSON de
  respaldo cuando no.
- Las herramientas de lectura y de acción también están disponibles mientras
  redacta una respuesta, no solo después.
- Consulta memoria e historial, mira el servidor, envía mensajes y MD, reacciona,
  crea encuestas e hilos, programa seguimientos, entra a voz y entrega medios.
- Límites configurables de pasos, acciones por hora, mensajes por ejecución, DM,
  medios, voz y búsqueda web.
- Las acciones delicadas pueden requerir aprobación del owner.

### Vida interior y estado humano

- Estado persistente por servidor: energía, disponibilidad, foco por canal,
  pensamientos pendientes, reflexiones y ánimo.
- Ritmo de respuesta configurable: pausas de lectura, typing, ráfagas, doble
  mensaje y autocorrección ocasional.
- Ánimo persistente por servidor, con valencia y activación que decaen con el
  tiempo y matizan el tono.
- Vínculos sociales: bromas internas, apodos, rituales, opiniones propias y
  actividades del servidor.
- El modelo consulta y actualiza ese estado con herramientas; no hay una
  personalidad fija en el código.
- Los avisos automáticos (recordatorio apuntado, dibujo encargado o entregado)
  los redacta el modelo con el carácter configurado; la frase fija es solo el
  respaldo.
- Antes de afirmar que algo ya pasó, cuenta cuántas veces o retoma un tema,
  puede comprobarlo en el historial con sus herramientas.
- Los recuerdos emocionales, límites y reparaciones tienen saliencia y caducidad.

### Voz

- TTS con Piper, Edge, ElevenLabs, Supertonic, HTTP compatible con OpenAI y
  Abacus; STT con whisper.cpp, HTTP, Abacus, ElevenLabs y streaming con
  Sherpa o Vosk.
- Entrada y salida de canales de voz con barge-in, turnos, respuesta por frases
  y detección de fin de turno.
- Música local desde `data/music`, soundboard del servidor y puente de mensajes
  directos al canal de voz.
- Desactivada por defecto. Requiere `ffmpeg` y los binarios o servicios que se
  elijan.

### Imágenes

- Generación asíncrona con un proveedor remoto compatible o con un ComfyUI
  local. En Replicate, el panel consulta el catálogo real por API, permite
  buscar entre los modelos de imagen y recomienda Nano Banana 3 como opción
  general, FLUX 3.1 para máxima calidad y FLUX 2 Pro para volumen.
- Referencias visuales, corrección por identificador, entrega por canal o por MD
  y galería en el panel.
- Permisos de solicitud configurables por rol (`owner`, `admins`, `members`) y
  límite diario para quien no es owner.
- Desactivada por defecto.

### Panel de control

- Fastify más una SPA sin bundler, con diseño Material 3 y tema claro, oscuro o
  automático.
- Secciones para resumen, actividad, servidores, tareas, conexiones, modelos,
  identidad, humanidad, galería, acceso, privacidad, MDs, canales, memoria,
  capacidades, voz, seguridad, sistema, logs, playground, auditoría y usuarios.
- Autenticación con scrypt, sesiones opacas, roles `owner`, `admin` y `viewer`,
  CSRF, 2FA TOTP, allowlist de IPs y rate limit.
- Vista previa con datos falsos, sin token de Discord ni base real.

### Operación

- Un solo proceso Node y una base SQLite local; no requiere Postgres, Redis ni
  colas externas.
- Tareas persistentes: recordatorios, seguimientos, resúmenes diarios, rotación
  de presencia y mantenimiento.
- Healthchecks, métricas Prometheus, coste por tokens y backups desde el panel o
  por script.
- Migraciones de SQLite automáticas al arrancar, con copia previa.

## Requisitos

- Node.js 22 o superior (campo `engines` de `package.json`).
- npm y el `package-lock.json` del repositorio.
- Una aplicación de Discord con bot y token.
- El intent **Message Content** habilitado en Discord Developer Portal. Es
  imprescindible para leer el contenido de los mensajes.
- Opcional: **Server Members Intent** para eventos de miembros y **Presence
  Intent** para estados y actividades. Se activan en el portal y con
  `KARAKORD_MEMBER_EVENTS=true` o `KARAKORD_PRESENCE_EVENTS=true`.
- Un proveedor de IA compatible con uno de estos protocolos: gateway OpenClaw,
  API OpenAI-compatible (`/v1/chat/completions`) o API de Anthropic
  (`/v1/messages`).
- Para voz: `ffmpeg` y `ffprobe`. Para voz local, además, Piper, whisper.cpp,
  Sherpa o Vosk según el proveedor elegido.
- Para imágenes locales: un servidor ComfyUI accesible.
- Para búsqueda web: una instancia SearXNG con API JSON o el puente DuckDuckGo.
- Linux es el entorno de despliegue documentado (systemd y Docker). Node.js
  puede ejecutarse en otras plataformas, pero las guías del repositorio son para
  Linux.

## Inicio rápido

### 1. Clonar e instalar

```bash
git clone https://github.com/leriart/KaraKord.git
cd KaraKord
npm ci
cp .env.example .env
```

### 2. Configurar `.env`

Como mínimo:

```env
DISCORD_TOKEN=<token>
DISCORD_CLIENT_ID=<client-id>
DASHBOARD_PASSWORD=<contraseña-larga-y-única>
```

El token de Discord y la API key de IA también se pueden guardar cifrados desde
el panel. `DASHBOARD_PASSWORD` es obligatoria la primera vez que arranca el
dashboard, porque crea el usuario owner.

La conexión de IA tiene valores iniciales en `.env`; después se puede cambiar en
**Conexiones** y **Modelos** del panel.

### 3. Arrancar

Desarrollo con recarga:

```bash
npm run dev
```

Producción:

```bash
npm run build
npm start
```

El panel queda en `http://127.0.0.1:8787`. Entra con la contraseña del dashboard
y configura identidad, proveedor de IA, canales y acceso.

### 4. Invitar el bot

Sustituye `<client-id>` por el Application ID:

```text
https://discord.com/oauth2/authorize?client_id=<client-id>&permissions=8&scope=bot
```

El permiso de administrador simplifica la puesta en marcha. Si prefieres permisos
mínimos, concédelos según las funciones que vayas a usar: leer y enviar
mensajes, adjuntar archivos, añadir reacciones, gestionar hilos, crear encuestas,
conectar y hablar en voz.

KaraKord no registra slash commands: la interacción es conversacional. Si vienes
de una versión anterior, `npm run unregister` limpia los comandos antiguos.

## Configuración

La configuración combina `.env` y el panel. [`.env.example`](.env.example)
reúne las variables más usadas con comentarios; el esquema completo está en
`src/config.ts`. La identidad del bot se define con `BOT_NAME`,
`BOT_SYSTEM_PROMPT_FILE` y la sección **Identidad** del panel.

| Variable | Valor por defecto | Uso |
| --- | --- | --- |
| `DISCORD_TOKEN` | sin valor | Token del bot. También puede guardarse cifrado desde el panel. |
| `DISCORD_CLIENT_ID` | sin valor | Application ID; necesario para invitar al bot. |
| `DISCORD_GUILD_ID` | sin valor | Guild de desarrollo; se añade a la whitelist. |
| `KARAKORD_MEMBER_EVENTS` | `false` | Eventos de miembros. Requiere el intent en el portal. |
| `KARAKORD_PRESENCE_EVENTS` | `false` | Estados y actividades. Requiere el intent en el portal. |
| `KARAKORD_GUILD_POLICY` | derivado | `whitelist` si hay lista de guilds; si no, `all`. |
| `KARAKORD_GUILD_WHITELIST` | vacío | IDs de servidores permitidos, separados por coma. |
| `KARAKORD_DM_POLICY` | `whitelist` | `whitelist`, `all` u `off`. |
| `KARAKORD_OWNER_IDS` | vacío | IDs con permisos de owner. |
| `KARAKORD_ADMIN_IDS` | vacío | IDs con permisos de administración. |
| `AI_PROVIDER` | `openclaw` | `openclaw`, `openai-compatible` o `anthropic`. |
| `AI_BASE_URL` | `KARAKORD_GATEWAY_URL` | Endpoint del proveedor de IA. |
| `AI_MODEL` | `openclaw/default` | Modelo inicial. |
| `AI_API_KEY` | sin valor | Clave del proveedor. Puede guardarse cifrada en el panel. |
| `KARAKORD_GATEWAY_URL` | `http://127.0.0.1:18789` | Base URL de respaldo para OpenClaw. |
| `KARAKORD_MEMORY_PATH` | `./data/karakord.db` | Archivo SQLite. |
| `KARAKORD_SECRET_KEY` | sin valor | Clave AES-256-GCM. Si falta, se genera `KARAKORD_SECRET_FILE`. |
| `KARAKORD_SECRET_FILE` | `./data/secret.key` | Archivo de clave con permisos `0600`. |
| `DASHBOARD_ENABLED` | `true` | Activa el panel. |
| `DASHBOARD_HOST` | `127.0.0.1` | Interfaz donde escucha. |
| `DASHBOARD_PORT` | `8787` | Puerto del panel. |
| `DASHBOARD_PASSWORD` | sin valor | Contraseña inicial del owner. |
| `KARAKORD_TIMEZONE` | `UTC` | Zona horaria de horarios, resúmenes y recordatorios. |
| `KARAKORD_QUIET_HOURS` | vacío | Horario silencioso para respuestas no dirigidas. |
| `KARAKORD_REPLY_COOLDOWN_MS` | `90000` | Cooldown entre respuestas. |
| `KARAKORD_DAILY_BUDGET_CENTS` | `200` | Presupuesto diario en centavos de USD. |
| `KARAKORD_VOICE_ENABLED` | `false` | Activa la voz. |
| `KARAKORD_TTS_PROVIDER` | `none` | Proveedor de texto a voz. |
| `KARAKORD_STT_PROVIDER` | `none` | Proveedor de voz a texto. |

### Precedencia entre entorno y panel

1. `src/config.ts` valida `.env` y produce la configuración de arranque.
2. El panel guarda los ajustes runtime en la tabla `settings` de SQLite.
3. Si un valor existe en la base, gana sobre el valor equivalente de `.env`.
4. Si un campo no está en la base, se usa el valor derivado de `.env`.
5. **Restablecer ajustes** en el panel borra el documento runtime y vuelve a los
   valores de `.env`.

Los secretos guardados desde el panel viven cifrados en la tabla `secrets`; si
no hay secreto, se usa la variable de entorno correspondiente. Algunas variables
son solo de arranque y requieren reiniciar: `DASHBOARD_*`,
`KARAKORD_MEMORY_PATH`, `KARAKORD_BACKUP_*`, `KARAKORD_EMBEDDINGS_*`,
`KARAKORD_SECRET_*`, las del proveedor de TTS/STT y las del worker de imágenes.
Cambiar el token de Discord también requiere reiniciar el proceso.

El detalle del esquema y las migraciones está en
[`docs/agents/settings.md`](docs/agents/settings.md).

## Uso

### Cómo hablarle

- Menciónalo, responde a uno de sus mensajes o escríbele por MD si la política de
  DMs lo permite.
- En canales `social` puede participar sin mención. En canales `on-topic` el
  umbral es más alto. En canales `off` se ignoran los mensajes.
- La **pausa global** del panel hace que escuche y recuerde, pero no responda,
  reaccione ni tome iniciativa. Solo el owner recibe respuesta por MD.
- No hay comandos con barra: los pedidos se hacen en lenguaje natural, por
  ejemplo un recordatorio, una encuesta, un hilo, un reenvío o una nota de voz.

### Consentimiento y privacidad

La memoria se puede desactivar por persona. Los mensajes directos proactivos y
la iniciativa requieren autorización; el consentimiento se evalúa antes de
escribir memoria, antes de un MD proactivo y antes de una iniciativa.

**Todo se gestiona desde el dashboard**, en *Privacidad por persona*:

- Interruptores de **memoria**, **mensajes directos** e **iniciativa**.
- **Exportar datos**: descarga un JSON con perfil, hechos, compromisos y relaciones.
- **Borrar todos sus datos**: elimina mensajes, hechos, relaciones, compromisos,
  perfil social y consentimientos, y saca a la persona de las listas de acceso.

El bot **no** cambia permisos ni borra datos por frases: «olvídame», «no me
escribas por privado» o «puedes recordarme» son conversación normal. Si alguien
pide algo así, hay que hacerlo desde el panel.

### Políticas de canal y acceso

- `social`: participación más libre, pensada para charla general.
- `on-topic`: umbral más alto; el bot interviene cuando aporta.
- `off`: no responde en ese canal.
- Las allowlists de guilds y DMs se aplican antes de gastar IA. Owners y admins
  son la excepción para DMs.

## Herramientas del agente

El catálogo vive en [`src/agent/tools.ts`](src/agent/tools.ts). El modelo recibe
las herramientas como funciones nativas cuando el proveedor lo permite; si no,
usa un formato JSON de respaldo. `no_action` solo existe para ese respaldo.

### Memoria y personas

| Herramienta | Uso |
| --- | --- |
| `search_memory` | Buscar recuerdos, hechos, relaciones o episodios. |
| `search_history` | Buscar en el historial qué se dijo, con autor y fecha. |
| `count_mentions` | Contar cuántas veces alguien dijo o preguntó algo parecido. |
| `last_interaction` | Ver la última conversación con una persona en el canal. |
| `my_recent_messages` | Revisar lo último que dijo el bot para no repetirse. |
| `get_person` | Ver perfil, relación, gustos, límites y hechos de una persona. |
| `search_notes` | Buscar recuerdos heredados, anécdotas y notas. |
| `remember` | Guardar intereses, límites, notas o compromisos con consentimiento. |
| `remember_moment` | Guardar un momento emocional, una broma o una promesa. |
| `recall_moments` | Recuperar momentos, intereses y límites de una persona. |
| `remember_bond` | Guardar un vínculo del grupo: broma interna, apodo o ritual. |
| `recall_bonds` | Recuperar vínculos relevantes para la persona o el servidor. |
| `forget_bond` | Borrar un vínculo guardado por su identificador. |
| `list_commitments` | Ver compromisos o pendientes abiertos. |
| `complete_commitment` | Marcar un compromiso como cumplido. |

### Servidor y presencia

| Herramienta | Uso |
| --- | --- |
| `search_server` | Buscar mensajes, miembros, canales o roles del servidor. |
| `read_channel` | Leer los últimos mensajes de un canal. |
| `get_message` | Abrir un mensaje concreto por su identificador. |
| `who_is` | Ver datos públicos de alguien del servidor. |
| `server_info` | Ver el resumen del servidor actual. |
| `list_events` | Ver los eventos programados del servidor. |
| `list_servers` | Ver los servidores permitidos donde está el bot. |
| `list_channels` | Ver los canales de texto donde puede escribir. |
| `look_around` | Ver quién está conectado, su estado y actividad. |
| `list_voice` | Ver los canales de voz y quién está dentro. |
| `group_snapshot` | Ver quién participa, qué se dijo y qué quedó pendiente. |

### Mensajes y comunidad

| Herramienta | Uso |
| --- | --- |
| `send_message` | Enviar a un canal o iniciar un MD autorizado. |
| `send_consecutive` | Enviar dos o tres mensajes seguidos, como una persona. |
| `send_followup` | Enviar un segundo mensaje breve con una idea nueva. |
| `reply_message` | Responder citando un mensaje concreto. |
| `edit_own_message` | Editar un mensaje propio anterior. |
| `delete_own_message` | Borrar un mensaje propio anterior. |
| `react` | Reaccionar con un emoji Unicode o del servidor. |
| `create_poll` | Crear una encuesta nativa. |
| `create_thread` | Abrir un hilo a partir de un mensaje. |
| `forward_files` | Reenviar archivos de un mensaje a un canal o por MD. |
| `request_dm` | Pedir un MD a otra persona; si no está autorizada, queda pendiente. |
| `allow_dm_contact` | Autorizar a una persona para recibir MD, solo desde el MD del owner. |
| `list_dm_contacts` | Ver las personas autorizadas para recibir MD. |
| `set_persona` | Cambiar nombre, apodo, tono o personalidad solo en el servidor actual; requiere admin. |
| `ask_owner` | Pedir permiso o autorización al owner por MD. |

### Medios e imágenes

| Herramienta | Uso |
| --- | --- |
| `send_media` | Enviar un sticker, GIF o meme al canal actual. |
| `draw_image` | Encargar un dibujo; se genera en segundo plano y devuelve un `jobId`. |
| `send_image` | Entregar un dibujo por canal o MD, una sola vez por destino. |

### Vida interior

| Herramienta | Uso |
| --- | --- |
| `get_human_state` | Ver energía, disponibilidad, foco y pensamientos pendientes. |
| `update_self` | Actualizar valores, gustos, opiniones, proyectos o límites propios. |
| `set_focus` | Guardar el tema, participantes y preguntas abiertas del canal. |
| `note_thought` | Anotar una idea para compartirla más tarde con un motivo. |
| `list_thoughts` | Ver pensamientos pendientes de compartir. |
| `set_energy` | Ajustar energía y disponibilidad. |
| `save_reflection` | Guardar una autocrítica breve y aprendizajes. |
| `get_human_report` | Ver un informe de la vida social reciente. |
| `repair_moment` | Registrar una incomodidad y cómo repararla. |
| `get_opinion` | Consultar una postura propia sobre un tema. |
| `set_opinion` | Fijar o cambiar una postura sobre un tema ligero. |
| `get_mood` | Ver el ánimo actual. |
| `note_life_event` | Apuntar en el diario algo que el bot hizo de verdad. |

### Actividades

| Herramienta | Uso |
| --- | --- |
| `start_activity` | Empezar un juego, reto, plan o pregunta en el servidor. |
| `update_activity` | Unirse, sumar puntos o cambiar el estado de una actividad. |
| `list_activities` | Ver las actividades abiertas. |
| `close_activity` | Cerrar una actividad por su identificador. |

### Voz

| Herramienta | Uso |
| --- | --- |
| `voice_join` | Entrar a un canal de voz. |
| `voice_leave` | Salir del canal de voz actual. |
| `voice_speak` | Decir un texto por voz. |
| `voice_listen` | Activar o desactivar la escucha sin desconectarse. |
| `voice_play` | Reproducir una pista local de `data/music`. |
| `voice_soundboard` | Reproducir un sonido del soundboard del servidor. |
| `voice_status` | Consultar conexión, escucha y reproducción. |
| `send_voice_note` | Grabar y enviar una nota de voz por canal o MD. |

### Planificación, web y utilidades

| Herramienta | Uso |
| --- | --- |
| `set_reminder` | Crear un recordatorio en lenguaje natural. |
| `schedule_intent` | Programar una acción futura para el propio bot. |
| `web_search` | Buscar en internet títulos, URLs y extractos. |
| `read_link` | Leer una URL y devolver título, descripción y extracto. |
| `roll_dice` | Tirar dados, por ejemplo `2d6+1`. |
| `pick_option` | Elegir una opción al azar de una lista. |

## Arquitectura

```text
Discord (discord.js v14)
  -> handlers/messageCreate
     -> acceso, memoria, visión, enlaces
     -> juez de participación (reply, react, silent)
     -> responder + herramientas del agente
     -> cola de envío
  -> dashboard Fastify + SPA
  -> SQLite (WAL + FTS5)
  -> voz, scheduler, observabilidad
```

Flujo de un mensaje:

```text
messageCreate
  -> filtros, allowlists y política de canal
  -> memoria, consentimiento y señales sociales
  -> juez de participación
       silent -> fin
       react  -> reacción
       reply  -> contexto y recall
              -> proveedor de IA
              -> herramientas y acciones
              -> envío (cola, división, TTS opcional)
              -> memoria, coste y métricas
```

Módulos de `src/`:

| Módulo | Responsabilidad |
| --- | --- |
| `actions/` | Envío, cola, medios, enlaces, moderación, presencia e imágenes. |
| `agent/` | Catálogo de herramientas, servicio del agente y herramientas de vida social. |
| `brain/` | Proveedores, catálogo de modelos, contexto, formato y router. |
| `capabilities/` | Manifiestos, propuestas, aprobación y sandbox. |
| `community/` | Actividades del servidor. |
| `dashboard/` | API Fastify, autenticación, operaciones y proveedores. |
| `filter/` | Juez de participación, dinámica de conversación e historial. |
| `handlers/` | Mensajes, ráfagas, eventos sociales, MD y flujo de conversación. |
| `human/` | Ritmo, percepción, ánimo, iniciativa, vínculos y estado humano. |
| `memory/` | SQLite, hechos, episodios, relaciones, notas y consentimiento. |
| `observability/` | Salud, métricas, coste y backups. |
| `scheduler/` | Jobs persistentes, recordatorios, presencia y mantenimiento. |
| `security/` | Acceso, secretos cifrados y TOTP. |
| `settings/` | Esquema zod, defaults, merge y persistencia de ajustes. |
| `util/` | Texto, idioma, estilo, humanidad y utilidades asíncronas. |
| `voice/` | TTS, STT, audio, turnos, música y llamadas. |
| `config.ts` | Esquema de entorno y validación de arranque. |
| `index.ts` | Cableado, eventos de Discord, scheduler y apagado ordenado. |
| `logger.ts` | Logger del proceso. |

La referencia detallada está en
[`docs/ARQUITECTURA.md`](docs/ARQUITECTURA.md).

## Panel de control

El panel permite operar el bot sin editar archivos:

- **Operación:** resumen, actividad, servidores, tareas, canales y MDs en solo
  lectura.
- **Contenido:** galería de dibujos.
- **Comportamiento:** identidad, humanidad, voz, acceso y privacidad.
- **Sistema:** conexiones, modelos, capacidades, memoria, seguridad y sistema.
- **Avanzado:** logs, playground, auditoría y usuarios del panel.

Escucha en `127.0.0.1:8787` por defecto. No lo expongas a Internet sin TLS, proxy
inverso y autenticación. Para revisar la interfaz sin datos reales:

```bash
npm run dashboard:preview
```

La vista previa levanta una base temporal y datos falsos en
`127.0.0.1:8899`.

Documentación: [`docs/agents/dashboard.md`](docs/agents/dashboard.md) y
[`docs/API.md`](docs/API.md).

## Despliegue

### Docker

```bash
docker compose up -d --build
```

El compose usa `.env`, publica el panel solo en `127.0.0.1:8787` y monta
`./data` para la base y los archivos. El contenedor corre como usuario `node`,
con sistema de archivos de solo lectura, `cap_drop: ALL` y healthcheck contra
`/healthz`. La imagen incluye `ffmpeg`, pero no Piper ni whisper.cpp.

Si el proveedor de IA corre en el host, apunta `AI_BASE_URL` a
`http://host.docker.internal:...`.

SearXNG es opcional y usa el perfil `search`:

```bash
docker compose --profile search up -d
```

### systemd

El repositorio incluye una unidad de referencia en
[`deploy/karakord.service`](deploy/karakord.service). Ajusta usuario, rutas y
`ExecStart` al layout de tu instalación.

```bash
sudo install -m 644 deploy/karakord.service /etc/systemd/system/karakord.service
sudo systemctl daemon-reload
sudo systemctl enable --now karakord
```

La unidad de ejemplo espera el código en `/opt/karakord` y las variables en
`/etc/karakord/karakord.env`.

### Acceso remoto

No abras el panel a Internet. Usa un túnel SSH:

```bash
ssh -L 8787:127.0.0.1:8787 usuario@vps
```

O un proxy inverso con TLS, autenticación y allowlist de IPs. En ese caso,
activa `DASHBOARD_SECURE_COOKIE=true` y `DASHBOARD_TRUST_PROXY=true` solo si el
proxy es de confianza.

### Backups y actualización

```bash
npm run backup
```

Las copias van a `data/backups` y se conserva `KARAKORD_BACKUP_KEEP` (7 por
defecto). El panel también permite crear y descargar backups.

Para actualizar con systemd, en el directorio de la instalación:

```bash
git pull
npm ci
npm run build
sudo systemctl restart karakord
```

Las migraciones de SQLite se aplican al arrancar y crean una copia
`pre-migration-vN-<timestamp>.bak` antes de tocar la base. Con Docker:

```bash
git pull
docker compose up -d --build
```

Guía completa: [`docs/DEPLOY.md`](docs/DEPLOY.md) y
[`docs/agents/deployment.md`](docs/agents/deployment.md). Para incidentes,
[`docs/RUNBOOK.md`](docs/RUNBOOK.md).

La carpeta [`android/`](android/README.md) contiene una app que abre el túnel SSH
y muestra el panel; su APK se publica con el workflow manual **Android release**.

## Desarrollo y pruebas

| Comando | Propósito |
| --- | --- |
| `npm run dev` | Desarrollo con recarga. |
| `npm run build` | Compila TypeScript a `dist/`. |
| `npm start` | Arranca el bot compilado. |
| `npm run typecheck` | TypeScript estricto sin emitir. |
| `npm test` | Suite de vitest. |
| `npm run test:watch` | Vitest en modo watch. |
| `npm run smoke` | Humo con gateway falso, sin Discord real. |
| `npm run eval:memory` | Evaluación de recall. |
| `npm run voice:check` | Diagnóstico de TTS, STT y ffmpeg. |
| `npm run dashboard:preview` | Panel con datos falsos. |
| `npm run backup` | Copia consistente de SQLite con retención. |
| `npm run import:memories` | Importa la memoria de un agente anterior a la base del bot. |
| `npm run reindex` | Recalcula los embeddings de los hechos. |
| `npm run reindex:embeddings` | Rellena embeddings faltantes. |
| `npm run reset-password` | Restablece la contraseña del panel. |
| `npm run unregister` | Limpia slash commands antiguos. |
| `npm run load -- --seconds 10 --rate 100` | Carga corta sobre SQLite y un cerebro falso. |
| `npm run soak -- --seconds 86400` | Prueba de larga duración. |
| `npm run verify` | Verificación completa; ejecuta `npm ci`. |

`npm run verify` reinstala dependencias: no lo ejecutes en paralelo con otro
proceso que use `node_modules`. Antes de entregar, como mínimo:

```bash
npm run typecheck
npm test
npm run build
```

Estructura del repositorio:

```text
src/            bot, dashboard, memoria, voz, scheduler y utilidades
dashboard/      SPA sin build (HTML, CSS, JS, tema)
test/           suite de vitest y helpers
scripts/        smoke, verify, backup, reindex, carga y soak
deploy/         systemd, SearXNG, Sherpa, Supertonic y Vosk
prompts/        plantilla de persona y directivas
docs/           arquitectura, API, voz, despliegue y agentes
android/        app Android para el túnel SSH y el panel
data/           runtime local, ignorado por git
```

Cómo contribuir: lee [`CONTRIBUTING.md`](CONTRIBUTING.md) y
[`AGENTS.md`](AGENTS.md). El índice de documentación está en
[`docs/README.md`](docs/README.md) y el historial de cambios en
[`CHANGELOG.md`](CHANGELOG.md).

## Seguridad y privacidad

- El panel escucha en loopback por defecto. Los secretos se cifran con
  AES-256-GCM y el panel solo muestra su estado, nunca el valor completo.
- Contraseñas con scrypt; sesiones opacas cuyo hash se guarda en SQLite; cookies
  `HttpOnly` y `SameSite=Strict`; CSRF en mutaciones; 2FA TOTP opcional.
- Rate limit en login y API, allowlist de IPs y roles `owner`, `admin` y
  `viewer`.
- Allowlists de guilds y DMs; owners y admins son la única excepción.
- La memoria está aislada por servidor y los MD no se exponen en canales. El
  consentimiento se evalúa antes de recordar, escribir por iniciativa o enviar
  un MD proactivo.
- La lectura de enlaces valida cada salto contra SSRF, incluidos loopback,
  link-local, metadata de nube y rangos reservados.
- Presupuesto diario, límites de acciones y auditoría de cambios y acciones del
  agente.
- No publiques `.env`, `data/` ni `secret.key`. Sin la clave de secretos no se
  pueden descifrar los tokens guardados.

Para reportar una vulnerabilidad, lee [`SECURITY.md`](SECURITY.md). El modelo de
amenazas está en [`docs/SEGURIDAD.md`](docs/SEGURIDAD.md).

## Limitaciones conocidas

- El repositorio no incluye un modelo de IA ni credenciales. Sin un proveedor
  compatible, el bot no puede responder.
- La conexión inicial apunta a un gateway OpenClaw en `127.0.0.1:18789`. Hay que
  cambiarla si se usa otro proveedor.
- La voz está desactivada por defecto y depende de `ffmpeg` y de binarios o
  servicios externos. La imagen Docker no incluye Piper, whisper.cpp, Sherpa ni
  Vosk.
- La generación de imágenes está desactivada por defecto y depende de una API
  remota o de un ComfyUI local. Es asíncrona y puede tardar.
- La búsqueda web está desactivada hasta configurar SearXNG o el puente
  DuckDuckGo.
- El recall semántico necesita un endpoint de embeddings. Sin él queda la
  búsqueda por texto.
- El diseño previsto es un proceso Node con una base SQLite local. No se
  documenta un despliegue multi-instancia sobre la misma base.
- El panel está pensado para loopback. El acceso remoto requiere túnel SSH, VPN o
  proxy con TLS.
- GitHub Copilot se conecta con un flujo de dispositivo y la suscripción personal
  del owner. No es una API pública para bots y GitHub podría considerarlo fuera
  de sus términos.
- El proyecto está en versión `0.3.0` (pre-1.0): el esquema de ajustes y el
  catálogo de herramientas pueden cambiar entre versiones.

## Licencia

MIT. Consulta [`LICENSE`](LICENSE).
