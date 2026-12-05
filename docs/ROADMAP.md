# Estado y próximos pasos

## Implementado

- Identidad configurable (nombre, apodo, tono, system prompt).
- Conexiones de Discord e IA configurables desde el dashboard, con secretos
  cifrados.
- Proveedores: OpenClaw, OpenAI-compatible y Anthropic.
- Whitelist de guilds, whitelist de DMs y admins/owners de Discord.
- Dashboard con auth, roles, CSRF, 2FA TOTP, IP allowlist, sesiones y auditoría.
- Participación, memoria SQLite con recall híbrido, presencia social, voz,
  scheduler, capacidades con sandbox y observabilidad.
- Docker, systemd, backups, healthchecks, runbook y verificación reproducible.

## Humanización

El análisis completo, las brechas frente a una persona real y el plan por fases
viven en [PLAN_HUMANIZACION.md](PLAN_HUMANIZACION.md). Estado:

- [x] Fase 0 — Sentidos: intents, handlers de edición/borrado/miembros/
      reacciones/typing, contexto enriquecido y catch-up tras reinicio.
- [x] Fase 1 — Ritmo: delays variables, typing por tramos, ráfagas, respuestas
      diferidas y media-only. El motor incluye flags de doble mensaje y
      autocorrección para futuras iteraciones.
- [x] Fase 2 — Relaciones: perfiles, consentimiento, compromisos, temas
      abiertos, calidez y feedback.
- [x] Fase 3 — Iniciativa: seguimientos, bienvenidas, cumpleaños, eventos y
      DMs con opt-in.
- [x] Fase 4 — Acciones Discord: hilos, pins, encuestas nativas, reenvíos,
      invitaciones, adjuntos y lectura segura de enlaces. La IA decide por
      lenguaje natural; no hay slash commands. También se pueden pedir acciones
      explícitas como «reenvía esto a #general», «crea una invitación» o
      «encuesta: pregunta | opción 1 | opción 2».
- [x] Fase 5 — Voz: auto-join con consentimiento, seguimiento, música local,
      soundboard y prosodia.
- [~] Fase 6 — Aprendizaje: feedback e historial de iniciativa ya existen;
      faltan métricas históricas, autocrítica diaria y A/B en dashboard.
- [x] Visión real de stickers, emojis personalizados, GIFs y reenviados.
- [x] GIFs sin API key con biblioteca local y Openverse; memes con memegen
      local/remoto.
- [x] Dos cerebros: juez de participación separado del cerebro que responde,
      configurable desde Conexiones.
- [x] Agente autónomo con herramientas, curiosidad, conversaciones iniciadas y
      seguimientos programados por el propio agente, sin intervalos fijos.
- [x] Búsqueda web con SearXNG (open source y autoalojable): herramienta
      `web_search`, directiva interna para el respondedor y perfil opcional de
      Docker Compose.
- [x] Voz como herramientas reales: `voice_join`, `voice_speak`, `voice_listen`,
      `voice_leave`, `voice_play`, `voice_soundboard` y `voice_status`, con
      Piper + whisper.cpp locales y diagnóstico `npm run voice:check`.

## Pendiente de credenciales / VPS

- [ ] Probar con un guild real y un proveedor de IA real.
- [ ] Medir p95 real y coste diario.
- [ ] Configurar TTS/STT y probar audio en llamada.
- [ ] Ejecutar soak de 24 h (`npm run soak -- --seconds 86400`).
- [ ] Desplegar con systemd/Docker y backups externos.
- [ ] Implementar cliente MCP para integrar herramientas externas (Oddyseus u
      otras) como capacidades aprobadas.
- [ ] Evaluación de memoria con un set etiquetado por humanos.
- [ ] Endurecer el sandbox de capacidades (contenedor/namespace).

## Deuda consciente

- La extracción de hechos es por reglas.
- El embedding local es hashing; se puede conectar un endpoint real.
- La UI no se probó en navegador real en este entorno.
- El sandbox no es una frontera perfecta para código hostil.
- El username de Discord se cambia desde el dashboard (rate limit) o en
  Developer Portal.
