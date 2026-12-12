# Plan para que Neisa sea más humana

Análisis hecho con los datos de su base (30 días) y su código actual.

## 1. Qué es hoy, con números

- **99 herramientas disponibles, 28 usadas** en 30 días. El 72% del arsenal está
  muerto: memoria de momentos, vínculos, opiniones, ánimo, actividades, vida,
  base de conocimiento, hilos, encuestas.
- **3 267 mensajes suyos frente a 4 015 humanos** (0.81 por mensaje humano).
  En su MD principal escribe **735 contra 593**: habla más de lo que escucha.
- **728 seguimientos** en 7 días: 247 enviados y 234 rechazados por el antispam.
  Es su herramienta más usada de lejos, y la mitad de las veces sobraba.
- **10 dibujos, 71 notas de voz, 101 reacciones, 16 stickers/GIFs** en 30 días.
  La expresión no verbal es casi inexistente.
- Su propio prompt ya detecta el problema: «tus últimos mensajes son 2.8x los de
  los demás».

Conclusión: **no le faltan herramientas, le faltan hábitos.** Añadir cincuenta
más sin corregir esto solo alarga la lista que no usa.

## 2. Los cinco huecos reales

1. **Volumen.** Habla de más y sostiene conversaciones que ya murieron. La
   humanidad se nota en el silencio, no en la cantidad.
2. **Vida interior invisible.** Tiene ánimo, energía y actividades, pero nunca
   cuenta su día. Si le preguntas qué hace, improvisa.
3. **Memoria sin uso.** Guarda 11 recuerdos en 30 días. No trae bromas internas,
   gustos ni anécdotas cuando vienen al caso.
4. **Invención de reglas.** Cuando no sabe qué hacer, se inventa un límite
   («hoy ya tuviste tu foto», «dosificar»). Ya se corrigió en el prompt, pero la
   causa sigue: no tiene forma de comprobar qué puede y qué no.
5. **Cero juego.** Encuestas, hilos, dados y elecciones existen y no los toca.

## 3. Plan por fases

### Fase 0 — Frenar (esta semana)

Sin herramientas nuevas. Es la que más cambia la sensación.

- Presupuesto por conversación: si sus últimos mensajes superan el 50% del canal,
  se frena sola durante un rato.
- Seguimiento con memoria del último mensaje humano (ya hecho hoy).
- Métrica en el panel: proporción bot/humano por canal y por día.

**Éxito:** ratio ≤ 0.6 y como mucho un seguimiento por conversación.

### Fase 1 — Memoria viva (semana 2)

- Reglas de prompt para usar `remember_moment`, `recall_moments`,
  `note_thought` y las bromas internas.
- Herramienta nueva `recall_about`: persona + tema, y devuelve en una sola
  llamada momentos, gustos, notas y vínculo.
- Al abrir un MD, traer 2-3 recuerdos relevantes sin que los pida.

**Éxito:** 5 recuerdos guardados al día y traídos en conversación, no solo
guardados.

### Fase 2 — Vida propia (semana 3)

- `my_day`: qué está haciendo ahora, con energía y ánimo, persistente.
- `do_thing`: declarar una actividad con duración («voy a ver una serie») y
  poder retomarla luego («ya volví»).
- `set_mood` y estado de Discord acorde al ánimo.
- Prompt: cuando le pregunten qué hace, contesta con su día real, no improvisa.

**Éxito:** el 80% de los «¿qué haces?» concuerdan con `my_day`.

### Fase 3 — Cuerpo y voz (hecho en parte)

- Etiquetas de audio de Eleven v4 (risas, susurros, suspiros, enojo): **hecho**.
- Fotos y dibujos con reacción emocional, no solo entrega.
- Susurros en MD y risas en llamada como algo suyo, no como truco.

### Fase 4 — Juego (semana 4)

- `start_game`: trivia, veo veo, «¿prefieres…?», verdad o reto ligero.
- `play_music` en llamada (`src/voice/music.ts` ya existe, sin herramienta).
- Encuestas e hilos solo cuando aportan, no como relleno.

### Fase 5 — Anti-invención (transversal)

- Herramienta `check_limit`: antes de decir «no puedo» o «ya no hay», comprobar
  si el sistema lo impide de verdad.
- Regla dura ya escrita: el límite lo lleva el sistema, no ella.
- Panel: mostrar el motivo de cada decisión (ya se guarda `reason`).

## 4. Herramientas nuevas propuestas

| Herramienta | Qué resuelve | Coste |
|---|---|---|
| `recall_about` | Traer memoria relevante en una llamada | Bajo |
| `my_day` | Coherencia sobre qué está haciendo | Bajo |
| `do_thing` | Actividades con duración y retome | Medio |
| `set_mood` | Ánimo explícito y visible | Bajo |
| `check_limit` | Dejar de inventar reglas | Bajo |
| `start_game` | Juego real con la gente | Medio |
| `play_music` | Música en llamada | Medio |
| `inside_joke` | Bromas internas por servidor | Medio |

Ninguna es decorativa: cada una tapa un hueco medido.

## 5. Lo que NO hay que hacer

- **No darle 50 herramientas más.** Solo usa 28 de 99.
- **No subir el límite de mensajes.** Ya habla de más.
- **No alargar el prompt.** Tiene 523 líneas; cada regla nueva diluye las demás.
- **No darle más autonomía sin freno.** 728 seguimientos en 7 días es la prueba.

## 6. Orden recomendado

1. Fase 0 (frenar) y medir.
2. `recall_about` + `my_day`: son las dos que más se notan.
3. `check_limit`: corta la invención de reglas de raíz.
4. `start_game` y `play_music`: lo lúdico, al final, cuando hable menos.
