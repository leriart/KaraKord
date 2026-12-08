# Voz open source

KaraKord puede entrar a un canal de voz, hablar, escuchar y reproducir audio
local sin depender de una API de pago. El stack recomendado es:

| Pieza | Proyecto | Licencia | Uso |
| --- | --- | --- | --- |
| Transporte | [@discordjs/voice](https://github.com/discordjs/voice) + Opus | MIT / Apache-2.0 | Conexión y audio de Discord |
| TTS | [Piper](https://github.com/rhasspy/piper) | MIT | Texto a voz local |
| STT | [whisper.cpp](https://github.com/ggml-org/whisper.cpp) | MIT | Voz a texto local |
| Audio | [FFmpeg](https://ffmpeg.org/) | LGPL/GPL | Transcodificación Ogg/Opus/WAV |

La alternativa `KARAKORD_TTS_PROVIDER=http` / `KARAKORD_STT_PROVIDER=http` sirve
para conectar cualquier servidor propio compatible; no es obligatorio usar la
nube. También existe `abacus` para usar la API RouteLLM de Abacus.AI, y
Edge/ElevenLabs siguen disponibles, pero no son el camino open source.

## Requisitos

- Node 22+ y el bot ya funcionando.
- `ffmpeg` y `ffprobe` en el `PATH`.
- Permisos de Discord en el canal: **Ver canal**, **Conectar** y **Hablar**.
  Para soundboard, **Usar soundboard**.
- El intent `GuildVoiceStates` ya viene activo en el bot.

En Debian/Ubuntu: `sudo apt install -y ffmpeg build-essential cmake python3
python3-venv`. En Arch/Manjaro: `sudo pacman -S ffmpeg cmake base-devel python`.

## 1. Piper (TTS local)

Instala Piper en un entorno aislado:

```bash
sudo apt update
sudo apt install -y python3 python3-venv
sudo python3 -m venv /opt/piper
sudo /opt/piper/bin/pip install --upgrade pip piper-tts
```

Descarga una voz en español. El modelo `.onnx` y su `.onnx.json` deben estar
juntos:

```bash
mkdir -p data/voices
curl -L -o data/voices/es_MX-claude-high.onnx \
  https://huggingface.co/rhasspy/piper-voices/resolve/main/es/es_MX/claude/high/es_MX-claude-high.onnx
curl -L -o data/voices/es_MX-claude-high.onnx.json \
  https://huggingface.co/rhasspy/piper-voices/resolve/main/es/es_MX/claude/high/es_MX-claude-high.onnx.json
```

Puedes usar otra voz de
[rhasspy/piper-voices](https://huggingface.co/rhasspy/piper-voices). Si el modelo
es multihablante, define `KARAKORD_TTS_PIPER_SPEAKER`.

## 1.1. Supertonic 3 (TTS local expresivo)

Supertonic 3 es un TTS local de ~99M parámetros con 31 idiomas, 10 voces
(`F1`–`F5`, `M1`–`M5`) y etiquetas de expresión como `<laugh>`, `<breath>` y
`<sigh>`. En el VPS usa ~520 MB de RAM y genera una frase corta en ~1 s
(steps=4 en esta instalación). Es una alternativa local a Edge cuando importa la privacidad o la
expresión, no solo la latencia.

```bash
sudo python3 -m venv /opt/supertonic
sudo /opt/supertonic/bin/pip install supertonic numpy soundfile
sudo mkdir -p /opt/supertonic/model
# Primera descarga (se guarda en la caché del usuario que ejecute):
sudo /opt/supertonic/bin/python -c \
  "from supertonic import TTS; print(TTS(model='supertonic-3', auto_download=True).model_dir)"
# Copiá onnx/ y voice_styles/ desde ese directorio a /opt/supertonic/model/
sudo install -m 755 deploy/supertonic/server.py /opt/supertonic/server.py
sudo cp deploy/supertonic/karakord-supertonic.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now karakord-supertonic
```

En `.env`:

```env
KARAKORD_TTS_PROVIDER=supertonic
KARAKORD_TTS_SUPERTONIC_URL=http://127.0.0.1:2710
KARAKORD_TTS_SUPERTONIC_VOICE=F2
KARAKORD_TTS_SUPERTONIC_LANG=es
KARAKORD_TTS_SUPERTONIC_SPEED=1.2
```

El servidor usa `--steps 4` y `--max-chunk-length 100` en esta instalación: los bloques
cortos evitan que el modelo repita palabras ("me me", "yo yo") en frases largas.
Más pasos mejoran levemente el detalle a cambio de latencia. La velocidad de habla se configura con `KARAKORD_TTS_SUPERTONIC_SPEED` y no se deriva del estilo: el tono puede cambiar entre turnos, pero el ritmo no. El valor por defecto es `1.2`; Supertonic acepta de `0.7` a `2.0`. Antes de convertir a Opus se recortan
los silencios de los bordes, se nivela el RMS y se aplican fades cortos para
evitar clics entre frases.

El modelo de Supertonic 3 se distribuye con licencia OpenRAIL-M; el código del
server es MIT.

## 2. whisper.cpp (STT local)

Compila `whisper-cli`:

```bash
sudo apt install -y build-essential cmake git
git clone https://github.com/ggml-org/whisper.cpp.git /opt/whisper.cpp
cd /opt/whisper.cpp
cmake -B build
cmake --build build -j --config Release
sudo install -m 755 build/bin/whisper-cli /usr/local/bin/whisper-cli
```

Descarga el modelo multilingüe `base` (buen equilibrio para un VPS pequeño).
Para más precisión usa `small` o `medium`, a cambio de más CPU/RAM:

```bash
mkdir -p data/models
curl -L -o data/models/ggml-base.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin
```

## 2.1. STT en streaming: Sherpa (recomendado) o Vosk

El STT por lotes espera a que termines la frase, manda el WAV completo y recibe
la transcripción. Para una conversación más inmediata, KaraKord puede transcribir
mientras hablás y tener el texto final listo al cerrar el turno.

La opción recomendada es **Sherpa-ONNX** con el modelo streaming español
`Kroko-ASR` (CC-BY-SA): pesa ~149 MB, usa ~280 MB de RAM, va muy por encima del
tiempo real y devuelve puntuación y mayúsculas. La alternativa **Vosk small**
(`vosk-model-small-es-0.42`) pesa 39 MB y usa ~146 MB; es más liviana, pero
transcribe con menos precisión y sin puntuación.

```bash
# Sherpa (recomendado)
sudo python3 -m venv /opt/sherpa
sudo /opt/sherpa/bin/pip install sherpa-onnx numpy
sudo mkdir -p /opt/sherpa/models
cd /opt/sherpa/models
sudo curl -L -o model.tar.bz2 \
  https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-zipformer-es-kroko-2025-08-06.tar.bz2
sudo tar -xjf model.tar.bz2
sudo rm model.tar.bz2
sudo install -m 755 deploy/sherpa/server.py /opt/sherpa/server.py
sudo cp deploy/sherpa/karakord-sherpa.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now karakord-sherpa
```

En `.env`:

```env
KARAKORD_STT_STREAMING_PROVIDER=sherpa
KARAKORD_STT_STREAMING_URL=127.0.0.1:2700
KARAKORD_STT_STREAMING_MIN_CONFIDENCE=0.45
KARAKORD_STT_STREAMING_TIMEOUT_MS=1500
# true (default): usa el texto del streaming como final.
# false: el streaming solo cierra el turno; el texto final sale del STT por lotes.
KARAKORD_STT_STREAMING_FINAL=true
```

Si preferís Vosk, instalá `/opt/vosk` con `vosk-model-small-es-0.42`, usá
`deploy/vosk/server.py` y poné `KARAKORD_STT_STREAMING_PROVIDER=vosk`. El
nombre viejo `KARAKORD_STT_VOSK_URL` sigue aceptándose como fallback de
`KARAKORD_STT_STREAMING_URL`.

El servidor usa `modified_beam_search` con 4 caminos activos y alinea los
bytes PCM entre paquetes TCP para no perder muestras. Como Sherpa no expone una
confianza acústica por palabra, KaraKord estima una confianza conservadora: si
el final queda vacío, es muy corto o parece basura, cae al STT por lotes.

Con streaming activo y `KARAKORD_STT_STREAMING_FINAL=true` (default), el fin de
turno baja a ~450 ms (en vez de 600 ms) y la respuesta no espera la llamada de
STT por lotes. Si el motor falla, tarda más de lo configurado o devuelve baja
confianza, KaraKord cae automáticamente al STT configurado en
`KARAKORD_STT_PROVIDER`.

Si querés la **precisión de Abacus/Gemini pero sin perder el cierre rápido**,
dejá Sherpa activo y poné `KARAKORD_STT_STREAMING_FINAL=false`: Sherpa sigue
aportando parciales y cerrando el turno a los 450 ms, pero el texto que se usa
para responder sale del proveedor por lotes. Si el proveedor por lotes falla,
Sherpa queda como respaldo. Abacus recibe el audio convertido a MP3 16 kHz mono
(ffmpeg) para bajar el request de ~1 MB a ~25 KB por frase.

> El modelo grande de Vosk para español (`vosk-model-es-0.42`, 1.4 GB) **no
> entra** en un VPS de 2 vCPU/8 GB: al cargarlo necesita ~4.2 GB y el OOM killer
> lo mata. Por eso no se usa en esta instalación.

## 3. Configuración

En `.env`:

```env
KARAKORD_VOICE_ENABLED=true

KARAKORD_TTS_PROVIDER=piper
KARAKORD_TTS_PIPER_BIN=/opt/piper/bin/piper
KARAKORD_TTS_PIPER_MODEL=./data/voices/es_MX-claude-high.onnx
KARAKORD_TTS_MAX_CHARS=500

KARAKORD_STT_PROVIDER=whisper
KARAKORD_STT_WHISPER_BIN=whisper-cli
KARAKORD_STT_WHISPER_MODEL=./data/models/ggml-base.bin
KARAKORD_STT_LANGUAGE=es

# Solo responde cuando lo nombran; pon true para responder a todo.
KARAKORD_VOICE_RESPOND_TO_ALL=false
KARAKORD_VOICE_BARGE_IN=true
```

Si usas Docker, los binarios y modelos deben existir dentro del contenedor. La
imagen incluye `ffmpeg` pero no Piper ni whisper.cpp. Opciones:

1. Ejecutar KaraKord con systemd en el host, donde están los binarios.
2. Extender la imagen para instalar Piper/whisper.cpp y montar `./data`.
3. Usar los proveedores `http` con un servidor propio (por ejemplo, un wrapper
   local de Piper/whisper) y apuntar `KARAKORD_TTS_HTTP_URL` /
   `KARAKORD_STT_HTTP_URL` a él.

En Docker, las rutas de modelo deben ser absolutas dentro del contenedor, por
ejemplo `/app/data/voices/es_MX-claude-high.onnx` y
`/app/data/models/ggml-base.bin`.

## 3.1. Respuesta incremental (hablar mientras genera)

Por defecto, en una llamada de voz el modelo ya no tiene que terminar toda la
respuesta para que se escuche. KaraKord emite la primera frase en cuanto está
lista para arrancar rápido; después agrupa el resto por párrafo y encadena la
reproducción: mientras suena un bloque se sintetiza el siguiente, así que
normalmente no hay una pausa de TTS entre párrafos.

```env
# true por defecto. false = esperar la respuesta completa (comportamiento viejo).
KARAKORD_VOICE_STREAMING=true
```

También se puede apagar desde **Dashboard → Voz → Hablar mientras genera
(streaming)**. El corte es por párrafo (línea vacía) y, si un párrafo supera los
320 caracteres, por la última frase que entre en ese límite. No se corta por
token ni por cada frase: así la intensidad y el ritmo se calculan por bloque y
el TTS no recibe fragmentos sin entonación. Las directivas internas
(`[[leave]]`, `[[...]]`) y `NO_REPLY` se descartan antes de sintetizar.

Si el proveedor de IA ignora `stream=true`, KaraKord detecta que no hubo
tokens y sintetiza la respuesta completa como antes. Si el proveedor de TTS no
es rápido, el modo sigue funcionando: la primera frase sonará en cuanto esté
lista, aunque el resto se vaya encadenando detrás.

## 3.2. Comportamiento humano en llamada

La voz no usa solo el texto: también mira el clima de la conversación, el
ánimo persistente del bot, la relación con quien habla, su estilo, el horario y
los temas abiertos. Eso se traduce en reglas concretas:

- **Turnos 1:1.** En una llamada con una sola persona, KaraKord responde aunque
  no la nombre; en grupo sigue esperando que la llamen por su nombre (o
  `KARAKORD_VOICE_RESPOND_TO_ALL=true`).
- **Muletillas.** No contesta cada "mmm", "ajá", "ok" o "ya": son señales de
  escucha, no turnos. Si la llaman por su nombre, sí responde.
- **Barge-in con margen.** No se calla ante una tos o una risa corta: espera
  ~450 ms de habla continua antes de ceder el turno. Así se siente una
  interrupción humana y no un bot asustadizo.
- **Reacción antes que respuesta.** El prompt le pide reaccionar primero
  (risa, sorpresa, empatía, acuerdo o desacuerdo) y recién después responder.
  Menos "¿en qué puedo ayudarte?" y más conversación.
- **Ánimo y clima.** `detectConversationMood` y el `bot_mood` persistente
  eligen una entonación base (cálida, seria, cansada, excitada o neutra). El
  ánimo decae con el tiempo igual que en el chat de texto.
- **Prosodia por frase.** Las preguntas suben un poco y las exclamaciones se
  dicen con más energía, sin romper un tono serio o cansado. Aplica a Edge TTS
  y a Abacus; Piper y los proveedores HTTP sin estilo conservan su voz.
- **Contexto social.** Perfil, relación, estilo de escritura, compromisos,
  chistes internos, hora local y política de divulgación entran al prompt de
  voz, no solo al de texto.

## 3.3. Llamadas multi-hablante, turnos y MD

Cada persona que habla en el canal se decodifica por separado y sus palabras
entran a una línea de tiempo con hora de inicio y fin. KaraKord no responde al
instante: espera a que la llamada quede en silencio (`KARAKORD_VOICE_TURN_QUIET_MS`,
900 ms por defecto), comprueba que nadie más esté hablando o transcribiendo y
recién ahí toma la palabra. Si otra persona empieza un turno sustantivo, la
respuesta vieja se invalida para no contestar algo que ya quedó atrás.

```env
KARAKORD_VOICE_TURN_QUIET_MS=900
KARAKORD_VOICE_DM_ANNOUNCE=true
```

- **Timeline:** últimos 100 turnos con hablante, texto y timestamps; los
  últimos 30 MD de personas que están en la llamada.
- **Panorama:** el prompt recibe hora local, quién habla ahora, cuánto silencio
  hay, qué dijo cada persona y qué MD recientes llegaron. Con eso puede seguir
  una conversación de varias personas sin atribuir frases.
- **Grupo vs 1:1:** en 1:1 responde sin que la nombren; en grupo espera mención
  o `KARAKORD_VOICE_RESPOND_TO_ALL=true`. Las muletillas ("mmm", "ajá") no
  cuentan como turno.
- **MD → VC:** si alguien dice "te lo mando por privado", KaraKord marca la
  expectativa. Cuando el MD llega mientras esa persona está en el canal, el
  mensaje entra al panorama y, si hay silencio, hace un aviso corto y genérico
  ("Ya me llegó tu mensaje"). Nunca lee el contenido privado en voz alta.
- **Memoria:** todos los turnos válidos se guardan e indexan, no solo los que
  van dirigidos a ella. También se usan perfiles, relación, episodios de otros
  canales, temas del servidor y hechos globales.

## 3.4. Abacus.AI RouteLLM (TTS/STT en la nube)

Abacus.AI no tiene endpoints dedicados `/v1/audio/speech` ni
`/v1/audio/transcriptions`: expone audio de entrada y salida a través de
`POST /v1/chat/completions` (RouteLLM). KaraKord lo soporta con el proveedor
`abacus`, reutilizando las mismas variables `HTTP` que los otros proveedores.

```env
# TTS: gpt-audio-mini, gpt-audio-1.5, gemini-2.5-flash-preview-tts...
KARAKORD_TTS_PROVIDER=abacus
KARAKORD_TTS_HTTP_URL=https://routellm.abacus.ai/v1/chat/completions
KARAKORD_TTS_HTTP_TOKEN=tu_api_key_de_abacus
KARAKORD_TTS_HTTP_MODEL=gpt-audio-mini
KARAKORD_TTS_VOICE=nova
# Opcional: estilo/tono para Gemini TTS.
KARAKORD_TTS_ABACUS_STYLE=con una voz joven, tierna y cercana

# STT: gemini-3.5-flash-lite es la opción más rápida y precisa en las pruebas.
KARAKORD_STT_PROVIDER=abacus
KARAKORD_STT_HTTP_URL=https://routellm.abacus.ai/v1/chat/completions
KARAKORD_STT_HTTP_TOKEN=tu_api_key_de_abacus
KARAKORD_STT_HTTP_MODEL=gemini-3.5-flash-lite
KARAKORD_STT_LANGUAGE=es
```

Voces TTS disponibles: `alloy`, `echo`, `fable`, `onyx`, `nova`, `shimmer`.
Abacus las mapea a voces de OpenAI/Gemini; **no hay una voz `es-AR`** ni está
garantizado un acento neutro. Para TTS, `gpt-audio-mini` y `gpt-audio-1.5`
devuelven WAV; `gemini-2.5-flash-preview-tts` devuelve PCM L16 que KaraKord
convierte a WAV. `KARAKORD_TTS_ABACUS_STYLE` permite pedir un tono concreto
(joven, tierno, cercano, acento neutro, etc.) sin cambiar el código. Para
STT, usá `gemini-3.5-flash-lite`: `gpt-audio-mini` puede negarse a transcribir. El STT es un modelo multimodal que transcribe por
prompt, no un ASR dedicado con streaming: para voz en tiempo real suele ser más
lento que whisper.cpp local. A cambio, no consume CPU/RAM del VPS.

Al usar `abacus`, el audio sale de la máquina hacia Abacus.AI. La caché TTS
sigue siendo local.

## 4. Diagnóstico

```bash
npm run voice:check
```

Comprueba proveedores, `ffmpeg`/`ffprobe`, binarios, modelos y carpetas. Si
`KARAKORD_VOICE_ENABLED=true`, los elementos obligatorios que falten hacen que
el comando termine con código 1.

También puedes probar el TTS desde **Dashboard → Voz → Probar TTS**.

## 5. Herramientas del agente

El agente decide con `voice_status` si ya está conectado y usa:

| Herramienta | Acción |
| --- | --- |
| `voice_join` | Entrar al canal indicado o al canal de voz del usuario. `listen=false` entra sin escuchar. |
| `voice_speak` | Decir un texto; si no está conectado, entra primero. Acepta `style`: `neutral`, `warm`, `excited`, `tired`, `serious`. |
| `voice_listen` | Activar/desactivar la escucha y las respuestas por voz. |
| `voice_leave` | Salir del canal. |
| `voice_play` | Reproducir una pista local de `data/music`. |
| `voice_soundboard` | Reproducir un sonido del soundboard del servidor. |
| `voice_status` | Consultar conexión, canal, escucha, reproducción y proveedores. |
| `send_voice_note` | Generar una nota de voz real y enviarla al canal de texto o por MD a una persona autorizada, sin entrar a un VC. |

Para habilitarlas, en el dashboard activa **Humanidad → Agente → Permitir
herramientas de voz**. Sin esa opción el agente no puede usar voz. Las notas de
voz de texto dependen de **Voz → TTS** y de **Permitir GIFs, memes y stickers**
(el agente las trata como multimedia).

El saludo automático cuando alguien entra al canal usa **Humanidad → Iniciativa
clásica → Saludos por horario** y está desactivado por defecto. Si quieres que el
bot salude sin depender de esa iniciativa, pídeselo con `voice_speak` o activa
la opción.

Ejemplos en Discord:

- «entra al canal de voz y preséntate»
- «mándame un audio contando eso»
- «di en voz que ya estoy aquí»
- «deja de escuchar un momento»
- «pon música de fondo»
- «saca un sonido de aplausos»
- «sal del canal»

## 6. Música y soundboard

- La música es **local**: coloca archivos `.ogg`, `.opus`, `.mp3`, `.wav`,
  `.m4a`, `.flac` o `.webm` con derechos en `data/music`. El bot no descarga
  contenido de terceros.
- El soundboard usa los sonidos del servidor y requiere el permiso **Usar
  soundboard**.
- Activa **Humanidad → Voz → Música y audio ambiental** y/o **Soundboard del
  servidor** para permitir esas herramientas.

## 7. Privacidad y seguridad

- Piper y whisper.cpp procesan el audio en la máquina; no se envía a la nube.
- Los WAV temporales de cada utterance se escriben en `data/voice` y se borran
  después de transcribir. La caché TTS queda en `data/tts-cache`.
- No pongas audio privado en `data/music` si el bot corre en un servidor
  compartido.
- La escucha se puede desactivar por herramienta (`voice_listen`) o apagando la
  voz en el dashboard.
- El bot solo responde a transcripciones que lo nombran, salvo que actives
  `KARAKORD_VOICE_RESPOND_TO_ALL=true`.

## Problemas frecuentes

**No entra al canal.**
Revisa permisos **Conectar**/**Hablar**, que `KARAKORD_VOICE_ENABLED=true` y que
`npm run voice:check` no marque fallos. El agente necesita
`agent.allowVoice=true`.

**Entra pero no habla.**
Comprueba el TTS con **Dashboard → Voz → Probar TTS** y que
`KARAKORD_TTS_PROVIDER=piper` con el modelo correcto. Si falla `ffmpeg`, no se
genera el Ogg/Opus.

**No escucha o no transcribe.**
Comprueba `whisper-cli`, el modelo `ggml-*.bin`, `KARAKORD_STT_LANGUAGE` y que
la escucha esté activa (`voice_listen`). Si `KARAKORD_VOICE_RESPOND_TO_ALL=false`,
solo responde cuando lo nombran.

**Suena cortado o con ruido.**
Usa un modelo whisper `base` o superior, revisa la CPU y baja
`KARAKORD_VOICE_MAX_UTTERANCE_SECONDS` si el VPS no da abasto.
