# Agente de configuración (settings)

> Propósito: explicar el esquema zod, la persistencia en SQLite, las
> migraciones, la precedencia entre `.env` y dashboard, y cómo cambiarlo sin
> romper instalaciones existentes.

## Propósito

KaraKord combina configuración de arranque (`.env`) con configuración runtime
(dashboard). `SettingsService` valida todo con zod, guarda un único documento
JSON en SQLite y lo cachea brevemente. Los cambios del dashboard no requieren
reiniciar, salvo el token de Discord.

## Arquitectura

```text
.env / process.env
  -> src/config.ts (envSchema)
  -> defaultSettings(config)
       |
       v
  settings table (key='runtime', value=JSON)
       |
       v
  SettingsService.get()
    - cache 2 s
    - mergeSettings(default, stored)
    - migrateLegacyConnections()
    - migrateMediaDefaults()
    - runtimeSettingsSchema.parse()
       |
       v
  consumo: BrainRouter, participación, memoria, voz, agente, dashboard
```

El dashboard valida el patch con `runtimeSettingsSchema`, hace merge profundo
(hasta 2 niveles), guarda y audita. Si el JSON guardado está corrupto, se usan
los defaults del entorno y se sigue funcionando.

## Archivos clave

| Archivo | Responsabilidad |
| --- | --- |
| `src/config.ts` | `envSchema`, `AppConfig`, `loadConfig`, `assertRuntimeConfig` |
| `src/settings/service.ts` | `runtimeSettingsSchema`, defaults, merge, migraciones, cache |
| `src/dashboard/server.ts` | `GET/PUT /api/settings`, reset, conexiones |
| `src/dashboard/auth.ts` | Persistencia de usuarios/roles del dashboard |
| `src/brain/router.ts` | Consume `connections.ai`/`judgeAi` y secretos |
| `src/security/access.ts` | Consume `access` |

## Esquema runtime

`runtimeSettingsSchema` agrupa:

| Grupo | Campos principales |
| --- | --- |
| `participation` | cooldowns, máximo por hora, anti-repetición, contextual, horas silenciosas |
| `behavior` | streaming, hilos, mención, reacciones, stickers, GIFs, memes, máximo de caracteres, historial, moderación |
| `memory` | `recallTopK`, `minConfidence`, `retentionDays`, `semanticRecall` |
| `voice` | enabled, TTS/STT, maxChars, barge-in, respondToAll, streaming, turnQuietMs, DM announce, RMS, sesión |
| `budget` | `dailyCents`, coste por millón de tokens de entrada/salida |
| `presence` | actividades, intervalo, estado, estado personalizado y emoji; `selfExpression` (interruptores, pulso autónomo, horas mínimas y tope diario de cambios de foto/banner que elige el bot) |
| `summary` | hora y mínimo de mensajes |
| `identity` | nombre, apodo, idioma (`es`/`en`/`auto`), tono, emoji, prompt |
| `humanity` | timing, atención, iniciativa, relación, acciones, voz, divulgación |
| `agent` | enabled, autonomía, follow-ups, `maxSteps`, `maxActionsPerHour`, `maxMessagesPerRun`, DM, media, voz, web |
| `search` | enabled, proveedor, URL, DuckDuckGo, resultados, idioma, safe search, rango, categoría, timeout |
| `access` | guild policy/whitelist, DM policy/whitelist, admins, owners, `mediaBlockedGuilds` |
| `connections` | `ai`, `useSeparateJudge`, `judgeAi`, `discord` |

Límites destacados (no los inventes; están en el schema):

- `identity.name` 1–32, `tone` ≤500, `systemPrompt` ≤20.000.
- `agent.maxSteps` 1–5; `maxActionsPerHour` 0–60; `maxMessagesPerRun` 1–3.
- `participation.maxRepliesPerHour` 1–120.
- `behavior.maxResponseChars` 100–1.900.
- `memory.retentionDays` 1–3.650.
- `voice.turnQuietMs` 200–3.000.
- `search.maxResults` 1–10.
- `connections.ai.maxTokens` 1–32.000; timeout 1.000–120.000 ms.
- `access.guildWhitelist` máximo 500 IDs; `dmWhitelist` máximo 5.000.

## Modelos por tarea

`connections.providers` guarda los proveedores conectados (id del catálogo →
`baseUrl`; las claves van en `SecretStore` como `provider.<id>.apiKey`) y
`connections.roles` asigna `{ provider, model }` a `reply`, `judge`, `agent`,
`vision`, `voice`, `summary`, `extraction` e `image`. Un rol con `provider`
vacío hereda `connections.ai` (o `judgeAi`). `BrainRouter` resuelve cada rol
en vivo (`src/brain/roles.ts`); los turnos con imágenes van al rol `vision`
cuando está asignado (`src/brain/visionSwitch.ts`). El catálogo vive en
`src/brain/catalog.ts` y se compara con models.dev mediante
`npx tsx scripts/update-model-catalog.ts`.

GitHub Copilot (`src/brain/copilot.ts`) se conecta con código de dispositivo y
usa la suscripción personal del owner: no es una API pública para bots y
GitHub podría considerarlo fuera de sus términos. Se identifica con el cliente
OAuth de un editor; se puede cambiar con `KARAKORD_COPILOT_CLIENT_ID`. Puede
generar imágenes con `gpt-image-2.5-flare` (vista previa de GitHub, cobrada
aparte y no disponible en Free ni Student) por la ruta `/images/generations`
de la misma API, que tampoco está documentada para terceros. Con el worker local de imágenes activo, este tiene prioridad
sobre el rol `image`.

`SettingsService.replace` existe para quitar claves de un registro, algo que
`update` no puede hacer porque mezcla.

## Precedencia env/DB

1. `loadConfig()` valida `.env` y produce `AppConfig`.
2. `defaultSettings(config)` traduce esos valores al documento runtime.
3. `SettingsService.get()` lee `settings.runtime`; si existe, hace merge sobre
   los defaults. **El valor guardado en DB gana** sobre el `.env`.
4. Si un campo no está en DB, se usa el default derivado del `.env`.
5. Si se hace `POST /api/settings/reset`, se borra `settings.runtime` y vuelven
   los defaults del `.env`.
6. Los secretos (`ai.apiKey`, `judgeAi.apiKey`, `discord.token`, TOTP) no viven
   en settings: viven cifrados en `secrets`. Si no hay secreto, se usa la clave
   del entorno (`AI_API_KEY`, `KARAKORD_GATEWAY_TOKEN`, `DISCORD_TOKEN`).
7. Algunas variables son **solo de arranque** y no están en runtime:
   `DASHBOARD_*`, `KARAKORD_MEMORY_PATH`, `KARAKORD_BACKUP_*`,
   `KARAKORD_EMBEDDINGS_*`, `KARAKORD_SECRET_*`, `KARAKORD_TTS_*` del proveedor,
   `KARAKORD_STT_*` del proveedor, `KARAKORD_IMAGE_*` del worker. Reinicia para
   cambiarlas.

## Migraciones

- Esquema SQLite: `src/memory/db.ts` con `schema_migrations`. Al abrir una base
  anterior, aplica migraciones pendientes y crea un backup
  `pre-migration-vN-<timestamp>.bak` antes de migrar.
- Settings: `settingsVersion` actual es `2`.
  - `migrateLegacyConnections()` rellena `connections.judgeAi` en documentos
    antiguos que no tenían juez separado.
  - `migrateMediaDefaults()` activa `behavior.gifsEnabled` una sola vez en
    instalaciones anteriores a la biblioteca local/Openverse.
- No borres migraciones ni cambies una ya publicada: agrega una nueva.
- Si agregas un campo, hazlo opcional o con `.default()` para no romper
  documentos existentes. Actualiza `defaultSettings`, el schema y las pruebas.

## Flujo del dashboard

1. `GET /api/settings` devuelve settings efectivos + CSRF.
2. El formulario envía un patch parcial por `PUT /api/settings`.
3. `SettingsService.update()` hace merge, valida con zod y guarda.
4. Se invalida la cache y se audita `settings.update` con `redactSecrets`.
5. `POST /api/settings/reset` (owner) borra el documento runtime.
6. `PUT /api/connections` maneja API keys/token con acciones `keep|set|clear`;
   nunca devuelve el valor. Cambiar el token de Discord marca
   `restartRequired=true`.

## Invariantes

- **Todo cambio pasa por zod.** No escribas JSON a mano en `settings`.
- **El documento guardado es uno solo** (`key='runtime'`).
- **Los secretos no entran en settings ni en auditoría.**
- **Los defaults son reproducibles desde `.env`.**
- **Los campos nuevos deben ser retrocompatibles.**
- **La cache es corta (2 s)**, pero un cambio del dashboard la invalida al
  instante.
- **Reset no borra secretos**, solo el documento runtime.

## Comandos de verificación

```bash
npm run typecheck
npx vitest run test/config.test.ts test/settings-migration.test.ts test/dashboard.test.ts
```

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| JSON corrupto | try/catch y defaults del entorno |
| Cambio incompatible | zod, defaults y migraciones |
| API key filtrada en audit | `redactSecrets` |
| Dashboard pisa `.env` sin querer | documentar precedencia y reset |
| Token de Discord sin reinicio | `restartRequired` visible |
| Límites demasiado altos | schema acotado y presupuesto |

## Convenciones

- Agrega campos en `runtimeSettingsSchema` y `defaultSettings` a la vez.
- Si el campo afecta un servicio, actualiza su lectura (`settings.get()`), no
  leas `process.env` directamente.
- Los valores de UI deben mostrar unidades (ms, días, centavos) y validar antes
  de enviar.
- Los tests de migración deben partir de un documento viejo realista.
- Documenta el cambio en este archivo y en [`../../README.md`](../../README.md)
  si es una variable de usuario.
