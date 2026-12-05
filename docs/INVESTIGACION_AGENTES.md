# Investigación de agentes

Fecha: 2026-12-03. Objetivo: extraer patrones útiles para KaraKord sin copiar
código ni acoplar el producto a un proveedor.

## OpenCode

Fuente: <https://opencode.ai/docs/agents/>, <https://opencode.ai/docs/permissions/>,
<https://opencode.ai/docs/mcp-servers/>.

### Qué hace bien

- **Agentes declarativos**: prompt, modelo, permisos y modo (`primary`,
  `subagent`, `all`) en un solo perfil.
- **Permisos por reglas ordenadas**: `allow` / `ask` / `deny`, con “la última
  regla que coincide gana”; se aplican a shell, edición, reads, subagentes,
  skills, web y MCP.
- **Aprobaciones humanas** para acciones sensibles, con “una vez”, “siempre” y
  “rechazar”.
- **MCP** local/remoto como fuente de herramientas, con permisos por servidor.
- **Sesiones separadas** para subagentes y contexto fresco.

### Qué adoptamos

- Roles y permisos explícitos en el dashboard (`owner`, `admin`).
- Aprobación humana de capacidades antes de exponerlas.
- Permisos declarados por capacidad y riesgo (`read-only`, `write`,
  `dangerous`).
- Auditoría de cada ejecución.
- Aislamiento de sesiones por canal/DM/voz/playground.

### Qué no adoptamos

- Copiar el formato de agentes Markdown: KaraKord no necesita un orquestador de
  agentes de código; su unidad es una capacidad y una sesión de chat.

## OpenClaw

Fuentes: <https://docs.openclaw.ai/>, <https://docs.openclaw.ai/architecture>,
<https://docs.openclaw.ai/gateway/protocol/>.

### Qué hace bien

- **Gateway único** para sesiones, canales, herramientas y eventos.
- **Multi-canal**: Discord, Telegram, Slack, WhatsApp, etc.
- **Multi-agente** con sesiones aisladas por agente/workspace.
- **HTTP OpenAI-compatible**: `/v1/models`, `/v1/embeddings`,
  `/v1/chat/completions`, `/v1/responses`, `/tools/invoke`.
- **Loopback por defecto**, auth obligatoria, pairing de dispositivos y
  aprobaciones.
- **Ciclo de agente** con streaming de deltas, tool calls y uso de tokens.
- **Automatización** con cron, hooks y webhooks.

### Qué adoptamos

- Compatibilidad con el gateway OpenClaw como proveedor (`AI_PROVIDER=openclaw`)
  y sus cabeceras de sesión.
- Sesiones estables por canal, DM, voz y playground.
- Streaming SSE, reintentos y timeout.
- Healthcheck del gateway.
- Loopback por defecto y secretos fuera del código.

### Qué no adoptamos

- Convertir KaraKord en un gateway multi-canal: el producto es la superficie de
  Discord. OpenClaw sigue siendo un backend posible, no una dependencia
  obligatoria.

## Oddyseus / Odysseus

Fuentes: <https://github.com/odysseus-dev/odysseus>,
<https://odysseus-dev.github.io/odysseus/>.

### Qué es

Workspace de IA autoalojado (Python/FastAPI, AGPL-3.0): chat, agentes
autónomos, herramientas (bash, archivos, web, memoria), MCP, cookbook de
modelos, email, deep research, memoria y skills auto-evolutivas.

### Qué adoptamos

- La idea de **skills/capacidades auto-evolutivas con aprobación humana**, ya
  implementada como registro de capacidades con manifiesto, sandbox y rollback.
- MCP como vía de integración futura.

### Qué no adoptamos

- Su código (AGPL) dentro del núcleo. Se integra como servicio externo aislado
  (`src/integrations/oddyseus/`), preferentemente por MCP/HTTP.
- Su dashboard completo: KaraKord tiene su propio dashboard y su propio modelo
  de acceso.

## Decisiones de producto derivadas

1. **Proveedor de IA intercambiable** desde el dashboard: OpenClaw,
   OpenAI-compatible o Anthropic.
2. **Secretos cifrados** en reposo; el dashboard nunca los devuelve.
3. **Whitelists** de guilds, DMs y administradores de Discord.
4. **Roles y sesiones** con CSRF, 2FA TOTP, IP allowlist y auditoría.
5. **Capacidades** con permisos, riesgo, aprobación, sandbox y rollback.
6. **Observabilidad** de coste, latencia, salud y errores.
7. **VPS-first**: loopback, túnel, backups, migraciones y runbook.

## Fuentes

- OpenCode Agents: <https://opencode.ai/docs/agents/>
- OpenCode Permissions: <https://opencode.ai/docs/permissions/>
- OpenCode MCP: <https://opencode.ai/docs/mcp-servers/>
- OpenClaw Docs: <https://docs.openclaw.ai/>
- OpenClaw Architecture: <https://docs.openclaw.ai/architecture>
- OpenClaw Gateway Protocol: <https://docs.openclaw.ai/gateway/protocol/>
- Oddyseus repo: <https://github.com/odysseus-dev/odysseus>
- Oddyseus site: <https://odysseus-dev.github.io/odysseus/>
