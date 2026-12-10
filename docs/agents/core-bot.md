# Agente del núcleo del bot

> Propósito: describir cómo KaraKord recibe eventos de Discord, decide si
> participar y entrega una respuesta sin duplicados ni bucles.

## Propósito

El núcleo conecta discord.js con el resto del sistema. Su trabajo es:

- filtrar mensajes y eventos que no corresponden;
- aplicar acceso, política de canal, horario, presupuesto y rate limits;
- agrupar ráfagas del mismo autor;
- pedir una decisión al juez de participación;
- ejecutar la respuesta, reacción o silencio;
- registrar memoria, coste, métricas y auditoría.

No contiene la personalidad ni el prompt: eso vive en `src/brain/context.ts` y
en los settings. El núcleo **no inventa respuestas** si el proveedor de IA falla.

## Arquitectura

```text
Discord Gateway (discord.js v14)
  |
  v
src/index.ts  (wiring, eventos, scheduler, shutdown)
  |-- messageCreate ------> src/handlers/messageCreate.ts
  |                           |-- access / memoria / visión / enlaces
  |                           |-- BurstCoordinator (ráfagas)
  |                           |-- decideContextually() (juez)
  |                           `-- ResponseService (responder)
  |-- messageUpdate/Delete/Reaction/Member/Typing/ScheduledEvent
  |                           `--> src/handlers/social.ts + socialRuntime.ts
  |-- interactionCreate ----> aprobación de MD por botón
  `-- voiceStateUpdate ------> VoiceManager (seguimiento y auto-join)
```

El juez y el respondedor son dos cerebros separados (`reply` y `judge`). Si el
juez falla, el mensaje dirigido puede responderse con un fallback mínimo; el
resto se queda en silencio.

## Archivos clave

| Archivo | Responsabilidad |
| --- | --- |
| `src/index.ts` | Cableado, eventos de Discord, scheduler, apagado ordenado |
| `src/handlers/messageCreate.ts` | Flujo principal de mensajes, comandos naturales y límites |
| `src/handlers/burst.ts` | Agrupación y cancelación de ráfagas |
| `src/handlers/social.ts` | Normalización de eventos sociales a un `SocialEventSink` |
| `src/handlers/socialRuntime.ts` | Conexión de eventos con memoria, feedback y callbacks |
| `src/handlers/dmApproval.ts` | Aprobación/denegación de MD por owner |
| `src/filter/participation.ts` | Juez de participación y saneamiento de la decisión |
| `src/filter/conversation.ts` | Historial textual y resumen de actividad del canal |
| `src/filter/dynamics.ts` | Análisis puro de la dinámica viva: destinatario, cuota, racha y presión |
| `src/actions/responder.ts` | Generación, herramientas, anti-repetición, envío |
| `src/actions/queue.ts` | Cola por canal y token bucket de envíos |
| `src/security/access.ts` | Políticas de guild/DM y roles owner/admin |
| `src/memory/store.ts` | Persistencia, deduplicación e idempotencia |

## Flujo de un mensaje

1. **Filtro básico.** Se ignoran bots, mensajes de sistema, canales no
   soportados y eventos sin contenido útil.
2. **Acceso.** `checkAccess()` aplica `guildPolicy`/`dmPolicy` y allowlists. Si
   no está permitido, el mensaje se descarta antes de gastar IA.
3. **Identidades y deduplicación.** `ensureUser`, `ensureChannel` y
   `recordMessage` guardan el mensaje; la clave primaria evita procesar dos veces
   el mismo `message.id`.
4. **Señales y memoria temprana.** Se extraen hechos, consentimiento, perfil y
   compromisos. La memoria solo se escribe si el perfil lo permite.
   El consentimiento (opt-in y opt-out) y la revocación se leen **solo del texto
   escrito por la persona** (`message.content`), nunca del enriquecido (embeds,
   enlaces, reenviados o transcripciones), y solo se aplican si el mensaje va
   dirigido al bot (MD, mención, respuesta o lo nombra). «Olvídalo» u «olvida
   eso» son charla: la purga exige una petición inequívoca sobre sus datos
   («olvídate de mí», «borra mis datos», «no guardes nada de mí») y deja una
   entrada de auditoría `privacy.memory_purge` con IDs, sin contenido privado.
   Aquí también se atiende el **autoservicio de privacidad**
   (`src/handlers/selfService.ts`): dirigiéndose al bot, una persona puede
   pedir «¿qué sabes de mí?», «exporta mis datos», «olvídame» o cambiar si se
   le puede escribir por privado. El detalle y el archivo solo salen por MD.
   Con **pausa global** (`behavior.paused`) el flujo termina tras este paso:
   escucha y recuerda, pero no responde, reacciona ni lanza el agente; solo el
   owner por MD recibe respuesta.
5. **Moderación y enriquecimiento.** Moderación opcional, visión de adjuntos,
   stickers, emojis, GIFs y lectura segura de enlaces.
6. **Ráfaga.** `BurstCoordinator.join()` espera silencio (`quietMs=1200 ms` si
   te llaman, `2200 ms` si no; `typingGraceMs=2500 ms`, `maxWaitMs=10000 ms`).
   Si llega otro mensaje del mismo autor, se fusiona; si llega mientras el bot
   genera, se aborta la generación anterior.
7. **Límites duros.** Canal `off`, horario silencioso (salvo mensaje directo,
   mención o respuesta al bot), cooldowns, máximo por hora y presupuesto diario.
8. **Juez.** `decideContextually()` recibe historial, perfil, relación,
   compromisos, actividad, capacidades, la dinámica viva de la conversación
   (destinatario, cuota del bot, racha y presión) y hora. Devuelve `reply`,
   `react` o `silent` con un `score`.
9. **Entrega.** El respondedor arma contexto, ejecuta herramientas, aplica
   anti-repetición, divide el texto y envía por `SendQueue`.
10. **Cierre.** Se registran memoria, feedback, coste, latencia, métricas y
   auditoría. Los errores del proveedor dejan silencio, no una respuesta falsa.

Si el primer intento no envió nada, el handler puede reintentar **una vez**. No
lo hace cuando el turno se abortó, cuando fue retenido a propósito (typing,
ráfaga o silencio explícito) o cuando ya se ejecutó una herramienta con efecto
(`outcome.acted`): repetir el turno duplicaría recuerdos, notas, actividades o
envíos. El reintento conserva los mismos callbacks `beforeSend`/`shouldHold`.

Los comandos naturales de música y soundboard (`pon música`, `toca un sonido`)
solo los ejecuta administración/owner o alguien presente en el mismo canal de
voz que el bot; para el resto es una petición normal que sigue el flujo de
conversación.

## Participación

- El juez no exige mención. El umbral proactivo no es fijo: parte de la base
  por política (`0.42` en `social`, `0.55` en `on-topic`) y
  `src/filter/dynamics.ts` lo ajusta con la dinámica viva (destinatario, cuota
  del bot frente a la cuota justa, racha de turnos, si retoman lo que dice,
  intercambio entre humanos y silencio reciente). El valor final queda dentro
  de `[0.25, 0.92]`.
- Una respuesta de Discord a otra persona se trata como dirigida a ella. Si
  `dynamics.addressee.target` es `human`, el bot no contesta por esa persona ni
  adivina datos que solo ella sabe; la respuesta proactiva se descarta salvo
  score muy alto (`>= 0.8`). La misma regla cubre los mensajes que mencionan
  solo a otras personas y no al bot.
- Las respuestas forzadas por continuidad o por conversación activa se
  desactivan cuando el mensaje va para otra persona o cuando la presión de
  silencio es alta: el bot ya habla de más o nadie retoma lo que dice.
- Un mensaje dirigido por DM, mención o respuesta al bot se considera
  `hardDirect`: se salta el horario silencioso y el límite por hora, pero no la
  política de canal, el presupuesto ni los controles de acceso.
- Un sticker o emoji suelto no abre una conversación. Solo se responde si hay
  texto sustantivo, contenido visual o una continuación real.
- Si el juez falla y el mensaje es dirigido o continúa una charla con el bot, se
  aplica un fallback mínimo; si va para otra persona o no hay continuación, se
  mantiene silencio.

## Invariantes

- **Nunca dos respuestas para el mismo `message.id`.** `claimMessage()` es la
  idempotencia; las respuestas tardías liberan el claim si no se envían.
- **Un canal `off` no recibe respuestas**, ni siquiera proactivas.
- **Un DM no autorizado no llega al cerebro.**
- **Una aprobación de MD en curso no se cancela ni se reclama dos veces.** El
  claim `pending → sending` es compare-and-set y su reserva dura 10 minutos
  (solo para recuperar el claim de un proceso muerto). Si el owner dice «no»
  mientras ya se está enviando, no se finge una cancelación: se registra la
  negativa y se le responde que ya no se pudo detener.
- **El bot no responde a su propio mensaje ni a otros bots.**
- **Si la IA falla, no se inventa contenido.** El silencio es una salida válida.
- **Las menciones están limitadas** a las personas resueltas y al autor; nunca
  se permite `@everyone`/`@here`.
- **La cola de envío es por canal**: mínimo 700 ms entre mensajes, token bucket
  de capacidad 6 y recarga 1.2/s.
- **Un reintento no repite efectos.** Si el primer intento ejecutó una
  herramienta con efecto o fue retenido a propósito, no hay segundo intento.
- **Un abort corta de verdad.** Tras cancelar el turno no se envía texto
  parcial ni se ejecutan herramientas pendientes.
- **Música y soundboard por texto exigen permiso.** Solo admin/owner o alguien
  presente en el canal de voz del bot puede cambiar lo que suena.
- **El consentimiento solo cambia si el mensaje va dirigido al bot** y usa el
  texto escrito por la persona; el contenido de embeds o reenviados no cuenta.
- **La ráfaga se cancela con `AbortController`** cuando el autor vuelve a
  escribir; la respuesta obsoleta no debe enviarse.

## Comandos de verificación

```bash
npm run typecheck
npx vitest run test/dynamics.test.ts test/handlers.test.ts test/burst.test.ts test/participation.test.ts test/responder.test.ts
npm run smoke
```

Para un cambio de flujo completo, agrega o ajusta pruebas en `test/handlers.test.ts`
y `test/responder.test.ts`. `npm run smoke` usa un gateway falso y un mensaje
falso: no necesita token de Discord.

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Responder dos veces por reintentos o ediciones | `claimMessage`, dedupe por ID y burst |
| Responder a conversaciones ajenas | `dynamics`, `addressedToOthers`, umbral de score y prompt del juez |
| Bucles con emojis/stickers | `hasSubstantiveText`, `hasVisualContent` y anti-repetición |
| Ráfagas que rompen el orden | cola por canal y cancelación de generación |
| Coste descontrolado | presupuesto diario, cooldown, máximo por hora y juez separado |
| Fuga de datos privados | acceso por guild/DM, contexto separado y `allowedMentions` |

## Convenciones

- Los handlers no deben llamar a Discord directamente si existe una acción en
  `src/actions/`; usa el servicio correspondiente.
- Las reglas puras van en `filter/` o `human/`; el handler solo orquesta.
- No agregues `setTimeout` sueltos para esperar a Discord: usa el scheduler o
  las colas existentes.
- Cualquier nuevo evento social debe pasar por `social.ts` y `socialRuntime.ts`
  para que sea testeable con un sink falso.
- No loguees contenido completo de mensajes privados; usa IDs y longitudes.
