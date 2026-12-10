# Contenido y privacidad

> Propósito: evitar datos privados en el repositorio y explicar cómo configurar
> la identidad de KaraKord sin hardcodear personas, servidores ni tokens.

## Propósito

KaraKord es un proyecto abierto y autocontenido: no incluye una persona fija ni
datos de una instalación concreta. Cada operador define su identidad, su tono,
sus límites y sus recuerdos. Este documento es la checklist para que un agente o
colaborador no introduzca datos privados en código, documentación, pruebas,
capturas o commits.

## Arquitectura

```text
.env / dashboard
  |-- identidad global (BOT_NAME, settings.identity)
  |-- persona por guild (guild_personas)
  `-- prompt base (BOT_SYSTEM_PROMPT_FILE)

SQLite local
  |-- memoria consentida (perfiles, hechos, episodios)
  |-- secretos cifrados (nunca en docs)
  `-- auditoría redactada

Repositorio público
  `-- solo código, docs y ejemplos con marcadores
```

## Archivos clave

| Archivo | Uso |
| --- | --- |
| `src/config.ts` | Nombre y prompt desde `.env` |
| `src/settings/service.ts` | Identidad runtime y schema |
| `src/memory/social.ts` | Consentimiento y perfiles |
| `src/memory/db.ts` | Persistencia local y migraciones |
| `src/security/secrets.ts` | Cifrado de tokens |
| `test/privacy.test.ts` | Guardia contra referencias privadas |
| `prompts/README.md` | Cómo definir una persona sin hardcodear |

## Flujos

- **Configurar identidad:** `.env` → prompt base; dashboard → identidad global;
  `set_persona`/dashboard → persona por guild.
- **Guardar memoria:** mensaje → consentimiento → perfil/hechos → SQLite local.
- **Publicar:** revisar diff → `privacy.test.ts` → `npm test` → commit sin
  `.env`, `data/` ni IDs reales.

## Qué nunca debe entrar al repo

- Tokens de Discord, API keys, cookies, passwords, secretos TOTP.
- IDs reales de guilds, canales, usuarios o mensajes (más de 15 dígitos).
- Nombres de personas reales, apodos privados, correos, teléfonos, direcciones.
- Transcripciones de conversaciones privadas, capturas de MD o de Discord.
- `.env`, `data/`, `*.db`, `*.db-wal`, `*.db-shm`, backups, audios o imágenes
  generadas por una instalación.
- Configuraciones personales (`prompts/` de una instalación concreta, listas de
  amigos, historial de memoria).
- URLs internas, IPs privadas, tokens de túneles o webhooks.

Usa marcadores:

```text
<guild-id>       <channel-id>       <user-id>
<token>          <api-key>          <tu-dominio>
<persona>        <servidor>         <canal>
```

## Cómo configurar la identidad sin hardcodear

### 1. Nombre y prompt base

En `.env`:

```env
BOT_NAME=<nombre-del-bot>
BOT_NICKNAME=<apodo-opcional>
BOT_SYSTEM_PROMPT_FILE=./prompts/<archivo-de-persona>.md
```

`loadConfig()` lee el archivo, lo recorta a 20.000 caracteres y lo usa como
prompt de personalidad. Si el archivo no existe, se usa el prompt por defecto del
servicio. La plantilla está en `prompts/example.md` y las instrucciones en
`prompts/README.md`.

### 2. Dashboard

**Identidad** permite cambiar nombre, apodo, idioma, tono, emoji y prompt sin
reiniciar. Se guarda en `settings.identity` (SQLite), no en el código.

### 3. Persona por servidor

`set_persona` (solo admin) y **Dashboard → Identidad → Persona del servidor**
permiten un nombre, apodo, tono, idioma o prompt distintos por guild. Se guarda
en `guild_personas`. El nombre global de Discord se puede cambiar desde
**Conexiones** (con rate limit) o en el Developer Portal.

### 4. Voz e imágenes

- La voz se configura con `KARAKORD_TTS_*`/`KARAKORD_STT_*`, no con archivos de
  una persona real.
- Las referencias de estilo y la firma de imágenes son configuración del
  operador (`KARAKORD_IMAGE_STYLE_REFERENCES`, `KARAKORD_IMAGE_SIGNATURE`).
- No incluyas muestras de voz, fotos o datos biométricos de terceros.

## Privacidad en memoria

- La memoria es local (SQLite). No se envía a un servicio externo salvo que
  configures embeddings HTTP o un proveedor de IA.
- `memoryConsent` controla si se guardan perfiles y hechos. `dmConsent` controla
  MD proactivos. `proactiveConsent` controla iniciativas.
- Los consentimientos se gestionan **solo desde el dashboard** (Privacidad por
  persona). El bot ya no interpreta frases como “olvídame” o “no me escribas por
  privado”: no cambia permisos ni borra datos por lenguaje natural.
- El contexto de MD no se inyecta en guild ni se lee en voz alta.
- El dashboard muestra MD en solo lectura para supervisión; no los publiques.
- El borrado total desde el dashboard elimina mensajes, hechos, relaciones,
  compromisos, perfil social (incluidos los consentimientos) y saca a la persona
  de las listas de acceso.

## Privacidad en logs y auditoría

- `redactSecrets()` elimina tokens/API keys de la auditoría de settings.
- Los logs deben usar IDs y metadatos, no contenido completo de mensajes.
- Los errores no deben incluir bodies con secretos.
- Las alertas de health no deben incluir tokens ni URLs con credenciales.
- Los backups contienen memoria y secretos cifrados: trátalos como datos
  sensibles.

## Contenido generado y derechos

- La música debe ser local y con derechos; el bot no descarga terceros.
- Los GIFs/memes usan bibliotecas locales, Openverse o memegen.link; respeta sus
  licencias.
- Las imágenes generadas quedan en `data/generated`; no las publiques fuera del
  contexto para el que fueron pedidas.
- No uses la imagen, voz o nombre de una persona real sin permiso.

## Checklist antes de commitear

- [ ] `git diff --check` sin errores.
- [ ] No hay `.env`, `data/`, `*.db`, backups ni secretos en el diff.
- [ ] No hay IDs de Discord reales (15–20 dígitos) en código, tests o docs.
- [ ] No hay nombres reales, capturas, transcripciones ni datos de una
      instalación.
- [ ] Los ejemplos usan `<...>` o valores ficticios.
- [ ] `test/privacy.test.ts` pasa.
- [ ] `npm test` pasa.
- [ ] Si agregaste una variable, está documentada sin valores reales.
- [ ] Si agregaste una captura, está sanitizada o no se incluye.

## Comandos de verificación

```bash
git diff --check
npm run typecheck
npx vitest run test/privacy.test.ts test/identity.test.ts
npm test
```

`test/privacy.test.ts` verifica que el árbol no contenga referencias privadas
conocidas. No sustituye una revisión manual del diff.

## Invariantes

- **El repo no contiene datos de una instalación.**
- **La identidad es configuración, no código.**
- **Los ejemplos son ficticios y usan marcadores.**
- **La memoria y los backups son datos sensibles.**
- **El consentimiento se respeta antes de guardar, DM o iniciativa.**
- **Los logs y la auditoría no filtran secretos.**
- **La documentación no nombra personas reales ni servidores reales.**

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Copiar un `.env` real | `.gitignore`, revisión de diff, `privacy.test.ts` |
| IDs en capturas | sanitizar o no incluir capturas |
| Nombres en prompts de ejemplo | usar `<persona>` y placeholders |
| Fuga en logs | `redactSecrets`, no loguear bodies |
| Backup filtrado | cifrado en reposo y copia segura |
| Memoria sin consentimiento | flags y consultas de `SocialMemory` |

## Convenciones

- Escribe documentación como si fuera para cualquier instalación, no para la
  tuya.
- No uses “mi servidor”, “mi bot” ni nombres propios en ejemplos.
- Si necesitas mostrar un ID, usa `<user-id>` o un valor claramente ficticio.
- No incluyas enlaces a paneles privados, IPs de túneles ni webhooks.
- Si un test necesita IDs, usa IDs ficticios cortos o claramente de prueba; no
  copies IDs de producción.
