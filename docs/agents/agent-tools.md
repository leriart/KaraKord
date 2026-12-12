# Agente de herramientas

> Propósito: documentar el catálogo de herramientas del agente, cómo se exponen
> con function calling, qué límites las protegen y cómo se manejan DM, medios e
> imágenes.

## Propósito

KaraKord no es solo un chat: puede buscar memoria, mirar el servidor, enviar
mensajes, reaccionar, crear encuestas/hilos, mandar medios, entrar a voz y
programar un seguimiento. Todas las acciones pasan por un catálogo único con
esquema, permisos y límites. El modelo **nunca ejecuta código arbitrario** ni
inventa el resultado de una herramienta.

## Arquitectura

```text
src/agent/tools.ts       catálogo AGENT_TOOLS + JSON Schema + flags
src/agent/service.ts     AgentService: bucle, permisos, ejecución, auditoría
src/agent/port.ts        interfaz AgentToolPort
src/brain/router.ts      cerebro `reply`
src/actions/*            implementaciones reales (Discord, medios, voz)

Dos modos:
  - tools nativas: el proveedor soporta function calling
  - fallback JSON: {"thought":"...","actions":[{"tool":"...","args":{}}]}
```

## Archivos clave

| Archivo | Responsabilidad |
| --- | --- |
| `src/agent/tools.ts` | Catálogo, esquemas JSON y flags `readOnly`/`reply`/`native` |
| `src/agent/service.ts` | Bucle, permisos, ejecución y auditoría |
| `src/agent/port.ts` | Contrato `AgentToolPort` |
| `src/actions/*` | Implementaciones de Discord, medios y voz |
| `src/brain/router.ts` | Cliente del cerebro que decide/redacta |
| `src/settings/service.ts` | Gates (`agent.*`, `humanity.actions.*`) |

## Flujos

- **Turno del agente:** contexto → modelo → tool calls → validación → ejecución
  → resultado al modelo → fin por steps o por límite de mensajes.
- **Turno de respuesta:** el modelo redacta y puede llamar solo `replyTools()`;
  el texto final se envía una vez y no se ofrecen herramientas de envío.
- **Fallback:** si no hay function calling, se parsea el JSON de respaldo; si es
  inválido, no se ejecuta nada.

## Catálogo

El catálogo es la lista de `AGENT_TOOLS` en `src/agent/tools.ts`. Cada entrada
tiene `name`, `description`, `parameters` (JSON Schema), `readOnly`, `reply` y
`native`. No dupliques nombres: el mismo contrato se usa en el bucle y durante
la redacción.

### Lectura y contexto

| Herramienta | Uso |
| --- | --- |
| `look_around` | Miembros conectados, estado, actividad y canales de voz |
| `list_voice` | Quién está en cada canal de voz |
| `search_memory` | Hechos, recuerdos, relaciones y episodios |
| `search_notes` | Notas heredadas y anécdotas |
| `search_server` | Mensajes, miembros, canales y roles del servidor |
| `get_person` | Perfil, relación y hechos de una persona |
| `web_search` | Búsqueda web (SearXNG/DuckDuckGo) |
| `read_link` | Título, descripción y extracto de un enlace |
| `roll_dice` | Dados, por ejemplo `2d6+1` |
| `pick_option` | Elegir una opción al azar |
| `voice_status` | Estado de la conexión de voz |

### Identidad, estado humano y relación

| Herramienta | Uso |
| --- | --- |
| `get_human_state` | Energía, disponibilidad, foco, recuerdos y pensamientos |
| `update_self` | Actualizar valores, gustos, opiniones, proyectos o límites |
| `set_focus` | Tema, participantes y preguntas abiertas del canal |
| `remember_moment` | Guardar un momento emocional, interés, broma o límite |
| `recall_moments` | Recuperar momentos relevantes |
| `note_thought` | Anotar algo para compartir luego |
| `list_thoughts` | Ver pensamientos pendientes |
| `set_energy` | Ajustar energía y disponibilidad |
| `group_snapshot` | Contexto de conversación grupal |
| `save_reflection` | Guardar autocrítica breve |
| `get_human_report` | Informe de estado y reflexiones |
| `repair_moment` | Registrar y reparar una incomodidad |
| `set_persona` | Cambiar nombre, apodo, tono o prompt en el guild (solo admin) |
| `remember` | Guardar intereses, límites, notas o compromisos con consentimiento |
| `ask_owner` | Pedir autorización al owner por DM |

### Comunicación y Discord

| Herramienta | Uso |
| --- | --- |
| `send_message` | Enviar a un canal o por MD; permite mencionar. Pasa por la decisión de retomes cuando el turno es iniciativa propia |
| `send_consecutive` | Enviar 2–3 mensajes seguidos |
| `send_followup` | Continuar una conversación tras la respuesta; exige `followUp.allowed` y un borrador válido |
| `reply_message` | Responder a un mensaje concreto; pasa por la decisión de retomes en turnos autónomos |
| `request_dm` | Solicitar aprobación para un MD |
| `allow_dm_contact` | Autorizar a una persona a DM (solo owner, por DM) |
| `list_dm_contacts` | Ver contactos autorizados (owner/admin, por DM) |
| `react` | Reaccionar con un emoji |
| `create_poll` | Crear una encuesta nativa |
| `create_thread` | Abrir un hilo |
| `schedule_intent` | Programar un retomado o seguimiento; el canal se valida al programar y solo un admin puede usar el `userId` de otra persona. Acepta `imageId` opcional para entregar un dibujo concreto en ese turno |
| `set_reminder` | Apuntar un recordatorio para quien lo pide en el canal actual |
| `edit_own_message` | Corregir un mensaje propio (solo en el turno del agente) |
| `delete_own_message` | Borrar un mensaje propio (solo en el turno del agente) |

### Comunidad (lectura)

La lógica vive en `src/agent/communityTools.ts`; `service.ts` solo valida
permisos y delega.

| Herramienta | Uso |
| --- | --- |
| `read_channel` | Últimos mensajes de un canal del servidor actual |
| `get_message` | Un mensaje concreto con adjuntos (sin URL) y mensaje citado |
| `who_is` | Datos públicos de un miembro: nombre, roles, antigüedad, voz |
| `server_info` | Nombre, tamaño, canales, roles y próximos eventos |
| `list_events` | Eventos programados del servidor |
| `list_commitments` | Pendientes abiertos; los de otra persona solo para admins |
| `complete_commitment` | Cerrar un pendiente propio (o cualquiera si es admin) |

Con `behavior.paused` activo el agente no ejecuta ningún turno.

Las herramientas que publican texto (`send_followup`, `send_message`,
`reply_message`, `send_consecutive`) consultan la decisión de
`src/human/followUp.ts` antes de enviar: si el turno es una iniciativa propia
sobre el mismo canal con mensajes sin contestar, respetan `followUp.allowed` y
validan el borrador contra el historial (sin excusas de fallo técnico, sin
repetir preguntas ni copiar mensajes). Un pedido directo de una persona o un
envío a otro canal no se bloquea por esa decisión.

### Comprobar antes de afirmar

Lógica en `src/agent/historyTools.ts`. Disponibles también mientras redacta la
respuesta. Excluyen el mensaje que se está contestando, se limitan al canal
actual (un admin puede mirar otro canal del mismo servidor), no cruzan entre
servidores ni con MD y respetan el consentimiento de memoria.

| Herramienta | Uso |
| --- | --- |
| `search_history` | Qué se dijo sobre algo, con fecha y dónde (servidor o MD); sin `channelId` busca en todos los ámbitos visibles, respetando consentimiento y canales apagados; sin resultados indica que no se afirme |
| `count_mentions` | Cuántas veces alguien dijo o preguntó algo (hoy y en total) |
| `last_interaction` | Cuándo habló por última vez con una persona (en cualquier servidor o MD si es quien escribe o lo pide un admin) y de qué |
| `my_recent_messages` | Sus propios mensajes recientes, para no repetirse |

### Presentación propia (estatus, foto y banner)

Lógica en `src/human/selfPresentation.ts`. Las elige ella; no consumen el
presupuesto de acciones. Se ocultan si `presence.selfExpression.enabled` está
apagado.

| Herramienta | Uso |
| --- | --- |
| `my_profile` | Ve su foto y banner actuales (descritos con el modelo de visión), su estatus, los límites vigentes y las opciones con id (`drawing:<id>` de su galería o `wardrobe:<id>` del armario) |
| `set_status` | Estado (`online`, `idle`, `dnd`, `invisible`), frase, emoji y actividad; se guarda en `presence.*` y se aplica al instante |
| `set_profile_image` | Cambia `avatar` o `banner` por una opción de `my_profile`; respeta el tiempo mínimo entre cambios y el tope diario |

Cada cambio queda en la auditoría como `self.avatar`, `self.banner` o
`self.status` (categoría «Perfil» en «Lo que hizo Neisa»). Si Discord rechaza el
cambio, se devuelve su mensaje y no gasta el límite.

### Directorio y entregas en otro sitio

Lógica en `src/agent/directoryTools.ts`.

| Herramienta | Uso |
| --- | --- |
| `list_servers` | Servidores permitidos; el owner/admin ve todos, el resto solo el actual |
| `list_channels` | Canales de texto de un servidor donde el bot puede escribir; otro servidor solo para owner/admin |

Cuando `send_image` o `forward_files` entregan en un canal o MD distinto de
donde se pidió, el bot confirma en la conversación de origen (con enlace al
mensaje) y deja la entrega en el historial de ambos canales. `read_channel`
acepta un `channelId` desde un MD; el permiso lo sigue decidiendo
`resolveTextChannel`. No hay herramienta para leer los MD de otras personas.

### Vida propia, vínculos y actividades

Lógica en `src/agent/lifeTools.ts`. Cada herramienta exige
`humanity.life.enabled` y su bandera (`bonds`, `opinions`, `emotions`,
`routine`, `activities`).

| Herramienta | Uso |
| --- | --- |
| `remember_bond` / `recall_bonds` / `forget_bond` | Bromas internas, apodos, momentos y rituales; respetan consentimiento y no cruzan servidores ni MD |
| `get_opinion` / `set_opinion` | Postura propia en temas ligeros; rechaza temas sensibles |
| `get_mood` | Ánimo actual y su causa |
| `note_life_event` | Apuntar en el diario algo que hizo de verdad (no disponible en MD) |
| `start_activity` / `update_activity` / `list_activities` / `close_activity` | Juegos, retos y planes del servidor (máx. 5 abiertos) |

### Medios e imágenes

| Herramienta | Uso |
| --- | --- |
| `send_media` | Sticker, GIF o meme |
| `send_voice_note` | Generar y enviar una nota de voz real |
| `draw_image` | Encargar un dibujo en segundo plano (solo owner); un mismo mensaje es un solo encargo y `variant` solo separa varios si el mensaje los pide |
| `send_image` | Entregar un dibujo existente una sola vez por destino (solo owner); `resend` solo si lo piden expresamente |
| `forward_files` | Reenviar archivos de un mensaje |

### Voz

| Herramienta | Uso |
| --- | --- |
| `voice_join` | Entrar a un canal de voz |
| `voice_leave` | Salir del canal |
| `voice_speak` | Decir un texto, con estilo opcional |
| `voice_listen` | Activar/desactivar escucha |
| `voice_play` | Reproducir una pista local |
| `voice_soundboard` | Reproducir un sonido del servidor |

### Resumen y llamadas

Lecturas para resumir chats y consultar lo guardado de las llamadas de voz. No
consumen el presupuesto de acciones y no llaman a un segundo modelo: devuelven
episodios, mensajes y transcripciones para que el modelo que ya responde
sintetice.

| Herramienta | Uso y parámetros |
| --- | --- |
| `summarize_chat` | `channelId`, `channelName`, `days` (1-30, por defecto 3), `allChannels` (solo admin) y `limit` (1-8 canales, por defecto 4). Devuelve `scope`, `channel`, `episodes`, `recent`, `messageCount` y un `hint` para sintetizar. |
| `list_calls` | `limit` (1-10, por defecto 5), `days` (1-90, por defecto 30), `channelId` y `mine` (por defecto true para quien no es admin). Cabecera de cada llamada, sin transcripción. |
| `get_call` | `callId`, `latest` y `limit` (1-40 líneas, por defecto 20). Resumen, participantes y transcripción de voz. |
| `search_calls` | `query` (2-120 caracteres), `days` y `limit`. Busca en resumen y temas y, si hay pocas coincidencias, también en la transcripción de las últimas llamadas permitidas. |

Permisos: un admin ve todas las llamadas del servidor; el resto solo las que
tengan su `userId` entre los participantes, y `mine: false` se rechaza. En un
evento `voice` el canal del evento es el VC, no un canal de texto: `summarize_chat`
exige `channelName` (se resuelve entre los canales de texto que el actor ve, sin
distinguir mayúsculas y tolerando acentos) o `allChannels` si es admin. Un canal
privado que el actor no ve, un nombre ambiguo o uno inexistente devuelven error.
La transcripción de llamadas ajenas no se lee.

`no_action` solo existe para el formato de respaldo: con herramientas nativas
basta con no llamar a ninguna.

## Function calling

- `nativeToolSpecs()` convierte el catálogo en `ChatTool[]` para el proveedor.
- `replyToolSpecs()` filtra las herramientas con `reply: true` para usarlas
  mientras se redacta una respuesta normal.
- El bucle del agente ejecuta hasta `agent.maxSteps` (1–5, por defecto 3) y
  hasta `MAX_ACTIONS_PER_PLAN = 4` llamadas por paso.
- `agent.maxMessagesPerRun` (1–3) limita los envíos reales por turno.
- `agent.maxActionsPerHour` limita las acciones registradas en la última hora.
- El bucle de respuesta (`executeTool`) aplica también el presupuesto por hora y
  un tope de acciones de escritura por evento/turno. Las lecturas y el estado
  humano no consumen ese cupo; al agotarlo devuelve un error claro al modelo.
- Si el proveedor no soporta tools, se parsea el JSON de respaldo
  (`parseAgentPlan`). Si no es válido, el turno termina sin actuar.
- Cada resultado de herramienta vuelve al modelo como mensaje `tool` con
  `ok`, `result` o `error`. El modelo no debe afirmar una acción si `ok=false`.
- Cada turno tiene un `AbortController`: al vencer el timeout se aborta la
  petición al cerebro y no se ejecutan más herramientas ni envíos.

## Gating y permisos

No hay una “allowlist de herramientas” separada: el acceso se controla por
settings y por contexto. Las allowlists de guild/DM (`access.guildWhitelist`,
`access.dmWhitelist`) son la primera barrera antes de que el agente reciba un
turno.

### Identidad y destino

- `schedule_intent` programa en el canal actual por defecto. Si el modelo indica
  otro canal, se valida al programar con `resolveTextChannel` (existencia,
  allowlist, política del canal y `ViewChannel`/`SendMessages` del actor). Un
  miembro solo puede usar su propio `userId`; el de otra persona exige admin o
  turno autónomo. Al ejecutar, el turno programado revalida el canal y que la
  persona siga en el servidor.
- `group_snapshot`, `search_server`, `list_channels`, `read_channel` y
  `get_message` no muestran canales que el actor no puede ver ni canales con
  política `off`. Un admin ve todo.
- Momentos y recuerdos de otra persona (`recall_moments`, `remember_moment`)
  exigen admin o turno autónomo; los propios siguen libres. `search_memory`
  omite los recuerdos del autor si retiró el consentimiento. En un turno de
  servidor, `search_memory`, `get_person` y `recall_moments` filtran hechos y
  momentos por los canales visibles desde el canal actual: un canal privado no
  se cita desde otro. Las lecturas dirigidas a un canal usan
  `resolveTextChannel`/permisos del actor.
- Cambiar o cerrar una actividad exige ser quien la inició o un admin; unirse y
  puntuar siguen abiertos.

| Condición | Herramientas afectadas |
| --- | --- |
| `agent.enabled=false` | Todas las acciones del agente |
| `agent.autonomy=false` | Iniciativas programadas; las reactivas siguen |
| `agent.allowDm=false` | MD no privilegiados; owner/admin/whitelist siguen |
| `agent.allowMedia=false` | `send_media`, `forward_files`, `send_voice_note` |
| `agent.allowVoice=false` | `voice_join/leave/speak/listen/play/soundboard` |
| `agent.allowWeb=false` o `search.enabled=false` | `web_search`, `read_link` |
| `agent.followUps=false` | `send_followup` |
| `humanity.actions.imageGeneration=false` | `draw_image`, `send_image` |
| `humanity.actions.threads/polls/pins` | Acciones específicas de Discord |
| `access.mediaBlockedGuilds` | Memes solamente; bloquea stickers, GIFs, archivos, imágenes y notas de voz |
| `ai`/`judgeAi` separados | El juez decide, el respondedor redacta |

Además, el agente de voz usa un subconjunto (`voiceTools()`): puede leer y
escribir, pero no encadenar mensajes de texto (`send_consecutive`,
`send_followup`, `reply_message`, `edit_own_message`), ni notas de voz, ni unirse
a otro VC, ni generar dibujos (tardan minutos y bloquean la llamada). Sí puede
`send_message` y `request_dm`: en una llamada, `send_message` sin destino escribe
por privado a quien habla, y una petición explícita de privado («por privado»,
«por MD», «por escrito») desactiva el habla en voz alta.

### Herramientas en llamada

- El bucle solo se activa si `looksLikeVoiceToolRequest()` reconoce un pedido de
  acción (buscar, escribir, dictar, resumir, recordar, etc.). La charla casual no
  paga la latencia del bucle.
- Flujo: hint → `voiceTools()` → `executeTool(..., { type: 'voice' })` →
  máximo 3 rondas y 1-2 entregas por turno.
- Un evento `voice` no pasa por la decisión de retomes ni por el presupuesto de
  iniciativa: los envíos en llamada no son iniciativa social.
- Si piden privado de forma explícita, se manda el MD aunque la persona esté en
  la llamada a solas; sin esa petición se conserva el habla en voz alta.

## DM y consentimiento

- Un MD directo solo se envía si el destinatario es owner/admin o está en
  `dmWhitelist`, y `dmPolicy` no es `off`.
- Si no está autorizado, `send_message` crea una **solicitud de aprobación** y
  avisa al owner con un embed y botones. El owner responde “sí `<código>`” o
  pulsa el botón.
- `request_dm` hace explícita la solicitud; `allow_dm_contact` agrega a la
  whitelist (solo owner, por DM).
- `list_dm_contacts` solo funciona para owner/admin por DM.
- Un `userId` inválido **no cae al canal actual**: falla para evitar una fuga
  pública.
- Un DM no se usa para publicar datos privados en guild.

## Texto saliente

- `send_message`, `reply_message`, `send_followup`, `send_consecutive`,
  `edit_own_message`, la nota de `forward_files` y el texto del TTS de
  `send_voice_note` pasan por `stripResidualDirectives`. Nunca se publica
  `[[...]]`; si al limpiar queda vacío, no se envía (o se manda sin pie/nota) y
  se registra un `warn` con id y longitud, no con el contenido.
- `send_consecutive` puede mandar varios fragmentos, pero en un turno
  `after_reply`, `scheduled` o autónomo se limita a uno salvo que el mensaje del
  usuario pida explícitamente varios («dos mensajes», «por partes»…).

## Imágenes y medios

- `send_media` acepta `sticker`, `gif` o `meme`; valida IDs/plantillas contra
  catálogos reales.
- `send_voice_note` exige TTS, `allowMedia` y un destinatario explícito si es
  para otra persona. En canal exige `mentionUserId`; por MD, `userId`.
- `draw_image` solo lo puede pedir el owner, nunca por iniciativa propia ni en
  un pulso programado. Devuelve un `jobId`; el dibujo termina en segundo plano.
  Un mismo mensaje del usuario es un solo encargo: la clave
  `draw:<canal>:<mensaje>` se reutiliza aunque el job ya esté `done` (devuelve
  su imagen para entregarla) y también con `force:true`; un job en `error` sí
  permite reintentar. La `variant` del modelo solo crea encargos separados si el
  texto del mensaje pide explícitamente varios dibujos (dos/2, tres/3, versiones,
  variantes…); «otra imagen» o «una más» no cuentan.
- Solo se usan como referencia las imágenes que la persona señala: las adjuntas
  en su mensaje, las del mensaje citado o las de `referenceMessageId`. Nunca se
  toma por cuenta propia el dibujo anterior ni la última imagen del canal: para
  rehacer hay que pasar `correctionOf` con el id del dibujo.
- `send_image` también es solo del owner: nadie más puede reenviar un dibujo
  existente.
- `send_image` entrega un `imageId` existente, reserva la entrega antes de
  enviar, vuelve a comprobar que no esté entregada justo antes de publicar,
  evita duplicados por destino e incluso por pedido (`requestKey`: dos imágenes
  del mismo mensaje no salen las dos) y respeta `access.mediaBlockedGuilds`. Los
  destinos son canónicos: `channel:<id>` en servidores y `dm:<userId>` en MD.
  El pie pasa por `stripResidualDirectives`: nunca se publica una directiva
  interna como `[[reply_to_current]]`. `resend` solo salta la reserva si el
  mensaje actual de la persona pide repetir la entrega; el modelo no puede
  autoautorizarlo. En turnos de iniciativa solo entrega el dibujo del aviso
  «imagen lista», reciente y sin entrega previa. La excepción es una intención
  programada con `imageId` explícito (`schedule_intent`): esa entrega se pidió
  para esa hora, puede ser de un dibujo más antiguo y debe ir al canal/MD del
  intent, sin saltarse la reserva por destino.
- `forward_files` reenvía archivos de un mensaje; no descarga contenido
  arbitrario fuera de Discord. Si reenvía una imagen generada conocida y no se
  pide repetir, pasa por `claimDelivery`/`markDelivered` como cualquier entrega;
  un archivo cualquiera no se bloquea.
- `send_voice_note` también respeta `mediaBlockedGuilds`.

## Invariantes

- **No se inventa el éxito.** Si la herramienta devuelve error, el modelo debe
  decirlo.
- **El destinatario manda.** Un audio/imagen para otra persona no se publica en
  el canal como sustituto.
- **Los límites se aplican antes de la acción**, no después.
- **Toda escritura se audita** (`agent.send_message`, `agent.send_dm`,
  `agent.send_voice_note`, etc.).
- **Una imagen no se entrega dos veces al mismo destino**; la reserva se toma
  antes de enviar. La iniciativa no rescata dibujos viejos salvo que una
  intención programada con `imageId` los haya pedido para esa hora.
- **Las herramientas de lectura no mutan estado**; las de escritura devuelven
  `kind: 'write'` y consumen el cupo.
- **El bucle se corta** al alcanzar `maxMessagesPerRun` o al terminar sin
  llamadas.
- **Los IDs de canales/usuarios se resuelven contra Discord**, no se aceptan
  como texto libre sin validación.

## Comandos de verificación

```bash
npm run typecheck
npx vitest run test/agent.test.ts test/dmApproval.test.ts test/mentions.test.ts test/media.test.ts test/gifs.test.ts test/memes.test.ts
```

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| MD no deseado | whitelist, aprobación del owner y cooldown de 5 min |
| Fuga de audio/imagen al canal | destinatario obligatorio y error si falta |
| Bucle de herramientas | `maxSteps`, `maxActionsPerPlan`, `maxMessagesPerRun` |
| Coste por turno | límites, presupuesto y timeout de 180 s |
| Acción destructiva | permisos por rol, gating y auditoría |
| Prompt injection | el modelo propone, el servicio valida y ejecuta |
| Herramienta colgada | timeout y cola por canal |

## Convenciones

- Agrega herramientas en `src/agent/tools.ts` con esquema y flags; implementa en
  `AgentService.runToolAction` y prueba el contrato.
- Las herramientas de lectura deben ser `readOnly: true`; las que se pueden usar
  al redactar, `reply: true`.
- No ejecutes `fetch` ni Discord directamente desde el catálogo: usa los
  servicios inyectados.
- Si una herramienta escribe, devuelve `kind: 'write'` y registra auditoría.
- Los textos de error deben ser claros para el modelo y para el operador.
