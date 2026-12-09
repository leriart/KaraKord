# Agente de testing

> Propósito: explicar cómo se prueba KaraKord sin Discord ni proveedores reales,
> qué helpers existen y qué comandos debe ejecutar un agente antes de entregar.

## Propósito

La suite debe ser rápida, determinista y segura: nada de tokens reales, ni
mensajes a Discord, ni llamadas a una IA de pago. Vitest corre con SQLite
temporal, dobles de Discord y un gateway HTTP falso. `npm run smoke` valida el
flujo completo con esos dobles.

## Arquitectura de pruebas

```text
test/
  setup.ts                 LOG_LEVEL=silent, LOG_PRETTY=false
  helpers/
    env.ts                 createTestEnv() -> DB, MemoryStore, SocialMemory, Settings
    fakeBrain.ts           FakeBrain: respuestas, tool calls, errores
    fakeDiscord.ts         createFakeMessage() con envíos/reacciones/threads
    fakeGateway.ts         startFakeGateway() HTTP real en 127.0.0.1:0
  *.test.ts                unitarios e integración por área
  fixtures/memory-eval.ts  set etiquetado para eval de recall

vitest.config.ts
  include: test/**/*.test.ts
  pool: forks
  setupFiles: test/setup.ts
  testTimeout/hookTimeout: 20 s
```

## Archivos clave y helpers

| Archivo | Uso |
| --- | --- |
| `test/helpers/env.ts` | Entorno aislado con DB temporal y settings reales |
| `test/helpers/fakeBrain.ts` | `FakeBrain` con respuestas preparadas y errores |
| `test/helpers/fakeDiscord.ts` | Mensaje falso, cliente mínimo, envíos capturados |
| `test/helpers/fakeGateway.ts` | Gateway HTTP con `/health` y `/v1/chat/completions` |
| `test/fixtures/memory-eval.ts` | Personas, hechos y 50 preguntas de evaluación |
| `test/setup.ts` | Silencia logs de prueba |

`createTestEnv()`:

- crea un directorio temporal;
- carga `.env` de test con token/API key ficticios y `NODE_ENV=test`;
- abre SQLite temporal, `MemoryStore`, `SocialMemory` y `SettingsService`;
- `cleanup()` cierra la DB.

`FakeBrain`:

- `text` es la respuesta por defecto;
- `replies` se consumen en orden;
- `calls` registra las peticiones;
- `error` simula un fallo;
- `stream()` emite el texto como token.

`createFakeMessage()`:

- captura `sent`, `reactions`, `deletes`, `forwarded`, `pins`, `unpins`,
  `invites` y `threadCreated`;
- simula autor, guild, canal, DM, menciones y referencias;
- no simula la red de Discord.

`startFakeGateway()`:

- levanta un servidor HTTP real en un puerto efímero;
- responde `/health` y `/v1/chat/completions` (y 404 para Anthropic sin handler);
- permite `respondJson()` y `respondSse()` (con `broken` y `delayMs`);
- guarda `calls` con headers y body para asserts.

## Flujos

- **Unitario:** `createTestEnv()` → servicio real → assert en DB/mensajes.
- **HTTP:** `startFakeGateway()` + `FakeBrain` → cliente → assert de llamadas.
- **Smoke:** mensaje falso → juez → respuesta → recall inyectado.
- **Verify:** `npm ci` → typecheck → tests → build → audit → smoke → eval →
  carga corta.

## Comandos de verificación

| Comando | Qué valida |
| --- | --- |
| `npm run typecheck` | Tipos estrictos, sin emitir |
| `npm test` | Suite completa de vitest |
| `npm run test:watch` | Modo watch para desarrollo |
| `npm run build` | Compilación real a `dist/` |
| `npm run smoke` | Flujo mensaje → juez → respuesta → recall con gateway falso |
| `npm run eval:memory` | Recall con 50 preguntas; falla si <80% |
| `npm run voice:check` | Binarios/modelos de voz |
| `npm run dashboard:preview` | UI con datos falsos |
| `npm run load -- --seconds 10 --rate 100` | Latencia y errores bajo carga |
| `npm run soak -- --seconds 86400` | Resistencia y memoria |
| `npm run verify` | Pipeline completo (incluye `npm ci`) |

`npm run verify` ejecuta: `npm ci`, `typecheck`, `test`, `build`,
`node --check dashboard/app.js`, `node --check dashboard/theme.js`, `npm audit --audit-level=high`, `smoke`,
`eval:memory` y una carga corta. **No lo ejecutes en paralelo con otros agentes**
porque `npm ci` reinstala `node_modules`.

## Cómo escribir una prueba

1. Usa `createTestEnv()` para servicios reales con DB temporal.
2. Usa `FakeBrain` en lugar de un proveedor; ajusta `replies` para juez y
   respuesta.
3. Usa `createFakeMessage()` para handlers y `startFakeGateway()` para clientes
   HTTP.
4. Prueba el comportamiento observable: mensajes enviados, filas en DB,
   auditoría, métricas.
5. Inyecta `now` cuando el tiempo importe; no dependas de `Date.now()` real.
6. Limpia con `env.cleanup()` en `afterEach`/`afterAll`.
7. No uses sleeps largos; si necesitas timers, usa `vi.useFakeTimers()` o
   funciones puras con reloj inyectado.

Convenciones:

- Un archivo por área (`test/memory.test.ts`, `test/voice.test.ts`, etc.).
- Nombres de test en español, claros y orientados a comportamiento.
- Un test no debe depender del orden de otro.
- No compartas una DB entre tests; cada uno crea su entorno.
- Para un bug, agrega primero el test que falla y luego el arreglo.

## Qué cubre la suite

- Configuración, identidad, idioma y formato.
- Participación, handlers, ráfagas, menciones y responder.
- Memoria, hechos, recall, higiene, contexto personal y evaluación.
- Agente, herramientas, DM, medios, GIFs, memes, stickers.
- Voz: manager, turnos, timeline, STT streaming, DM bridge, barge-in.
- Dashboard: auth, CSRF, 2FA, roles, headers, estáticos, galería.
- Seguridad: scrypt, sesiones, secretos, TOTP, whitelists.
- Scheduler, capacidades, observabilidad y privacidad.

No confíes en un número fijo de tests: cambia con el desarrollo. Ejecuta la
suite y reporta el resultado real.

## Invariantes

- **Ninguna prueba usa un token real.**
- **Ninguna prueba habla con Discord.**
- **Ninguna prueba llama a una IA de pago.**
- **Cada test tiene su propia DB temporal.**
- **Los logs de test están silenciados** (`test/setup.ts`).
- **Los tests no dependen de la hora del sistema** cuando pueden inyectarla.
- **`npm run verify` es el cierre del Maestro**, no una herramienta de trabajo
  paralelo.

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Tests frágiles por tiempo | reloj inyectado / fake timers |
| DB compartida | `createTestEnv()` por test |
| Fuga de red | fake gateway y dobles |
| Suite lenta | forks y pruebas focalizadas |
| `npm ci` rompe a otros agentes | reservar verify para el final |
| Falso verde | `build` + smoke + eval, no solo unitarios |

## Convenciones

- No agregues dependencias de testing sin justificarlo.
- No mockees `MemoryStore` si puedes usar SQLite temporal: probar la query real
  vale más.
- Si un test necesita un proveedor, usa `FakeBrain` o `startFakeGateway`.
- Actualiza `test/fixtures/memory-eval.ts` si cambias el modelo de recall, y
  mantén el umbral de 80%.
- Si un test es lento (>2 s), mide y explica por qué; no lo marques como skip
  sin un issue.
