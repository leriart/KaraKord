# Documentación de KaraKord

Este directorio reúne la documentación de arquitectura, operación y desarrollo.
El README principal orienta; aquí está el detalle.

## Documentación general

| Documento o recurso | Contenido |
| --- | --- |
| [`ARQUITECTURA.md`](ARQUITECTURA.md) | Arquitectura, flujo de un mensaje, módulos, proveedores de IA, sesiones y seguridad. |
| [`API.md`](API.md) | Referencia de la API del dashboard: autenticación, endpoints y códigos de respuesta. |
| [`DEPLOY.md`](DEPLOY.md) | Despliegue en VPS con systemd o Docker, SearXNG, voz, secretos y backups. |
| [`RUNBOOK.md`](RUNBOOK.md) | Runbook de incidentes: arranque, Discord, dashboard, base y voz. |
| [`SEGURIDAD.md`](SEGURIDAD.md) | Modelo de amenazas, controles, secretos y buenas prácticas de operación. |
| [`VOZ.md`](VOZ.md) | Guía del stack de voz open source: Piper, whisper.cpp, Sherpa, Vosk y ffmpeg. |
| [`GIFS.md`](GIFS.md) | Fuentes de GIFs y memes, Openverse, memegen.link, caché y licencias. |
| [`ROADMAP.md`](ROADMAP.md) | Estado de lo implementado y próximos pasos del proyecto. |
| [`PLAN_HUMANIZACION.md`](PLAN_HUMANIZACION.md) | Auditoría y plan para que el bot se comporte como una persona más del servidor. |
| [`assets/`](assets/) | Recursos gráficos del repositorio, como el banner del README. |
| [`REPLICATE.md`](REPLICATE.md) | Catálogo de modelos de imagen de Replicate, recomendados, caché y respuesta del panel. |

## Documentación por área

| Documento | Contenido |
| --- | --- |
| [`agents/core-bot.md`](agents/core-bot.md) | Eventos de Discord, filtros, acceso, ráfagas, juez de participación y entrega. |
| [`agents/conversation.md`](agents/conversation.md) | Contexto, prompts, estilo humano, menciones y voz en texto. |
| [`agents/memory.md`](agents/memory.md) | SQLite, hechos, personas, recall, resúmenes, retención y consentimiento. |
| [`agents/social-human.md`](agents/social-human.md) | Estado humano, iniciativa, ánimo, relaciones, catch-up y percepción. |
| [`agents/voice.md`](agents/voice.md) | TTS, STT, manager de voz, turnos, música y puente de MD al canal de voz. |
| [`agents/agent-tools.md`](agents/agent-tools.md) | Catálogo de herramientas, function calling, límites, DM e imágenes. |
| [`agents/images.md`](agents/images.md) | Generación de imágenes, ComfyUI, entrega, galería y límites por servidor. |
| [`agents/dashboard.md`](agents/dashboard.md) | Fastify, autenticación, sesiones, CSRF, 2FA, endpoints y SPA. |
| [`agents/security.md`](agents/security.md) | Secretos, cookies, CSRF, rate limit, allowlists, auditoría y cabeceras. |
| [`agents/settings.md`](agents/settings.md) | Esquema zod, migraciones, precedencia entre entorno y panel. |
| [`agents/scheduler.md`](agents/scheduler.md) | Recordatorios, iniciativas, jobs persistentes y zonas horarias. |
| [`agents/capabilities.md`](agents/capabilities.md) | Manifiestos, sandbox, propuestas y aprobación de capacidades. |
| [`agents/observability.md`](agents/observability.md) | Logs, métricas, healthchecks, backups y control de coste. |
| [`agents/testing.md`](agents/testing.md) | Vitest, helpers, gateway falso, smoke, typecheck, build y verify. |
| [`agents/deployment.md`](agents/deployment.md) | Docker, systemd, variables de entorno, backups y actualización. |
| [`agents/content-and-privacy.md`](agents/content-and-privacy.md) | Reglas para no incluir datos privados e identidad configurable. |

## Por dónde empezar

- Para instalar y arrancar: [`../README.md`](../README.md).
- Para entender el diseño: [`ARQUITECTURA.md`](ARQUITECTURA.md).
- Para operar en producción: [`DEPLOY.md`](DEPLOY.md) y [`RUNBOOK.md`](RUNBOOK.md).
- Para contribuir: [`../CONTRIBUTING.md`](../CONTRIBUTING.md) y
  [`../AGENTS.md`](../AGENTS.md).
