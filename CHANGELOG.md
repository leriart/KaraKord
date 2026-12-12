# Changelog

Todos los cambios relevantes de KaraKord se documentan aquí.

El formato sigue [Keep a Changelog](https://keepachangelog.com/es-ES/1.0.0/).
El proyecto está en la serie `0.x`: los cambios incompatibles pueden aparecer en
versiones menores.

## [Sin publicar]

Versión actual en `package.json`: `0.3.0`. No hay etiquetas de versión del
proyecto; las entradas de esta sección se reconstruyeron del historial de git
entre 2026-12-05 y 2026-12-09.

### Añadido

- Llamadas de voz guardadas en SQLite: fecha, canal, participantes, resumen,
  temas y número de mensajes; se actualizan durante la llamada y se cierran al
  salir. La retención las poda con los mensajes.
- El bot recuerda en llamada las llamadas anteriores compatibles con los
  presentes y busca en llamadas y canales de texto cuando le preguntan por el
  pasado.
- Herramientas de agente `summarize_chat`, `list_calls`, `get_call` y
  `search_calls`, disponibles también en llamada, con permisos por participante
  o admin.
- En llamada el agente puede escribir por privado (`send_message`,
  `request_dm`) y buscar historial; si piden «por privado», no lo dice en voz
  alta. La lista de herramientas incluye resumen, canales e interacciones.

### Corregido

- El eco del propio TTS se mide desde el fin real de la reproducción, no desde
  la síntesis; se descartan trozos casi idénticos y las respuestas repetidas,
  salvo que la persona pida «repítelo».
- Las reglas de conversación evitan reutilizar el mismo personaje, chiste o
  recurso en mensajes seguidos, piden no corregir con aritmética una cifra dicha
  en broma, usar «ayer» cuando el historial lo marca y no forzar una conexión
  con una referencia que no se entiende.
- El historial incluye la fecha y la antigüedad de cada mensaje humano, y el
  contexto indica cuándo fue el último mensaje del autor. Así el bot distingue
  «ayer» de «hace un rato» sin calcular a ciegas.
- Las imágenes adjuntas se descargan con más margen, reintento por el proxy de
  Discord y verificación por firma. Un adjunto no se descarta por un
  `content-type` ausente, y el bot ya no afirma que no se envió cuando falla la
  descarga.
- Chat de texto del canal de voz: solo los participantes del VC pueden escribir
  y recibir respuesta; el bot contesta con voz y deja el mismo texto en el chat
  para quien no pueda oírlo.
- La foto que manda la persona manda sobre el personaje del panel. Si el
  proveedor rechaza la referencia, se reintenta solo con su foto; si también la
  rechaza, se describe su apariencia y su pose y se dibuja sin imágenes. El
  bypass adulto del owner ya no pierde el adjunto y «rehacer» usa el último
  dibujo del canal cuando no hay imagen nueva.
- El compositor de prompt ya no puede colar su negativa («No puedo escribir
  este prompt…») como si fuera la descripción del dibujo.
- El bloque NSFW del prompt solo se activa cuando la persona escribe `NSFW`;
  «erótica», «bikini» o «desnuda» ya no lo añaden por su cuenta.
- Se quitó el comando `advanced` y sus modos `nsfw`/`sfw`/`pose`. Los dibujos
  son solo del owner; ya no hay ajuste para habilitar a admins o miembros ni
  tope diario por persona.
- El aviso automático de un dibujo entregado no narra filtros, fallos ni
  reintentos anteriores; si el modelo se engancha al historial, se usa un pie
  neutro.
- Con una foto de la persona, el compositor de prompt mira solo esa foto y pide
  conservar su apariencia; antes podía describir al personaje del panel y
  dibujar a otra persona con otro color de pelo.


- Catálogo de modelos de imagen de Replicate consultado por API desde el panel:
  colección `text-to-image`, búsqueda libre, caché de 10 minutos y filtros para
  descartar modelos retirados, SVG, workflows y editores que exigen imagen.
- Recomendaciones actualizadas con verificación contra Replicate: Nano Banana 3
  como opción general, FLUX 3.1 para máxima calidad y FLUX 2 Pro para volumen.
- Constructor de entrada genérico por esquema OpenAPI para cualquier modelo de
  Replicate: referencias, tamaño, resolución, modo de calidad, formato y filtro.
- Memoria del servidor en llamadas de voz: conversación reciente de los canales
  visibles para todos, resúmenes diarios y hechos relevantes a la consulta.
- Decisión de retomes y forma de las respuestas, con pruebas y documentación.

### Corregido

- Un pedido de dibujo produce un solo encargo aunque el primer trabajo ya haya
  terminado; la entrega se cierra por pedido y usa destinos canónicos.
- Ninguna directiva interna (`[[...]]`) llega al chat, a los pies de foto, a las
  encuestas, a los hilos ni a los avisos de voz.
- El timeout de un turno lo cancela; los jobs interrumpidos no repiten efectos.
- Los MD no entran en canales públicos ni en llamadas grupales; el olvido
  respeta el ámbito pedido y «olvídalo» ya no borra memoria.

### Cambiado

- La privacidad se gestiona solo desde el dashboard (Privacidad por persona):
  el bot ya no reconoce frases como «¿qué sabes de mí?», «exporta mis datos»,
  «olvídame», «no me escribas por privado», «no me hables por iniciativa»,
  «deja de escribirme», «puedes escribirme por privado» o «puedes recordarme».
  El borrado total desde el panel elimina también el perfil social y los
  consentimientos.

### Añadido

- Versión pública con bot de Discord, memoria SQLite, participación contextual,
  agente con herramientas, voz, capacidades y observabilidad.
- Panel Fastify con SPA sin bundler, diseño Material 3, temas claro, oscuro y
  automático, y navegación por teclado.
- Memoria por capas: perfiles, hechos con confianza y caducidad, relaciones,
  compromisos, episodios, notas, vínculos sociales y estado humano persistente.
- Recall híbrido con texto, embeddings y expansión por persona o relación, más
  consolidación diaria de hechos y reindexado de embeddings.
- Autoservicio de privacidad: consulta, exportación y borrado de datos por
  servidor o por mensaje directo.
- Agente con function calling nativo, formato JSON de respaldo y herramientas
  disponibles durante la redacción de la respuesta.
- Herramientas de servidor, mensajes, MD con aprobación, encuestas, hilos,
  reenvíos, medios, imágenes, recordatorios y seguimientos programados.
- Vida interior con energía, foco por canal, pensamientos, reflexiones,
  opiniones, vínculos y actividades del servidor.
- Voz con TTS y STT locales o remotos, streaming, barge-in, turnos
  multi-hablante, música local, soundboard y puente de MD al canal de voz.
- Generación de imágenes con proveedor remoto o ComfyUI local, referencias
  visuales, corrección por identificador y galería en el panel.
- Búsqueda web con SearXNG o el puente DuckDuckGo, y lectura segura de enlaces.
- App Android para abrir el túnel SSH y mostrar el panel, con workflow manual de
  publicación del APK.

### Cambiado

- La identidad, el tono, el idioma y el prompt son configurables; el repositorio
  no incluye una persona fija.
- Separación entre el cerebro que decide la participación y el que redacta la
  respuesta, con conexiones independientes opcionales.
- Modelo por tarea para respuesta, juez, agente, visión, voz, resúmenes,
  extracción e imágenes.
- Catálogo de proveedores con endpoints OpenAI-compatible, Anthropic, OpenClaw y
  GitHub Copilot.
- Historial convertido en turnos reales, con fechas, referencias a mensajes y
  contexto entre canales, servidores y MD.
- Documentación operativa por áreas en `docs/agents/` y reglas de trabajo en
  `AGENTS.md`.
- Endurecimiento del despliegue: contenedor de solo lectura, `cap_drop`,
  usuario sin privilegios y healthcheck; unidad systemd con protecciones.

### Corregido

- Participación: evita responder pedidos dirigidos a otras personas, repeticiones,
  bucles de stickers o emojis sueltos y respuestas a mensajes ya resueltos.
- Ráfagas: agrupa mensajes seguidos, cancela generaciones obsoletas y drena
  respuestas pendientes antes de apagar.
- Coherencia: preguntas directas no se pierden por cooldown y el bot distingue
  cuándo una conversación sigue abierta.
- Voz: turnos, eco, caché de TTS, velocidad, identidad de la voz y nombres
  confundidos.
- Imágenes: deduplicación de encargos, entrega única por destino, referencias
  visuales y reserva atómica de entregas.
- Memoria: normalización de hechos extraídos, contexto personal entre
  superficies y aislamiento entre servidores.
- Panel: permisos de solo lectura para el rol viewer, scroll estable en MD,
  formularios responsive y ajustes para pantallas pequeñas.
- Estabilidad: pérdida de mensajes, duplicados, reconexión de voz y apagado
  ordenado.
- Android: servicio en primer plano antes de tocar el perfil y uso del SDK
  preinstalado en CI.

### Seguridad

- Secretos cifrados con AES-256-GCM; el panel nunca devuelve valores completos.
- Dashboard en loopback por defecto, con allowlist de IPs, rate limit, CSRF,
  sesiones revocables y 2FA TOTP.
- Allowlists de guilds y DMs; owners y admins explícitos.
- Protección SSRF en lectura de enlaces y descargas.
- Aislamiento de memoria por servidor y separación de los mensajes directos.
- Prueba de privacidad en CI para bloquear tokens, claves privadas, `.env` y
  bases de datos en el árbol del repositorio.
