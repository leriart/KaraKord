# Agente de voz

> Propósito: documentar la voz de KaraKord: TTS, STT, entrada/salida de canales,
> turnos multi-hablante, música local, soundboard y el puente MD→VC.

## Propósito

La voz permite que el bot hable y escuche en un canal de Discord con un stack
open source (Piper, whisper.cpp, Sherpa/Vosk, ffmpeg), sin depender de una API de
pago. Es opcional: `KARAKORD_VOICE_ENABLED=false` por defecto.

La guía de instalación completa está en [`../VOZ.md`](../VOZ.md). Este documento
describe la arquitectura y las invariantes para agentes que tocan el código.

## Arquitectura

```text
Discord Voice (Opus)
  |-- @discordjs/voice + opusscript
  |-- ffmpeg/ffprobe (Ogg/Opus, WAV, PCM)
  v
VoiceManager (src/voice/manager.ts)
  |-- join/leave, auto-join, follow, idle timeout, sesión máxima
  |-- receiver por usuario -> PCM -> VAD/RMS -> STT
  |-- timeline (100 turnos, 30 MD) + panorama
  |-- turnTaking (silencio, barge-in, grupo vs 1:1)
  |-- TtsService -> caché -> reproducción en cola
  |-- música local -> transcodificación -> reproducción
  `-- soundboard del servidor

Texto (responder/agente)
  `-- send_voice_note -> TTS -> Ogg/Opus -> canal o MD
```

## Archivos clave

| Archivo | Responsabilidad |
| --- | --- |
| `src/voice/manager.ts` | Sesiones, join/leave, escucha, habla, follow, música, soundboard |
| `src/voice/tts.ts` | Proveedores TTS, caché, normalización y formatos |
| `src/voice/stt.ts` | Proveedores STT, limpieza de transcripción y decisión de respuesta |
| `src/voice/streamingStt.ts` | STT en streaming (Sherpa/Vosk), downsampling y confianza |
| `src/voice/turnTaking.ts` | Política pura de turno (`speak`/`wait`/`skip`) |
| `src/voice/delivery.ts` | Estilo y velocidad por turno, continuidad de tono |
| `src/voice/timeline.ts` | Turnos con timestamps y MD recientes |
| `src/voice/dmBridge.ts` | Detecta “te lo mando por privado”, resume y decide aviso |
| `src/voice/music.ts` | Biblioteca local y elección de pista |
| `src/voice/humanity.ts` | Clasificación de enunciado, estilo y ánimo |
| `src/voice/prosody.ts` | Prosodia, pausas y humanización del texto |
| `src/voice/stream.ts` | Chunking y síntesis incremental |
| `src/voice/audio.ts` | PCM, WAV, RMS, VAD y barge-in |
| `src/voice/process.ts` | Ejecución segura de ffmpeg/ffprobe |
| `src/voice/echo.ts` | Detección de eco |
| `src/voice/sileroVad.ts` / `smartTurn.ts` | VAD local y fin de turno semántico |
| `src/config.ts` | Variables `KARAKORD_VOICE_*`, `KARAKORD_TTS_*`, `KARAKORD_STT_*` |
| `src/memory/consent.ts` | Detección pura de revocaciones de memoria compartida con texto y voz |

## Proveedores

### TTS

`KARAKORD_TTS_PROVIDER`:

| Valor | Uso |
| --- | --- |
| `none` | Apagado |
| `piper` | Local, binario + modelo `.onnx` |
| `supertonic` | Local expresivo, servidor `deploy/supertonic` |
| `edge` | Edge TTS (voz neuronal) |
| `elevenlabs` | API de ElevenLabs |
| `http` | Endpoint propio compatible |
| `openai` | Endpoint compatible OpenAI (`/v1/audio/speech`) |
| `abacus` | RouteLLM por chat completions |

La caché vive en `KARAKORD_TTS_CACHE_DIR` (`./data/tts-cache`). Supertonic usa
velocidad `1.2` por defecto (rango 0.7–2.0). Piper y whisper.cpp procesan audio
en la máquina; Abacus/ElevenLabs lo envían a la nube.

### STT

`KARAKORD_STT_PROVIDER`:

| Valor | Uso |
| --- | --- |
| `none` | Apagado |
| `whisper` | whisper.cpp local |
| `http` | Endpoint compatible OpenAI |
| `abacus` | RouteLLM multimodal |
| `elevenlabs` | API de ElevenLabs |

Streaming opcional: `KARAKORD_STT_STREAMING_PROVIDER=sherpa|vosk` con
`KARAKORD_STT_STREAMING_URL`. Si el streaming falla o da baja confianza, se cae
al STT por lotes. `KARAKORD_STT_STREAMING_FINAL=true` usa el texto streaming como
final; `false` lo usa solo para cerrar el turno y el texto final viene del STT
por lotes.

## Flujos

### Entrar y hablar

1. El agente llama `voice_join` o `voice_speak`; `VoiceManager.join()` verifica
   settings, allowlist de guilds, permisos de Discord y canal.
2. Se crea la conexión, el player y la sesión con timeline, contadores y timers
   de idle/sesión máxima.
3. `speakText()` sintetiza con TTS o `speakStreamed()` va sintetizando por
   bloques mientras el modelo genera.
4. La reproducción se serializa por guild (`speechQueue`) para que dos frases no
   se pisen.

### Escuchar y responder

1. `receiver.speaking` identifica cada usuario; el audio se acumula por hablante.
2. VAD/RMS descartan silencio y ruido; `KARAKORD_VOICE_MIN_SPEECH_RATIO` y
   `KARAKORD_VOICE_MIN_RMS` ajustan la sensibilidad.
3. Al cerrar la frase, el STT transcribe (streaming o por lotes).
4. `shouldRespondToTranscript()` decide si la frase va dirigida al bot: nombre,
   mención, llamada 1:1 o `respondToAll`.
5. `planVoiceFloor()` decide `speak`, `wait` o `skip` según silencio, hablantes,
   muletillas y turnos recientes.
6. Si hay turno, se arma panorama (timeline + MD), se llama al cerebro y se
   habla; si no, se descarta. Una transcripción que llega más de 8 s después
   del fin del habla se guarda como contexto pero no genera respuesta hablada
   si el turno no iba dirigido al bot (un comentario espontáneo que ya perdió
   el momento). Si el turno sí va dirigido (lo nombran, le responden o es una
   llamada 1:1), el margen es de 45 s para absorber el STT por lotes de una
   frase larga; pasado ese margen tampoco se responde. En ambos casos la
   transcripción se guarda si hay consentimiento.

### Chat de texto en la llamada

El canal de voz también tiene un chat de texto. Sirve para quien no puede hablar,
no tiene micrófono o está en un entorno ruidoso: escribe ahí y recibe la
respuesta en voz, con el mismo texto publicado en el chat para leerlo.

- Solo se atiende a personas **dentro de ese mismo VC**. Un mensaje de alguien
  que no está conectado al canal se ignora; tampoco pasa por el juez, el
  responder de texto ni la memoria normal.
- El turno se procesa como uno de la llamada: entra a la timeline con
  `kind: 'text'`, usa el contexto de la llamada (presentes, canales visibles,
  llamadas anteriores) y guarda el mensaje como `[chat] …` con
  `surface = 'voice'`.
- La respuesta se dice con TTS y después se publica el mismo texto en el chat
  del canal de voz. Si el TTS está apagado o falla, solo se publica el texto:
  el turno no falla. En discord.js `VoiceChannel` no expone `send` en los
  tipos, así que primero se intenta el envío directo y, si no existe o falla,
  se usa la API REST; si ambas vías fallan, queda un debug y la voz no se
  interrumpe.
- Los mensajes escritos de una misma sesión se serializan en una cola
  (`textTurnQueue`): dos mensajes seguidos se contestan en orden y no se pisan
  al hablar. Un turno que falla no rompe la cola.
- Sin consentimiento (`canRemember`) se contesta igual, pero no se persiste ni
  el mensaje ni la respuesta, y no se recuperan recuerdos personales.
- Si la respuesta incluye `[[leave]]`, el texto se publica y después el bot
  sale del canal.

### Memoria y consentimiento en voz

- La revocación (`memoryRevocationRequested`, `src/memory/consent.ts`) se aplica
  con los mismos patrones que en texto: el turno que pide «no me guardes» u
  «olvídame» no se guarda ni extrae hechos y se retira el consentimiento. En voz
  no se borra lo ya guardado, porque una transcripción puede equivocarse y el
  borrado es irreversible: se pide por texto o por MD.
- Sin consentimiento (`canRemember`) no se recuperan ni inyectan recuerdos
  personales, hechos ni perfil de esa persona en el prompt.
- Un MD solo aporta texto al panorama cuando hay una sola persona en la
  llamada. En grupo se pasa `maxDirectMessages: 0` y no se invita al modelo a
  comentar el privado.
- Los canales de texto que se resumen a mitad de llamada solo entran si todos
  los humanos presentes pueden verlos (`ViewChannel`); si el canal o sus
  permisos no se resuelven, se excluyen. La misma audiencia se pasa como
  `visibleChannelIds` a `buildPersonalContext`, así que el contexto personal
  solo cita canales que todos los presentes ven (con una sola persona, los que
  esa persona ve) y excluye los canales con política `off`. Si no se pueden
  resolver el guild o los presentes, no se pasa nada y queda el valor por
  defecto seguro: solo el canal actual.
- La transcripción de un turno no dirigido que llega después de 8 s se guarda
  como contexto pero no se responde; un turno dirigido conserva 45 s de margen.

La cabecera consultable de cada llamada (fecha, participantes, resumen y temas) vive en `voice_calls`; ver [`memory.md`](memory.md#llamadas-de-voz).

### Memoria del servidor en llamadas

`buildTextChannelsContext` arma, en cada turno, un bloque con lo que pasó fuera
de la llamada usando `src/voice/callMemory.ts`:

- Mensajes recientes de los canales de texto que todos los presentes pueden ver
  (hasta 5 por canal, 6 canales), excluyendo el canal de voz actual, la voz y
  los MD.
- Resúmenes diarios de esos mismos canales (hasta 3).
- Hechos del servidor relevantes a lo que se acaba de preguntar (hasta 6),
  ordenados por coincidencia con la consulta.

El bloque se corta a 4.200 caracteres. Las lecturas de mensajes, resúmenes,
hechos y canales se cachean 60 s por guild y firma de canales visibles: el
ranking por consulta y el formateo se repiten en cada turno, pero no la consulta
a SQLite. La caché no usa timers: caduca al consultarse y se acota a 20 guilds.

La privacidad manda: solo entran canales que **todos** los humanos presentes
pueden ver; los canales privados, los de política `off` y los que no se pueden
resolver quedan fuera. También se descartan los hechos de personas sin
consentimiento de memoria (`canRemember`). Si no hay humanos resolubles, no se
arma contexto en vez de filtrar a ciegas.

### Llamadas guardadas

Cada llamada deja una cabecera en `voice_calls` (ver
[`memory.md`](memory.md#llamadas-de-voz)) además de sus transcripciones:

- Al entrar, `join` fija `startedAt` y un id estable
  (`vc:<guild-id>:<startedAt>`) y crea la fila con los participantes que ya
  están en el canal y el tema `llamada de voz`. Solo se escribe cuando la
  conexión llegó a `Ready`: un join fallido o la voz apagada no dejan filas.
- Cada persona nueva que aparece o habla se añade a `participants` con su
  nombre visible; las actualizaciones no borran el resumen ni los temas.
- Cada ~10 turnos, el resumen rodante (`refreshCallSummary`) actualiza
  `summary`, `topics` y `message_count` en la cabecera, además del episodio.
- Al salir, `summarizeCall` cierra la fila con `ended_at`, la unión de los
  participantes registrados y los presentes en ese momento (máximo 50) y el
  resumen final si hay 6 o más mensajes. El cierre va en `finally`: si el
  modelo falla o no hay material, la llamada queda cerrada sin resumen, no
  abierta para siempre.

Las llamadas anteriores entran al prompt en cada turno
(`buildCallHistoryContext`) solo si todas las personas presentes dieron
consentimiento (`canRemember`) y sus participantes son un **subconjunto** de
quienes están ahora: una llamada con alguien que ya no está no se cita a este
grupo. Se listan hasta 3 llamadas de los últimos 60 días con fecha, canal de
voz y resumen recortado a 300 caracteres.

Cuando la consulta suena a pregunta sobre el pasado («resumen», «qué
hablamos», «ayer», «la otra vez», «busca», «te acuerdas», «llamada»;
`looksLikeVoiceLookup`), se añaden:

- Hasta 3 coincidencias de `searchVoiceCalls` de los últimos 30 días.
- Hasta 3 fragmentos de la primera coincidencia (`listVoiceCallMessages`, 60
  mensajes) que mencionen palabras de la consulta; cada línea va como
  `Autor: texto`.
- Hasta 4 mensajes de `searchChannelMessages` de los últimos 7 días, solo de
  canales que todos los presentes ven y con `surface = 'text'`: se descartan
  MD y voz.

El bloque completo se corta por líneas a 1.800 caracteres. La lista de
llamadas anteriores se lee en cada turno; la búsqueda acotada solo cuando la
consulta la pide.

### Barge-in

- `KARAKORD_VOICE_BARGE_IN=true` permite interrumpir al bot.
- Con STT en streaming, `VOICE_BARGE_IN_GRACE_MS` (250 ms) da un margen inicial
  y luego confirma con parcial/energía hasta 900 ms; no corta por una tos, una
  risa o un “mmm”.
- Sin STT en streaming no se corta por energía (podría ser eco); se prefiere
  terminar la frase y escuchar después.
- Al ceder el turno se incrementa `speechEpoch` y se cancela el audio pendiente.
- `planVoiceFloor()` espera si hay otro hablante o si el bot acaba de hablar.

### Anti-repetición y eco

- **La ventana de eco se ancla al fin de la reproducción**, no a la síntesis.
  `lastPlaybackText`/`lastPlaybackAt` se actualizan cuando `playResourceAndWait`
  o `speakFile` terminan; mientras un trozo suena, `playingText` compara el eco
  en vuelo. `lastSpokenText` queda como respaldo solo si todavía no sonó nada.
- `isLikelyEcho()` descarta transcripciones y barge-ins que coinciden con lo que
  el bot acaba de decir en los últimos 2,5 s. Cada descarte suma
  `karakord_voice_echo_skips_total` y deja un debug con `ageMs` y origen.
- **Deduplicación de trozos**: `isRepeatedVoiceChunk()` normaliza mayúsculas,
  diacríticos y puntuación y compara palabras (Jaccard ≥ 0,9). Exige 12+
  caracteres, así que no bloquea «sí, sí» ni coletillas cortas. Los últimos 2
  trozos de `recentChunks` filtran la cola en streaming
  (`karakord_voice_repeated_chunk_skips_total`).
- Antes de hablar se comprueba `looksRepeated()`: romper el silencio y responder
  un MD no repiten lo último dicho; si el texto es casi idéntico al último
  audio completo (`isRepeatedVoiceChunk`), tampoco se reproduce.
- **Pedir que lo repita manda.** `asksToRepeatQuery()` reconoce «repítelo»,
  «otra vez», «de nuevo», «no te oí», «no entendí» y similares: ese turno salta
  `looksRepeated`, se reinicia `recentChunks` para no comparar con la respuesta
  anterior y se conserva solo la deduplicación interna de trozos de ese turno.
- `speakText` y `speakStreamed` comparten `speechQueue`: un mismo turno usa uno
  u otro, nunca ambos, y la cola serializa el audio por guild.

### Llamadas multi-hablante

- La timeline guarda hasta 100 turnos con hablante, texto, inicio y fin.
- La timeline conserva hasta 30 MD recientes, pero el prompt solo lleva su
  contenido en llamada 1:1; en grupo se omiten.
- El bot espera `KARAKORD_VOICE_TURN_QUIET_MS` (900 ms) de silencio antes de
  tomar la palabra.
- En grupo espera mención o `KARAKORD_VOICE_RESPOND_TO_ALL=true`; en 1:1
  responde sin que lo nombren.
- Las muletillas (“mmm”, “ajá”, “ok”) no cuentan como turno salvo que lo llamen.
- Cada turno válido con consentimiento se guarda e indexa, no solo los
  dirigidos al bot.

### MD → VC

1. `expectsDirectMessage()` detecta frases como “te lo mando por privado”.
2. Se marca una expectativa temporal en la sesión (`dmExpectations`).
3. Cuando llega un MD de esa persona mientras está en el canal,
   `observeDirectMessage()` lo agrega al panorama.
4. Si hay silencio, `shouldAcknowledgeDmInVoice()` permite un aviso breve y
   genérico (“ya me llegó tu mensaje”).
5. **Nunca se lee el contenido privado en voz alta.**

### Música y soundboard

- Música local en `data/music` (ogg, opus, mp3, wav, m4a, flac, webm).
- Se transcodifica a Ogg/Opus con ffmpeg y se cachea por hash de ruta/mtime/size.
- Requiere `humanity.voice.music`; soundboard requiere permiso **Usar soundboard**
  y `humanity.voice.soundboard`.
- El bot no descarga música de terceros.

### Herramientas en llamada

1. `looksLikeVoiceToolRequest()` detecta pedidos de acción (“escríbeme en
   privado lo que te dicté”, “mándame el enlace”, “resume lo de ayer”); la charla
   casual no carga el bucle.
2. `voiceTools()` ofrece el subconjunto válido en llamada (lecturas, memoria,
   `send_message`, `request_dm`, medios, encuestas, control de la sesión).
3. `resolveVoiceTools()` ejecuta cada llamada con un evento `type: 'voice'` y
   acota a 3 rondas y 1-2 entregas por turno.
4. Las guardas de retomes no aplican a voz: el turno nace de una persona
   hablando, no de una iniciativa propia.
5. **DM explícito:** si el pedido dice “por privado”, “por MD”, “mensaje
   directo” o “por escrito”, `send_message` manda el MD de verdad y no lo dice en
   voz alta. Sin esa petición, en 1:1 se conserva el habla en voz alta.

## Configuración relevante

```env
KARAKORD_VOICE_ENABLED=false
KARAKORD_VOICE_MAX_SESSION_MINUTES=30
KARAKORD_VOICE_IDLE_TIMEOUT_SECONDS=120
KARAKORD_VOICE_BARGE_IN=true
KARAKORD_VOICE_STREAMING=true
KARAKORD_VOICE_TURN_QUIET_MS=900
KARAKORD_VOICE_RESPOND_TO_ALL=false
KARAKORD_VOICE_DM_ANNOUNCE=true
KARAKORD_VOICE_MIN_RMS=0.012
KARAKORD_VOICE_MIN_SPEECH_RATIO=0.12
KARAKORD_VOICE_MAX_UTTERANCE_SECONDS=45
```

Las herramientas de voz del agente requieren `agent.allowVoice` y se activan en
**Dashboard → Humanidad → Agente → Permitir herramientas de voz**. Las notas de
voz de texto dependen de TTS y `agent.allowMedia`.

## Reconocimiento con ElevenLabs Scribe

Con `KARAKORD_STT_PROVIDER=elevenlabs` (`src/voice/stt.ts`):

- **Quién habla** sale de Discord: cada persona llega por su propio flujo de
  audio, así que el turno se atribuye a su `userId` y a su nombre visible.
- **Términos clave** (`KARAKORD_STT_ELEVENLABS_KEYTERMS`, activo por defecto):
  `VoiceManager.voiceKeyterms` manda el nombre del bot, los de la gente del
  canal, el del servidor y lo que quien habla suele mencionar (sus hechos, si
  dio consentimiento de memoria). Hasta 80 términos; ElevenLabs cobra un 20 %
  más por petición.
- **Sonidos**: las risas, aplausos, tos, etc. se separan del texto y llegan al
  modelo como acotación del turno.
- **Varias voces en un micrófono** (`KARAKORD_STT_ELEVENLABS_DIARIZE`, apagado
  por defecto): si se detecta más de una voz en el audio de una persona, el
  turno lo indica.
- **Tiempo real** (`KARAKORD_STT_STREAMING_PROVIDER=elevenlabs`,
  `src/voice/elevenLabsLive.ts`): cada frase se transcribe por WebSocket con
  `scribe_v3_live` mientras la persona habla, con parciales para el barge-in y
  la respuesta anticipada. Con `KARAKORD_STT_ELEVENLABS_TURN_PREDICTION` el
  modelo indica si la persona terminó su turno, y la llamada acorta la espera
  antes de responder. Si la sesión falla o no confirma a tiempo se usa el STT
  por lotes; tras tres fallos seguidos el tiempo real se apaga 5 minutos.
- El modelo por defecto es `scribe_v3`. Si la cuenta lo rechaza (400/404/422)
  se reintenta con `scribe_v2` y luego `scribe_v1`, sin términos clave.

## Invariantes

- **En pausa global la voz escucha y guarda, pero no habla**, salvo si quien
  habla es owner (`karakord_voice_paused_skipped_total`).
- **La voz es opcional.** Si está apagada, las herramientas fallan con un error
  claro, no fingen éxito.
- **Un solo join por guild.** Los joins concurrentes se serializan y reutilizan
  la sesión/conexión existente; los callbacks de una conexión vieja solo
  destruyen esa conexión, nunca la sesión nueva.
- **Solo se entra a guilds permitidos.** `join` y el auto-join respetan
  `isGuildAllowed` (allowlist de servidores).
- **Solo un audio a la vez por guild.** La cola de habla serializa.
- **No se lee un MD en voz alta.** Solo un aviso genérico si corresponde, y solo
  con una persona en la llamada; en grupo el contenido privado no entra al
  panorama.
- **La memoria respeta el consentimiento.** Sin `canRemember` no hay recall ni
  hechos; «no me guardes» u «olvídame» no guarda el turno y retira el consentimiento.
- **El horario silencioso también aplica a voz.** Auto-join, saludo proactivo y
  romper silencio se callan en `participation.quietHours`; un turno directo o un
  join pedido explícitamente sí se atienden.
- **No se responde a cada muletilla.** El turno exige mención, 1:1 o
  `respondToAll`.
- **El auto-join requiere consentimiento.** Solo ocurre con
  `humanity.voice.autoJoin` y `canProactive`; `followMember` solo sigue dentro
  de una sesión existente.
- **Los archivos temporales se limpian.** WAV de utterance y caché vieja se
  podan; `data/music` es responsabilidad del operador.
- **El texto TTS se sanea.** Se eliminan directivas, `NO_REPLY`, markdown y
  caracteres que rompen la síntesis.
- **El barge-in tiene margen.** No se corta por ruido corto.
- **La reproducción en llamada no mide audio por trozo.** `skipWaveform` evita
  ffprobe/waveform en el TTS de llamada; las notas de voz conservan el análisis.

## Comandos de verificación

```bash
npm run typecheck
npm run voice:check
npx vitest run test/voice*.test.ts
```

`npm run voice:check` comprueba binarios, modelos, ffmpeg/ffprobe y carpetas. Si
`KARAKORD_VOICE_ENABLED=true`, un elemento obligatorio faltante devuelve código 1.

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Eco del propio bot | `echo.ts`, VAD y cancelación de turnos |
| Barge-in por ruido | margen de habla continua y umbral RMS |
| Transcripción basura | confianza mínima, limpieza y fallback a STT por lotes |
| Fuga de MD en voz | solo resumen genérico; nunca el contenido |
| CPU/RAM insuficiente | modelos locales pequeños, límites de sesión y utterance |
| Audio de terceros sin derechos | música local aportada por el operador |
| Dependencia de nube | proveedores locales (Piper, whisper.cpp, Sherpa) |

## Convenciones

- La lógica de decisión de turno va en `turnTaking.ts` y debe ser pura/testeable.
- No bloquees el evento de Discord esperando audio: usa colas y timers internos.
- Toda sesión debe limpiar timers, listeners y archivos temporales en `leave()`.
- Los tests de voz no abren una conexión real; usan dobles y funciones puras.
- Si agregas un proveedor TTS/STT, actualiza `config.ts`, `voice:check`, la
  documentación de [`VOZ.md`](../VOZ.md) y las pruebas.
