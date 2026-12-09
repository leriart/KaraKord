<p align="center">
  <img src="docs/assets/banner.png" alt="KaraKord" width="100%">
</p>

<h1 align="center">KaraKord</h1>

<p align="center"><strong>Una persona digital para Discord.</strong> Bot autocontenido en Node.js y TypeScript, con memoria real, voz, visión, herramientas de agente y un dashboard completo para operarlo sin tocar archivos.</p>

<p align="center">
  <a href="https://github.com/leriart/KaraKord/actions"><img src="https://github.com/leriart/KaraKord/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-22%2B-339933?logo=node.js&logoColor=white" alt="Node 22+"></a>
  <a href="https://www.typescriptlang.org"><img src="https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white" alt="TypeScript"></a>
  <a href="https://discord.js.org"><img src="https://img.shields.io/badge/discord.js-v14-5865f2?logo=discord.js&logoColor=white" alt="discord.js"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-22c55e" alt="License MIT"></a>
  <a href="SECURITY.md"><img src="https://img.shields.io/badge/security-policy-7c5cff" alt="Security policy"></a>
</p>

> **Standalone.** No incluye una persona fija ni datos de una instalación concreta.
> Tú defines la identidad, la personalidad, los límites y los recuerdos.

---

## Contenido

- [Qué es](#qué-es)
- [Capacidades](#capacidades)
- [Cómo se comporta](#cómo-se-comporta)
- [Memoria](#memoria)
- [Herramientas del agente](#herramientas-del-agente)
- [Dashboard](#dashboard)
- [Inicio rápido](#inicio-rápido)
- [Configuración](#configuración)
- [Despliegue](#despliegue)
- [Seguridad y privacidad](#seguridad-y-privacidad)
- [Arquitectura](#arquitectura)
- [Scripts](#scripts)
- [Calidad y pruebas](#calidad-y-pruebas)
- [Problemas frecuentes](#problemas-frecuentes)
- [Contribuir](#contribuir)
- [Licencia](#licencia)

---

## Qué es

KaraKord es un bot de Discord que se comporta como **una persona más del servidor**, no como un bot de comandos. Lee el contexto, decide si intervenir, recuerda a la gente, reacciona, manda notas de voz, entiende imágenes y puede retomar una conversación por iniciativa propia.

Está pensado para correr 24/7 en un VPS pequeño:

- **Un solo proceso Node + SQLite.** Sin Postgres, Redis ni colas externas.
- **Dashboard incluido.** Configuración, memoria, presencia, auditoría y playground.
- **Multi-proveedor de IA.** DeepSeek, OpenAI, Anthropic, Gemini, Groq, OpenRouter, Moonshot, MiniMax, Mistral, Ollama y cualquier endpoint compatible con OpenAI.
- **Memoria real.** Personas, hechos, relaciones, compromisos, episodios, notas y búsqueda híbrida.
- **Seguro por defecto.** Dashboard en loopback, secretos cifrados, CSRF, 2FA y allowlists.

## Capacidades

| Área | Qué hace |
| --- | --- |
| Conversación | Responde, cita solo cuando aporta contexto, reacciona, usa emojis, stickers, GIFs, memes y notas de voz. |
| Participación | No necesita que la mencionen: un juez de IA decide si aporta, con cooldowns, horario, presupuesto y anti-repetición. |
| Mensajes seguidos | Agrupa ráfagas de la misma persona, cancela respuestas obsoletas y evita bucles con emojis o stickers sueltos. |
| Idioma | Detecta el idioma dominante del canal (ES/EN) y responde en él; una canción o cita en otro idioma no cambia la conversación. |
| Humanidad | Ritmo variable, pausas de lectura, mensajes cortos, autocorrección ocasional, estilo adaptado al autor y clima conversacional. |
| Ánimo | Estado de ánimo persistente por servidor (valencia, energía, irritación) que decae con el tiempo y matiza el tono. |
| Agente | Busca memoria, personas, notas y mensajes del servidor; recuerda, envía mensajes o DMs, menciona, reacciona, crea encuestas e hilos, manda medios, entra a voz y programa seguimientos. |
| Presencia | Ve quién está conectado, su estado, estado personalizado y actividad; ve quién está en cada canal de voz. |
| Visión | Ve imágenes, stickers, emojis personalizados y GIFs; convierte animaciones al primer frame cuando hace falta. |
| Medios | GIFs locales u Openverse sin API key, memes con memegen.link o plantillas locales. |
| Memoria | Perfiles, hechos con confianza y caducidad, relaciones, compromisos, episodios, notas y recall híbrido. |
| Voz | TTS Piper/Edge/ElevenLabs/Supertonic/HTTP, STT whisper.cpp/HTTP/Sherpa-Vosk streaming, respuesta incremental mientras genera, llamadas multi-hablante con timestamps y turnos, barge-in con margen, prosodia emocional, puente MD→VC, música local, soundboard y resumen de llamadas. |
| Comunidad | Hilos, encuestas nativas, pins, reenvíos e invitaciones. |
| Dashboard | Resumen, servidores, conexiones, modelos, identidad, humanidad, agente, acceso, canales, memoria, voz, seguridad, logs y playground. |

## Cómo se comporta

- **No responde por inercia.** Un juez de participación decide si el mensaje invita a hablar; si no, calla.
- **Puede responder sin mención** cuando el contexto lo justifica, con umbrales y cooldowns para no dominar el canal.
- **Agrupa mensajes seguidos.** Espera un silencio breve; si la persona sigue escribiendo, extiende la espera y fusiona el turno.
- **Se retracta.** Si llega otro mensaje mientras genera, cancela la petición y responde al grupo completo.
- **Adapta el estilo.** Ajusta longitud y registro al autor, sin imitarlo de forma burda.
- **Lee el clima.** Distingue conversación distendida, cálida, tensa o seria y ajusta el tono.
- **Se autocorrige.** Ocasionalmente revisa el mensaje ya enviado y corrige errores claros de ortografía, repetición o tono.
- **En llamada de voz** prioriza responder hablando, con frases cortas y sin ensayos.
- **Puede pedir permiso.** Si necesita autorización para algo delicado, escribe al owner por DM y espera respuesta.

## Memoria

KaraKord no guarda un historial plano: construye varios niveles de contexto.

| Nivel | Contenido |
| --- | --- |
| Mensajes | Todo mensaje de texto, voz o DM se guarda e indexa. |
| Hechos | Preferencias, nombres, cumpleaños, gustos, disgustos, trabajo, mascotas y notas, con confianza y caducidad. |
| Personas | Perfil consentido, relación, confianza, calidez, energía, compromisos y bromas internas. |
| Episodios | Resúmenes diarios por canal y resúmenes de llamadas de voz. |
| Continuidad | Resúmenes de otros canales del mismo servidor donde habló el autor. |
| Global | Hechos estables de una persona compartidos entre servidores, con consentimiento. |
| Notas | Recuerdos heredados de una etapa anterior, buscables por relevancia. |
| Contexto privado | Historial de MD del autor, solo para conversaciones privadas. |

El recall combina búsqueda por texto, embeddings y relaciones. La memoria está aislada por servidor salvo los hechos globales y las notas heredadas.

## Herramientas del agente

El agente usa **function calling nativo** cuando el proveedor lo soporta: el modelo llama a las herramientas, recibe el resultado real y recién después responde. Si el proveedor no expone herramientas, cae a un formato JSON de respaldo. Las herramientas de lectura y de acción también están disponibles **mientras redacta la respuesta**, no solo después.

| Herramienta | Uso |
| --- | --- |
| `look_around` | Ver miembros conectados, estado, estado personalizado, actividad y canales de voz. |
| `list_voice` | Ver quién está en cada canal de voz. |
| `ask_owner` | Pedir permiso o autorización al owner por DM. |
| `search_memory` | Buscar recuerdos, hechos y episodios. |
| `search_notes` | Buscar recuerdos heredados y anécdotas. |
| `search_server` | Buscar mensajes, miembros, canales y roles del servidor. |
| `get_person` | Ver perfil, relación y hechos de una persona. |
| `remember` | Guardar intereses, límites, notas o compromisos con consentimiento. |
| `send_message` | Enviar a un canal o por DM; permite mencionar a alguien. |
| `send_voice_note` | Generar y enviar una nota de voz real al chat de texto o por MD a una persona autorizada. |
| `schedule_intent` | Programar un seguimiento en el momento que el agente elija. |
| `react` | Reaccionar con un emoji. |
| `create_poll` | Crear una encuesta nativa. |
| `create_thread` | Abrir un hilo. |
| `send_media` | Enviar un sticker, GIF o meme. |
| `join_voice` | Entrar a un canal de voz. |
| `read_link` | Leer un enlace y devolver título, descripción y extracto. |
| `roll_dice` | Tirar dados, por ejemplo `2d6+1`. |
| `pick_option` | Elegir una opción al azar. |
| `set_persona` | Cambiar nombre, apodo, tono o personalidad solo en el servidor actual, solo para admins. |

### Vida interior

Además de las herramientas de Discord, el agente tiene un estado humano persistente que consulta y actualiza con herramientas, no con reglas fijas:

| Herramienta | Uso |
| --- | --- |
| `get_human_state` | Ver energía, disponibilidad, foco actual, recuerdos salientes y pensamientos pendientes. |
| `set_focus` | Guardar el tema, participantes y preguntas abiertas del canal. |
| `remember_moment` / `recall_moments` | Guardar y recuperar momentos emocionales, intereses, bromas, límites o promesas. |
| `note_thought` / `list_thoughts` | Anotar algo que le recordó a alguien y compartirlo después con un motivo. |
| `set_energy` | Ajustar su energía y disponibilidad después de una charla o un descanso. |
| `group_snapshot` | Ver quién participa, qué se dijo y qué quedó pendiente cuando hay varias personas. |
| `save_reflection` / `get_human_report` | Autoevaluarse y ajustar su forma de conversar. |
| `repair_moment` | Registrar una incomodidad y repararla sin insistir. |
| `voice_backchannel` | Acompañar en llamada con un «mmm», «claro», una risa o un suspiro. |

### Vida propia y comunidad

| Herramienta | Uso |
| --- | --- |
| `read_channel` / `get_message` / `who_is` / `server_info` / `list_events` | Enterarse de lo que pasa en el servidor como cualquier miembro. |
| `edit_own_message` / `delete_own_message` | Corregir o retirar un mensaje propio. |
| `set_reminder` / `list_commitments` / `complete_commitment` | Recordatorios y pendientes. |
| `remember_bond` / `recall_bonds` / `forget_bond` | Bromas internas, apodos y momentos compartidos. |
| `get_opinion` / `set_opinion` / `get_mood` | Posturas propias en temas ligeros y ánimo del momento. |
| `note_life_event` | Diario de cosas que hizo de verdad. |
| `start_activity` / `update_activity` / `list_activities` / `close_activity` | Juegos, retos y planes del servidor. |

Límites: no inventa una vida humana y reconoce que es un bot si se lo preguntan; no fija postura en política, religión, salud, dinero, temas legales ni sobre personas concretas; el ánimo solo matiza el tono; lo dicho por MD no sale en canales, y «olvídame» borra también los vínculos.

## Dashboard

El panel incluye:

- **Resumen:** salud, latencia, coste, actividad y decisiones recientes.
- **Servidores:** todos los guilds, miembros, actividad y accesos.
- **Presencia:** quién está conectado, estado, actividad y quién está en voz.
- **Conexiones y modelos:** proveedor, endpoint, modelo, parámetros y catálogo.
- **Identidad y humanidad:** nombre, tono, prompt, ritmo, iniciativa, relación, acciones, voz y divulgación.
- **Agente:** autonomía, pasos, acciones por hora, DMs, medios y notas de voz, voz, lectura de enlaces y presencia.
- **Acceso y canales:** allowlists, DMs y política de participación por canal.
- **Memoria:** hechos, personas, episodios, notas y búsqueda.
- **Voz:** TTS, STT, llamadas y música.
- **Seguridad, logs, auditoría y playground.**
- **Sistema:** versión, runtime, estadísticas de la base y copias de seguridad desde el panel.

La interfaz usa un sistema de diseño **Material 3** con:

- Tema claro, oscuro y automático según el sistema, con preferencia persistida.
- Paletas de acento seleccionables (cian, violeta, esmeralda, ámbar y rosa).
- Command palette con `Ctrl/Cmd + K`, navegación por teclado, foco visible y `prefers-reduced-motion`.
- Diseño responsive para móvil, escritorio, 4K y 8K, con capas de UI coherentes.
- Cabeceras CSP, COOP/CORP, cookies `HttpOnly`/`SameSite=Strict`, CSRF, 2FA y rate limiting.

El dashboard escucha en `127.0.0.1:8787` por defecto. No lo expongas a Internet sin TLS y proxy inverso.

Para revisar la interfaz sin token de Discord ni base de producción:

```bash
npm run dashboard:preview
```

Las convenciones para agentes y colaboradores están en [`AGENTS.md`](AGENTS.md) y [`docs/agents/`](docs/agents/).

## Inicio rápido

### 1. Requisitos

- Node.js 22 o superior.
- Un bot de Discord con **Message Content Intent**.
- Opcional: **Server Members Intent** para caché de miembros y **Presence Intent** para estados y actividades.

### 2. Crea la aplicación

1. Crea una aplicación en el Developer Portal.
2. En `Bot`, habilita los intents que vayas a usar.
3. Copia el token y el Application ID.

### 3. Instala

```bash
git clone https://github.com/leriart/KaraKord.git
cd KaraKord
npm ci
cp .env.example .env
```

Edita `.env` con el token, el client ID y una contraseña de dashboard.

### 4. Arranca

```bash
npm run build
npm start
```

Abre `http://127.0.0.1:8787`, entra con la contraseña del dashboard y configura identidad, proveedor de IA, canales y acceso.

### 5. Invita el bot

```text
https://discord.com/oauth2/authorize?client_id=TU_CLIENT_ID&permissions=8&scope=bot%20applications.commands
```

No hay slash commands: la interacción es conversacional.

## Configuración

Toda la configuración vive en `.env` y en el dashboard. Las claves principales:

| Grupo | Variables |
| --- | --- |
| Discord | `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_GUILD_ID` |
| Intents | `KARAKORD_MEMBER_EVENTS`, `KARAKORD_PRESENCE_EVENTS` |
| IA | `AI_PROVIDER`, `AI_BASE_URL`, `AI_MODEL`, `AI_API_KEY`, `AI_MAX_TOKENS`, `AI_TEMPERATURE` |
| Gateway | `KARAKORD_GATEWAY_URL` |
| Acceso | `KARAKORD_GUILD_POLICY`, `KARAKORD_GUILD_WHITELIST`, `KARAKORD_DM_POLICY`, `KARAKORD_OWNER_IDS`, `KARAKORD_ADMIN_IDS` |
| Participación | `KARAKORD_REPLY_COOLDOWN_MS`, `KARAKORD_CHIME_COOLDOWN_MS`, `KARAKORD_QUIET_HOURS`, `KARAKORD_HISTORY_WINDOW` |
| Memoria | `KARAKORD_MEMORY_PATH`, `KARAKORD_RECALL_TOP_K`, `KARAKORD_EMBEDDINGS_URL`, `KARAKORD_EMBEDDINGS_MODEL` |
| Voz | `KARAKORD_VOICE_ENABLED`, `KARAKORD_TTS_PROVIDER`, `KARAKORD_TTS_VOICE`, `KARAKORD_STT_PROVIDER` |
| Dashboard | `DASHBOARD_ENABLED`, `DASHBOARD_HOST`, `DASHBOARD_PORT`, `DASHBOARD_PASSWORD` |

Consulta `.env.example` para la lista completa y los valores por defecto.

### Un modelo para cada tarea

En la pestaña **Modelos** del dashboard se conectan proveedores (DeepSeek, OpenAI, Anthropic, Google, xAI, Mistral, Groq, OpenRouter, Abacus.AI, Together, Fireworks, Cerebras, Perplexity, Cohere, Moonshot, MiniMax, Z.ai, Alibaba, NVIDIA, Hugging Face, Azure OpenAI, Ollama, LM Studio, OpenClaw y GitHub Copilot) y se asigna un modelo a cada tarea: conversar, decidir si participa, agente, ver imágenes, voz, resúmenes, extraer recuerdos y generar imágenes. Una tarea sin modelo asignado hereda la conexión principal.

GitHub Copilot se conecta con un código de dispositivo y usa la suscripción personal del owner. No es una API pública para bots: GitHub podría considerarlo fuera de sus términos. También puede generar imágenes (`gpt-image-2.5-flare`, en vista previa): se cobra aparte en créditos de IA y no está en los planes Free ni Student.

## Despliegue

### Docker

```bash
docker compose up -d
```

El compose publica el dashboard solo en loopback y monta un volumen para datos y SQLite.

### systemd

El proyecto incluye una unidad de referencia en `deploy/karakord.service`. Ajusta usuario, rutas y `ExecStart` al layout de tu instalación.

```bash
sudo install -m 644 deploy/karakord.service /etc/systemd/system/karakord.service
sudo systemctl daemon-reload
sudo systemctl enable --now karakord
```

### Acceso remoto

No abras el dashboard a Internet. Usa un túnel SSH:

```bash
ssh -L 8787:127.0.0.1:8787 usuario@vps
```

O un proxy inverso con TLS, autenticación y allowlist de IPs.

Para Android hay una app en [`android/`](android/README.md) que abre el túnel SSH, verifica la huella del servidor, guarda las credenciales cifradas y muestra el panel. El APK se publica con el workflow manual **Android release**.

## Seguridad y privacidad

- Dashboard en `127.0.0.1:8787` por defecto.
- Secretos cifrados; nunca se escriben en logs.
- CSRF, sesiones con caducidad, roles y 2FA.
- Allowlists de guilds, DMs y canales.
- Consentimiento para memoria, DMs proactivos e iniciativa.
- Bloqueo de SSRF en enlaces y descargas.
- Límites de acciones y presupuesto por día.
- Auditoría de cambios y acciones del agente.
- Memoria aislada por servidor; los hechos globales requieren consentimiento.

Para reportar una vulnerabilidad, lee [SECURITY.md](SECURITY.md).

## Arquitectura

```text
src/
  actions/        envío, medios, referencias, presencia, moderación
  agent/          planificador y herramientas del agente
  brain/          proveedores, contexto, formato y router de modelos
  capabilities/   propuestas y manifiestos de capacidades
  dashboard/      API y panel web
  filter/         participación y conversación
  handlers/       mensajes, interacciones, agrupación de ráfagas
  human/          ritmo, percepción, iniciativa, ánimo, catch-up
  memory/         SQLite, hechos, episodios, relaciones, notas
  scheduler/      trabajos persistentes y recordatorios
  security/       acceso, secretos, sesiones
  settings/       configuración validada con zod
  util/           texto, idioma, estilo, async
  voice/          TTS, STT, música, llamadas
  index.ts        arranque y cableado
```

## Scripts

| Comando | Uso |
| --- | --- |
| `npm run dev` | Desarrollo con recarga. |
| `npm run build` | Compila TypeScript. |
| `npm start` | Arranca el bot. |
| `npm test` | Suite de pruebas. |
| `npm run typecheck` | TypeScript estricto sin emitir. |
| `npm run smoke` | Prueba de humo. |
| `npm run dashboard:preview` | Dashboard local con datos falsos, sin Discord ni base real. |
| `npm run doctor` | Diagnóstico de configuración. |
| `npm run backup` | Backup de la base. |
| `npm run import:memories` | Importa memorias externas. |
| `npm run reindex` | Reindexa embeddings. |
| `npm run reset-password` | Restablece la contraseña del dashboard. |
| `npm run unregister` | Limpia slash commands antiguos. |

## Calidad y pruebas

- TypeScript estricto, ESM y Node 22.
- Más de 800 pruebas con vitest: dashboard, memoria, agente, participación, visión, medios, voz, presencia y seguridad.
- Evaluación de recall con umbral mínimo.
- Scripts de carga y soak para latencia y memoria.

```bash
npm run typecheck
npm test
```

## Problemas frecuentes

**El bot no responde.**
Revisa el juez de participación, los cooldowns, el límite por hora, el canal y la allowlist. El dashboard muestra las últimas decisiones.

**No ve imágenes.**
Comprueba que el modelo acepta visión y que el proveedor responde a contenido multimodal.

**No ve estados ni actividades.**
Activa `KARAKORD_PRESENCE_EVENTS` y el Presence Intent en el Developer Portal.

**No ve miembros.**
Activa `KARAKORD_MEMBER_EVENTS` y el Server Members Intent.

**No manda notas de voz.**
Verifica `KARAKORD_VOICE_ENABLED`, el proveedor TTS y que ffmpeg esté disponible.

**El dashboard no carga.**
Comprueba el puerto, el host, la contraseña y que el proceso siga vivo.

## Contribuir

Lee [CONTRIBUTING.md](CONTRIBUTING.md) y [AGENTS.md](AGENTS.md). Los cambios deben incluir pruebas y no pueden introducir tokens, datos de servidores ni configuraciones personales.

## Licencia

MIT. Consulta [LICENSE](LICENSE).
