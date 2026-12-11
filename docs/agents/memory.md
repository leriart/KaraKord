# Agente de memoria

> Propósito: documentar la memoria persistente en SQLite: qué se guarda, cómo se
> recupera, cómo se aísla por servidor y cómo se respeta el consentimiento.

## Propósito

KaraKord no guarda un historial plano. Construye capas de contexto para que el
bot recuerde personas, hechos y conversaciones sin mezclar datos entre guilds ni
exponer MD en canales. La memoria es **local**, **SQLite WAL + FTS5** y no
depende de servicios externos; los embeddings pueden ser locales o HTTP.

## Arquitectura

```text
Mensaje / evento
  |-- recordMessage() ----------> messages + messages_fts
  |-- extractFacts() -----------> facts + facts_fts
  |-- saveFacts() --------------> embeddings (si hay modelo)
  |-- perfil / relación --------> user_profiles, relationship_state
  |-- resumen diario -----------> episodes + episodes_fts
  `-- auditoría / coste --------> audit_log, cost_ledger

Consulta
  `-- recall()
        |-- FTS de hechos + vector de hechos
        |-- FTS de mensajes del canal actual
        |-- FTS de episodios
        `-- filtros de scope (guild / dm / user / all)
```

## Archivos clave

| Archivo | Responsabilidad |
| --- | --- |
| `src/memory/db.ts` | Conexión, PRAGMAs, migraciones y backup pre-migración |
| `src/memory/store.ts` | Mensajes, canales, guilds, hechos, recall, coste, auditoría |
| `src/memory/facts.ts` | Extracción de hechos por reglas y texto canónico |
| `src/memory/embeddings.ts` | Embeddings locales (hashing) y HTTP compatible OpenAI |
| `src/memory/social.ts` | Perfiles, consentimiento, relaciones, compromisos, feedback |
| `src/memory/summaries.ts` | Resúmenes diarios por canal (episodios) |
| `src/memory/authorContext.ts` | Continuidad del autor en otros canales |
| `src/memory/guildContext.ts` | Dossier del servidor para el prompt |
| `src/memory/personalContext.ts` | Memoria personal cross-canal visible/MD |
| `src/security/visibility.ts` | Regla de canales visibles desde el canal actual |
| `src/config.ts` | `KARAKORD_MEMORY_PATH`, retención, embeddings, recall |
| `src/dashboard/server.ts` | Búsqueda, listados y borrado desde el panel |

## Modelo de datos

Tablas principales (todas en `data/karakord.db` por defecto):

| Tabla | Contenido |
| --- | --- |
| `guilds` | Servidores vistos, nombre, icono, miembros, actividad |
| `users` | Personas vistas, username, display name, primera/última vez |
| `channels` | Canales, guild, política (`social`, `on-topic`, `off`) |
| `messages` | Mensajes de texto, voz y DM, con rol, autor, canal y superficie |
| `processed_messages` | Claim por mensaje ya atendido; `prune()` borra los de más de 7 días |
| `facts` | Hechos con sujeto, predicado, objeto, confianza, scope y caducidad |
| `relations` | Grafo simple entre personas (si se usa) |
| `episodes` | Resúmenes diarios por canal y resúmenes de llamadas |
| `voice_calls` | Cabecera consultable de llamadas de voz: fecha, participantes, resumen y temas |
| `embeddings` | Vectores por `owner_type` (`message`, `fact`, `episode`) |
| `user_profiles` | Perfil consentido: idioma, cumpleaños, gustos, límites, estilo |
| `relationship_state` | Calidez, familiaridad, confianza, ánimo y energía |
| `commitments` | Promesas y temas abiertos, con `due_at` y `follow_up_at` |
| `inside_jokes` | Bromas internas por persona/guild |
| `interaction_feedback` | Señales de respuesta/reacción/ignorado |
| `social_events` | Eventos idempotentes (ediciones, borrados, miembros, typing) |
| `initiative_log` | Iniciativas enviadas, fallidas o descartadas |
| `channel_attention` | Estado de atención y respuesta pendiente por canal |
| `bot_mood` | Valencia, energía e irritación persistentes por guild |
| `guild_personas` | Overrides de identidad por servidor |
| `human_state` | Yo estable, foco, energía y disponibilidad |
| `human_memories` | Momentos, intereses, bromas, límites y promesas |
| `human_thoughts` | Pensamientos pendientes de compartir |
| `human_reflections` | Autoevaluaciones breves |
| `cost_ledger` | Tokens y coste por canal/día |
| `audit_log` | Cambios de settings, dashboard, agente y capacidades |
| `jobs` | Trabajos persistentes del scheduler |
| `settings` | Configuración runtime (`key = runtime`) |

La lista exacta de columnas vive en las migraciones de `src/memory/db.ts`; no
dupliques el esquema en documentación si cambia.

## Flujos

### Guardar un mensaje

1. `recordMessage()` inserta con `ON CONFLICT(id) DO NOTHING`; la PK es el ID de
   Discord, así que un reintento no duplica.
2. Si el rol es `user`, se crea/actualiza la persona.
3. El texto se indexa en `messages_fts` y, si hay embeddings, se vectoriza.
4. La extracción de hechos corre con reglas deterministas (nombre, cumpleaños,
   gustos, disgustos, ciudad, trabajo, mascotas, etc.).
5. Los hechos se guardan con `scope` (`guild`, `dm`, `user`) y `channel_id`.
6. El perfil social se actualiza solo si `memoryConsent` lo permite.

### Recall

`MemoryStore.recall()` combina:

- **FTS de hechos** con `bm25`, filtrando por confianza y caducidad;
- **similitud coseno** de embeddings de hechos (si hay vector de consulta; se
  omite con `semantic: false`, que los llamadores toman de
  `memory.semanticRecall`);
- **FTS de mensajes del canal actual** (últimos 90 días);
- **FTS de episodios** del guild;
- **expansión por persona/relación** cuando el contexto lo justifica.

`excludeMessageIds` deja fuera el mensaje que se está contestando y su ráfaga:
ya están guardados y, si no se excluyen, el modelo cree que «ya se lo dijeron».
Los mensajes recuperados llevan su fecha en el contexto.

Cada hit tiene `kind`, `score`, `confidence`, `scope` y `subjectId`. El resultado
se ordena y se recorta a `topK` (por defecto 6) y `minConfidence` (0.35).

El filtro de ámbito se aplica **en SQL, antes del `LIMIT`**, en las tres fuentes
(hechos por FTS, vectores de hechos y episodios). Si se filtrara después, las
filas de otros servidores agotarían el cupo y el servidor actual se quedaría sin
recuerdos relevantes. Los índices que sostienen esas consultas son
`idx_facts_channel`, `idx_facts_subject_scope`, `idx_episodes_guild_day` y la
clave de `embeddings(owner_type, owner_id)`.

`recall()` acepta además `visibleChannelIds` opcional. Cuando viene, los hechos y
episodios con canal de origen fuera del conjunto se filtran en la misma consulta,
también antes del `LIMIT`, y los hechos sin canal atribuible siguen entrando. Sin
la opción el comportamiento no cambia (voz, dashboard y evaluación conservan sus
consultas); los constructores de prompt de servidor del respondedor y del agente
la pasan siempre.

Reglas de privacidad:

- En DM solo se exponen hechos `dm` del canal o globales del propio autor.
- En guild se exponen hechos `guild` de canales del guild y globales del autor;
  los hechos de terceros no se mezclan.
- Los episodios de guild solo se buscan en ese guild; en DM solo los del canal
  privado actual (o sin guild).
- Los mensajes de un canal no se buscan desde otro canal salvo que el rol lo
  permita (búsqueda de servidor para admins).
- El contexto personal de `buildPersonalContext()` en servidor solo cita
  mensajes, hechos y notas con canal de origen si ese canal es visible desde el
  actual: el propio canal o uno donde `@everyone` tiene `ViewChannel`. Sin
  conjunto explícito (`visibleChannelIds`), el default es solo el canal actual;
  los canales con política `off` también se excluyen. En MD no se filtra. La
  regla y el adaptador viven en `src/security/visibility.ts`.
- `buildAuthorContext()` usa el mismo criterio y el mismo default seguro: sin
  `visibleChannelIds` no cita otros canales. El dossier de guild
  (`buildGuildContext`) arma su panorama de temas solo con episodios de canales
  visibles desde el canal actual y se cachea por canal.
- Los MD no se inyectan en el contexto de guild.

### Resúmenes

`SummaryService.summarizeChannel()` toma hasta 500 mensajes de las últimas 24 h,
exige `summary.minMessages` y pide al cerebro 3-6 viñetas. Si el modelo falla,
genera un resumen local determinista. Guarda un `episode` por canal/día y lo
indexa para recall. El job diario recorre canales permitidos y omite `off`.
Un «olvídame» borra los episodios de los canales donde participó la persona,
porque el resumen no guarda qué usuario dijo cada frase.

### Llamadas de voz

Cada llamada de voz deja una cabecera consultable en `voice_calls` (migración
21). No sustituye a los mensajes: las transcripciones siguen en `messages` con
`surface = 'voice'`; la fila de la llamada aporta fecha, canal, participantes,
resumen, temas y número de mensajes. Los campos `participants` y `topics` se
guardan como JSON y se leen defensivamente: si están corruptos valen `[]`.

| Campo | Uso |
| --- | --- |
| `id` | Identificador estable de la llamada |
| `guild_id`, `channel_id` | Servidor y canal de voz |
| `started_at`, `ended_at` | Inicio y cierre; `ended_at` nunca es anterior a `started_at` |
| `participants` | JSON `[{id,name}]`; sin duplicados, máximo 50, nombre recortado a 80 |
| `summary`, `topics` | Resumen y temas; `searchVoiceCalls` busca en ambos |
| `message_count` | Turnos de voz contabilizados en la llamada |

Métodos de `MemoryStore`:

- `upsertVoiceCall()` — crea o actualiza la cabecera; los campos que no se pasan
  conservan su valor y `created_at` solo se escribe al insertar.
- `finishVoiceCall()` — cierra una llamada existente; no crea filas.
- `getVoiceCall()` — una llamada o `null`.
- `listVoiceCalls()` — filtra por servidor, canal, participante y fecha, orden
  `started_at DESC`; el participante se filtra en JS sobre una ventana de 50.
- `searchVoiceCalls()` — LIKE sobre `summary` y `topics`, con `%`, `_` y `\`
  escapados y límite 1..20.
- `listVoiceCallMessages()` — solo mensajes `surface = 'voice'` dentro de la
  ventana `started_at..ended_at`, en orden ascendente.

Los ids o timestamps inválidos no escriben: las escrituras son no-op en vez de
crear filas a medias.

### Higiene y retención

- `consolidateFacts()` expira duplicados por sujeto/predicado/objeto y hechos de
  baja confianza sin refuerzo; no borra en el momento.
- `prune(retentionDays)` elimina mensajes anteriores al corte, embeddings
  huérfanos, hechos expirados, jobs terminados y sesiones vencidas.
- La retención por defecto es 180 días (`KARAKORD_RETENTION_DAYS`).
- El mantenimiento diario corre a las 04:00 en la zona del bot.

## Consentimiento

`SocialMemory` expone consultas pequeñas para que los servicios no interpreten
el perfil por su cuenta:

- `canRemember(userId, guildId)` — por defecto `true`.
- `canDm(userId, guildId)` — por defecto `false`.
- `canProactive(userId, guildId)` — por defecto `false`.
- `canRememberGlobally(userId)` — el perfil global no debe estar en `false`.

Frases como “no guardes nada de mí”, “olvídame”, “puedes recordarme”, “no me
escribas por privado”, “puedes escribirme” o “no tomes la iniciativa” actualizan
estos flags en `user_profiles`. El consentimiento se evalúa antes de escribir memoria, antes
de un DM proactivo y antes de una iniciativa.

Patrones de `extractConsentHints` (`src/human/signals.ts`):

- **Opt-in de memoria** solo con fórmulas sobre la memoria del bot: “puedes
  recordarme”, “puedes guardar lo que te digo”, “sí, recuérdame”, “guarda mis
  datos”, “vuelve a recordar lo mío”. “Recuerda que mañana tengo examen” o
  “recuerda esto” hablan de un dato concreto y **no** cambian el consentimiento.
- **Opt-out de memoria**: “no me guardes/recuerdes/memorices”, “no guardes nada
  de mí”, “olvídame”, “olvida lo que sabes de mí”, “borra mis datos”. “Olvídalo”,
  “olvida eso” o “no importa, olvídalo” no revocan: piden no guardar ese dato.
- El opt-in y opt-out de DM/iniciativa exigen hablar del privado o de la
  iniciativa, para no confundir “¿puedes escribirme un poema?”.

## Invariantes

- **Aislamiento por guild.** Ningún recall de guild devuelve datos de otro guild.
- **DM separado.** El contexto privado no se usa en canales públicos.
- **Canales privados fuera del prompt.** En servidor, el contexto personal solo
  cita otros canales visibles para todos desde el canal actual; los privados y
  los de política `off` no entran.
- **Hechos globales solo del autor.** No se exponen hechos globales de terceros.
- **Consentimiento primero.** Sin `memoryConsent`, no se guardan perfiles ni
  hechos nuevos; sin `dmConsent`, no hay DM proactivo.
- **Idempotencia.** Mensajes, eventos sociales e iniciativas usan claves únicas.
- **Caducidad.** Los hechos con `expires_at` vencido no se devuelven.
- **Borrado de memoria.** Hay dos caminos y los dos usan
  `MemoryStore.deleteUserData(userId, scope?)` en una transacción única:
  - **Pedido en un servidor** (`{ guildId }`): borra mensajes de la persona en
    todos los canales de ese guild (sin tope), hechos de esos canales y hechos
    globales aprendidos allí (por su mensaje de origen), perfil, relación,
    compromisos, feedback, bromas internas, iniciativa, aprobaciones DM,
    `human_memories`, `human_thoughts`, eventos sociales, jobs que la mencionan
    y `episodes` de los canales donde participó. También borra las llamadas de
    voz de ese servidor en las que figura como participante (por el JSON de
    `participants`, no por menciones en el resumen). Los jobs se filtran por el
    `guildId` de su payload o, si no lo traen (recordatorios), por su `channelId`
    dentro de ese servidor: nunca se borran jobs de otros servidores ni de MD.
    Deja intactos otros servidores,
    los MD, `users`/`users.notes`, `relations` y los hechos globales aprendidos
    fuera de ese guild.
  - **Pedido por MD** (sin `scope`, igual que `DELETE /api/memory/users/:id`):
    todo lo anterior en todas partes, más `relations`, `users`, notas globales y
    los `self_statements` del MD de esa persona. Las llamadas en las que
    participó caen en todos los servidores.
  - En ambos casos el consentimiento de memoria queda en `false` para el ámbito
    (al borrar el perfil, el valor por defecto volvería a permitirlo). Las
    bromas y vínculos se purgan con `BondMemory.purgeUser` y se invalida la
    caché de 5 minutos del dossier de guild (`clearGuildContextCache`), que
    podría seguir citando a la persona.
  - `episodes` se borran por canal: son resúmenes del canal completo y no se
    puede saber con fiabilidad qué frases mencionan a la persona; se prefiere
    perder ese resumen a conservar su contenido.
  - `voice_calls` se borran solo si la persona aparece en `participants`. Un
    resumen que mencione su nombre no basta: no hay forma fiable de atribuirlo
    y borrar llamadas ajenas sería peor que conservar una mención.
  - `audit_log` se conserva a propósito como rastro de seguridad y el borrado
    queda auditado.
- **La memoria no es un log de secretos.** No guardes tokens, contraseñas ni
  contenido de canales privados ajenos.

## Comandos de verificación

```bash
npm run typecheck
npx vitest run test/memory.test.ts test/facts.test.ts test/facts-hygiene.test.ts test/social-memory.test.ts test/personal-context.test.ts test/visibility.test.ts test/recall.eval.test.ts
npm run eval:memory
npm run reindex:embeddings
```

`npm run eval:memory` usa un set etiquetado de 50 preguntas y falla si la
precisión baja de 80%. Úsalo después de cambiar extracción, embeddings o recall.

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Fuga entre servidores | `guildId` en consultas, scopes y filtros de recall |
| Fuga de MD | Contexto DM separado; no se indexa en guild |
| Crecimiento descontrolado | Retención, poda y límites de resultados |
| Hechos basura o contradictorios | Confianza, consolidación y caducidad |
| Embeddings lentos/caídos | Fallback local; la memoria sigue funcionando |
| Borrado incompleto | `deleteUserData(userId, scope?)` borra en una transacción y lista las tablas que cubre; `audit_log` se conserva a propósito |
| Pérdida de datos | WAL, backups diarios y copia fuera de la máquina |

## Convenciones

- Toda consulta nueva debe aceptar `guildId` si puede filtrar por servidor.
- No escribas SQL en handlers; agrega un método a `MemoryStore` o `SocialMemory`.
- Los hechos nuevos usan `saveFacts()` con `subjectName`, `scope` y `channelId`.
- Los tests de memoria usan `createTestEnv()` con SQLite temporal; nunca la DB
  de producción.
- Si cambias el esquema, agrega una migración numerada y prueba la migración
  desde una base anterior.
