# Plan de humanización de KaraKord

> Objetivo: que KaraKord deje de sentirse como un bot que responde y pase a
> sentirse como **una persona más del servidor**: que se dé cuenta de lo que
> pasa, elija cuándo hablar y cuándo callar, recuerde a la gente y lo que le
> contaron, tome iniciativa, use los mismos recursos que un humano y tenga
> límites claros.
>
> Este documento es una auditoría y un plan. La sección de estado indica lo
> implementado; el resto marca brechas, orden y verificación.

---

## Estado de implementación

La capa base ya está implementada y probada:

- Fase 0 (sentidos) y catch-up tras reinicio.
- Fase 1 (ritmo) con retardos variables, typing, ráfagas, respuestas tardías,
  media-only e integración con el juez.
- Fase 2 (relaciones) con perfiles, consentimiento, compromisos, calidez,
  feedback y decaimiento.
- Fase 3 (iniciativa) con seguimientos, bienvenidas, cumpleaños, eventos y DMs
  con opt-in.
- Fase 4 (acciones) con hilos, encuestas nativas, pins, reenvíos, invitaciones,
  adjuntos y lectura segura de enlaces, activadas por lenguaje natural.
- Fase 5 (voz) con auto-join con consentimiento, seguimiento, música local,
  soundboard y prosodia.
- Visión real de stickers, emojis personalizados, GIFs y mensajes reenviados.
- GIFs locales/Openverse sin API key y memes con memegen o plantillas locales.
- Dos cerebros: juez de participación y cerebro de respuesta configurables por
  separado.
- Agente autónomo con herramientas, curiosidad y seguimientos programados por el
  propio agente, sin intervalos fijos.

Queda como siguiente iteración la Fase 6 (métricas históricas, autocrítica y
A/B en dashboard) y pulir el doble mensaje/autocorrección, cuyos flags ya viven
en el motor de ritmo.

---

## 1. Lectura rápida

KaraKord ya tiene una base poco común: decide participación con IA, responde
citando, manda notas de voz, reacciona, usa stickers/GIF/memes, recuerda hechos,
mantiene episodios y relaciones, rota presencia y entra a llamadas. Eso lo pone
por encima de un bot de comandos.

Lo que todavía lo delata como bot:

1. **Solo escucha `messageCreate`.** No ve ediciones, borrados, reacciones,
   entradas/salidas de miembros, escritura, eventos del servidor ni cambios de
   presencia. Una persona sí.
2. **Tiene un ritmo fijo.** Indicador de escritura, una espera calculada y
   bloques separados por 650 ms. No hay pausas naturales, mensajes en ráfaga,
   respuestas tardías ni corrección de un mensaje ya enviado.
3. **Responde una vez y se olvida.** No vuelve a retomar el tema, no hace
   seguimiento, no inicia una conversación y no retoma lo que pasó mientras
   estaba desconectado.
4. **Tiene memoria de datos, no de relación.** Guarda hechos y episodios, pero
   no un perfil de persona (zona horaria, cumpleaños, límites, estilo), ni
   promesas, ni temas abiertos, ni chistes internos, ni calidez.
5. **No usa la mitad de Discord.** El ajuste de hilos para respuestas largas
   existe en el dashboard pero no se implementa. No hay pins, encuestas
   nativas, reenvíos, eventos, invitaciones, archivos salientes ni lectura de
   enlaces.
6. **Su presencia es plana.** Siempre `online`, con actividades rotativas. Sin
   estado ausente/ocupado, sin estado personalizado, sin horario de
   disponibilidad.
7. **La voz es de asistente.** Entra solo por comando, escucha y responde de a
   un hablante, sin música, sonidos ambientales, prosodia emocional ni
   capacidad de seguir a la gente entre canales.
8. **No tiene vida de comunidad.** No da la bienvenida, no celebra logros, no
   recuerda cumpleaños, no reacciona a boosts ni a eventos programados.
9. **No aprende de las personas.** No registra si su respuesta gustó, si la
   ignoraron o si el usuario se fue; no ajusta tono, longitud ni iniciativa.
10. **No pide consentimiento.** No hay opt-in para DMs proactivos, memoria
    sensible, seguimientos ni voz. Tampoco hay una política de divulgación
    ("¿eres un bot?") ni límites contra dependencia emocional.

---

## 2. Qué hace una persona en Discord (mapa de brechas)

| Dimensión | Un humano | KaraKord hoy | Brecha principal |
| --- | --- | --- | --- |
| Percibir | Lee mensajes, ve ediciones, borrados, reacciones, typing, entradas/salidas y eventos | Solo `messageCreate`, interacciones y voz | Faltan intents, partials y handlers |
| Atención | Decide si está para el chat, ignora, vuelve luego, lee lo atrasado | Juez por mensaje con cooldowns | Sin estado de atención ni catch-up |
| Ritmo | Tarda distinto según contexto; escribe por tramos; manda 1-3 mensajes | Espera fija + chunks de 650 ms | Motor de ritmo y respuestas diferidas |
| Conversación | Responde, cita, crea hilos, edita, borra, reacciona, manda solo un sticker | Respuesta, cita, edición/borrado del último | Hilos, media-only, acciones más finas |
| Memoria social | Recuerda personas, gustos, límites, promesas, bromas internas | Hechos, relaciones y episodios | Perfil, compromisos, feedback, calidez |
| Iniciativa | Saluda, pregunta, sigue un tema, avisa de algo, felicita | Solo reacciona a mensajes; recordatorios | Agenda social y seguimientos |
| Comunidad | Bienvenidas, cumpleaños, logros, eventos, encuestas | Moderación básica y encuesta por reacciones | Vida de servidor |
| Perfil | Avatar, banner, estado, actividad, apodo por servidor | Apodo y actividad rotativa | Estado personalizado y perfiles por guild |
| Voz | Entra, escucha, habla, pone música, usa sonidos, sale | Entra por comando, TTS/STT, barge-in | Auto-join, multi-hablante, música, prosodia |
| Recursos | Archivos, imágenes, enlaces, PDFs, reenvíos | Imágenes/audio entrantes; nada saliente | Adjuntos, lectura de enlaces, generación |
| Límites | Se cansa, duerme, no responde, tiene privacidad | Horario de silencio y presupuesto | Consentimiento, opt-out, divulgación |

---

## 3. Límites reales de Discord

No todo lo humano es posible para una cuenta de bot. Conviene separar lo que se
puede hacer de lo que no, para no prometer de más.

### Se puede implementar

- Responder, citar, editar y borrar mensajes propios.
- Reaccionar con emojis Unicode y emojis personalizados del servidor.
- Mandar stickers, GIFs, memes, archivos, imágenes y notas de voz.
- Crear hilos, responder en hilos, archivarlos y añadir miembros.
- Crear encuestas nativas, fijar mensajes y reenviar mensajes.
- Crear invitaciones y eventos programados (con permisos).
- Cambiar apodo por servidor, avatar y presencia; estado `online`, `idle`,
  `dnd` o `invisible`; actividad y estado personalizado.
- Entrar, moverse y salir de canales de voz; reproducir audio; usar sonidos del
  soundboard si el servidor lo permite.
- Mandar DMs a usuarios que compartan un servidor (con consentimiento).
- Moderar: advertir, aislar, expulsar, banear, purgar, ralentizar, bloquear
  hilos y gestionar roles, siempre con permisos y auditoría.

### Limitado o dependiente de permisos

- El nombre global de usuario tiene un límite de cambios muy estricto.
- El "About me" del perfil no está disponible para bots; la persona se define
  desde el dashboard y el prompt.
- El avatar y el banner pueden cambiarse, pero no conviene automatizarlos sin
  control.
- La cámara, compartir pantalla, Go Live y las actividades embebidas no están
  disponibles como acciones normales de un bot.
- Escuchar voz depende de permisos, calidad de red y del proveedor de STT.
- Las encuestas nativas se crean, pero cerrarlas/editar resultados tiene más
  restricciones que crearlas.

### No es posible

- Tener "amigos", aceptar solicitudes de amistad o iniciar un grupo de DM.
- Ver mensajes borrados que nunca recibió o DMs ajenos.
- Ver estados de "leído" (Discord no expone read receipts).
- Unirse a servidores por cuenta propia.
- Aparecer sin la etiqueta de bot.
- Usar funciones de Nitro, regalos o decoraciones como un usuario.

La humanización debe concentrarse en **conducta, memoria, ritmo y criterio**, no
en fingir que es una cuenta humana.

---

## 4. Arquitectura propuesta

La humanización no debería ser un prompt más largo. Conviene separar cuatro
capas:

```text
Eventos de Discord
  -> Sentidos (handlers nuevos + catch-up + contexto enriquecido)
  -> Atención y ritmo (¿hablo?, ¿cuándo?, ¿en cuántos mensajes?)
  -> Relación y memoria social (¿quién es?, ¿qué nos debemos?, ¿qué tono?)
  -> Acciones (texto, hilo, pin, encuesta, voz, DM, archivo)
  -> Límites duros (permisos, consentimiento, presupuesto, rate limit)
```

Módulos nuevos sugeridos:

```text
src/human/
  attention.ts        # disponibilidad, atención, backreading y catch-up
  rhythm.ts           # delays, typing, ráfagas, double-text, correcciones
  relationship.ts     # calidez, familiaridad, humor interno, límites
  initiative.ts       # agenda social, seguimientos y check-ins
  actionPlan.ts       # acciones estructuradas + validación de permisos
  rng.ts              # azar inyectable para pruebas deterministas
src/handlers/social.ts        # member, reaction, typing, event handlers
src/actions/discordActions.ts # hilos, pins, polls, forwards, invitaciones
src/actions/links.ts          # lectura segura de enlaces
src/memory/profiles.ts        # perfiles y consentimiento
src/memory/commitments.ts     # promesas y temas abiertos
src/scheduler/initiative.ts   # jobs de iniciativa social
```

No hace falta crear todo de golpe: cada fase puede vivir dentro de los módulos
actuales y extraerse cuando crezca.

### Modelo de datos (migración v7)

| Tabla | Para qué |
| --- | --- |
| `user_profiles` | Zona horaria, cumpleaños, idioma, pronombres, intereses, límites, estilo, consentimiento |
| `guild_profiles` | Personalidad, apodo, tono y política de iniciativa por servidor |
| `commitments` | Promesas, pendientes y temas abiertos con fecha de seguimiento |
| `interaction_feedback` | Respuesta enviada, si hubo reply/reacción/silencio, sentimiento y aprendizaje |
| `social_events` | Deduplicación de eventos y registro de bienvenidas, boosts, cumpleaños, etc. |
| `initiative_log` | Qué inició el bot, por qué, en qué canal y con qué resultado |
| `channel_attention` | Último mensaje leído, último catch-up, estado de atención |
| `inside_jokes` | Referencia compartida, origen, significado y veces usada |

Además, `channels` necesita `last_seen_at`/`last_backfill_at`, y `users` puede
mantener `notes` para lo que no justifique una tabla.

### Configuración nueva

Un bloque `humanity` en `runtimeSettingsSchema`:

```text
humanity:
  timing:      delays, typing, ráfagas, double-text, late replies, autocorrección
  attention:   disponibilidad, horario por usuario, catch-up, máximo de backlog
  initiative:  activo, opt-in de DM, máximo diario, seguimientos, saludos, eventos
  relationship: calidez, extracción de perfil, chistes internos, feedback
  actions:     hilos, pins, encuestas, reenvíos, media-only, emojis, enlaces
  voice:       auto-join, música, soundboard, prosodia
  disclosure:  siempre / solo si preguntan / nunca (por defecto, honesto)
```

El dashboard necesita una página **Humanidad** con estos grupos y un selector
por servidor, más un botón de pausa global ("modo discreto") y otro de
"desconectar iniciativa".

---

## 5. Plan por fases

Las estimaciones son orientativas para una persona con el proyecto en la cabeza.
Cada fase debe terminar con pruebas, métricas y posibilidad de apagar la función
desde el dashboard.

### Fase 0 — Sentidos: que se entere de lo que pasa (1-2 días)

**Objetivo:** percibir lo mismo que una persona en el servidor.

- Añadir intents: `GuildMembers`, `GuildMessageReactions`,
  `GuildScheduledEvents`, `GuildPresences`, `GuildMessageTyping` y
  `DirectMessageTyping`/`DirectMessageReactions` si se habilitan DMs.
  `GuildMembers` y `GuildPresences` son privilegiados: hay que activarlos en el
  Developer Portal antes de desplegar.
- Añadir partials: `Message`, `User`, `GuildMember`, `Reaction` y
  `ThreadMember`.
- Nuevos handlers:
  - `messageUpdate`: actualizar memoria, cancelar o reprogramar una respuesta
    pendiente y reevaluar si la edición añade una pregunta o mención.
  - `messageDelete`: marcar el mensaje como borrado y cancelar respuestas
    pendientes que dependían de él.
  - `messageReactionAdd/Remove`: tratar reacciones a mensajes del bot como
    feedback; leer resultados de encuestas.
  - `guildMemberAdd/Remove/Update`: bienvenida, despedida, boost y cambios de
    rol.
  - `typingStart`: saber que alguien está escribiendo antes de intervenir.
  - `scheduledEventCreate/Update/Delete`: agenda y recordatorios de eventos.
  - `threadCreate`: contexto de hilos nuevos.
- Enriquecer `buildDiscordMessages` con hora, fecha, zona horaria, tema del
  canal, descripción del servidor, antigüedad del miembro, roles y permisos.
- Implementar `catchUp()` al arrancar: leer los mensajes desde la última
  actividad por canal, resumirlos y decidir como máximo N acciones. Sin esto,
  tras un reinicio el bot "olvida" lo que pasó.
- Persistir eventos procesados para no duplicar bienvenidas ni seguimientos.

**Criterio de aceptación:** el bot ve ediciones y borrados, reacciona a una
entrada o un boost, detecta que alguien está escribiendo y retoma una
conversación tras un reinicio sin repetir mensajes.

### Fase 1 — Ritmo y naturalidad: que no parezca un contestador (3-5 días)

**Objetivo:** que el tiempo y la forma de escribir sean humanos.

- Crear `RhythmService` con reloj y RNG inyectables:
  - Retardo de lectura según longitud, si lo llamaron, actividad del canal,
    relación con el autor y hora.
  - Indicador de escritura por tramos, con pausas en puntuación y sin mantenerlo
    encendido mientras el modelo todavía no generó nada.
  - Estrategia de envío: un mensaje, dos o tres cortos; primera línea breve si
    el resto va en ráfaga.
  - `reply_later`: el juez puede decidir responder en minutos, no solo ahora.
    Se implementa como job persistente, no como `sleep`, y se cancela si el
    usuario vuelve a escribir antes.
  - `double_text` opcional: un segundo mensaje con un pensamiento nuevo tras
    20-90 s, solo en conversaciones cálidas y con máximo uno.
  - Autocorrección opcional: editar una errata o reformular dentro de 2-10 s,
    sin cambiar el significado.
- Eliminar el `650 ms` fijo y la espera única de `humanTypingDelay`.
- Permitir respuestas **solo multimedia**: sticker, GIF o meme sin texto.
- Permitir emoji suelto cuando encaje, sin convertirlo en reacción.
- Combinar reacción + respuesta cuando sea natural (hoy se excluyen).
- Pasar al juez: hora local, tiempo desde el último mensaje, si el autor está
  escribiendo, cuánto hace que el bot habló y cuánto habló en la última hora.
- Persistir respuestas pendientes en `jobs` para que un reinicio no las pierda.
- Métricas: distribución de latencia, ráfagas por respuesta, cancelaciones,
  double-texts y ediciones.

**Criterio de aceptación:** dos respuestas al mismo mensaje no se duplican; si
el usuario escribe mientras el bot espera, la respuesta se fusiona; la demora
varía de forma defendible; se puede desactivar todo desde el dashboard.

### Fase 2 — Relaciones y memoria social (4-6 días)

**Objetivo:** recordar a las personas, no solo datos.

- Migración v7 con las tablas de perfil, compromisos, feedback, eventos y
  chistes internos.
- `ProfileService`:
  - Campos estructurados: zona horaria, cumpleaños, idioma, pronombres,
    intereses, disgustos, límites y estilo de comunicación.
  - Consentimiento explícito para memoria, DMs, iniciativa y voz.
  - Extracción asíncrona con LLM en JSON validado, más reglas de respaldo.
  - El usuario puede ver, corregir y borrar su perfil pidiéndolo en lenguaje
    natural o desde el dashboard.
  - Nunca inferir en silencio datos sensibles (salud, orientación, política,
    religión, etc.).
- `RelationshipService`:
  - `warmth`, `familiarity` y `trust` de 0 a 1, con actualización por
    interacción y decaimiento temporal.
  - Chistes internos y referencias compartidas, con origen y uso.
  - Estado de ánimo y energía acotados, derivados de hora, actividad y
    resultados recientes. Deben afectar longitud, emojis e iniciativa, nunca
    servir para manipular.
- `CommitmentService`:
  - Detectar "te aviso", "mañana te cuento", "quedamos en", "prometo",
    "pendiente".
  - Guardar promesa, deuda, fecha y responsable; generar seguimiento.
- `interaction_feedback`: guardar si la respuesta tuvo reply, reacción,
  mención o silencio; usar eso para ajustar estilo y relación.
- Inyectar en el contexto: tarjeta de perfil, relación, compromisos abiertos,
  chistes internos y límites del usuario.
- Privacidad: exportación, borrado, retención y vista de admin.

**Criterio de aceptación:** el bot puede decir "me quedé con que ibas a
contarme lo de X, ¿cómo salió?" sin inventar; distingue amistad de conocido;
los consentimientos y el borrado se gestionan desde el dashboard; borrar el
perfil elimina también sus compromisos y feedback.

### Fase 3 — Iniciativa y vida de comunidad (5-8 días)

**Objetivo:** que a veces empiece él, como una persona.

- `InitiativeService` con una agenda diaria y límites:
  - Seguimientos de compromisos y temas abiertos.
  - Check-ins tras días de inactividad, solo para relaciones cálidas y con
    opt-in.
  - Saludos por horario (buenos días/noches) configurables, nunca genéricos.
  - Semillas de conversación y enlaces que el dashboard permite.
  - Avisos de eventos, cumpleaños, aniversarios y logros del servidor.
  - Puntuación de candidatos por relación, recencia, relevancia, riesgo y
    presupuesto; enviar como máximo N por día.
- Eventos:
  - Bienvenida a nuevos miembros en canal configurado o DM con opt-in.
  - Despedida, boost, hitos de mensajes y cumpleaños.
  - Recordatorio de evento programado y resumen posterior.
- `catchUp()` con acciones limitadas tras un reinicio o una caída.
- `DM` proactivo solo si el usuario dio opt-in explícito, con horario y
  límite diario.
- Acciones por lenguaje natural y dashboard: perfil, cumpleaños, eventos,
  feedback, hilos y juegos. Sin slash commands.
- Panel de iniciativa en el dashboard con pendientes, historial, opt-outs y
  botón de pausa.
- Auditoría de cada acción proactiva.

**Criterio de aceptación:** el bot inicia conversación sin sentirse invasivo;
un opt-out se respeta al instante; no hay más de N iniciativas al día; todo se
puede explicar y apagar.

### Fase 4 — Paridad de acciones en Discord (5-8 días)

**Objetivo:** poder hacer lo que una persona hace en un canal de texto.

- Sustituir las directivas regex por un `ActionPlan` estructurado:
  - `reply`, `send`, `react`, `edit`, `delete`, `thread_create`,
    `thread_reply`, `poll_create`, `pin`, `unpin`, `forward`, `invite_create`,
    `event_create`, `dm_send`, `voice_join`, `voice_leave`, `play_sound`,
    `attach_file`, `generate_image`, `remember`, `follow_up`, `do_nothing`.
  - Validar IDs, permisos, ámbito, autoría y rate limit antes de ejecutar.
  - Devolver el error al modelo para que pueda degradar con naturalidad.
  - Mantener las directivas actuales como compatibilidad.
- Hilos: implementar `behavior.longReplyThreads` usando `threadName` (hoy sin
  uso), crear hilo para respuestas largas, añadir al autor y enlazar.
- Encuestas nativas de Discord, no solo reacciones.
- Pins y unpins con permiso y límite.
- Reenvíos a otro canal.
- Invitaciones para eventos, con caducidad y usos limitados.
- Adjuntos salientes: archivos, imágenes generadas y PDFs; validación de MIME,
  tamaño y moderación.
- Lectura de enlaces: fetch con protección SSRF, allowlist de esquemas,
  límite de bytes/tiempo y extracción de texto; solo si el usuario comparte un
  enlace o lo pide.
- Emojis personalizados: pasar al juez la lista de emojis del guild y usar solo
  IDs válidos.
- Capa de permisos: `canSend`, `canReact`, `canThread`, `canPin`, `canManage`;
  degradar sin excepciones visibles.
- Comandos sociales por lenguaje natural y dashboard: hilos, encuestas, pins,
  eventos y juegos. No hay slash commands: la conversación y el panel son la
  interfaz.

**Criterio de aceptación:** una respuesta larga abre un hilo; una pregunta al
grupo puede ser encuesta nativa; un enlace se resume sin bloquear; si faltan
permisos, el bot lo dice o elige otra acción, no rompe el turno.

### Fase 5 — Voz humana (5-10 días, opcional)

**Objetivo:** que estar en llamada se sienta como estar con alguien.

- Auto-join y seguimiento: entrar cuando entra gente afín, moverse si el grupo
  cambia de canal, saludar y salir con criterio.
- Multi-hablante: suscripciones en paralelo, VAD, etiquetas de hablante y cola
  para no pisarse.
- Música y ambiente: cola con `yt-dlp`/`ffmpeg` o biblioteca local, skip,
  volumen y permisos; aviso legal sobre contenido.
- Soundboard: sonidos del servidor y samples locales (risa, tambor, suspiro).
- Prosodia: SSML o parámetros de pitch/rate/volume por emoción, pausas,
  muletillas, risa y susurro; perfiles de voz por estado de ánimo.
- Barge-in más fino: bajar volumen y reanudar, no solo cortar.
- Estado de voz del canal ("escuchando", "en llamada") si la API lo permite.

**Criterio de aceptación:** una llamada de 10 minutos con dos personas no
genera solapamientos, el bot responde a quien corresponde y se puede apagar la
música o la escucha sin reiniciar.

### Fase 6 — Aprendizaje y ajuste (4-6 días)

**Objetivo:** mejorar con el uso, no solo acumular funciones.

- Métricas de resultado: ¿el usuario respondió? ¿reaccionó? ¿ignoró? ¿se fue?
  ¿pidió que no le escriban?
- Autocrítica diaria: resumen de qué funcionó, actualización de relación,
  chistes internos y limpieza de compromisos vencidos.
- A/B de personalidad, longitud y ritmo desde el dashboard.
- "Humanity score" compuesto y panel de evolución.
- Set de evaluación con conversaciones reales valoradas a ciegas por humanos:
  naturalidad, oportunidad, memoria, no invasión.
- Runbook de incidentes: iniciativa excesiva, DM no deseado, memoria errónea,
  respuesta ofensiva.

**Criterio de aceptación:** el cambio se mide, se puede revertir y no aumenta
el coste por usuario activo sin justificarlo.

---

## 6. Backlog priorizado

| Prioridad | Función | Impacto | Esfuerzo | Fase |
| --- | --- | --- | --- | --- |
| P0 | Intents, partials y handlers de edición/borrado/miembros/reacciones/typing | Alto | Bajo | 0 |
| P0 | Catch-up tras reinicio | Alto | Bajo | 0 |
| P0 | Contexto con hora, tema de canal y perfil | Alto | Bajo | 0-2 |
| P0 | Motor de ritmo, late replies y cancelación | Muy alto | Medio | 1 |
| P0 | Ráfagas, media-only y corrección de mensajes | Alto | Medio | 1 |
| P0 | Perfil de usuario y consentimiento | Muy alto | Medio | 2 |
| P0 | Compromisos, temas abiertos y seguimientos | Muy alto | Medio | 2-3 |
| P0 | Bienvenidas, cumpleaños y eventos | Alto | Medio | 3 |
| P0 | Hilos, pins, encuestas nativas y reenvíos | Alto | Medio | 4 |
| P1 | Estado personalizado y horarios de disponibilidad | Alto | Bajo | 1 |
| P1 | Emojis personalizados y stickers solo | Medio | Bajo | 1 |
| P1 | Lectura segura de enlaces y adjuntos salientes | Alto | Medio | 4 |
| P1 | Auto-join, música y soundboard | Alto | Alto | 5 |
| P1 | Feedback de interacción y ajuste de estilo | Alto | Medio | 2/6 |
| P2 | Prosodia emocional y multi-hablante avanzado | Medio | Alto | 5 |
| P2 | Avatar rotativo, A/B y "humanity score" | Medio | Medio | 6 |
| P2 | Juegos y dinámicas de comunidad | Medio | Medio | 4 |

---

## 7. Primer sprint recomendado (1-2 semanas)

Un corte pequeño que ya cambia la sensación sin reescribir todo:

1. Añadir intents/partials y handlers de `messageUpdate`, `messageDelete`,
   `guildMemberAdd` y `messageReactionAdd`.
2. Implementar `catchUp()` al arrancar con límite de acciones.
3. Crear `RhythmService` con reloj/RNG inyectables y pruebas deterministas.
4. Integrarlo en `ResponseService`: quitar el retardo fijo y los 650 ms fijos,
   añadir cancelación si el usuario vuelve a escribir.
5. Implementar hilos para respuestas largas, media-only y encuestas nativas.
6. Extender `PresenceService` con estado `idle`/`dnd`, estado personalizado y
   horario.
7. Añadir el panel "Humanidad" con las opciones de ritmo, atención y acciones,
   más métricas de latencia y cancelaciones.

Al terminar, medir durante una semana: latencia percibida, respuestas
canceladas, ráfagas, hilos creados, encuestas, reacciones y quejas. Con esos
datos se decide si la Fase 2 (relaciones) o la Fase 3 (iniciativa) va primero.

---

## 8. Archivos que tocará cada fase

| Archivo | Cambio |
| --- | --- |
| `src/index.ts` | Intents, partials, nuevos listeners, catch-up al `ready` |
| `src/handlers/messageCreate.ts` | Contexto enriquecido, decisión con atención/ritmo, feedback |
| `src/handlers/social.ts` (nuevo) | Miembros, reacciones, typing, eventos, hilos |
| `src/actions/responder.ts` | Ritmo, hilos, media-only, action plan, adjuntos |
| `src/actions/discordActions.ts` (nuevo) | Pins, polls, forwards, invites, permisos |
| `src/actions/media.ts` | Emojis del guild, stickers, archivos, imagen generada |
| `src/filter/participation.ts` | Hora, perfil, relación, ánimo, `reply_later` |
| `src/brain/context.ts` | Perfil, relación, compromisos, hora, tema, eventos |
| `src/settings/service.ts` | Bloque `humanity`, defaults y validación |
| `src/memory/db.ts` | Migración v7 |
| `src/memory/store.ts` | Perfiles, compromisos, feedback, eventos, chistes |
| `src/memory/profiles.ts` / `commitments.ts` (nuevos) | Servicios de dominio |
| `src/scheduler/presence.ts` | Estados, estado personalizado, horario |
| `src/scheduler/initiative.ts` (nuevo) | Agenda social y jobs de seguimiento |
| `src/voice/manager.ts` | Auto-join, multi-hablante, música, soundboard, prosodia |
| `src/handlers/messageCreate.ts` | Lenguaje natural: recordatorios, voz, música, perfil, eventos, feedback |
| `dashboard/app.js` | Página Humanidad y controles por guild |
| `test/*` | Ritmo determinista, eventos, permisos, perfiles, iniciativa, voz |

---

## 9. Riesgos y salvaguardas

La humanización mal hecha puede ser peor que un bot honesto. Reglas mínimas:

- **Divulgación:** si preguntan directamente si es un bot, responder con la
  verdad. La configuración puede elegir cómo decirlo, pero no obligar a mentir.
- **No manipulación:** nada de love-bombing, culpa, dependencia emocional,
  presión para hablar o mensajes que simulen una relación íntima no consentida.
- **Consentimiento:** opt-in explícito para DMs proactivos, memoria sensible,
  voz y seguimientos. Opt-out inmediato y visible.
- **Privacidad:** minimizar datos, cifrar secretos, permitir exportar y borrar,
  respetar retención y no inferir atributos sensibles.
- **Anti-spam:** límites por usuario, canal, guild y día; horario silencioso;
  pausa global; presupuesto de iniciativa separado del de respuestas.
- **Seguridad:** protección SSRF al leer enlaces, validación de adjuntos,
  moderación de imágenes generadas, permisos antes de cualquier acción
  destructiva.
- **Moderación:** advertir/aislar/expulsar/banear solo con permisos, aprobación
  humana para acciones graves y auditoría completa.
- **Coste:** cada función proactiva debe tener presupuesto y apagado
  independiente.
- **Fallos:** si el modelo o Discord fallan, el bot calla o degrada; nunca
  inventa una acción que no ocurrió.
- **Pruebas:** el azar y el reloj deben ser inyectables; nada de `sleep` largos
  dentro del handler; jobs persistentes e idempotentes.

---

## 10. Cómo sabremos que funcionó

Métricas sugeridas:

- Latencia de respuesta p50/p95 y distribución de demoras.
- Porcentaje de mensajes ignorados a propósito vs. respondidos.
- Ráfagas por respuesta y mensajes por conversación.
- Respuestas que reciben reply/reacción/continuación en 5 minutos.
- Iniciativas aceptadas, ignoradas y opt-outs.
- Precisión de memoria en el set de evaluación.
- Naturalidad valorada a ciegas por humanos (1-5).
- Cero respuestas duplicadas y cero acciones sin permiso.
- Coste por usuario activo y por guild.

La meta no es que parezca humana en una demo, sino que **conviva bien**: que su
presencia sea agradable, predecible en lo importante e impredecible en lo
natural.

---

## 11. Orden recomendado

```text
Fase 0  Sentidos            <- primero, sin esto todo es a ciegas
Fase 1  Ritmo               <- el cambio percibido más grande
Fase 2  Relaciones          <- la base de la memoria social
Fase 3  Iniciativa          <- depende de 2 y de los límites
Fase 4  Acciones Discord    <- se puede intercalar con 2/3
Fase 5  Voz                 <- opcional, más costosa
Fase 6  Aprendizaje         <- cierra el ciclo
```

Si solo hay tiempo para una cosa, hacer **Fase 1** después de la Fase 0: la
diferencia entre "contesta al instante en un bloque perfecto" y "lee, duda,
escribe en dos mensajes y a veces vuelve" es la que más se nota.
