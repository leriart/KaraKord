# Agente de scheduler

> Propósito: documentar los trabajos persistentes, recordatorios, iniciativas y
> tareas periódicas de KaraKord, con sus garantías y su manejo de zona horaria.

## Propósito

El scheduler permite que el bot haga cosas sin un mensaje de entrada: entregar un
recordatorio, retomar una conversación, resumir el día, rotar la presencia,
hacer mantenimiento o ejecutar una iniciativa. Los jobs viven en SQLite, así que
sobreviven a un reinicio.

## Arquitectura

```text
src/index.ts
  |- Scheduler (cada ~1 s)
  |    |- JobsRepo.due() -> claim() -> handler()
  |    |- timeout 120 s, máx. 4 en vuelo
  |    `- fail() -> retry con backoff o failed
  |- register('reminder')      -> ReminderService.deliver()
  |- register('agent.intent')  -> AgentService.run()
  |- register('human.reply')   -> respuesta tardía
  `- scheduleDaily / scheduleInterval
       |- resumen diario
       |- mantenimiento 04:00
       |- backup 03:00
       |- health cada 5 min
       |- pulso de agente cada 15 min
       |- iniciativa social cada 30 min
```

## Archivos clave

| Archivo | Responsabilidad |
| --- | --- |
| `src/scheduler/scheduler.ts` | Bucle, concurrencia, timeout, reintentos y métricas |
| `src/scheduler/jobs.ts` | Repositorio SQLite: add, due, claim, complete, fail, cancel |
| `src/scheduler/reminders.ts` | Recordatorios: parseo, idempotencia y entrega |
| `src/scheduler/recurring.ts` | `scheduleDaily`, `scheduleInterval`, `nextDailyAt` |
| `src/scheduler/time.ts` | Fechas humanas en español y conversión a UTC |
| `src/scheduler/presence.ts` | Presencia rotativa y estado “ocupado” |
| `src/index.ts` | Registro de jobs y programación periódica |
| `src/settings/service.ts` | Hora de resumen, zona horaria y horas silenciosas |

## Flujos

- **Recordatorio:** texto/fecha → `parseWhen` → `jobs.add` → entrega validada.
- **Intento del agente:** `agent.intent` → `AgentService.run` → tools → fin.
- **Respuesta tardía:** `human.reply` → validaciones → responder.
- **Reintento:** error → `fail` → backoff → `pending` o `failed`.
- **Arranque:** requeue de `running` viejos y arranque del bucle.

## Modelo de jobs

`jobs` guarda:

- `id`, `type`, `run_at`, `payload` JSON, `status`, `attempts`, `last_error`,
  `created_at`, `updated_at`.
- Estados: `pending`, `running`, `done`, `failed`, `cancelled`.
- `key`: clave lógica dentro del payload para no duplicar un job pendiente o en
  ejecución. Si llega el mismo `type + key`, se actualiza `run_at`/payload.

Garantías:

- **Persistencia:** el job está en SQLite antes de ejecutarse.
- **Reclamo atómico:** `UPDATE ... WHERE status='pending'` evita que dos workers
  tomen el mismo job.
- **Reintentos:** hasta 3 intentos por defecto; backoff
  `min(60 s, 2^attempts * 5 s)`.
- **Recuperación:** al arrancar, los `running` más viejos que
  `max(5 min, 2 * timeout)` vuelven a `pending`.
- **Timeout:** 120 s por handler; un timeout no reintenta indefinidamente.
- **Cancelación:** `cancel()` marca `cancelled` si sigue pendiente/en ejecución.

## Trabajos registrados

| Tipo | Origen | Qué hace |
| --- | --- | --- |
| `reminder` | `schedule` natural o herramienta | Envía un recordatorio al canal |
| `agent.intent` | `schedule_intent`, follow-up, dibujo listo | Ejecuta el agente con un objetivo |
| `human.reply` | respuesta tardía del ritmo | Responde un mensaje después de un delay |

### Recordatorios

`ReminderService.schedule()`:

- parsea la fecha con `parseWhen()` en la zona del bot;
- recorta el texto a 500 caracteres;
- crea una clave `rem:<channel>:<user>:<at>:<hash>` para deduplicar;
- guarda auditoría y loguea el job.

Al entregar:

- verifica que el canal exista y acepte mensajes;
- rechaza canales con política `off`;
- envía con `allowedMentions` solo al autor;
- registra el mensaje en memoria e indexa el texto;
- incrementa `karakord_reminders_delivered_total`.

### Respuestas tardías

`human.reply` se agenda cuando el ritmo humano decide esperar. Al ejecutarse:

- comprueba acceso, canal y horas silenciosas;
- si el autor ya respondió o el mensaje fue borrado, libera el claim;
- si sigue vigente, llama al respondedor con el contexto original.

### `agent.intent`

- Puede ser un seguimiento, una iniciativa o el aviso de “dibujo listo”.
- `conversationCheck=true` evita insistir si la persona ya respondió, si el bot
  ya mandó otro mensaje o si pasó muy poco tiempo.
- El agente decide con herramientas; no hay texto predefinido.
- Si el dibujo terminó, el aviso indica el `imageId` y prohíbe volver a dibujar.

## Tareas periódicas

Se programan al conectar (`client.once('ready')`), con la zona
`memory.timezone` (`KARAKORD_TIMEZONE`):

| Tarea | Frecuencia | Notas |
| --- | --- | --- |
| Resumen diario | `summary.hour` (env `KARAKORD_SUMMARY_HOUR`, default 4) | Recorre canales permitidos |
| Mantenimiento | 04:00 | Consolida hechos, poda retención, limpia TTS/voz, decae relaciones |
| Backup | 03:00 | `backupDatabase` con retención |
| Health | cada 5 min | Alerta si algún check falla |
| Pulso de agente | cada 15 min (primero a los 60 s) | Iniciativa autónoma en guild/MD |
| Iniciativa social | cada 30 min (primero a los 2 min) | Follow-ups, cumpleaños, eventos |
| Presencia | `presence.intervalMs` (default 300.000 ms) | Rotación de actividad |

Los timers usan `unref()` para no impedir el apagado. El scheduler se detiene y
drena en `SIGINT`/`SIGTERM`. La hora del resumen se lee al arrancar: si la
cambias en el dashboard, reinicia el proceso para reprogramarla.

## Zona horaria

- `KARAKORD_TIMEZONE` define la zona del bot (default `UTC`; cámbiala a la zona real del servidor).
- `parseWhen()` acepta:
  - relativos: `en 10 minutos`, `en 2 horas`, `en media hora`, `al rato`,
    `luego`, `más tarde`;
  - absolutos: `2026-12-09 10:00`, ISO, `12/12 09:00`;
  - relativos al día: `hoy a las 19:30`, `mañana a las 9`, `el lunes a las 8`,
    `esta noche`, `mañana por la tarde`;
  - rechaza fechas pasadas e inválidas.
- Una fecha sin zona se interpreta en la zona del bot, no en la del proceso.
- `isQuietNow()` usa la zona de `participation.quietHours.timezone`.

## Invariantes

- **Un job persistente no se pierde** si el proceso se reinicia.
- **No se ejecuta dos veces el mismo job pendiente** con la misma `key`.
- **Un recordatorio no se entrega en un canal `off`.**
- **Las fechas pasadas se rechazan** con `TimeParseError`.
- **El scheduler no bloquea el event loop** más de lo necesario; los handlers
  largos tienen timeout.
- **La iniciativa respeta horario, consentimiento y presupuesto.**
- **La zona horaria es explícita**; no se usan horas locales del servidor.

## Comandos de verificación

```bash
npm run typecheck
npx vitest run test/scheduler.test.ts
```

Casos cubiertos: parseo de fechas, jobs, reintentos, recordatorios y presencia.
Para una prueba manual, pide un recordatorio a 1–2 minutos y revisa el log
`Recordatorio programado`/`Recordatorio entregado`.

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Job duplicado | `key` + claim atómico |
| Pérdida por crash | SQLite + requeue de `running` viejos |
| Recordatorio en canal borrado/off | validación al entregar |
| Fechas mal interpretadas | `parseWhen` + zona explícita + tests |
| Iniciativa fuera de horario | `isQuietNow` y configuración |
| Timer que impide apagar | `unref()` y shutdown ordenado |
| Job colgado | timeout 120 s y máximo en vuelo |

## Convenciones

- No uses `setInterval` suelto para trabajo persistente: usa `JobsRepo` +
  `Scheduler` o `scheduleInterval`.
- Toda fecha de usuario pasa por `parseWhen`; no confíes en `new Date(texto)`.
- Un handler debe ser idempotente siempre que sea posible.
- Si agregas un tipo de job, regístralo en `src/index.ts` y agrega una prueba en
  `test/scheduler.test.ts`.
- No programes jobs con `key` que contenga datos privados sin hash.
