# Arquitectura

## Resumen

KaraKord es un bot de Discord autocontenido. Decide si participar, habla con un
proveedor de IA configurable, recuerda, usa voz, ejecuta capacidades aprobadas y
se administra desde un dashboard seguro.

~~~
Discord (discord.js v14)
  |  mensajes, DMs, hilos, reacciones, voz
  v
KaraKord Core
  |- Participation Engine  reply/react/silent + acción multimedia
  |- Brain Router          OpenClaw / OpenAI-compatible / Anthropic
  |- Memory                SQLite WAL + FTS5 + embeddings + grafo
  |- Actions               respuestas, cola, reacciones, moderación
  |- Voice                 TTS, STT, @discordjs/voice, barge-in
  |- Scheduler             recordatorios, resúmenes, presencia
  |- Capabilities          manifiestos, sandbox, aprobación, rollback
  |- Security              secretos cifrados, TOTP, whitelists
  |- Observability         métricas, coste, salud, backups
  v
Dashboard Fastify + SPA  <-->  SQLite
  v
Proveedor de IA (loopback o API externa)
~~~

## Flujo de un mensaje

~~~
messageCreate
  -> ignorar bots/sistema/canales no soportados
  -> comprobar whitelist de guild/DM
  -> ensureUser/ensureChannel
  -> recordMessage (dedupe por message.id)
  -> extractFacts + saveFacts + indexText
  -> señales sociales: perfil, consentimiento, compromisos, relación
  -> moderación opcional
  -> visión: adjuntos, stickers, emojis personalizados y GIFs
  -> lectura segura de enlaces
  -> límites duros: acceso, canal, horario, cooldown, presupuesto y rate limit
  -> decideContextually() con el cerebro JUEZ
       silent -> fin
       react  -> message.react + cooldown
       reply  -> claimMessage (idempotencia)
         -> recall híbrido + perfil + relación + compromisos
         -> contexto de Discord + identidad + hora
         -> Brain Router (cerebro RESPUESTA, cola por sessionKey)
         -> anti-repetición
         -> propuestas de capacidad
         -> ritmo humano: lectura, typing, ráfagas o respuesta tardía
         -> acción multimedia: mención, voz, sticker, GIF, meme o media-only
         -> hilo/encuesta/pin si corresponde
         -> TTS opcional
         -> sendQueue (rate limit) + split
         -> memoria + feedback + coste + métricas
~~~

## Humanización (`src/human/`)

- `rhythm.ts`: planifica retardos de lectura, typing, ráfagas, respuestas
  tardías, doble mensaje y autocorrección sin dormir ni usar timers.
- `perception.ts`: selección de catch-up, resumen determinista, contexto de
  situación, clasificación de ediciones y tracker de typing.
- `signals.ts`: extracción conservadora de cumpleaños, gustos, límites,
  consentimiento y promesas.
- `feedback.ts`: interpreta respuestas y reacciones como señal social.
- `mood.ts`: energía y ánimo acotados por hora local.
- `catchUp.ts`: recupera menciones sin responder tras un reinicio.
- `initiative.ts` + `initiativeRuntime.ts`: agenda social, seguimientos,
  cumpleaños, bienvenidas, eventos y DMs con opt-in.

## Eventos sociales (`src/handlers/`)

`social.ts` traduce eventos de discord.js (ediciones, borrados, reacciones,
miembros, typing, eventos programados) a un `SocialEventSink`. `socialRuntime.ts`
conecta ese sink con memoria, feedback, bienvenidas y catch-up.

## Memoria social (`src/memory/social.ts`)

Perfiles consentidos, relaciones con calidez/familiaridad/confianza, compromisos,
feedback, eventos idempotentes, chistes internos, log de iniciativa y estado de
atención. Vive en SQLite junto al resto de la memoria.

## Visión y medios

- `vision.ts`: adjuntos de imagen.
- `visuals.ts`: stickers, emojis personalizados, embeds/GIFs y reenviados.
- `gifs.ts`: biblioteca local y Openverse sin API key, con caché y validación.
- `memes.ts`: memegen.link (open source, sin clave) y plantillas locales.
- `media.ts`: validación de URLs y GIFs de Tenor cuando hay clave.
- `stickers.ts` y `emojis.ts`: catálogos del servidor para que el juez y el
  agente elijan IDs y mentions reales, sin inventar recursos.

## Búsqueda web (`src/actions/webSearch.ts`)

Cliente de SearXNG (open source, AGPL-3.0) con API JSON, caché corta, timeout y
limpieza de resultados. El modelo puede pedir `[[search:...]]` en una respuesta
o usar la herramienta `web_search` del agente. La URL la configura un admin; los
resultados se tratan como contenido de terceros y no se ejecutan.

## Dos cerebros

`BrainRouter` acepta un rol (`reply` o `judge`). El juez usa
`connections.judgeAi` cuando `useSeparateJudge` está activo y devuelve solo la
decisión JSON; el cerebro de respuesta usa `connections.ai` y redacta. Si no se
configura un juez separado, ambos usan la misma conexión.

## Agente autónomo (`src/agent/`)

El agente usa **function calling nativo** cuando el proveedor lo soporta. El
modelo ve las herramientas como funciones, no como un bloque de texto: puede
encadenar lecturas (`search_memory`, `search_server`, `web_search`,
`read_link`) y después ejecutar una acción real (`send_message`,
`send_voice_note`, `send_media`, `react`, `voice_join`, `schedule_intent`).
Cada resultado vuelve al modelo como mensaje `tool`; el turno termina cuando ya
no hay nada que hacer o se alcanza el límite de pasos. Si el proveedor no
implementa herramientas, se usa un formato JSON de respaldo.

Las mismas herramientas están disponibles **durante la redacción de una
respuesta normal**, así que una petición como «mándame un audio» se resuelve en
el mismo turno: el modelo llama a `send_voice_note`, recibe el resultado y
después escribe (o calla). Nunca se anuncia una acción como hecha si la
herramienta devolvió error. Si el audio es para otra persona, la herramienta
exige `userId` (MD) o `mentionUserId` (canal); si falta el destinatario, falla
en vez de publicar el audio en el canal y fingir que se envió.

Las herramientas permiten buscar memoria, consultar perfiles, recordar, enviar
mensajes o DMs consentidos, reaccionar con emojis, crear encuestas/hilos, enviar
GIFs, memes, stickers y notas de voz, buscar en internet con SearXNG, leer
enlaces, entrar a voz y programar un intento futuro. No hay intervalos fijos de
iniciativa: el agente decide si actuar ahora, si callar o si programar algo para
el momento que elija. Los límites de acciones, consentimiento, horario,
presupuesto y permisos se aplican antes de ejecutar.

## Estado humano (`src/human/state.ts`)

El agente no tiene una personalidad hardcodeada: tiene un **estado persistente**
que consulta y actualiza con herramientas. Vive en SQLite (`human_state`,
`human_memories`, `human_thoughts`, `human_reflections`) y guarda:

- **Yo estable:** valores, gustos, opiniones, proyectos, límites y una nota de
  ánimo por servidor.
- **Foco:** tema actual, participantes, preguntas abiertas y clima emocional por
  canal, con expiración.
- **Memoria emocional:** momentos, intereses, bromas, límites, promesas y
  reparaciones, con saliencia y caducidad.
- **Pensamientos:** ideas que el bot quiere compartir más tarde, con motivo.
- **Energía y disponibilidad:** sube con el tiempo, baja tras conversaciones
  intensas; nunca justifica ignorar una mención directa.
- **Reflexiones:** autocrítica breve y aprendizajes para no repetirse.

El modelo decide cuándo usar `get_human_state`, `set_focus`,
`remember_moment`, `recall_moments`, `note_thought`, `set_energy`,
`group_snapshot`, `save_reflection`, `get_human_report`, `repair_moment` o
`voice_backchannel`. El contexto incluye un resumen compacto para que pueda
usarlas sin tener que pedirlas siempre.

## Módulos

### Configuración (`src/config.ts`)
Esquema zod del entorno. El token de Discord y la API key pueden venir de
`.env`, del almacén cifrado o configurarse desde el dashboard. `assertRuntimeConfig`
valida el arranque; si no hay token de Discord, el dashboard puede arrancar en
modo configuración.

### Identidad
`settings.identity`: nombre, apodo, idioma, tono, emoji y system prompt. Se usa
en el contexto de IA, historial, hilos, voz y dashboard. El username global de
Discord se puede cambiar desde el dashboard (API de Discord, con rate limit) o
en Developer Portal; el apodo por servidor se aplica desde el dashboard.

### Acceso (`src/security/access.ts`)
- `guildPolicy`: `whitelist` o `all`.
- `dmPolicy`: `whitelist`, `all` u `off`.
- `guildWhitelist`, `dmWhitelist`.
- `adminUsers`, `ownerUsers` (IDs de Discord).
Los mensajes/comandos de guilds no permitidos se ignoran; los DMs no permitidos
también. Owners/admins siempre pueden DM.

### Brain Router (`src/brain/`)
- `router.ts`: elige y cachea el cliente según `settings.connections.ai`; cambiar
  modelo/base/API key no requiere reiniciar.
- `openclaw.ts`: cliente OpenAI-compatible (sirve para OpenClaw y para OpenAI,
  DeepSeek, Groq, Ollama, OpenRouter, etc.). Streaming SSE, retry, timeout, cola
  por sesión y cabeceras OpenClaw opcionales.
- `anthropic.ts`: Messages API nativa (system, stream, usage).
- `context.ts`: contexto de superficie, historial corto y personalidad.

### Participation (`src/filter/`)
`decideContextually()` envía al modelo el historial reciente, la identidad, la
hora, el perfil, la relación, las imágenes y las capacidades habilitadas, y
recibe una acción JSON: `reply`, `react` o `silent`, con mención opcional, voz,
emoji, sticker, búsqueda de GIF, meme, media-only, hilo o encuesta. El juez no
necesita que lo mencionen: razona si intervenir aporta y aplica un umbral más
alto en canales `on-topic` y uno más libre en `social`. Acceso, canal `off`,
horario, cooldowns, presupuesto, rate limit y lista de stickers válidos se
aplican fuera del modelo. Si el evaluador falla o devuelve algo inválido, se
mantiene silencio.

### Memoria (`src/memory/`)
SQLite WAL + FTS5. Tablas de guilds, usuarios, canales, mensajes, hechos,
relaciones, episodios, embeddings, coste, jobs, auditoría y sesiones. Recall
híbrido: FTS + coseno + expansión por persona/relación; hechos DM excluidos en
guild. Los listados, el recall, las estadísticas y el coste aceptan `guildId`
para separar servidores sin mezclar datos.

### Acciones (`src/actions/`)
Responder, cola de envío con rate limit, reacciones, medios y moderación. El
responder inyecta recall, identidad, anti-repetición, TTS, propuestas de
capacidad y métricas. `discordActions.ts` concentra hilos, encuestas nativas,
pins, reenvíos, invitaciones y comprobaciones de permisos. Las acciones
explícitas también se pueden pedir en lenguaje natural (`reenvía esto a
#general`, `crea una invitación`, `fija este mensaje` o
`encuesta: pregunta | opción 1 | opción 2`). `media.ts` valida stickers y URLs;
`gifs.ts` busca en la biblioteca local y Openverse; `memes.ts` usa memegen.link
o plantillas locales.

### Voz (`src/voice/`)
Stack open source: Piper (TTS local), whisper.cpp (STT local), ffmpeg para
Ogg/Opus, PCM/RMS/VAD, barge-in y límites de sesión. El `VoiceManager` expone
join/leave, hablar, escuchar, música local y soundboard; el agente los usa con
`voice_join`, `voice_speak`, `voice_listen`, `voice_leave`, `voice_play`,
`voice_soundboard` y `voice_status`. La escucha se puede apagar sin desconectar.
Guía: [VOZ.md](VOZ.md).

### Scheduler (`src/scheduler/`)
Jobs persistentes, recordatorios, fechas humanas en español, resúmenes diarios,
presencia rotativa y mantenimiento.

### Capacidades (`src/capabilities/`)
Manifiestos con permisos, riesgo, coste y tests. Propuestas → aprobación humana
→ ejecución en sandbox → enable/disable/rollback. Los builtins son de confianza;
el código nuevo corre en worker con timeout y sin `require`/`process`/`fetch` en
el contexto.

### Dashboard (`src/dashboard/`)
Fastify + SPA. Auth con scrypt, sesiones opacas (hash SHA-256 en DB), roles,
CSRF, rate limit, 2FA TOTP, IP allowlist, auditoría y playground. Secretos
cifrados con AES-256-GCM; nunca se devuelven. El selector global de servidor
filtra resumen, canales, memoria, personas y voz; la pestaña Servidores muestra
tarjetas por guild con actividad, coste y acceso, y permite abrir cada sección
ya filtrada.

### Observabilidad (`src/observability/`)
Métricas Prometheus, coste por tokens/día/canal, healthchecks, alertas y
backups.

## Proveedores de IA

| Provider | Endpoint | Auth | Uso |
| --- | --- | --- | --- |
| `openclaw` | `/v1/chat/completions` | Bearer token | gateway de agente OpenClaw |
| `openai-compatible` | `/v1/chat/completions` | Bearer (opcional en local) | OpenAI, DeepSeek, Groq, Ollama, OpenRouter, etc. |
| `anthropic` | `/v1/messages` | `x-api-key` | Claude |

El dashboard permite cambiar provider, base URL, modelo, temperatura, tokens,
timeout, reintentos y streaming. La API key se guarda cifrada.

## Sesiones

| Contexto | sessionKey |
| --- | --- |
| Guild | `karakord:guild:<guildId>:channel:<channelId>` |
| DM | `karakord:dm:channel:<channelId>` |
| Resumen | `karakord:summary:<channelId>` |
| Voz | `karakord:voice:<guildId>:<channelId>` |
| Playground | `karakord:dashboard:playground:<usuario>` |

## Seguridad

- Dashboard en loopback/Tailscale/VPN; nunca público sin TLS y proxy.
- Contraseñas scrypt; 2FA TOTP opcional; sesiones revocables.
- CSRF en mutaciones; rate limit de login/API; IP allowlist.
- Secretos cifrados en reposo; el dashboard solo muestra estado.
- `allowedMentions` controlado; menciones solo al autor.
- Whitelists de guild/DM y admins explícitos.
- Capacidades aprobadas y sandbox.
- Si el proveedor de IA falla, el bot calla; no inventa.

## Coste

Cada respuesta y cada evaluación de participación registran tokens y coste
estimado. El presupuesto diario bloquea intervenciones no dirigidas; DM, mención
o respuesta al bot siguen funcionando (decisión explícita). El dashboard muestra
coste por día y canal.
