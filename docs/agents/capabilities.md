# Agente de capacidades

> Propósito: documentar el sistema de capacidades extensibles: manifiestos,
> permisos, riesgo, propuestas, aprobación humana, ejecución y rollback.

## Propósito

Las capacidades permiten agregar herramientas nuevas sin meter código arbitrario
en el núcleo. Cada capacidad declara qué hace, qué permisos necesita, su riesgo,
su coste, sus tests y el runtime. El bot puede **proponer** una capacidad, pero
un owner/admin debe aprobarla antes de ejecutarla. El código nuevo corre en un
sandbox con timeout.

## Arquitectura

```text
Manifiesto + código
  |
  v
CapabilityRegistry.propose()
  |-- valida zod
  |-- rechaza builtin y secrets:read
  |-- guarda capability_proposals (status=proposed)
  |-- auditoría
  v
Owner/admin revisa en dashboard
  |-- approve() -> capabilities + capability_versions (enabled)
  |-- reject()  -> status=rejected
  v
invoke()
  |-- valida input/output
  |-- builtin: ejecuta función de confianza
  |-- sandbox: worker + vm + timeout + memoria
  |-- registra capability_runs y auditoría
  v
disable / rollback
```

## Archivos clave

| Archivo | Responsabilidad |
| --- | --- |
| `src/capabilities/manifest.ts` | Esquema zod, permisos, validación de input/output |
| `src/capabilities/registry.ts` | Propuestas, aprobación, estado, ejecución, versiones, rollback |
| `src/capabilities/sandbox.ts` | Worker aislado, `vm`, timeout y límites |
| `src/capabilities/proposal.ts` | Extrae propuestas del texto del modelo |
| `src/capabilities/builtin.ts` | Capacidades de confianza incluidas |
| `src/dashboard/server.ts` | Endpoints de propuestas, aprobación, enable/disable, invoke |
| `src/index.ts` | Registra builtins y conecta propuestas del bot |

## Manifiesto

`capabilityManifestSchema` exige:

| Campo | Detalle |
| --- | --- |
| `id` | Namespace con punto, `^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+$` |
| `name` | 2–100 caracteres |
| `description` | 10–1.000 caracteres |
| `permissions` | Lista de permisos declarados |
| `inputs` | Campos con tipo, required y descripción |
| `outputs` | Campos con tipo, required y descripción |
| `cost` | `low`, `medium`, `high` |
| `risk` | `read-only`, `write`, `dangerous` |
| `tests` | Rutas/descripciones de pruebas |
| `version` | Entero positivo |
| `runtime` | `builtin` o `sandbox` |
| `code` | Código fuente (máx. 20.000 caracteres) |

Permisos disponibles:

```text
network:local
network:external
filesystem:read
filesystem:write
env:read
process:spawn
exec:amp
exec:shell
discord:read
discord:write
memory:read
memory:write
secrets:read
```

`secrets:read` **no se puede aprobar desde una propuesta automática**. Los
builtins solo los registra el operador del bot. Además, el registry aplica una
allowlist opcional `sandboxPermissions` y rechaza aprobar/activar/ejecutar una
capacidad cuyos permisos no estén autorizados; declarar un permiso no concede
I/O por sí mismo.

Tipos de input/output: `string`, `number`, `boolean`, `array`, `object`.

## Flujos

### Propuesta

1. El bot puede incluir un manifiesto en su respuesta con:
   - `[[CAPABILITY_PROPOSAL]] ... [[/CAPABILITY_PROPOSAL]]`, o
   - un bloque ```capability / ```capability-proposal / ```json:capability.
2. `extractCapabilityProposals()` lo separa del texto visible y lo envía a
   `CapabilityRegistry.proposeFromBot()`.
3. Se valida el manifiesto; si es inválido, se descarta con log y métrica.
4. Se crea una propuesta `proposed` con `proposedBy` y auditoría.

### Aprobación

1. El dashboard muestra manifiesto, código, riesgo y permisos.
2. `approve(proposalId, actor)` exige admin; si `risk=dangerous`, exige owner.
3. Se versiona la capacidad, se guarda el código y se marca `enabled`.
4. `reject()` la marca `rejected` sin ejecutarla.
5. Toda decisión se audita y se mide.

### Ejecución

1. `invoke(id, input, context)` verifica que esté `enabled`.
2. Viewer no puede ejecutar capacidades de escritura.
3. `dangerous` solo owner/system.
4. Se valida input contra el manifiesto.
5. Builtin: ejecuta la función inyectada.
6. Sandbox: ejecuta el código en un worker con `vm`, timeout por defecto 2 s,
   memoria ~32 MB, sin `require`/`process`/`fetch` en el contexto, salida máxima
   100.000 caracteres.
7. Se valida output, se guarda `capability_runs` y se audita.

### Enable/disable/rollback

- `setEnabled()` cambia el estado; `dangerous` solo owner.
- `rollback()` busca la versión anterior y la restaura; si no existe, deshabilita.
- `capability_versions` conserva manifiesto, código, estado y fecha.

## Builtins

`createBuiltinCapabilities()` registra capacidades de confianza:

- `karakord.status` — uptime, mensajes, hechos, canales.
- `memory.search` — recall de memoria.
- `server.status` — guilds, miembros, canales.
- `reminder.create` — recordatorio.

Los builtins se registran como `enabled` y no se pueden proponer/reemplazar por
el bot.

## Invariantes

- **Nada se ejecuta sin aprobación humana**, salvo builtins de confianza.
- **`secrets:read` nunca se aprueba automáticamente.**
- **`dangerous` solo owner.**
- **El sandbox tiene timeout, límites de memoria/salida y un contexto sin
  `require`, `process`, `import`, `fetch` ni filesystem.** El código se compila
  como cuerpo de función (`vm.compileFunction`), nunca se interpola en el
  script. Si Node soporta el modelo de permisos, el worker añade una segunda
  barrera del sistema operativo.
- **Los permisos del manifiesto se aplican con una allowlist**; una capacidad
  con permisos no autorizados no se puede aprobar, activar ni ejecutar.
- **El dashboard muestra el código de la propuesta antes de aprobarla.**
- **El sandbox no es una frontera perfecta**; no ejecutes código no revisado.
- **Toda ejecución queda en `capability_runs` y `audit_log`.**
- **El código y el manifiesto se versionan juntos.**
- **Un rollback no borra la versión actual: la archiva.**

## Comandos de verificación

```bash
npm run typecheck
npx vitest run test/capabilities.test.ts test/dashboard.test.ts
npm run build
```

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Código malicioso | aprobación, sandbox, timeout y permisos |
| Escalada de permisos | rol owner/admin y `risk` |
| Fuga de secretos | `secrets:read` restringido; sandbox sin acceso |
| Capacidad colgada | timeout y worker terminate |
| Salida enorme | límite de 100.000 caracteres |
| Regresión | versiones y rollback |
| Confusión con builtins | id reservado y error si intenta reemplazar |

## Convenciones

- Los ids nuevos usan namespace (`miarea.accion`).
- Declara permisos mínimos; no pidas `network:external` si no hace falta.
- Escribe tests reales y referéncialos en `tests`.
- El código de sandbox debe ser autónomo y no depender de imports.
- Actualiza el dashboard y la documentación si agregas un estado o endpoint.
- No expongas el código de una capacidad en logs públicos.
