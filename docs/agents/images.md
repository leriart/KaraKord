# Agente de imágenes

> Propósito: documentar la generación de imágenes, el worker local ComfyUI, la
> entrega en Discord, la galería del dashboard y los límites por servidor.

## Propósito

KaraKord puede generar dibujos a pedido del owner y entregarlos en un canal o
por MD. La generación es **asíncrona** (segundo plano), con proveedor remoto
compatible o un ComfyUI local, y queda registrada en una galería con estado de
entrega. El agente no dibuja por iniciativa propia.

## Arquitectura

```text
draw_image (tool)
  -> AgentService valida owner / autonomía / settings
  -> ImageGenerationService.startJob()
       |-- dedupe por similitud (20 min)
       |-- cola con concurrencia local configurable
       |-- proveedor remoto (chat completions con imagen)
       |-- o ComfyUiClient (workflow local)
       |-- guarda archivo en KARAKORD_IMAGE_OUTPUT_DIR
       `-- state.json con registros
  -> aviso al agente (agent.intent) cuando termina
  -> send_image (tool) entrega el imageId
  -> Dashboard /api/gallery muestra los registros
```

## Archivos clave

| Archivo | Responsabilidad |
| --- | --- |
| `src/actions/imageGeneration.ts` | Jobs, dedupe, proveedor remoto, estado, galería |
| `src/actions/comfyui.ts` | Cliente mínimo de ComfyUI y workflows locales |
| `src/actions/imagePrompt.ts` | Composición de prompt con referencias |
| `src/actions/selfImage.ts` | Reconocimiento del avatar propio (dHash) |
| `src/agent/service.ts` | `draw_image`, `send_image`, `forward_files`, gating |
| `src/dashboard/server.ts` | `/api/gallery`, `/api/gallery/:id` |
| `src/config.ts` | Variables `KARAKORD_IMAGE_*` |
| `src/settings/service.ts` | `humanity.actions.imageGeneration`, `mediaBlockedGuilds` |

## Configuración

### Proveedor remoto

```env
KARAKORD_IMAGE_ENABLED=true
KARAKORD_IMAGE_API_URL=https://<proveedor>/v1/chat/completions
KARAKORD_IMAGE_API_KEY=<token>
KARAKORD_IMAGE_MODEL=<modelo>
KARAKORD_IMAGE_FALLBACK_MODELS=<modelo1>,<modelo2>
KARAKORD_IMAGE_OUTPUT_DIR=./data/generated
KARAKORD_IMAGE_MAX_CORRECTIONS=3
KARAKORD_IMAGE_TIMEOUT_MS=120000
```

El endpoint debe devolver una URL de imagen (o `data:` base64) en el formato
esperado por el cliente. El servicio prueba el modelo principal y luego los
fallbacks.

### ComfyUI local

```env
KARAKORD_IMAGE_LOCAL_ENABLED=true
KARAKORD_IMAGE_LOCAL_URL=http://127.0.0.1:8188
KARAKORD_IMAGE_LOCAL_ENGINE=flux2
KARAKORD_IMAGE_LOCAL_ENGINE_WITH_REFS=flux2
KARAKORD_IMAGE_LOCAL_WIDTH=896
KARAKORD_IMAGE_LOCAL_HEIGHT=1152
KARAKORD_IMAGE_LOCAL_CONCURRENCY=1
KARAKORD_IMAGE_LOCAL_TIMEOUT_MS=480000
```

Los modelos y rutas exactas (`KARAKORD_IMAGE_LOCAL_*`) dependen de la instalación
de ComfyUI. No hardcodees nombres de modelos en documentación de instalación:
usa `.env` o el dashboard. El worker local no comparte credenciales con el
proveedor remoto.

### Identidad visual

- `KARAKORD_IMAGE_STYLE_PROMPT`: estilo base.
- `KARAKORD_IMAGE_NEGATIVE_PROMPT`: negativos.
- `KARAKORD_IMAGE_STYLE_REFERENCES`: referencias de estilo separadas por coma.
- `KARAKORD_IMAGE_SIGNATURE`: firma opcional.
- `KARAKORD_IMAGE_VISION_PROMPTS`: usar un modelo con visión para componer el
  prompt a partir de referencias.
- `KARAKORD_IMAGE_FLUX2_REFERENCES`: permitir referencias en el motor local.

## Flujos

### Encargo

1. El owner pide un dibujo en lenguaje natural; el modelo llama `draw_image` con
   `prompt` y, opcionalmente, `referenceMessageId`, `correctionOf` o `caption`.
2. `AgentService` verifica que sea owner, que no sea autónomo y que no sea un
   pulso programado. Si no, devuelve error.
3. `startJob()` normaliza el prompt (máx. 1.200 caracteres), busca un trabajo
   parecido reciente en el mismo canal (ventana 20 min, similitud >= 0.35) y
   reutiliza el existente si no se pidió “otra”. Además recibe un `requestKey`
   (`draw:<channelId>:<messageId>`) para que un mismo mensaje del usuario sea un
   solo encargo aunque lo invoquen la respuesta y el turno `after_reply`. Esa
   clave manda incluso con `force: true` y aunque el job ya esté `done` (se
   devuelve el job con su imagen para entregarla); un job en `error` no se
   reutiliza, para poder reintentar. Solo el dedupe por similitud de prompt se
   salta con `force`. La `variant` del modelo solo genera claves distintas si el
   texto del mensaje pide explícitamente varios dibujos (dos/2, tres/3,
   versiones, variantes…); «otra imagen» o «una más» no cuentan y la variante se
   ignora.
4. El trabajo se encola y se ejecuta en segundo plano. Se respeta la
   concurrencia local (`KARAKORD_IMAGE_LOCAL_CONCURRENCY`).
5. Al terminar, se guarda el archivo, se actualiza `state.json` y se avisa al
   agente con `agent.intent` para que decida cuándo entregarlo.

### Entrega

1. El agente llama `send_image` con `imageId`, `channelId`/`recipientUserId` y
   `caption` opcional.
2. Se valida que el registro exista y que el destino sea accesible.
3. Antes de enviar se **reserva** la entrega (`claimDelivery`): si ya se entregó
   a ese destino o hay otra entrega en curso, no se envía y el modelo recibe
   `alreadyDelivered`. La reserva también cierra el **pedido** (`requestKey`):
   si otra imagen del mismo mensaje ya salió a ese destino, esta no se repite.
   No hay ventana de una hora: una imagen no se entrega dos veces al mismo
   destino. Los destinos son canónicos: `channel:<id>` en servidores y
   `dm:<userId>` en MD, aunque la entrega se haga por el canal privado.
4. Si el envío falla se libera la reserva (`releaseDelivery`) y se devuelve el
   error; si funciona se marca con `markDelivered` (registra el destino y libera
   la reserva). Un fallo al marcar se registra con `log.warn` y la reserva en
   memoria sigue protegiendo.
5. Se envía como adjunto con `allowedMentions` controlado. El pie que se pidió
   en `draw_image` se usa una vez y se descarta. Antes de publicar, el pie pasa
   por `stripResidualDirectives` para que ninguna directiva interna como
   `[[reply_to_current]]` llegue al chat; si el texto cambió se registra un
   `warn` con el id del mensaje y la longitud, nunca el contenido.
6. La entrega automática (`autoDeliver`) reserva el destino antes de publicar y
   marca la imagen al terminar. El aviso «imagen lista» no se encola para esos
   jobs, y `send_image` vuelve a comprobar «ya entregado» justo antes de enviar:
   un solo job produce una sola imagen y un solo texto.
7. `resend: true` solo salta la reserva si el mensaje actual de la persona pide
   expresamente repetir la entrega («otra vez», «de nuevo», «reenvía»,
   «mándamela», «repíteme»…). El modelo no puede autoautorizarlo. En iniciativa
   `resend` nunca salta la reserva.
8. `forward_files` puede reenviar archivos de un mensaje ya publicado. Si es una
   imagen generada conocida y no se pide repetir, pasa por `claimDelivery` y
   `markDelivered` como cualquier entrega; un archivo cualquiera no se bloquea.

### Turnos de iniciativa

Un chequeo de conversación, un pulso o un reintento no puede entregar «lo que
encuentre». En `event.type === 'scheduled'` o `event.autonomous === true`,
`send_image` solo acepta el dibujo del aviso «imagen lista»:

- el id debe coincidir con `event.imageId` o con el `imageId=` del `goal`;
- la imagen no puede constar entregada en ningún destino (`isDelivered` sin
  destino);
- el registro debe tener menos de 2 horas (los heredados sin marca se tratan
  como no pendientes pasado ese plazo);
- el destino debe ser el canal o el MD donde se pidió el dibujo.

La excepción es una **intención programada por una persona** con `imageId`
explícito: llega como `type: 'scheduled'` sin `event.imageId` y con
`imageId=<id>` en el `goal` (lo escribe `schedule_intent`). En ese caso la
entrega se pidió para esa hora, así que se permite un dibujo más antiguo o ya
entregado en otro destino, pero solo en el canal/MD del intent y sin saltarse la
reserva `claimDelivery` (nunca dos veces al mismo destino).

Si algo no se cumple, no se envía y el modelo recibe `notPending` para que use
`no_action`. `resend` no salta esta regla en iniciativa. En el contexto,
`recentImages` incluye `delivered` y `deliveredTo`; en iniciativa solo lista
imágenes pendientes de las últimas 2 horas.

### Correcciones

- `correctionOf` referencia una imagen anterior; se permiten hasta
  `KARAKORD_IMAGE_MAX_CORRECTIONS` correcciones por imagen.
- Si se pide “otra”, “diferente” o “variante”, se evita el dedupe y se genera
  una nueva.
- No se corrige una imagen ya entregada sin una petición explícita.

### Galería

- `GET /api/gallery?limit=` lista registros (id, prompt, modelo, correcciones,
  fecha, guild/canal, padre).
- `GET /api/gallery/:id` sirve el archivo con `content-type` correcto y
  `cache-control: private, max-age=3600`.
- El dashboard muestra la galería y permite copiar el prompt.
- Los archivos viven en `KARAKORD_IMAGE_OUTPUT_DIR`; `state.json` es la fuente
  de metadatos.

## Imágenes de referencia y permisos

Cada dibujo puede llevar referencias para salir fiel a la apariencia y al
estilo. Se juntan, en este orden y hasta 6: la imagen que se corrige, las
imágenes adjuntas en el mensaje que pide el dibujo y en el mensaje citado (o
las de `referenceMessageId`), las **referencias fijas** subidas desde el panel
y las de `KARAKORD_IMAGE_STYLE_REFERENCES`.

- Las referencias de la persona van primero y no se diluyen con el panel: con
  foto propia, el panel aporta como mucho dos imágenes más. El prompt pide
  conservar su rostro, pelo, complexión, ropa y accesorios, y adaptar la pose a
  la indicación. Sin foto propia, las del panel son solo de estilo.
- Si el proveedor rechaza una imagen de entrada, no se pierde el personaje:
  1. se reintenta solo con la foto de la persona, descartando el panel;
  2. si también la rechaza, un modelo de visión describe su apariencia y su
     composición (pose y encuadre) y se dibuja solo con texto.
  El bloque de prompt NSFW configurado por el owner se mantiene intacto en los
  dos pasos.
- El bypass adulto del owner (solo MD) también usa las imágenes del mensaje o
  del mensaje citado. Solo encadena con el último dibujo cuando la persona lo
  pide con palabras («rehacer», «cámbiale», «esta imagen»); un encargo nuevo no
  hereda la imagen anterior.
- El bloque de anatomía explícita del prompt solo se activa si la persona
  escribe `NSFW`. Palabras como «erótica», «bikini» o «desnuda» piden el
  dibujo, pero no añaden ese bloque.
- Las referencias fijas viven en `<outputDir>/references/` con un `index.json`.
  Solo el owner las gestiona con `GET/POST/DELETE /api/image-references`; se
  valida la firma del archivo (PNG, JPEG o WEBP), 8 MB por imagen y 8 como
  máximo.
- Con el proveedor elegido en Modelos, OpenAI y GitHub Copilot las reciben por
  `/images/edits` (multipart y JSON respectivamente, hasta 4), Gemini y los
  proveedores por chat en la misma petición, y el resto no admite referencias.
- Solo el owner puede pedir dibujos. No hay ajuste para habilitar a admins ni
  miembros, ni tope diario por persona; el control sigue siendo
  `humanity.actions.imageGeneration`.

## Límites y seguridad

- **Solo el owner puede encargar.** El agente no dibuja por iniciativa propia ni
  en un pulso programado.
- **No se publica una imagen en un servidor con `mediaBlockedGuilds`.** Esos
  servidores solo permiten memes; stickers, GIFs y archivos quedan bloqueados.
- **Validación de contenido mínimo:** se bloquean menores y escenas sin
  consentimiento. El resto de la política depende del proveedor configurado.
- **Referencias acotadas:** máximo de imágenes por pedido y peso controlado.
- **Timeout y concurrencia:** un trabajo colgado no bloquea la cola para siempre.
- **Sin logs de prompts de terceros:** el servicio evita registrar prompts
  completos; usa IDs y longitudes.
- **La galería es autenticada:** no es un endpoint público.

## Invariantes

- **Un `imageId` corresponde a un archivo real** en `outputDir`; si falta, la
  entrega falla.
- **Una imagen no se entrega dos veces al mismo destino.** Se reserva antes de
  enviar y no hay ventana temporal: si ya consta, no se repite salvo `resend`
  explícito en un turno que responde a una persona. La reserva cierra también
  el pedido (`requestKey`): dos imágenes del mismo mensaje no salen las dos.
- **El texto que sale no lleva directivas internas.** `send_image`, los textos
  del agente y el TTS pasan por `stripResidualDirectives`; si queda vacío no se
  envía (o se manda sin pie/nota).
- **La iniciativa no rescata dibujos viejos.** Un turno programado solo entrega
  el dibujo de su aviso «imagen lista», sin entrega previa, reciente y en el
  destino donde se pidió. La única excepción es un `imageId` pedido de forma
  explícita con `schedule_intent`, que se entrega en el destino del intent y una
  sola vez por destino.
- **El job se crea antes de generar** y se actualiza a `done`/`error`; el agente
  puede consultar su estado.
- **La generación no bloquea la conversación.** `draw_image` devuelve un jobId.
- **El dibujo no se anuncia como listo hasta que existe.**
- **La entrega respeta el destinatario**: si es para otra persona, va por MD.

## Comandos de verificación

```bash
npm run typecheck
npx vitest run test/self-image.test.ts test/agent.test.ts test/media.test.ts \
  test/image-reference-fallback.test.ts test/draw-references.test.ts
npm run build
```

Para probar el dashboard de galería sin Discord:

```bash
npm run dashboard:preview
# abrir http://127.0.0.1:8899 y entrar a Galería
```

La preview usa una base temporal y un cerebro falso; no genera imágenes reales
salvo que configures un proveedor/ComfyUI.

## Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Generar contenido no permitido | validación de menores/consentimiento y configuración del operador |
| Fuga de imágenes privadas | entrega por destinatario, galería autenticada |
| Coste/GPU descontrolado | dedupe, concurrencia, timeout y límites de corrección |
| Archivo borrado o corrupto | `findImage` valida el registro y el archivo; error claro |
| Duplicados | reserva de entrega por destino y regla dura en turnos de iniciativa |
| Dibujo viejo reenviado por error | solo el aviso «imagen lista» puede entregar por iniciativa; `recentImages` filtra |
| Referencias enormes | límite de referencias y bytes |
| Worker local caído | error del job, sin bloquear el resto del bot |

## Convenciones

- No agregues lógica de generación en el handler: usa
  `ImageGenerationService`.
- Los prompts de sistema/estilo van en config, no hardcodeados.
- Toda imagen nueva debe registrarse en `state.json` con id, ruta, prompt,
  modelo y fecha.
- Los tests no llaman a un proveedor real; usan `fetchImpl` falso y archivos
  temporales.


## Adjuntos que fallan al descargar

Los adjuntos de Discord se descargan con la URL firmada, el proxy del CDN y un
tercer intento con más margen. Un `content-type` ausente o genérico no descarta
la imagen: se decide por la firma real del archivo. Si aun así no se puede abrir,
el modelo debe decir «no pude abrir la imagen», nunca que la persona no la envió.
