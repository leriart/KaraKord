# Agente de conversación

> Propósito: explicar cómo se construye el contexto, qué reglas de estilo se
> aplican y cómo el bot responde con texto, menciones o notas de voz.

## Propósito

La capa de conversación convierte un mensaje de Discord en un turno de IA con
contexto útil, y convierte la respuesta en un mensaje natural (o en silencio).
No decide si intervenir: eso lo hace el juez de participación
([`core-bot.md`](core-bot.md)). Aquí se define **qué ve el modelo y cómo habla**.

## Arquitectura

```text
messageCreate (mensaje + ráfaga + memoria + visión + enlaces)
  |
  v
ResponseService.respond()
  |-- recall híbrido + perfil + relación + compromisos
  |-- contexto de guild/canal/autor/estilo/idioma/clima/hora
  |-- buildDiscordMessages() -> system prompt + historial + turno actual
  |-- herramientas nativas durante la redacción (reply tools)
  |-- cerebro reply (streaming o chat)
  |-- limpieza, anti-repetición, directivas, propuestas
  |-- split + SendQueue + TTS/nota de voz
  `-- memoria, feedback, coste, métricas
```

## Archivos clave

| Archivo | Responsabilidad |
| --- | --- |
| `src/brain/context.ts` | `DiscordContextInput`, `HUMAN_CHAT_RULES`, `buildDiscordMessages`, session keys y hora |
| `src/brain/format.ts` | Parseo del sobre de respuesta y detección de JSON crudo |
| `src/brain/router.ts` | Elección de proveedor y cliente según settings |
| `src/brain/openclaw.ts` | Cliente OpenAI-compatible/OpenClaw con streaming, retry y cola |
| `src/brain/anthropic.ts` | Cliente nativo de Anthropic Messages |
| `src/actions/responder.ts` | Orquestación de la respuesta, tools, menciones y envío |
| `src/actions/toolDirectives.ts` | Directivas internas y limpieza de marcadores |
| `src/actions/reference.ts` | Contexto de mensajes citados |
| `src/actions/mentions.ts` | Resolución de menciones y audiencia |
| `src/util/language.ts` | Detección de idioma del canal |
| `src/util/style.ts` | Análisis del estilo del autor |

## Qué contexto recibe el modelo

El system prompt incluye, en orden y con límites:

- superficie (`guild` o DM), nombre configurado, lugar, autor y tono;
- idioma del canal (ES/EN) y regla de responder en ese idioma;
- hora local y zona horaria del autor (nunca se calcula en el modelo);
- reglas de estilo humano (`HUMAN_CHAT_RULES`);
- recall de memoria (hechos, episodios, notas, personas);
- perfil consentido, relación, compromisos y bromas internas;
- contexto del servidor (canales, roles, cultura, actividad reciente);
- continuidad del autor en otros canales y hechos globales;
- contexto privado de MD solo en conversaciones privadas;
- clima de la conversación y ánimo persistente del bot;
- presencia (quién está conectado, actividad, voz);
- preguntas pendientes, menciones y mensaje citado;
- resumen de estado humano (`humanState`);
- capacidades activas y herramientas disponibles.

El turno actual se envía como mensaje de usuario con partes multimodales si hay
imágenes. El historial es corto (`historyWindow`, por defecto 12) y se formatea
con autor, rol, edad y texto truncado. El contexto de voz se agrega cuando el
autor está en llamada, pero el contenido de MD no se lee en voz alta.

`buildPersonalContext()` recibe dos permisos explícitos, ambos **apagados por
defecto**: `includeDms` (conversación privada del autor) e
`includeOtherGuilds` (mensajes en otros servidores). El respondedor activa
`includeOtherGuilds` solo cuando el turno ya ocurre por MD; `includeDms` queda
siempre en `false` porque la transcripción privada ya viaja en `privateContext`
y repetirla en el mismo prompt duplicaba coste y riesgo de eco. Así, un canal
público nunca recibe en su prompt lo que la persona habló en privado ni en otro
servidor.

En servidor hay una tercera barrera: `visibleChannelIds`. El contexto personal,
la continuidad del autor (`buildAuthorContext`) y el recall de memoria solo citan
contenido de otros canales del mismo servidor si son visibles desde el canal
actual, es decir, si el rol `@everyone` tiene `ViewChannel` en ellos (o si son el
propio canal actual). Si el llamador no pasa el conjunto, el valor por defecto es
el seguro: solo el canal actual; `buildAuthorContext` sin conjunto no cita otros
canales. Los canales con política `off` en la base también se excluyen. En MD no
se aplica este filtro. La regla y el adaptador de discord.js viven en
`src/security/visibility.ts`; el cálculo se cachea por guild durante 60 s con
tamaño acotado. El bloque `privateContext` (transcripción reciente de MD) sigue
la misma regla: solo se inyecta en MD.

## Flujos

1. **Armado:** se recupera recall, perfil, relación, compromisos, guild, estilo,
   idioma, clima, hora y estado humano; se construye el system prompt.
2. **Generación:** el cerebro recibe historial + turno actual + herramientas de
   respuesta; puede encadenar lecturas y alguna escritura segura.
3. **Entrega:** se limpian directivas, se aplica anti-repetición, se divide el
   texto, se envía por la cola y se registra memoria/coste/métricas.
4. **Fallo:** si el cerebro no responde, se mantiene silencio; si una herramienta
   falla, el modelo lo dice sin fingir éxito.

## Estilo humano

`HUMAN_CHAT_RULES` es la referencia compartida entre chat, agente y voz. Sus
ideas centrales:

- mensajes cortos y naturales, sin listas ni encabezados salvo que se pidan;
- no repetir aperturas, remates, nombres ni confirmaciones;
- reaccionar al contenido concreto antes que rellenar;
- una sola emoción o emoji cuando aporta, nunca decorando todo;
- no narrar herramientas ni decir “como asistente”;
- no responder a conversaciones entre otras personas;
- admitir duda, error o cambio de opinión sin drama;
- no citar literalmente el historial ni dejar citas abiertas;
- callar cuando no hay nada que aportar.

El prompt de sistema se compone con la identidad configurable
(`settings.identity`) o la persona del servidor (`set_persona`). No hay una
personalidad fija en el código: el operador la define en el dashboard o en
`BOT_SYSTEM_PROMPT_FILE`.

## Forma de la respuesta

Antes de generar, `src/human/replyShape.ts` decide la **forma** de este turno
concreto. Es una función pura: no toca Discord, ni SQLite, ni azar. A partir del
mensaje entrante y algunas señales de contexto devuelve:

- un **registro** (`one_liner`, `short`, `medium` o `long`);
- una **longitud orientativa** (`targetChars`) y un tope (`maxChars`);
- cuántos **mensajes** puede usar la respuesta (`maxMessages`, de 1 a 3);
- si se permite un **doble mensaje** espontáneo (`allowDoubleText`);
- una **guía breve** en español que se inyecta en el system prompt como
  «Para este mensaje en concreto: …», después de las reglas fijas.

Sus entradas salen del propio mensaje (longitud, pregunta, pedido de detalle,
desahogo), de si es MD o va dirigido al bot (mención o respuesta), de las
longitudes recientes de humanos y del bot en el canal, de cuántos mensajes envió
el bot en su último turno, de la dinámica de la conversación (`pressure`,
`engagement`, `humans`), de la energía del estado humano y del tope absoluto
`settings.behavior.maxResponseChars`.

`maxChars` es **orientativo**: nunca trunca una respuesta. La partición estética
(ráfagas) se limita a `maxMessages`, pero si el texto no cabe en un mensaje de
Discord se sigue dividiendo lo necesario. El doble mensaje y la autocorrección
dejan de depender solo del azar: además de sortear su probabilidad, necesitan
permiso de la forma, y la autocorrección se descarta en registros `medium` o
`long` y cuando la dinámica marca presión para callar.

## Herramientas durante la respuesta

El modelo puede llamar herramientas **mientras redacta**, no solo después. Solo
se exponen las marcadas con `reply: true`:

- lectura: `search_memory`, `get_person`, `search_server`, `web_search`,
  `read_link`, `look_around`, `list_voice`, `search_notes`, `voice_status`;
- escritura segura: `remember`, `react`, `send_media`, `send_voice_note`,
  `create_poll`, `create_thread`, `schedule_intent`, `draw_image`,
  `send_image`, `forward_files` y las de voz.

Para evitar duplicados, durante una respuesta normal **no** se ofrecen
`send_message`, `reply_message`, `send_consecutive` ni `send_followup`: el texto
final ya es el mensaje. Si una herramienta falla, el modelo debe decir la verdad;
nunca anunciar una entrega que no ocurrió.

## Menciones y citas

- La mención al autor se controla con `mentionAuthor` y `allowedMentions`.
- Se pueden resolver nombres a IDs solo dentro del servidor y con permisos.
- Una mención a otra persona no convierte el mensaje en dirigido al bot.
- El contexto de una cita se lee de forma segura y se marca como referencia; no
  se copia como si fuera texto propio.
- `[[reply_to_current]]` cita el mensaje actual; el sobre JSON tiene campos
  `mention` y `mentions`, pero el envío final siempre pasa por la allowlist.

## Voz en texto

- `[[voice]]` convierte la respuesta en nota de voz TTS.
- `send_voice_note` genera un Ogg/Opus real y lo envía al canal o por MD.
- Si el audio es para otra persona, la herramienta exige `userId` (MD) o
  `mentionUserId` (canal). Si falta el destinatario, falla; no publica el audio
  en el canal fingiendo que se envió.
- `send_voice_note` requiere `agent.allowMedia`, `voice.ttsEnabled` y TTS
  configurado. No entra a un canal de voz: eso es `voice_join`/`voice_speak`.
- Los estados `canVoice` y `voiceNote` del juez permiten que el modelo sepa si
  puede ofrecer audio. Si el TTS falla, se envía texto y se dice el error real.

## Directivas y formato

El modelo puede devolver texto normal o un sobre JSON de respaldo
(`{"text": "...", "voice": false, "mention": false, "mentions": []}`) cuando el
proveedor no soporta herramientas. El sistema:

- extrae primero las directivas legítimas (`[[send:...]]`, `[[voice]]`,
  `[[split]]`, `[[poll:...]]`, `[[edit_last]]`, `[[delete_last]]`) y solo después
  elimina cualquier marcador interno (`[[...]]`) que haya quedado;
- descarta `NO_REPLY` y silencios meta;
- evita repetir la última respuesta con Jaccard > 0.92;
- divide el texto en mensajes de hasta 1.900 caracteres (o `maxResponseChars`);
- si el texto es largo y el canal lo permite, puede abrir un hilo;
- aplica la cola de envío y el ritmo humano (lectura, typing, ráfagas).

## Invariantes

- **El modelo no ve secretos ni tokens.** El contexto solo contiene datos de
  conversación y configuración pública.
- **Ninguna sintaxis interna `[[...]]` llega a Discord.** Las directivas se
  extraen antes de publicar y el último filtro (`sanitizeOutgoingText`) se aplica
  en el punto único de salida de `src/actions/discordActions.ts` para mensajes,
  citas, ediciones, encuestas, hilos y fragmentos. Los textos que no pasan por
  ese módulo (respuesta normal del respondedor, segunda parte, autocorrección,
  `[[send:...]]`) aplican el mismo filtro antes de enviar. Si al limpiar un texto
  queda vacío, no se publica; un medio se envía sin pie.
- **El idioma del canal manda**, salvo que el autor escriba claramente en otro.
- **La hora sale de `currentTime`**, nunca de cálculos del modelo.
- **Un fallo del cerebro produce silencio**, no una respuesta inventada.
- **Las herramientas de escritura respetan permisos y destinatarios.** No se
  publica un MD ni un audio “en el canal” para simular éxito.
- **La memoria no se usa si el perfil no consintió** (`memoryConsent`).
- **El historial de MD no se mezcla con guild** y no se revela en canales.
  `buildPersonalContext()` excluye MD y otros servidores por defecto
  (`includeDms: false`, `includeOtherGuilds: false`); solo el turno por MD habilita
  otros servidores, y la transcripción de MD va únicamente en `privateContext`.
  En servidor, `visibleChannelIds` limita la continuidad del autor, el recall y
  la memoria personal a canales visibles para todos desde el canal actual
  (privados y `off` quedan fuera). El bloque `privateContext` también es
  exclusivo de MD.

## Comandos de verificación

```bash
npm run typecheck
npx vitest run test/responder.test.ts test/personal-context.test.ts test/visibility.test.ts test/format.test.ts test/language-guild.test.ts test/toolDirectives.test.ts
npm run smoke
```

`npm run smoke` verifica que el recall se inyecta en el contexto y que el
gateway recibe una sola petición de respuesta.

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Prompt injection desde enlaces o búsquedas | Contenido de terceros tratado como datos; no se ejecutan instrucciones |
| Fuga de contexto privado | Separación DM/guild, `privateContext` solo en DM y `visibleChannelIds` en servidor |
| Repetición o estilo robótico | `HUMAN_CHAT_RULES`, anti-repetición y variación de ritmo |
| Menciones masivas | `allowedMentions` y resolución limitada |
| Respuesta duplicada por tools | `send_message` deshabilitado durante la redacción; control de writes |
| Coste alto por contexto enorme | Ventanas, truncados, recall top-K y presupuesto |

## Convenciones

- Agrega campos de contexto en `DiscordContextInput` y formatea allí; no
  concatenes prompts sueltos en el handler.
- Todo texto que vaya al modelo debe estar acotado con `truncate` o límites
  explícitos.
- Las reglas de estilo deben ser compartidas; no dupliques prompts entre chat,
  agente y voz.
- Las pruebas de conversación usan `FakeBrain` y `createFakeMessage`; no
  dependen de Discord ni de una API real.


## Fechas del historial

Cada mensaje humano lleva fecha local y antigüedad; el sistema indica cuándo fue el último mensaje del autor para no confundir un día con «hace un rato».
