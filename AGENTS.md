# AGENTS.md — guía maestra para agentes y colaboradores

> Punto de entrada para trabajar en KaraKord con uno o varios agentes.
> Documentación de apoyo: [`README.md`](README.md), [`docs/ARQUITECTURA.md`](docs/ARQUITECTURA.md),
> [`CONTRIBUTING.md`](CONTRIBUTING.md) y [`SECURITY.md`](SECURITY.md).

## 1. Propósito

KaraKord es un bot de Discord autocontenido (Node 22 + TypeScript ESM + SQLite)
con memoria, participación contextual, agente con herramientas, voz y un
dashboard Fastify. Este archivo define **cómo se trabaja** en el repositorio:
reglas globales, mapa de agentes, comandos de verificación, estilo y el modelo
**Maestro/Esclavo** para cambios en paralelo sin pisarse.

La documentación detallada por área vive en [`docs/agents/`](docs/agents/).

## 2. Reglas globales

1. **El código es la fuente de verdad.** No inventes archivos, rutas, endpoints,
   variables ni herramientas. Si un documento y el código difieren, gana el
   código y hay que corregir el documento.
2. **Nada de datos privados en el repo.** Sin tokens, IDs de Discord reales,
   nombres de personas reales, capturas con datos, `.env`, `data/` ni `*.db`.
   Usa marcadores: `<guild-id>`, `<channel-id>`, `<user-id>`, `<token>`.
3. **Un cambio, una intención.** No reformatees archivos ajenos ni mezcles
   refactors con features. Sigue el estilo del archivo que tocas.
4. **Todo cambio de comportamiento lleva prueba.** Si no puedes probarlo,
   explica por qué y qué verificación manual hiciste.
5. **No rompas contratos públicos.** Endpoints del dashboard, esquema de
   settings, nombres de herramientas del agente y tablas de SQLite tienen
   consumidores. Si cambias uno, migra y documenta.
6. **Seguridad por defecto.** Dashboard en loopback, allowlists, consentimiento,
   secretos cifrados y presupuesto. No agregues atajos que los salten.
7. **Documentación en español claro.** Nombres de código, rutas y APIs se
   mantienen en su idioma original.
8. **No borres trabajo ajeno.** Antes de editar, revisa `git status` y el diff.
   No uses `git reset --hard`, `git clean -fd`, `git checkout -- .` ni fuerces
   push sin autorización del Maestro.

## 3. Modelo Maestro/Esclavo

Para trabajar con varios agentes en paralelo se usa una jerarquía explícita.
El objetivo es que cada archivo tenga **un solo escritor** en cada momento.

### Maestro (orquestador)

- Define el objetivo, el alcance y los archivos de cada tarea.
- Asigna un **dueño de path** por agente: `src/memory/**`, `dashboard/**`,
  `docs/agents/**`, etc.
- Integra los cambios, resuelve conflictos y ejecuta la verificación completa.
- Es el único que puede tocar `package.json`, `package-lock.json`, migraciones
  compartidas o contratos transversales, salvo delegación explícita.
- Decide cuándo un esclavo debe parar, reasignar o reportar un bloqueo.
- No pide a dos esclavos que editen el mismo archivo “porque son cambios
  pequeños”: eso produce conflictos y pérdida de trabajo.

### Esclavo (ejecutor de alcance)

- Lee `AGENTS.md` y el documento de su área antes de escribir.
- Declara al Maestro **qué archivos piensa tocar** y respeta ese alcance.
- No modifica archivos de otras áreas, ni “de paso” mejora código ajeno.
- Trabaja en rama o worktree si el Maestro lo indica; no comparte el índice de
  git con otro esclavo.
- Verifica su parte con pruebas focalizadas y entrega:
  1. lista de archivos creados/modificados;
  2. resumen de decisiones;
  3. comandos ejecutados y resultado;
  4. riesgos o pendientes.
- Si encuentra un conflicto de contrato, se detiene y lo escala; no improvisa
  una API nueva ni cambia el esquema por su cuenta.

### Flujo recomendado

1. El Maestro escribe el objetivo y el mapa de paths.
2. Cada esclavo trabaja en su rama/worktree con paths disjuntos.
3. El esclavo ejecuta pruebas focalizadas (`npx vitest run test/<area>.test.ts`,
   `npm run typecheck`).
4. El Maestro revisa diffs, integra en orden y ejecuta la verificación completa.
5. Si dos cambios se cruzan, el Maestro decide el orden y pide al esclavo
   correspondiente el ajuste; nunca se deja un conflicto “para después”.

### Reglas de paralelismo

- **Paths disjuntos.** `src/`, `dashboard/`, `docs/` y `test/` pueden ir en
  paralelo solo si no comparten archivos.
- **No ejecutar `npm ci` en paralelo.** Borra y reinstala `node_modules`; puede
  romper a otros agentes. `npm run verify` lo incluye: reservalo para el cierre.
- **No editar `package-lock.json` a mano.** Si dos ramas agregan dependencias,
  el Maestro regenera el lock una sola vez.
- **Pruebas focalizadas durante el trabajo; suite completa al integrar.**
- **Comunicación breve y accionable:** archivo, cambio, verificación, bloqueo.
- **Sin `git push --force`, sin reescribir historia compartida.**

## 4. Mapa de agentes

| Área | Documento | Alcance principal |
| --- | --- | --- |
| Núcleo del bot | [`docs/agents/core-bot.md`](docs/agents/core-bot.md) | Eventos de Discord, handlers, participación, responder, ráfagas |
| Conversación | [`docs/agents/conversation.md`](docs/agents/conversation.md) | Contexto, prompts, estilo humano, menciones, voz en texto |
| Memoria | [`docs/agents/memory.md`](docs/agents/memory.md) | SQLite, hechos, personas, recall, resúmenes, retención, consentimiento |
| Social y humano | [`docs/agents/social-human.md`](docs/agents/social-human.md) | Estado humano, iniciativa, ánimo, relaciones, catch-up, percepción |
| Voz | [`docs/agents/voice.md`](docs/agents/voice.md) | TTS/STT, manager, turnos, música, puente MD→VC |
| Herramientas del agente | [`docs/agents/agent-tools.md`](docs/agents/agent-tools.md) | Function calling, catálogo, límites, DM, imágenes |
| Imágenes | [`docs/agents/images.md`](docs/agents/images.md) | Generación, ComfyUI, entrega, galería y límites por servidor |
| Dashboard | [`docs/agents/dashboard.md`](docs/agents/dashboard.md) | Fastify, auth, sesiones, CSRF, 2FA, endpoints, UI y temas |
| Seguridad | [`docs/agents/security.md`](docs/agents/security.md) | Secretos, cookies, CSRF, rate limit, allowlists, auditoría, headers |
| Settings | [`docs/agents/settings.md`](docs/agents/settings.md) | Esquema zod, migraciones, precedencia env/DB, dashboard |
| Scheduler | [`docs/agents/scheduler.md`](docs/agents/scheduler.md) | Recordatorios, iniciativas, jobs, timezone |
| Capacidades | [`docs/agents/capabilities.md`](docs/agents/capabilities.md) | Manifiestos, sandbox, propuestas, aprobación |
| Observabilidad | [`docs/agents/observability.md`](docs/agents/observability.md) | Logs, métricas, health, backup, coste |
| Testing | [`docs/agents/testing.md`](docs/agents/testing.md) | Vitest, helpers, fake gateway, smoke, typecheck, build, verify |
| Despliegue | [`docs/agents/deployment.md`](docs/agents/deployment.md) | Docker, systemd, env, backups, actualización |
| Contenido y privacidad | [`docs/agents/content-and-privacy.md`](docs/agents/content-and-privacy.md) | Sin datos reales, identidad configurable, checklist de publicación |

## 5. Estructura del repositorio

```text
AGENTS.md              este archivo
README.md              presentación y uso
CONTRIBUTING.md        reglas de contribución
SECURITY.md            política de reporte de vulnerabilidades
docs/                  arquitectura, API, voz, seguridad, deploy, roadmap
docs/agents/           documentación operativa por área
src/                   bot, dashboard, memoria, voz, scheduler y utilidades
dashboard/             SPA sin build (HTML, CSS, JS, tema)
test/                  suite de vitest y helpers
scripts/               smoke, verify, backup, reindex, carga, soak
deploy/                systemd, SearXNG, Sherpa, Supertonic, Vosk
prompts/               plantilla de persona y directivas
data/                  runtime local (ignorado por git)
```

## 6. Comandos

| Comando | Uso | Notas |
| --- | --- | --- |
| `npm run dev` | Desarrollo con recarga | Requiere `.env` |
| `npm run typecheck` | TypeScript estricto sin emitir | Rápido, úsalo siempre |
| `npm test` | Suite completa de vitest | Segura, no usa Discord real |
| `npm run build` | Compila a `dist/` | Verifica el arranque de producción |
| `npm run smoke` | Humo con gateway falso | No requiere token ni Discord |
| `npm run eval:memory` | Evaluación de recall | Falla si la precisión baja de 80% |
| `npm run voice:check` | Diagnóstico de TTS/STT/ffmpeg | Falla si la voz está activa y falta algo |
| `npm run dashboard:preview` | Dashboard con datos falsos | No toca la base real |
| `npm run backup` | Copia consistente de SQLite | Aplica retención `KARAKORD_BACKUP_KEEP` |
| `npm run reindex` | Recalcula embeddings de hechos | Tras cambiar modelo/dimensión |
| `npm run reindex:embeddings` | Rellena embeddings faltantes | Mensajes, hechos y episodios |
| `npm run load -- --seconds 10 --rate 100` | Carga corta | Solo SQLite + FakeBrain |
| `npm run soak -- --seconds 86400` | Soak largo | Para VPS de prueba |
| `npm run verify` | Verificación completa | Ejecuta `npm ci`; no en paralelo |

## 7. Estilo de código y documentación

- TypeScript estricto, ESM, Node 22+, sin `any` innecesario.
- Nombres existentes: `camelCase` en código, `kebab-case` en docs y scripts,
  tablas y columnas SQLite en `snake_case`.
- Comentarios breves y en el idioma del archivo; los textos de UI van en español.
- Funciones puras para reglas de decisión (participación, ritmo, turnos); efectos
  (Discord, SQLite, red) en adaptadores.
- Errores explícitos; nunca silencies un fallo sin log ni métrica.
- En documentación: propósito, arquitectura, archivos, flujos, invariantes,
  verificación, riesgos y convenciones. Enlaza rutas reales, no copies bloques
  largos de código.
- No inventes cifras de tests ni latencias. Si cambian, mide o elimina el dato.

## 8. Seguridad y datos

- El dashboard escucha en `127.0.0.1:8787` por defecto. No lo expongas sin TLS,
  proxy inverso y autenticación.
- Los secretos se cifran con AES-256-GCM en SQLite; la clave vive fuera de la
  base (`KARAKORD_SECRET_KEY` o `data/secret.key` con permisos `0600`).
- Usa allowlists de guilds y DMs. Owners/admins son la única excepción.
- El agente no debe publicar datos privados de MD en canales ni en voz.
- No registres tokens, API keys, cookies, contenido privado ni IDs completos en
  logs o documentación.
- Respeta el consentimiento de memoria, DM, iniciativa y voz. Si el usuario dice
  “no guardes” u “olvida esto”, la memoria debe dejar de exponerlo.
- Antes de commitear: `git diff --check`, revisa que no aparezcan `.env`,
  `data/`, `*.db`, tokens ni nombres reales.

## 9. Definición de terminado

- [ ] El cambio está en el path asignado y no toca áreas ajenas.
- [ ] `npm run typecheck` pasa.
- [ ] Las pruebas del área pasan; si aplica, la suite completa también.
- [ ] `npm run build` pasa si se tocó `src/` o `dashboard/`.
- [ ] No hay secretos, IDs reales ni datos privados en el diff.
- [ ] La documentación del área se actualizó si cambió un contrato.
- [ ] El reporte incluye archivos, resumen, comandos y riesgos.
