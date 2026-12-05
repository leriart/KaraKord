# Persona del bot

KaraKord no incluye una persona fija: es un proyecto abierto para que cada
persona construya su propio bot. La personalidad se carga desde un archivo de
texto y se configura con `BOT_SYSTEM_PROMPT_FILE`.

## Cómo usarlo

1. Crea tu archivo de persona, por ejemplo `prompts/mi-persona.md`.
2. Apunta la variable:

~~~env
BOT_NAME=MiBot
BOT_SYSTEM_PROMPT_FILE=./prompts/mi-persona.md
~~~

3. Reinicia el servicio. El contenido se inyecta como instrucciones de
   personalidad en cada conversación.

## Qué debe incluir

- Identidad: nombre, rol y voz.
- Cuándo hablar y cuándo callar.
- Tono, límites y temas prohibidos.
- Cómo trata la memoria y la privacidad.
- Reglas de seguridad y autorización.

Puedes ver `prompts/example.md` como plantilla mínima. Los prompts de una
instalación concreta (persona, memoria y configuración) viven en el servidor
donde corre ese bot, no en este repositorio.

## Acciones y voz

El bot entiende directivas al inicio de su respuesta:

- `[[reply_to_current]]` — cita el mensaje al que responde (se consume, no se ve).
- `[[voice]]` — convierte el resto en una nota de voz con TTS.
- `[[edit_last]]` — edita su último mensaje con el texto que sigue.
- `[[delete_last]]` — borra su último mensaje.

Docs: `docs/ARQUITECTURA.md` y `docs/API.md`.
