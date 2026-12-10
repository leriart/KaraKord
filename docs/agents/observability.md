# Agente de observabilidad

> Propósito: documentar logs, métricas, healthchecks, backups y control de coste
> para operar KaraKord sin adivinar qué está pasando.

## Propósito

KaraKord debe poder diagnosticarse en un VPS pequeño: qué respondió, por qué
calló, cuánto costó, si la base está sana, si el proveedor de IA responde y si
hay un backup reciente. La observabilidad es local por defecto; no requiere
APM externo.

## Arquitectura

```text
pino logger
  |-- stdout (pretty o JSON)
  `-- DashboardStream -> LogBuffer (500 entradas) -> GET /api/logs

Metrics (en memoria)
  |-- counters / gauges / histograms
  |-- snapshot JSON -> GET /api/metrics
  `-- Prometheus -> GET /metrics (loopback o token)

HealthService
  |-- database, gateway, budget
  |-- GET /health (completo)
  `-- webhook de alerta (KARAKORD_ALERT_WEBHOOK)

CostService
  |-- cost_ledger (tokens in/out, coste)
  |-- presupuesto diario
  `-- overview y /api/metrics

Backups
  |-- backupDatabase() -> data/backups/karakord-<fecha>.db
  `-- retención KARAKORD_BACKUP_KEEP
```

## Archivos clave

| Archivo | Responsabilidad |
| --- | --- |
| `src/logger.ts` | pino, `LogBuffer` de 500 entradas y stream al dashboard |
| `src/observability/metrics.ts` | Counters, gauges, histograms, Prometheus |
| `src/observability/health.ts` | Checks y alerta por webhook |
| `src/observability/cost.ts` | Tokens, coste y presupuesto |
| `src/observability/backup.ts` | Backup y poda de copias |
| `src/dashboard/server.ts` | `/health`, `/healthz`, `/metrics`, `/api/logs`, `/api/metrics`, `/api/audit` |
| `scripts/backup.ts` | Backup manual |
| `scripts/load.ts` / `scripts/soak.ts` | Carga y resistencia |

## Flujos

- **Petición:** handler → contador/histograma → respuesta; el dashboard agrega
  latencia, decisiones y coste.
- **Health:** cada 5 min se ejecutan database/gateway/budget/discord; si falla,
  se emite una alerta con cooldown.
- **Backup:** job diario o `npm run backup` → `db.backup()` → poda por retención.
- **Diagnóstico:** logs del buffer + auditoría + snapshot de métricas.

## Logs

- Nivel por `LOG_LEVEL` (`trace`, `debug`, `info`, `warn`, `error`, `fatal`).
- `LOG_PRETTY=true` imprime líneas legibles; `false` emite JSON.
- `LogBuffer` guarda las últimas 500 entradas para **Logs** del dashboard.
- Los logs deben incluir IDs y contexto, nunca tokens, cookies, API keys ni
  contenido privado completo.
- Errores de Discord, IA, jobs, voz y capacidades se registran con `err`.
- El logger tiene un stream propio; no agregues `console.log` en producción.

## Métricas

`Metrics` mantiene contadores/gauges/histogramas en memoria:

- Counters: `karakord_responses_total`, `karakord_decisions_total`,
  `karakord_brain_errors_total`, `karakord_send_errors_total`,
  `karakord_jobs_total`, `karakord_voice_*`, `karakord_cost_cents_total`,
  `karakord_process_errors_total` (rechazos/excepciones no controladas),
  `karakord_image_retry_total` (reintento acotado del aviso de dibujo).
- Histograms: `karakord_response_latency_ms`, `karakord_brain_first_token_ms`,
  `karakord_job_duration_ms`, `karakord_voice_ttfa_ms`, `karakord_stt_latency_ms`.
- Gauges: `karakord_health`, `karakord_uptime_seconds` (expuesto en Prometheus).

Prometheus no añade `_total` si el contador ya termina así. La etiqueta
`route` de `karakord_http_duration_ms` usa la ruta registrada o `unmatched`
para 404: nunca la URL cruda. Cada métrica tiene un tope de series (100 por
defecto); las etiquetas nuevas que lo superan se agrupan en `other="true"`.

`GET /metrics` devuelve formato Prometheus 0.0.4. Solo se permite desde loopback
o con `Authorization: Bearer <METRICS_TOKEN>`. El dashboard muestra un snapshot
JSON en `GET /api/metrics` (admin).

La cardinalidad importa: no agregues etiquetas con IDs únicos (usuarios,
mensajes) ni texto libre. Usa guild/canal solo cuando sea necesario y acotado.

## Healthchecks

`GET /health`:

- `database`: `memory.stats()` funciona.
- `gateway`: `brain.health()` responde.
- `budget`: el gasto no superó el presupuesto diario.
- `discord`: cliente listo. Sin token configurado (modo configuración) cuenta
  como sano; con token y sin conexión, degrada.
- Devuelve 200 si todo está bien, 503 si algo falla.
- Si falla, envía un webhook (`KARAKORD_ALERT_WEBHOOK`) con cooldown de 10 min.

`GET /healthz`:

- Liveness para Docker: base de datos y uptime.
- Si el proceso tiene cliente de Discord y hay token configurado, exige
  `client.isReady()`; sin token responde 200 (`discord.status=unconfigured`)
  para no reiniciar el contenedor en bucle durante la configuración.
- Es el usado por Docker `HEALTHCHECK`.
- No consulta el proveedor de IA para no bloquear el arranque.

`GET /version`: nombre, versión, uptime y versión de Node.

## Coste

`CostService`:

- Estima tokens si el proveedor no devuelve `usage` (`chars/4`).
- Calcula centavos con `budget.costInputPerMTok` y `costOutputPerMTok`.
- Registra `cost_ledger` por canal y tipo (`reply`, `judge`, `agent.plan`,
  `summary`, `playground`, etc.).
- `budgetExceeded()` bloquea cuando el gasto del día alcanza `dailyCents`.
- `snapshot()` devuelve gasto, presupuesto, restante y coste por canal.
- El dashboard muestra el coste del día y por canal; `/health` lo incluye.

## Backups

- `backupDatabase(db, dir, keep)` usa `db.backup()` (consistente con WAL) y
  poda las copias más antiguas.
- Los backups viven en `KARAKORD_BACKUP_DIR` (`./data/backups`).
- Retención: `KARAKORD_BACKUP_KEEP` (7 por defecto).
- Backup automático diario a las 03:00 (zona del bot); manual con
  `npm run backup`.
- Antes de una migración, `Db` crea `pre-migration-vN-<timestamp>.bak`.
- Guarda una copia fuera de la máquina. Un backup en el mismo disco no protege
  de pérdida total.

## Invariantes

- **Los logs no contienen secretos.**
- **Las métricas no crecen sin límite**: los histogramas guardan hasta 5.000
  valores y cada métrica acota sus series (exceso → `other="true"`).
- **`/metrics` no es público.**
- **`/healthz` no depende de la IA** para no reiniciar el contenedor por un
  proveedor lento. Sin token de Discord (modo configuración) es sano.
- **El backup es consistente** y la retención nunca borra la copia recién
  creada (con `keep=0` conserva al menos la última).
- **El presupuesto se evalúa por día y por zona del bot.**
- **Una alerta no se repite cada minuto** (cooldown).

## Comandos de verificación

```bash
npm run typecheck
npx vitest run test/observability.test.ts test/config.test.ts
npm run backup
curl -s http://127.0.0.1:8787/healthz
curl -s http://127.0.0.1:8787/health
```

Para carga:

```bash
npm run load -- --seconds 10 --rate 100
npm run soak -- --seconds 300 --rate 100
```

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Logs con tokens | redacción y revisión de campos |
| Métricas con cardinalidad alta | etiquetas acotadas |
| `/metrics` expuesto | loopback o token |
| Health falso positivo/negativo | checks separados; liveness no depende de IA |
| Backup en el mismo disco | copia externa |
| Coste silencioso | ledger, presupuesto y overview |
| Pérdida de logs al reiniciar | buffer en memoria; para retención usa el stdout del servicio |

## Convenciones

- Loguea con contexto estructurado (`{ err, channelId, jobId }`), no con strings
  concatenados.
- No uses `console.log` salvo en scripts CLI.
- Agrega un counter/histograma cuando introduces una operación nueva relevante.
- Si agregas una métrica, documenta su nombre y etiquetas aquí.
- Un healthcheck nuevo debe ser rápido, sin side effects y con timeout.
- No bajes `LOG_LEVEL` a `debug` permanente en producción sin rotación.
