# Integración con Oddyseus / Odysseus

Fecha de investigación: 2026-12-03.

## Fuente confirmada

- Repositorio: <https://github.com/odysseus-dev/odysseus>
- Web: <https://odysseus-dev.github.io/odysseus/>
- Licencia: **AGPL-3.0**
- Stack: Python 3.11+, FastAPI, frontend HTML/JS, Docker Compose.
- Capacidades: chat multi-modelo, agentes autónomos, herramientas (bash,
  archivos, web, memoria), MCP, cookbook de modelos, email, deep research,
  memoria persistente y skills auto-evolutivas.

## Decisión para KaraKord

Oddyseus es un **workspace completo**, no una librería. Incorporar su código
AGPL al núcleo obligaría a abrir el proyecto bajo AGPL y mezclaría dos productos
con responsabilidades distintas. Por eso:

1. No se copia código de Oddyseus.
2. Se trata como **fuente externa de capacidades**.
3. El adaptador vive aislado en `src/integrations/oddyseus/`.
4. La integración recomendada es **MCP** (Oddyseus es MCP-ready) o una API HTTP
   expuesta por el operador, nunca importando su código.
5. Mientras no se configure, el adaptador es un stub que falla de forma
   explícita y no registra capacidades.

## Contrato pendiente

Para activar la integración real hacen falta datos que no están fijados en la
documentación pública:

- endpoint y autenticación de la API de Oddyseus;
- si se usará MCP (stdio/HTTP) o HTTP directo;
- modelo de datos de tools/memoria;
- límites de cuota y coste;
- política de secretos.

Cuando el operador los proporcione, se implementará un cliente aislado con
tests contra un doble local, permisos y auditoría, sin tocar el núcleo.

## Alternativa MCP

Oddyseus expone herramientas vía MCP. KaraKord ya tiene un registro de
capacidades con manifiestos, permisos y aprobación humana; el siguiente paso
natural es añadir un cliente MCP que registre cada herramienta remota como
capacidad con `risk` y permisos explícitos. Eso evita acoplar el ciclo de vida
de Oddyseus al bot.
