# Agente social y humano

> Propósito: describir la capa que hace que KaraKord parezca una persona:
> estado interno persistente, ánimo, relaciones, percepción, iniciativa y
> recuperación de conversaciones tras un reinicio.

## Propósito

Esta capa separa **cómo se siente y recuerda socialmente** el bot de la lógica
de conversación. No redacta respuestas: aporta señales (energía, foco, relación,
compromisos, clima) y decide cuándo una iniciativa tiene sentido. La filosofía es
“herramientas + estado”, no reglas fijas de personalidad.

## Arquitectura

```text
src/human/
  state.ts          yo estable, foco, energía, memorias emocionales, pensamientos
  mood.ts           energía estimada por hora local y etiqueta de ánimo
  signals.ts        extracción conservadora de perfil, consentimiento y promesas
  feedback.ts       respuesta/reacción/ignorado -> delta de relación
  rhythm.ts         retardos, typing, ráfagas, respuestas tardías (puro)
  perception.ts     catch-up, resumen de situación, edición, typing tracker
  initiative.ts     planificador social puro (cumpleaños, follow-ups, etc.)
  initiativeRuntime.ts  adaptador a Discord, SQLite y cerebro
  followUp.ts       decisión pura de retomes y segundos mensajes
  catchUp.ts        recupera menciones sin responder tras un reinicio
```

El estado se guarda en SQLite (`human_state`, `human_memories`,
`human_thoughts`, `human_reflections`) y el estado social en `user_profiles`,
`relationship_state`, `commitments`, `inside_jokes`, `interaction_feedback`,
`initiative_log`, `bot_mood` y `channel_attention`.

## Archivos clave

| Archivo | Responsabilidad |
| --- | --- |
| `src/human/state.ts` | `getSelf`, `setEnergy`, `setFocus`, `rememberMoment`, `recallMoments`, `noteThought`, `saveReflection`, `getHumanReport` |
| `src/human/initiative.ts` | `InitiativeService.plan()/run()` y plantillas de respaldo |
| `src/human/initiativeRuntime.ts` | Canales por defecto, DMs, generación de texto, bienvenidas |
| `src/human/mood.ts` | `estimateEnergy(now, timeZone)` y `moodForEnergy` |
| `src/human/perception.ts` | `selectCatchUpMessages`, `summarizeCatchUp`, `describeSituation`, `classifyEdit`, `TypingTracker` |
| `src/human/catchUp.ts` | `CatchUpService.run()` tras el arranque |
| `src/human/rhythm.ts` | `planResponseTurn`, `computeReadDelay`, `computeTypingMs`, `planSegments` |
| `src/human/signals.ts` | `extractProfileHints`, `extractConsentHints`, `extractCommitments` |
| `src/human/feedback.ts` | `inferReplyOutcome`, `inferReactionOutcome`, `relationshipDelta` |
| `src/memory/social.ts` | Persistencia y consultas de consentimiento y relación |

## Estado humano

`HumanStateService` modela:

- **Yo estable:** valores, gustos, opiniones, proyectos, límites y una nota de
  ánimo por guild.
- **Foco:** tema actual, participantes, preguntas abiertas y temperatura
  emocional por canal, con TTL de 5 a 720 minutos (120 por defecto).
- **Memoria emocional:** momentos, intereses, bromas, límites, promesas y
  reparaciones; saliencia y caducidad; máximo ~400 por persona.
- **Pensamientos:** ideas para compartir luego, con motivo y estado
  (`pending`, `shared`, `discarded`).
- **Energía y disponibilidad:** sube lentamente con el tiempo (+0.04/hora) y se
  ajusta con `set_energy`; una mención directa no se ignora por baja energía.
- **Reflexiones:** autocrítica breve por día.

El agente consulta `get_human_state`, `get_human_report` y `group_snapshot`, y
actualiza con `set_focus`, `remember_moment`, `note_thought`, `set_energy`,
`save_reflection` y `repair_moment`.

## Ánimo y relaciones

- `bot_mood` guarda valencia, energía e irritación por guild. Decae con una
  semivida de 6 horas hacia una línea base; las conversaciones lo empujan.
- `estimateEnergy()` es una señal por hora local (madrugada baja, mañana/media
  tarde alta). No sustituye al estado humano persistente.
- `relationship_state` guarda calidez, familiaridad, confianza, ánimo y energía.
  `bumpRelationship()` aplica deltas pequeños según feedback.
- `decayRelationships(days)` acerca los valores a la línea base con una
  exponencial de 45 días; se ejecuta en el mantenimiento diario.
- Las bromas internas y los compromisos se guardan por persona/guild y se
  inyectan en el contexto solo con consentimiento.

## Percepción

- **Actividad del canal:** `summarizeChannelActivity()` calcula participantes,
  últimos mensajes, actividad (`quiet`/`normal`/`active`) y edad de la última
  respuesta del bot.
- **Situación:** `describeSituation()` produce un bloque compacto con canal,
  guild, autor, bot, atención y reglas de convivencia.
- **Ediciones:** `classifyEdit()` distingue edición trivial, corrección,
  pregunta añadida, mención añadida o cambio de contenido; solo las relevantes
  pueden disparar una respuesta.
- **Typing:** `TypingTracker` guarda “está escribiendo” con TTL de 8 s y poda
  usuarios para no crecer sin límite.
- **Catch-up:** al arrancar (10 s después de `ready`), `CatchUpService` revisa
  canales con atención previa, ventana configurable (12 h por defecto, máximo
  168 h), hasta 80 mensajes por canal y un máximo de acciones
  (`catchUpMaxActions`, 2 por defecto). Solo procesa menciones o respuestas al
  bot; no revive conversaciones frías.

## Vida propia

Controlada por `humanity.life` (`enabled`, `routine`, `emotions`, `opinions`,
`bonds`, `activities`). Tablas en la migración v16.

- **Ánimo** (`src/human/emotions.ts`): valencia/activación por ámbito, con
  decaimiento hacia neutro (semivida 6 h) y suelo de valencia en -0.6. Solo
  matiza el tono; nunca se usa para presionar o reprochar.
- **Opiniones** (`src/human/opinions.ts`): una postura por tema y ámbito, con
  historial de cambios. `set` rechaza política, religión, etnia, orientación e
  identidad, salud, finanzas, temas legales y personas concretas.
- **Rutina y diario** (`src/human/life.ts`): fase del día y un diario de cosas
  que ocurrieron de verdad (dibujos, juegos, música). No se registra nada de un
  MD y no se inventan experiencias humanas.
- **Humor** (`src/human/humor.ts`): detecta si se está bromeando y decide si
  la respuesta admite un tono ligero y de qué tipo; nunca bromea sobre salud,
  duelo, violencia, menores ni personas ausentes, ni encadena dos chistes.
- **Curiosidad** (`src/human/curiosity.ts`): decide cuándo preguntar de vuelta,
  sobre un interés conocido y sin interrogar; en grupo solo con reciprocidad o
  confianza alta.
- **Presentación propia** (`src/human/selfPresentation.ts`): ella elige su
  estatus, su foto de perfil y su banner entre sus dibujos y un armario que deja
  el operador. Puede verse (visión), conoce lo que tiene puesto y lo que cambió
  hace poco, y cada 3 h revisa por su cuenta si algo ya no es cierto; casi
  siempre no toca nada. Límites en `presence.selfExpression` (interruptores,
  horas mínimas entre cambios y tope diario).
- **Voz propia** (`src/human/personaVoice.ts`): los avisos automáticos
  (recordatorio apuntado, dibujo encargado o entregado, confirmación de una
  entrega) los redacta el modelo con el carácter configurado y el hilo reciente;
  la frase fija queda como respaldo si falla, tarda, se niega o se le olvida un
  dato obligatorio. Se controla con `humanity.life.ownVoice`.
- **Vínculos** (`src/memory/bonds.ts`): bromas internas, apodos y momentos.
  Exigen consentimiento de memoria de todos los participantes, no cruzan
  servidores, lo de un MD solo vuelve a ese MD, y se borran con «olvídame».
- **Actividades** (`src/community/activities.ts`): juegos, retos y planes
  abiertos por servidor.

- **Memoria propia** (`src/human/selfMemory.ts`): gustos, promesas, planes y
  rasgos que el propio bot dijo, por ámbito (servidor o MD), para no
  contradecirse. No guarda temas sensibles ni experiencias humanas físicas.
- **Espejo de estilo** (`src/human/mirror.ts`): mide largo, emojis, minúsculas y
  risa del canal y da una guía y un presupuesto de palabras para la respuesta.

`src/index.ts` une todo en `lifeContext`, que el respondedor añade al prompt
solo cuando la memoria personal está permitida.

## Iniciativa

Hay dos capas:

1. **Iniciativa social clásica** (`InitiativeService`): follow-ups de
   compromisos, cumpleaños, bienvenidas, eventos programados, check-ins y
   saludos por horario. Se ejecuta cada 30 minutos; la primera pasada a los
   2 minutos. Configuración por defecto: máximo 3 por día, cooldown 6 h,
   `minWarmth=0.55` en el adaptador (0.6 por defecto del planificador), 1 por
   persona/día y 3 por canal/día. Los saludos están apagados por defecto.
2. **Pulso del agente** (`runProactiveTick` en `src/index.ts`): cada 15 minutos
   (primero a los 60 s), el agente recibe contexto y decide con herramientas si
   iniciar o continuar una conversación, en texto o voz, o no hacer nada. Cada
   tres pulsos prioriza un MD autorizado. No hay guiones ni intervalos fijos de
   frases: el modelo decide.

Reglas de seguridad social:

- Un DM proactivo exige `dmEnabled`, whitelist de DM y `canProactive`.
- Un guild exige acceso y que `agent.followUps` esté activo.
- La iniciativa clásica respeta las horas silenciosas solo si
  `humanity.attention.quietRespect` está activo; el presupuesto siempre.
- Con `behavior.paused` no corre ninguna de las dos capas.
- Un cumpleaños se felicita una vez por año; el 29/02 cae el 28 en años no
  bisiestos.
- `initiative_log` deduplica por `dedupeKey`; una iniciativa enviada no se
  repite.
- Si el generador falla, se usa una plantilla breve; si el envío falla, se
  registra como fallo y no se marca como enviada.

## Retomes y segundos mensajes

`src/human/followUp.ts` decide, sin tocar Discord ni SQLite, si el bot puede
volver a escribir cuando nadie contesta. La regla base es humana: si la
conversación quedó callada, callar también es una respuesta válida.

- `decideFollowUp()` recibe el historial reciente del canal, el trigger
  (`after_reply`, `conversation_check`, `silence` o `scheduled`), si es MD, el
  horario silencioso, si la última persona cerró la charla, la calidez de la
  relación y la dinámica (`pressure`, `engagement`). Devuelve `allowed`, `mode`,
  `reason`, `priorAttempts`, `maxAttempts`, `unansweredBotMessages`,
  `openQuestion`, `earliestAt` y notas en español.
- Límites: un bloque de respuesta con dos mensajes o más de 500 caracteres ya
  es suficiente; cada retome sin respuesta dobla la espera mínima (20 min en
  servidor, 10 en MD); se toleran como mucho dos intentos en MD con calidez y
  uno en el resto; con presión alta o poco engagement no se insiste.
- Un cierre (`ok`, «gracias», «nos vemos», «buenas noches»), el horario
  silencioso o una última palabra humana bloquean el retome.
- `validateFollowUpDraft()` revisa el texto antes de enviarlo: rechaza excusas
  falsas de fallo técnico («se me cortó», «quedó a medias»), preguntas repetidas
  o reformuladas y mensajes casi duplicados de lo ya dicho.
- El agente recibe la decisión en el bloque `followUp` del contexto y las
  herramientas de texto (`send_followup`, `send_message`, `reply_message`,
  `send_consecutive`) la aplican antes de publicar. Los rechazos se registran con
  la métrica `karakord_follow_up_blocked_total` (`reason`, `tool`) y no consumen
  el presupuesto de acciones.
- Antes de lanzar un chequeo de conversación programado, `src/index.ts` usa
  `shouldRunConversationCheck()`: si no está permitido, no gasta una llamada al
  modelo; si solo es pronto, reprograma una única vez para `earliestAt`.
- Las pruebas de la decisión viven en `test/follow-up.test.ts`; la integración
  con el agente, en `test/agent.test.ts`.

## Flujos

### Feedback

1. Llega una respuesta, reacción o silencio.
2. `inferReplyOutcome()` / `inferReactionOutcome()` clasifican la señal.
3. `relationshipDelta()` calcula el cambio (pequeño y acotado).
4. `SocialMemory.bumpRelationship()` actualiza el estado.
5. `interaction_feedback` guarda el evento para análisis y dashboard.

### Catch-up

1. `ready` programa `CatchUpService.run()` a los 10 s.
2. Se leen canales con `channel_attention.lastSeenAt` dentro de la ventana.
3. Se seleccionan mensajes humanos que mencionan al bot o responden a él.
4. Se resume el contexto y se procesa con el pipeline normal, forzando dedupe.
5. Se actualiza `lastBackfillAt` para no repetir en cada arranque.

## Invariantes

- **La energía baja no justifica ignorar una mención directa.**
- **El estado humano no se inventa:** si una herramienta no lo devuelve, el
  modelo no debe afirmarlo.
- **La iniciativa respeta consentimiento, horario, acceso y presupuesto.**
- **Un compromiso no se duplica:** `dedupeKey` y `initiative_log` lo impiden.
- **El catch-up es conservador:** solo menciones/respuestas, ventana corta y
  máximo de acciones.
- **Las relaciones decaen, no desaparecen de golpe.**
- **El feedback no se usa para manipular:** solo ajusta tono y confianza.

## Comandos de verificación

```bash
npm run typecheck
npx vitest run test/human-state.test.ts test/initiative.test.ts test/initiative-runtime.test.ts test/mood.test.ts test/catch-up.test.ts test/perception.test.ts test/social-runtime.test.ts
```

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Iniciativa invasiva | consentimiento, cooldowns, máximo diario y horas silenciosas |
| Estado humano incoherente | herramientas + resumen compacto; no se inventa |
| Catch-up responde mensajes viejos | ventana, `lastSeenAt`, máximo de acciones y dedupe |
| Relaciones sesgadas por una sola señal | deltas pequeños, decaimiento y feedback agregado |
| Cron jobs duplicados | `dedupeKey` en `initiative_log` |
| Coste de resúmenes/iniciativas | presupuesto y límites por ejecución |

## Convenciones

- La lógica de decisión va en módulos puros (`initiative.ts`, `perception.ts`);
  los adaptadores (`*Runtime.ts`) solo conectan efectos.
- Inyecta el reloj (`now`) en las funciones puras para que las pruebas sean
  deterministas.
- No escribas en `human_state` desde un handler: usa `HumanStateService`.
- Los textos de iniciativa deben ser breves, naturales y sin sonar a plantilla.
- Si agregas un tipo de iniciativa, actualiza prioridad, dedupe, tests y
  documentación.
