## Resumen

Qué cambia y por qué.

## Tipo de cambio

- [ ] Corrección de error
- [ ] Función nueva
- [ ] Cambio de comportamiento
- [ ] Refactor sin cambio de comportamiento
- [ ] Documentación
- [ ] Seguridad
- [ ] Despliegue o CI

## Área y archivos

Indica las áreas tocadas (`src/`, `dashboard/`, `docs/`, `test/`, `deploy/`) y
los archivos principales. Mantén el alcance acordado en
[AGENTS.md](../AGENTS.md).

## Cómo probarlo

Pasos concretos para reproducir el cambio, con marcadores en lugar de IDs o
tokens reales.

## Verificación

- [ ] `npm run typecheck` pasa.
- [ ] Las pruebas del área pasan.
- [ ] `npm test` pasa, si el cambio afecta al núcleo.
- [ ] `npm run build` pasa, si se tocó `src/` o `dashboard/`.
- [ ] `npm run smoke` pasa, si aplica.
- [ ] Probé el flujo manualmente y describí el resultado.

## Contratos y documentación

- [ ] No cambio contratos públicos, o documenté y migré el cambio.
- [ ] Actualicé la documentación del área si cambió un contrato, un ajuste o una
  variable de entorno.
- [ ] Actualicé `CHANGELOG.md` si el cambio es visible para quien usa el bot.

## Seguridad y privacidad

- [ ] El diff no contiene `.env`, `data/`, `*.db`, tokens, cookies, IDs reales ni
  nombres de personas.
- [ ] No introduzco atajos que salten allowlists, consentimiento, CSRF, cifrado
  de secretos o presupuesto.
- [ ] Si el cambio toca seguridad, lo explico en el resumen.

## Riesgos y pendientes

Qué puede romperse, qué queda fuera de este PR y qué seguimiento necesita.

## Issue relacionado

Closes #
