import type { ChatTool } from '../brain/types.js';

export interface ToolDefinition {
  name: string;
  description: string;
  readOnly?: boolean;
  /** Se puede usar mientras se redacta una respuesta normal. */
  reply?: boolean;
  /** Se expone al modelo como función nativa. */
  native?: boolean;
  /** JSON Schema de los argumentos. */
  parameters: Record<string, unknown>;
}

const string = (description: string): Record<string, unknown> => ({
  type: 'string',
  description,
});

const integer = (description: string, minimum = 1, maximum = 100): Record<string, unknown> => ({
  type: 'integer',
  description,
  minimum,
  maximum,
});

const number = (description: string, minimum = 0, maximum = 1): Record<string, unknown> => ({
  type: 'number',
  description,
  minimum,
  maximum,
});

const boolean = (description: string): Record<string, unknown> => ({
  type: 'boolean',
  description,
});

const strings = (description: string): Record<string, unknown> => ({
  type: 'array',
  description,
  items: { type: 'string' },
});

const object = (
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> => ({
  type: 'object',
  properties,
  ...(required.length > 0 ? { required } : {}),
  additionalProperties: false,
});

const EMPTY = object({});

/**
 * Catálogo único de herramientas. El mismo nombre y contrato se usa en el
 * bucle del agente y durante la respuesta, para que el modelo no tenga que
 * aprender dos formatos distintos.
 */
export const AGENT_TOOLS: ToolDefinition[] = [
  {
    name: 'no_action',
    description:
      'No hacer nada. Solo existe para el formato de respaldo; con herramientas nativas basta con no llamar a ninguna.',
    native: false,
    parameters: EMPTY,
  },
  {
    name: 'search_memory',
    description:
      'Buscar recuerdos, hechos, relaciones o episodios. Úsalo antes de afirmar algo del pasado o de una persona.',
    readOnly: true,
    reply: true,
    parameters: object(
      {
        query: string('Texto breve a buscar.'),
        limit: integer('Máximo de resultados.', 1, 8),
      },
      ['query'],
    ),
  },
  {
    name: 'search_history',
    description:
      'Buscar en el historial guardado qué se dijo sobre algo, con autor, fecha y dónde (servidor o MD). Úsalo antes de afirmar que alguien ya dijo, preguntó o pidió algo, o de saludar a alguien que conoces de otro sitio. Por defecto busca en todos los servidores y MD; con channelId busca solo en ese canal (solo un admin, y del mismo servidor). Lo de MD es privado: no lo cites en un canal.',
    readOnly: true,
    reply: true,
    parameters: object(
      {
        query: string('Texto a buscar (2-120 caracteres).'),
        userId: string('Solo mensajes de esta persona.'),
        fromSelf: boolean('true: solo mensajes del propio bot.'),
        days: integer('Días hacia atrás.', 1, 90),
        limit: integer('Máximo de coincidencias.', 1, 15),
        channelId: string('Solo este canal (admins, mismo servidor).'),
      },
      ['query'],
    ),
  },
  {
    name: 'count_mentions',
    description:
      'Contar cuántas veces una persona dijo o preguntó algo parecido y cuántas fueron hoy. Úsalo antes de afirmar cifras como «es la segunda vez que me lo preguntas».',
    readOnly: true,
    reply: true,
    parameters: object(
      {
        query: string('Texto o tema a contar (2-120 caracteres).'),
        userId: string('Persona a contar; por defecto el autor del mensaje actual.'),
        days: integer('Días hacia atrás.', 1, 90),
      },
      ['query'],
    ),
  },
  {
    name: 'last_interaction',
    description:
      'Ver cuándo fue la última vez que hablaste con una persona (en cualquier servidor o MD si es quien te escribe o si lo pide un admin) y de qué. Úsalo para saludar distinto a quien viste hace minutos que a quien no ves hace semanas, y antes de presentarte a alguien o de decir que no lo conoces; «¡cuánto tiempo!» solo si es verdad.',
    readOnly: true,
    reply: true,
    parameters: object({
      userId: string('Persona a consultar; por defecto el autor del mensaje actual.'),
    }),
  },
  {
    name: 'my_recent_messages',
    description:
      'Ver lo último que dijiste tú en este canal. Úsalo antes de repetir una idea, contradecirte o volver a prometer algo.',
    readOnly: true,
    reply: true,
    parameters: object({
      limit: integer('Cuántos mensajes propios mirar.', 1, 15),
    }),
  },
  {
    name: 'get_person',
    description:
      'Ver perfil, relación, gustos, límites y hechos guardados de una persona. Sin userId usa al autor del mensaje actual.',
    readOnly: true,
    reply: true,
    parameters: object({
      userId: string('ID de Discord de la persona.'),
    }),
  },
  {
    name: 'search_server',
    description:
      'Buscar mensajes, miembros, canales o roles de este servidor por texto. Úsalo para datos del servidor; no los inventes.',
    readOnly: true,
    reply: true,
    parameters: object(
      {
        query: string('Texto a buscar.'),
        kind: {
          type: 'string',
          enum: ['all', 'messages', 'members', 'channels', 'roles'],
          description: 'Qué buscar.',
        },
        limit: integer('Máximo de resultados por categoría.', 1, 10),
        channelId: string('Canal concreto donde buscar mensajes (solo admins).'),
      },
      ['query'],
    ),
  },
  {
    name: 'read_channel',
    description:
      'Leer los últimos mensajes de un canal de texto del servidor actual, con autor, texto corto, id y fecha. Úsalo antes de opinar de algo que pasó o para retomar el hilo sin inventar.',
    readOnly: true,
    reply: true,
    parameters: object({
      channelId: string('Canal a leer; por defecto el actual.'),
      limit: integer('Cuántos mensajes leer.', 1, 30),
    }),
  },
  {
    name: 'get_message',
    description:
      'Abrir un mensaje concreto por su id: autor, texto, adjuntos y a qué mensaje responde. Sirve para entender una cita o un archivo sin suponer.',
    readOnly: true,
    reply: true,
    parameters: object(
      {
        messageId: string('ID del mensaje.'),
        channelId: string('Canal donde está; por defecto el actual.'),
      },
      ['messageId'],
    ),
  },
  {
    name: 'who_is',
    description:
      'Ver datos públicos de alguien del servidor actual: nombre visible, apodo, roles, cuándo entró, cuándo creó la cuenta, si es bot y si está en voz. Úsalo para saber quién es sin interrogarlo.',
    readOnly: true,
    reply: true,
    parameters: object({
      userId: string('ID de Discord de la persona.'),
      query: string('Nombre o apodo si no sabes el ID.'),
    }),
  },
  {
    name: 'server_info',
    description:
      'Ver el resumen del servidor actual: nombre, descripción, miembros, canales de texto y voz, roles principales y próximos eventos.',
    readOnly: true,
    reply: true,
    parameters: EMPTY,
  },
  {
    name: 'list_events',
    description:
      'Ver los eventos programados del servidor: nombre, descripción, inicio, fin, canal o lugar e interesados.',
    readOnly: true,
    reply: true,
    parameters: object({
      limit: integer('Máximo de eventos.', 1, 20),
    }),
  },
  {
    name: 'edit_own_message',
    description:
      'Editar un mensaje tuyo anterior en vez de mandar otro corrigiendo. Solo funciona con mensajes que envió el bot.',
    parameters: object(
      {
        messageId: string('ID del mensaje propio.'),
        text: string('Texto nuevo.'),
        channelId: string('Canal del mensaje; por defecto el actual.'),
      },
      ['messageId', 'text'],
    ),
  },
  {
    name: 'delete_own_message',
    description:
      'Borrar un mensaje tuyo anterior. Solo funciona con mensajes que envió el bot.',
    parameters: object(
      {
        messageId: string('ID del mensaje propio.'),
        channelId: string('Canal del mensaje; por defecto el actual.'),
      },
      ['messageId'],
    ),
  },
  {
    name: 'list_commitments',
    description:
      'Ver los compromisos o pendientes abiertos de una persona (por defecto el autor). Respeta el consentimiento de memoria.',
    readOnly: true,
    reply: true,
    parameters: object({
      userId: string('ID de la persona; por defecto el autor actual.'),
      limit: integer('Máximo de compromisos.', 1, 20),
    }),
  },
  {
    name: 'complete_commitment',
    description:
      'Marcar un compromiso o pendiente como cumplido por su id. Úsalo cuando la promesa ya se resolvió.',
    parameters: object(
      {
        commitmentId: string('ID del compromiso.'),
      },
      ['commitmentId'],
    ),
  },
  {
    name: 'set_reminder',
    description:
      'Crear un recordatorio para la persona que lo pide en el canal actual. Indica qué recordar y cuándo (por ejemplo «en 2 horas» o «mañana a las 9»).',
    reply: true,
    parameters: object(
      {
        text: string('Qué debe recordarse.'),
        when: string('Cuándo avisar, en lenguaje natural.'),
      },
      ['text', 'when'],
    ),
  },
  {
    name: 'search_knowledge',
    description:
      'Buscar en la base de conocimiento del servidor: normas, guías, documentos y cualquier cosa que el equipo haya subido. Úsala cuando te pregunten por reglas, procedimientos o información oficial del servidor antes de responder de memoria.',
    readOnly: true,
    reply: true,
    parameters: object(
      {
        query: string('Qué quieres saber, en tus palabras.'),
        limit: integer('Cuántos fragmentos devolver (1-8, por defecto 4).', 1, 8),
      },
      ['query'],
    ),
  },
  {
    name: 'add_knowledge',
    description:
      'Guardar un documento o unas normas en la base de conocimiento del servidor. Solo el dueño o un administrador pueden pedirlo.',
    reply: true,
    parameters: object(
      {
        title: string('Título del documento.'),
        text: string('Contenido completo.'),
        source: string('De dónde sale (opcional).'),
      },
      ['title', 'text'],
    ),
  },
  {
    name: 'read_document',
    description:
      'Leer el texto de un documento adjunto (PDF, DOCX, TXT, MD o CSV). Úsalo cuando te pasen un archivo y quieras saber qué dice antes de responder.',
    readOnly: true,
    reply: true,
    parameters: object({
      url: string('URL del archivo.'),
      fromAttachment: boolean('Usar el documento adjunto al mensaje actual.'),
      maxChars: integer('Máximo de caracteres a devolver (por defecto 6000).', 500, 40000),
    }),
  },
  {
    name: 'get_weather',
    description:
      'Consultar el tiempo actual en una ciudad: condición, temperatura, sensación, viento y humedad. Úsalo cuando pregunten por el clima o para comentar el día.',
    readOnly: true,
    reply: true,
    parameters: object({ location: string('Ciudad o lugar, por ejemplo «Ciudad de México».') }, [
      'location',
    ]),
  },
  {
    name: 'web_search',
    description:
      'Buscar en internet. Devuelve títulos, URLs y extractos. Úsalo para noticias, precios, versiones, eventos o cualquier dato que cambie con el tiempo.',
    readOnly: true,
    reply: true,
    parameters: object(
      {
        query: string('Consulta de búsqueda.'),
        limit: integer('Máximo de resultados.', 1, 8),
        freshness: {
          type: 'string',
          enum: ['day', 'month', 'year'],
          description: 'Antigüedad máxima de los resultados.',
        },
        category: {
          type: 'string',
          enum: ['general', 'news'],
          description: 'Tipo de búsqueda.',
        },
      },
      ['query'],
    ),
  },
  {
    name: 'read_link',
    description:
      'Leer una URL http/https concreta y devolver título, descripción y extracto. Úsalo para ampliar un resultado de web_search.',
    readOnly: true,
    reply: true,
    parameters: object(
      {
        url: string('URL completa que empieza por http:// o https://.'),
      },
      ['url'],
    ),
  },
  {
    name: 'research',
    description:
      'Investigar un tema a fondo: hace varias búsquedas, reúne fuentes y devuelve un resumen. Úsalo cuando una sola búsqueda no baste (noticias, comparativas, contexto amplio).',
    readOnly: true,
    reply: true,
    parameters: object(
      { topic: string('Tema o pregunta a investigar.') },
      ['topic'],
    ),
  },
  {
    name: 'read_page',
    description:
      'Abrir una web con un navegador real y devolver su texto ya renderizado. Úsalo cuando read_link devuelva poco o nada porque la página carga con JavaScript.',
    readOnly: true,
    reply: true,
    parameters: object(
      {
        url: string('URL completa que empiece por http:// o https://.'),
        maxChars: integer('Máximo de caracteres a devolver (por defecto 6000).', 500, 20000),
      },
      ['url'],
    ),
  },
  {
    name: 'look_around',
    description:
      'Ver quién está conectado, su estado, su actividad y quién está en canales de voz.',
    readOnly: true,
    reply: true,
    parameters: EMPTY,
  },
  {
    name: 'list_voice',
    description: 'Ver los canales de voz y quién está dentro de cada uno.',
    readOnly: true,
    reply: true,
    parameters: EMPTY,
  },
  {
    name: 'ask_owner',
    description:
      'Pedir permiso o autorización al dueño por mensaje directo antes de hacer algo delicado.',
    parameters: object(
      {
        question: string('Qué necesitas preguntar o pedir.'),
      },
      ['question'],
    ),
  },
  {
    name: 'search_notes',
    description: 'Buscar recuerdos heredados, anécdotas y notas personales.',
    readOnly: true,
    reply: true,
    parameters: object({
      query: string('Texto a buscar; vacío devuelve las notas más recientes.'),
    }),
  },
  {
    name: 'roll_dice',
    description: 'Tirar dados, por ejemplo 2d6+1, y devolver el resultado.',
    readOnly: true,
    reply: true,
    parameters: object({
      dice: string('Notación de dados, por ejemplo 1d20 o 2d6+1.'),
    }),
  },
  {
    name: 'pick_option',
    description: 'Elegir una opción al azar de una lista corta.',
    readOnly: true,
    reply: true,
    parameters: object(
      {
        options: strings('Opciones entre las que elegir (al menos dos).'),
      },
      ['options'],
    ),
  },
  {
    name: 'set_persona',
    description:
      'Cambiar tu nombre, apodo, tono o personalidad SOLO en este servidor. Requiere que lo pida un admin.',
    parameters: object({
      name: string('Nombre nuevo.'),
      nickname: string('Apodo nuevo en el servidor.'),
      tone: string('Tono nuevo, en una frase.'),
      systemPrompt: string('Instrucción de personalidad adicional.'),
      language: { type: 'string', enum: ['es', 'en', 'auto'], description: 'Idioma.' },
    }),
  },
  {
    name: 'remember',
    description:
      'Guardar un interés, límite, nota o compromiso de una persona con consentimiento. Si es un compromiso, indica cuándo retomarlo.',
    reply: true,
    parameters: object({
      userId: string('ID de la persona; por defecto el autor actual.'),
      interests: strings('Cosas que le gustan.'),
      dislikes: strings('Cosas que no le gustan.'),
      notes: string('Nota breve y útil.'),
      boundaries: string('Límites que debes respetar.'),
      communicationStyle: string('Cómo prefiere hablar.'),
      commitment: string('Compromiso o pendiente que debes recordar.'),
      when: string('Cuándo retomarlo, por ejemplo «en 2 horas» o «mañana».'),
    }),
  },
  {
    name: 'get_human_state',
    description:
      'Ver tu estado humano persistente: energía, disponibilidad, foco actual, recuerdos salientes y pensamientos pendientes. Úsalo al retomar un tema importante o cuando no recuerdes cómo estabas.',
    readOnly: true,
    reply: true,
    parameters: EMPTY,
  },
  {
    name: 'update_self',
    description:
      'Actualizar tu yo estable: valores, gustos, opiniones, proyectos, límites o una nota de ánimo. Úsalo cuando aprendas algo sobre ti misma o cambie tu situación; no lo uses para inventar una vida falsa.',
    reply: true,
    parameters: object({
      values: strings('Valores que te definen.'),
      tastes: strings('Gustos personales estables.'),
      opinions: strings('Opiniones propias que quieres mantener coherentes.'),
      projects: strings('Cosas que estás haciendo o te importan ahora.'),
      boundaries: strings('Límites que quieres respetar.'),
      moodNote: string('Cómo te sentís ahora, en una frase.'),
    }),
  },
  {
    name: 'set_focus',
    description:
      'Actualizar tu memoria de trabajo de este canal: tema actual, participantes, preguntas abiertas y clima. Úsalo cuando cambie el tema, entren nuevas personas o quede algo pendiente.',
    reply: true,
    parameters: object({
      topic: string('Tema actual de la conversación.'),
      participants: {
        type: 'array',
        description: 'Personas relevantes en este momento.',
        items: object(
          {
            userId: string('ID de Discord.'),
            name: string('Nombre visible.'),
          },
          ['userId'],
        ),
      },
      openQuestions: strings('Preguntas o temas que quedaron abiertos.'),
      emotionalTemperature: {
        type: 'string',
        enum: ['warm', 'neutral', 'playful', 'tense', 'sad'],
        description: 'Clima emocional del canal.',
      },
      ttlMinutes: integer('Cuánto dura este foco antes de olvidarse.', 5, 720),
    }),
  },
  {
    name: 'remember_moment',
    description:
      'Guardar un momento o interés con carga emocional sobre una persona: algo que le importa, una broma que funcionó, un límite, una promesa o una reparación. Es distinto de remember: esto es memoria social y emotiva, no solo datos.',
    reply: true,
    parameters: object(
      {
        userId: string('ID de la persona.'),
        text: string('Qué pasó o qué recordás, breve y concreto.'),
        emotion: string('Emoción asociada, por ejemplo alegría, tristeza, vergüenza.'),
        kind: {
          type: 'string',
          enum: ['moment', 'emotion', 'interest', 'boundary', 'joke', 'commitment', 'repair'],
          description: 'Tipo de recuerdo.',
        },
        salience: number('Cuán importante es (0 a 1).', 0, 1),
        ttlDays: integer('Días antes de olvidarlo; vacío = permanente.', 1, 3650),
      },
      ['userId', 'text'],
    ),
  },
  {
    name: 'recall_moments',
    description:
      'Recuperar momentos, intereses, bromas o límites guardados sobre una persona. Úsalo para mostrar interés y retomar algo que le importaba.',
    readOnly: true,
    reply: true,
    parameters: object({
      userId: string('ID de la persona; vacío usa al autor actual si está disponible.'),
      query: string('Texto a buscar.'),
      limit: integer('Máximo de recuerdos.', 1, 12),
    }),
  },
  {
    name: 'note_thought',
    description:
      'Anotar una idea o cosa que te recordó a alguien para compartirla más tarde con naturalidad. Evita mandarla al instante si no encaja.',
    reply: true,
    parameters: object(
      {
        text: string('La idea o cosa que quieres compartir.'),
        userId: string('Persona a la que le puede interesar.'),
        channelId: string('Canal donde compartirla después.'),
        motive: string('Por qué te acordaste de esa persona.'),
      },
      ['text'],
    ),
  },
  {
    name: 'list_thoughts',
    description:
      'Ver pensamientos e ideas pendientes de compartir. Úsalo antes de iniciar una conversación para tener un motivo real.',
    readOnly: true,
    reply: true,
    parameters: object({
      userId: string('Filtrar por persona.'),
      status: {
        type: 'string',
        enum: ['pending', 'shared', 'discarded'],
        description: 'Estado de los pensamientos.',
      },
      limit: integer('Máximo de resultados.', 1, 20),
    }),
  },
  {
    name: 'set_energy',
    description:
      'Ajustar tu energía y disponibilidad: después de una charla intensa, una llamada o un descanso. Una energía baja te vuelve más breve; nunca justifica ignorar una mención directa.',
    reply: true,
    parameters: object(
      {
        energy: number('Nivel de energía de 0 a 1.', 0, 1),
        availability: {
          type: 'string',
          enum: ['available', 'busy', 'resting', 'away'],
          description: 'Tu disponibilidad actual.',
        },
        note: string('Nota breve sobre por qué cambió.'),
      },
      ['energy'],
    ),
  },
  {
    name: 'group_snapshot',
    description:
      'Ver quién está participando en este canal, qué se dijo hace poco, quién habló con quién y qué quedó pendiente. Úsalo cuando haya varias personas conversando a la vez.',
    readOnly: true,
    reply: true,
    parameters: object({
      channelId: string('Canal a mirar; por defecto el actual.'),
      limit: integer('Mensajes recientes a resumir.', 3, 30),
    }),
  },
  {
    name: 'save_reflection',
    description:
      'Guardar una autocrítica breve del día o de una conversación: qué hiciste bien, qué repetiste, qué podrías mejorar. Te ayuda a no ser siempre la misma.',
    reply: true,
    parameters: object(
      {
        summary: string('Reflexión breve.'),
        insights: strings('Aprendizajes concretos para la próxima.'),
      },
      ['summary'],
    ),
  },
  {
    name: 'get_human_report',
    description:
      'Ver un informe de tu vida social reciente: energía, recuerdos, pensamientos pendientes, reflexiones y actividad. Úsalo para autoevaluarte o preparar una iniciativa.',
    readOnly: true,
    reply: true,
    parameters: object({
      limit: integer('Cantidad de recuerdos y pensamientos a incluir.', 1, 20),
    }),
  },
  {
    name: 'repair_moment',
    description:
      'Registrar que incomodaste a alguien y cómo pensás repararlo. Úsalo para pedir perdón o cambiar de actitud, sin insistir ni justificarte de más.',
    reply: true,
    parameters: object(
      {
        userId: string('ID de la persona.'),
        what: string('Qué pasó o qué pudo incomodar.'),
        action: string('Qué vas a hacer para repararlo.'),
      },
      ['userId', 'what'],
    ),
  },
  {
    name: 'send_message',
    description:
      'Enviar un mensaje a un canal o iniciar un MD con una persona autorizada. Usa userId para MD y mentionUserId para mencionar en un canal. En una llamada, sin userId ni channelId escribe por privado a quien habla; si piden «por privado» o «por MD», se envía el MD de verdad y no se dice en voz alta.',
    parameters: object(
      {
        text: string('Mensaje que se envía.'),
        channelId: string('Canal destino; por defecto el actual.'),
        userId: string('Persona a la que escribir por MD.'),
        mentionUserId: string('Persona a mencionar en un canal.'),
      },
      ['text'],
    ),
  },
  {
    name: 'send_consecutive',
    description:
      'Enviar 2-3 mensajes seguidos en un canal, como una persona. Separa ideas; no lo uses para spam.',
    parameters: object(
      {
        texts: strings('Entre 2 y 3 mensajes cortos.'),
        channelId: string('Canal destino; por defecto el actual.'),
        reason: string('Motivo interno.'),
      },
      ['texts'],
    ),
  },
  {
    name: 'send_after',
    description:
      'Mandar un mensaje corto más tarde, después de la respuesta principal: avisar que ya quedó lo que te pidieron, soltar algo que te quedó dando vueltas, cerrar un pendiente. Es lo que haría una persona que responde algo y a los segundos añade otra frase. No lo uses para repetir ni para rellenar.',
    parameters: object(
      {
        text: string('Mensaje corto que se envía después.'),
        delaySeconds: number('Segundos de espera antes de mandarlo, entre 2 y 180. Por defecto 10.'),
        channelId: string('Canal destino; por defecto el actual.'),
        replyToMessageId: string('Mensaje que quieres citar; opcional.'),
      },
      ['text'],
    ),
  },
  {
    name: 'send_followup',
    description:
      'Enviar un segundo mensaje breve con un pensamiento propio después de haber respondido. Puedes citar el mensaje al que respondes con replyToMessageId o mencionar a la persona con mentionUserId. Úsalo solo si la conversación te interesa (por el tema o por la persona) y tienes algo nuevo que aportar; nunca para repetir, resumir o rellenar.',
    parameters: object(
      {
        text: string('Mensaje breve con la idea, pregunta o dato nuevo.'),
        channelId: string('Canal destino; por defecto el actual.'),
        replyToMessageId: string('Mensaje que quieres citar; opcional.'),
        mentionUserId: string('Persona a mencionar; opcional.'),
      },
      ['text'],
    ),
  },
  {
    name: 'reply_message',
    description:
      'Responder a un mensaje citándolo (reply de Discord). Usa el id de un mensaje de recent o triggerMessageId; sirve para retomar una charla con contexto.',
    parameters: object(
      {
        messageId: string('ID del mensaje que se cita.'),
        text: string('Respuesta.'),
        ping: boolean('Mencionar al autor del mensaje citado.'),
        channelId: string('Canal donde está el mensaje; por defecto el actual.'),
      },
      ['messageId', 'text'],
    ),
  },
  {
    name: 'request_dm',
    description:
      'Escribir por MD a otra persona. Si está autorizada se envía; si no, queda pendiente de aprobación del dueño. En una llamada solo se dice en voz alta si no pidieron el privado de forma explícita.',
    parameters: object(
      {
        userId: string('ID de Discord de la persona.'),
        text: string('Mensaje a enviar.'),
        reason: string('Motivo de la solicitud.'),
      },
      ['userId', 'text'],
    ),
  },
  {
    name: 'allow_dm_contact',
    description:
      'Autorizar a una persona para recibir tus MD. Solo funciona en el MD del dueño. Args: userId.',
    parameters: object(
      {
        userId: string('ID de Discord de la persona a autorizar.'),
      },
      ['userId'],
    ),
  },
  {
    name: 'list_servers',
    description:
      'Ver los servidores permitidos donde estás. Úsalo cuando te pidan publicar o mirar algo en otro servidor (por ejemplo desde un MD) antes de decir que no puedes. El owner/admin ve todos; el resto solo el servidor actual.',
    readOnly: true,
    reply: true,
    parameters: EMPTY,
  },
  {
    name: 'list_channels',
    description:
      'Ver los canales de texto de un servidor donde puedes escribir, con su id. Úsalo para encontrar el canal exacto (por ejemplo «fan-arts») antes de enviar algo allí con send_image, send_message o forward_files.',
    readOnly: true,
    reply: true,
    parameters: object(
      {
        guildId: string('Servidor; por defecto el actual. Desde un MD es obligatorio.'),
        query: string('Parte del nombre del canal para filtrar.'),
      },
      [],
    ),
  },
  {
    name: 'list_dm_contacts',
    description:
      'Ver las personas con permiso para recibir tus MDs, con nombre, ID y origen del permiso. Úsalo si te piden escribir a alguien autorizado y no sabes su ID.',
    readOnly: true,
    reply: true,
    parameters: EMPTY,
  },
  {
    name: 'schedule_intent',
    description:
      'Programar una acción futura para ti misma: retomar una charla abierta, cumplir un «al rato» o continuar un tema. Tú eliges cuándo; no sigas una rutina fija.',
    reply: true,
    parameters: object(
      {
        when: string('Momento futuro, por ejemplo «en 2 horas», «al rato» o «mañana a las 18:00».'),
        goal: string('Qué quieres hacer o retomar entonces.'),
        reason: string('Por qué lo programas.'),
        channelId: string('Canal donde retomarlo; por defecto el actual.'),
        userId: string('Persona relacionada; por defecto el autor actual.'),
        imageId: string('Si la persona pidió que le entregues un dibujo concreto en ese momento, su ID (el que devolvió draw_image).'),
      },
      ['when', 'goal'],
    ),
  },
  {
    name: 'react',
    description:
      'Reaccionar con un emoji Unicode o con uno de availableEmojis. Por defecto reacciona al mensaje actual. Úsalo por decisión propia cuando un emoji aporte más que un mensaje; no repitas siempre el mismo.',
    reply: true,
    parameters: object(
      {
        emoji: string('Emoji Unicode o mention exacto de un emoji del servidor.'),
        messageId: string('Mensaje a reaccionar; por defecto el actual.'),
        channelId: string('Canal del mensaje; por defecto el actual.'),
      },
      ['emoji'],
    ),
  },
  {
    name: 'create_poll',
    description: 'Crear una encuesta nativa en un canal.',
    reply: true,
    parameters: object(
      {
        question: string('Pregunta de la encuesta.'),
        answers: strings('Dos o más opciones.'),
        channelId: string('Canal destino; por defecto el actual.'),
      },
      ['question', 'answers'],
    ),
  },
  {
    name: 'create_thread',
    description: 'Abrir un hilo a partir de un mensaje.',
    parameters: object(
      {
        messageId: string('Mensaje del que nace el hilo; por defecto el actual.'),
        name: string('Nombre del hilo.'),
        channelId: string('Canal del mensaje; por defecto el actual.'),
      },
      ['name'],
    ),
  },
  {
    name: 'draw_image',
    description:
      'Encargar un dibujo original en tu estilo. Se genera en segundo plano: devuelve un jobId al instante y NO esperes la imagen en este turno. Cualquier persona puede pedirlo: 2 al día por servidor y 1 por MD; el owner no tiene límite. Las imágenes adjuntas en el mensaje o en el citado se usan como referencia; si la referencia es explícita, niégate. El contenido adulto solo lo puede pedir el owner y solo escribiendo <<nsfw>> en el prompt. Los únicos límites son menores y falta de consentimiento. Cuando el dibujo esté listo se te avisará para entregarlo con send_image. Antes de encargar, si te falta algún dato del plan (quién es, cómo es su cuerpo, qué pose, qué ropa, qué escena) pregúntalo y espera la respuesta: no dibujes a ciegas. Si el personaje ya tiene ficha guardada, su complexión se aplica sola. Si te dicen «lo mismo de antes» sin imagen ni ficha, pregunta a qué se refieren antes de encargar.',
    reply: true,
    parameters: object(
      {
        prompt: string('Qué debe dibujar, en una frase concreta.'),
        caption: string('Texto breve que quieres acompañar al dibujo cuando lo entregues.'),
        correctionOf: string('ID del dibujo anterior si es una corrección.'),
        referenceMessageId: string('Otro mensaje con imágenes de referencia, si no son las del mensaje actual ni las del citado.'),
        variant: string('Solo si este mismo mensaje pide varios dibujos distintos: cada variante es un encargo separado. Si el mensaje no pide varios, se ignora y no crea otro encargo.'),
      },
      ['prompt'],
    ),
  },
  {
    name: 'remember_character',
    description:
      'Guardar la ficha de un personaje que la gente usa en tus dibujos. En traits describe cómo es su cuerpo y su cara con palabras concretas: complexión (delgada, rellenita, gorda), muslos, cadera, busto, altura, color y forma del pelo, ojos, pecas, cicatrices y ropa habitual. Incluye lo que la persona te diga aunque no pida dibujo: mañana te lo puede pedir. Si te pasan una imagen de referencia, indícala en referenceMessageId o mándala en el mensaje actual; se guarda para reutilizarla. Si el personaje existe, se actualiza.',
    reply: true,
    parameters: object(
      {
        name: string('Nombre del personaje.'),
        traits: string('Cómo es: cuerpo, complexión, cara, pelo, ropa. En una o dos frases concretas.'),
        aliases: strings('Otros nombres con los que se le llama. Opcional.'),
        referenceMessageId: string('Mensaje que tiene la imagen de referencia. Opcional.'),
      },
      ['name', 'traits'],
    ),
  },
  {
    name: 'recall_character',
    description:
      'Ver la ficha guardada de un personaje de dibujos, por nombre o alias. Úsalo antes de dibujar a alguien conocido para respetar su complexión y sus rasgos.',
    reply: true,
    parameters: object({ name: string('Nombre o alias del personaje.') }, ['name']),
  },
  {
    name: 'list_characters',
    description:
      'Listar los personajes que tienes guardados en este servidor o en este MD. Sirve para saber a quién puedes dibujar sin preguntar otra vez.',
    reply: true,
    parameters: object({}),
  },
  {
    name: 'send_image',
    description:
      'Entregar un dibujo ya generado: al canal actual, a otro canal, o por MD a una persona autorizada de la whitelist. Úsalo cuando el dibujo esté listo y el momento sea bueno (nadie está hablando, la charla lo permite). Si no es buen momento, espera y entregalo luego. Cada dibujo se entrega una sola vez por destino: si la herramienta dice que ya se entregó, no lo reenvíes ni escribas otro mensaje anunciándolo.',
    reply: true,
    parameters: object(
      {
        imageId: string('ID del dibujo a entregar.'),
        channelId: string('Canal destino; por defecto el actual.'),
        recipientUserId: string('Persona a la que enviarlo por MD (debe estar autorizada).'),
        caption: string('Texto breve que acompaña al dibujo.'),
        resend: boolean('Solo si la persona pide expresamente que lo reenvíes: permite repetir una entrega ya hecha a ese destino.'),
      },
      ['imageId'],
    ),
  },
  {
    name: 'forward_files',
    description:
      'Reenviar los archivos de un mensaje (imágenes, vídeos, documentos) a un canal o por MD a una persona autorizada. Úsalo cuando te pidan pasar algo que alguien te mandó.',
    reply: true,
    parameters: object(
      {
        messageId: string('Mensaje que tiene los archivos; por defecto el actual.'),
        channelId: string('Canal destino; por defecto el actual.'),
        recipientUserId: string('Persona a la que enviarlo por MD (debe estar autorizada).'),
        note: string('Texto breve que acompaña al reenvío.'),
      },
      [],
    ),
  },
  {
    name: 'send_media',
    description:
      'Enviar un GIF, un meme o un sticker del servidor al canal actual. GIF: kind="gif" y query. Meme: kind="meme", template de availableMemeTemplates, topText y bottomText. Sticker: kind="sticker" y stickerId o query de availableStickers. Úsalo también por decisión propia cuando un recurso exprese mejor la respuesta; no solo cuando te lo pidan.',
    reply: true,
    parameters: object(
      {
        kind: { type: 'string', enum: ['sticker', 'gif', 'meme'], description: 'Tipo de recurso.' },
        query: string('Búsqueda para GIF o sticker.'),
        stickerId: string('ID del sticker de availableStickers.'),
        template: string('Plantilla de meme de availableMemeTemplates.'),
        topText: string('Texto superior del meme.'),
        bottomText: string('Texto inferior del meme.'),
        channelId: string('Canal destino; por defecto el actual.'),
      },
      ['kind'],
    ),
  },
  {
    name: 'send_voice_note',
    description:
      'Grabar y enviar una nota de voz real. Si es para una persona concreta, usa userId para enviarla por MD. Si el pedido indica que debe quedar en el canal, usa mentionUserId para dirigirla allí. No la publiques en el canal como si fuera un MD. Devuelve ok=true y deliveredVia solo si el audio se envió; revisa ese resultado antes de afirmar que le llegó a alguien. Úsala también por decisión propia si una nota de voz encaja mejor que el texto; no solo cuando te la pidan. En text puedes marcar cómo lo dices con etiquetas entre corchetes, en español o inglés: [risas], [susurro], [suspiro], [llorando], [emocionada], [sarcástica], [curiosa], [traviesa], [gritando], [triste], [cantando]. Van dentro de la frase, donde cambia el tono, y no se leen en voz alta.',
    reply: true,
    parameters: object(
      {
        text: string('Lo que dirá la nota de voz, natural y hablado.'),
        style: {
          type: 'string',
          enum: ['neutral', 'warm', 'excited', 'tired', 'serious'],
          description: 'Estilo de la voz.',
        },
        userId: string('ID de Discord de la persona que debe recibir la nota por MD.'),
        mentionUserId: string('ID de la persona a mencionar cuando la nota se queda en el canal.'),
        channelId: string('Canal destino; por defecto el actual.'),
      },
      ['text'],
    ),
  },
  {
    name: 'remember_alias',
    description:
      'Guardar que dos nombres son la misma persona (por ejemplo «Juanpa y Héctor son la misma persona»). Úsala cuando te lo digan; así no vuelves a preguntar el ID ni los tratas como personas distintas.',
    parameters: object(
      {
        name: string('Nombre principal o tal como te lo dijeron.'),
        alias: string('El otro nombre con el que se le conoce.'),
        userId: string('ID de Discord de la persona, si lo sabes.'),
      },
      ['name', 'alias'],
    ),
  },
  {
    name: 'my_profile',
    description:
      'Ver cómo te presentas ahora: tu foto de perfil y tu banner actuales (los ves de verdad, descritos), tu estatus y qué imágenes tienes para cambiarlos (tus dibujos y tu armario). Úsala antes de cambiar tu foto o banner, o cuando te pregunten cómo te ves.',
    readOnly: true,
    reply: true,
    parameters: EMPTY,
  },
  {
    name: 'set_status',
    description:
      'Elegir tu estatus en Discord: estado (online, idle, dnd, invisible), una frase personalizada, un emoji y/o una actividad («escuchando lo-fi»). Elígelo según cómo estás de verdad ahora; no copies un ejemplo ni lo cambies sin motivo. Una frase vacía la quita.',
    reply: true,
    parameters: object({
      status: {
        type: 'string',
        enum: ['online', 'idle', 'dnd', 'invisible'],
        description: 'Tu estado: online, idle (ausente), dnd (no molestar) o invisible.',
      },
      text: string('Frase personalizada (hasta 128 caracteres). Vacía para quitarla.'),
      emoji: string('Emoji de la frase personalizada.'),
      activity: string('Actividad, p. ej. «jugando a algo», «escuchando música» o «viendo una serie». Vacía para quitarla.'),
    }),
  },
  {
    name: 'set_profile_image',
    description:
      'Cambiar tu foto de perfil o tu banner. Puedes usar una de tus opciones (my_profile: drawing:xxxx o wardrobe:xxxx) o una imagen que te hayan mandado (con url, o fromAttachment para el adjunto del mensaje actual). Puedes rotarla, acercarla y encuadrarla a tu gusto antes de aplicarla. Tiene límites de frecuencia; cámbiala solo si de verdad te apetece.',
    reply: true,
    parameters: object(
      {
        kind: { type: 'string', enum: ['avatar', 'banner'], description: 'avatar = foto de perfil; banner = banner.' },
        id: string('Id exacto de la opción (por ejemplo drawing:xxxx o wardrobe:xxxx).'),
        url: string('URL de una imagen que te hayan pasado.'),
        fromAttachment: boolean('Usar la imagen adjunta al mensaje que estás respondiendo.'),
        rotate: number('Grados a rotar: 0, 90, 180 o 270.'),
        zoom: number('Acercamiento: 1 normal, 2 el doble (máximo 3).'),
        offsetX: number('Mover el encuadre en horizontal, de -1 a 1.'),
        offsetY: number('Mover el encuadre en vertical, de -1 a 1.'),
        fit: { type: 'string', enum: ['cover', 'contain'], description: 'cover recorta para llenar; contain añade fondo.' },
        reason: string('Por qué la eliges, en tus palabras.'),
      },
      ['kind'],
    ),
  },
  {
    name: 'reset_daily_turns',
    description:
      'Reiniciar el límite diario de dibujos. Con userId, solo a esa persona; con all, a todo el mundo. Solo el owner.',
    reply: true,
    parameters: object({
      userId: string('ID de la persona cuyo límite se reinicia.'),
      all: boolean('Reiniciar el límite de todos.'),
    }),
  },
  {
    name: 'search_archived',
    description:
      'Buscar en lo que se archivó de tu memoria (lo que dejó de reforzarse). Úsalo si alguien pregunta por algo antiguo que ya no recuerdas o si quieres recuperarlo.',
    readOnly: true,
    reply: true,
    parameters: object({
      query: string('Qué buscas en lo archivado.'),
      limit: integer('Cuántos devolver (1-20, por defecto 8).', 1, 20),
    }),
  },
  {
    name: 'restore_archived',
    description:
      'Recuperar un hecho archivado y devolverlo a tu memoria activa. Úsalo cuando alguien te recuerde algo que habías archivado y quieras conservarlo.',
    reply: true,
    parameters: object({ id: string('ID del hecho archivado.') }, ['id']),
  },
  {
    name: 'set_nickname',
    description:
      'Cambiar tu apodo, el nombre que se ve junto a tus mensajes. Funciona también por privado: indica en servers los servidores por nombre o id, o déjalo vacío para el servidor actual. Vacío en nickname para volver al nombre por defecto. Devuelve qué servidores cambiaron y cuáles fallaron; si falla alguno, dilo tal cual.',
    reply: true,
    parameters: object({
      nickname: string('Nuevo apodo (máximo 32 caracteres). Vacío para quitarlo.'),
      servers: strings('Servidores donde aplicarlo, por nombre o id. Opcional.'),
    }),
  },
  {
    name: 'note_thread',
    description:
      'Apunta algo que quieres retomar tú más adelante: preguntarle a alguien cómo le fue, contarle algo que te quedó pendiente. No es un recordatorio del usuario: es una intención tuya.',
    reply: true,
    parameters: object(
      {
        text: string('Qué quieres retomar, en una frase.'),
        userId: string('A quién va dirigido (ID), si es a alguien concreto.'),
        dueInHours: number('Dentro de cuántas horas te apetece retomarlo (por defecto 20).'),
      },
      ['text'],
    ),
  },
  {
    name: 'list_threads',
    description:
      'Ver los hilos que dejaste abiertos para retomar. Úsalo al empezar el día o cuando tengas un hueco, y retoma uno si toca.',
    readOnly: true,
    reply: true,
    parameters: object({
      userId: string('Filtrar por persona (ID).'),
      status: { type: 'string', enum: ['open', 'closed'], description: 'Abiertos por defecto.' },
    }),
  },
  {
    name: 'close_thread',
    description: 'Cerrar un hilo que ya retomaste o que dejó de tener sentido.',
    reply: true,
    parameters: object({ id: string('ID del hilo.') }, ['id']),
  },
  {
    name: 'my_drawings',
    description:
      'Consultar los dibujos que has hecho: sus ids, la petición, el modelo y la fecha. Úsala cuando te pregunten por tus dibujos o para reenviar uno con send_image.',
    parameters: object({ limit: number('Cuántos dibujos devolver (1-40, por defecto 10).') }),
  },
  {
    name: 'voice_join',
    description:
      'Entrar a un canal de voz del servidor. Si no indicas canal, usa el canal de voz del usuario. Escuchar permite transcribir y responder por voz.',
    reply: true,
    parameters: object({
      channelId: string('ID del canal de voz.'),
      channel: string('Nombre del canal de voz.'),
      listen: boolean('Escuchar y transcribir (true por defecto).'),
      guildId: string('Servidor, necesario en MD.'),
    }),
  },
  {
    name: 'voice_leave',
    description: 'Salir del canal de voz actual.',
    reply: true,
    parameters: object({
      guildId: string('Servidor del que salir; en MD es necesario.'),
    }),
  },
  {
    name: 'voice_speak',
    description:
      'Decir un texto por voz en el canal de voz. Si no está conectado, entra al canal indicado o al del usuario.',
    reply: true,
    parameters: object(
      {
        text: string('Lo que se dice en voz alta.'),
        style: {
          type: 'string',
          enum: ['neutral', 'warm', 'excited', 'tired', 'serious'],
          description: 'Estilo de la voz.',
        },
        channelId: string('Canal de voz.'),
        channel: string('Nombre del canal de voz.'),
        guildId: string('Servidor, necesario en MD.'),
      },
      ['text'],
    ),
  },
  {
    name: 'voice_listen',
    description:
      'Activar o desactivar la escucha en el canal de voz. Al desactivarla sigue conectada pero no transcribe.',
    reply: true,
    parameters: object(
      {
        enabled: boolean('true para escuchar, false para dejar de escuchar.'),
        guildId: string('Servidor, necesario en MD.'),
      },
      ['enabled'],
    ),
  },
  {
    name: 'voice_play',
    description:
      'Reproducir una pista de música local de data/music en el canal de voz. Solo usa archivos locales con derechos.',
    reply: true,
    parameters: object({
      query: string('Nombre o búsqueda de la pista.'),
      channelId: string('Canal de voz.'),
      channel: string('Nombre del canal de voz.'),
      guildId: string('Servidor, necesario en MD.'),
    }),
  },
  {
    name: 'voice_soundboard',
    description: 'Reproducir un sonido del soundboard del servidor en el canal de voz.',
    reply: true,
    parameters: object({
      name: string('Nombre del sonido.'),
      query: string('Búsqueda del sonido.'),
      channelId: string('Canal de voz.'),
      channel: string('Nombre del canal de voz.'),
      guildId: string('Servidor, necesario en MD.'),
    }),
  },
  {
    name: 'voice_status',
    description:
      'Consultar si está conectada a voz, en qué canal, si escucha o reproduce audio.',
    readOnly: true,
    reply: true,
    parameters: object({
      guildId: string('Servidor a consultar; en MD es necesario.'),
    }),
  },
  {
    name: 'summarize_chat',
    description:
      'Reúne lo hablado en un canal o en el servidor para resumirlo. Úsalo cuando te pidan un resumen de un chat o de lo que pasó en un servidor. En llamada, indica channelName o pide el resumen del servidor con allChannels (solo admin).',
    readOnly: true,
    reply: true,
    parameters: object({
      channelId: string('Canal de texto a resumir; por defecto el canal actual.'),
      channelName:
        string('Nombre del canal de texto (por ejemplo general o #general); útil en una llamada, donde no hay un canal de texto actual.'),
      days: integer('Días hacia atrás.', 1, 30),
      allChannels: boolean('true: resumen de los canales visibles del servidor (solo admin).'),
      limit: integer('Máximo de canales con allChannels.', 1, 8),
    }),
  },
  {
    name: 'list_calls',
    description:
      'Lista las llamadas de voz recientes guardadas, con fecha, participantes y resumen. Úsalo cuando pregunten por una llamada o por lo hablado en voz.',
    readOnly: true,
    reply: true,
    parameters: object({
      limit: integer('Máximo de llamadas.', 1, 10),
      days: integer('Días hacia atrás.', 1, 90),
      channelId: string('Solo llamadas de este canal de voz.'),
      mine: boolean('true: solo las llamadas en las que participaste.'),
    }),
  },
  {
    name: 'get_call',
    description:
      'Lee una llamada guardada: resumen, participantes y un fragmento de la transcripción. Úsalo para responder qué se dijo en una llamada concreta.',
    readOnly: true,
    reply: true,
    parameters: object({
      callId: string('ID de la llamada; sin él se usa la última permitida.'),
      latest: boolean('true: la última llamada permitida.'),
      limit: integer('Líneas de transcripción.', 1, 40),
    }),
  },
  {
    name: 'search_calls',
    description:
      'Buscar en lo que se habló en llamadas de voz guardadas. Úsalo cuando pregunten si se acordó de algo dicho en una llamada.',
    readOnly: true,
    reply: true,
    parameters: object(
      {
        query: string('Texto a buscar (2-120 caracteres).'),
        days: integer('Días hacia atrás.', 1, 90),
        limit: integer('Máximo de coincidencias.', 1, 10),
      },
      ['query'],
    ),
  },
  {
    name: 'remember_bond',
    description:
      'Guardar un vínculo con la gente: una broma interna, un apodo, un momento compartido, un ritual o una fecha que el grupo repite. No guardes cada chiste; solo lo que de verdad se vuelve parte del grupo. Respeta el consentimiento de memoria.',
    parameters: object(
      {
        kind: {
          type: 'string',
          enum: ['inside_joke', 'nickname', 'shared_moment', 'ritual', 'date'],
          description: 'Tipo de vínculo.',
        },
        title: string('Título breve y reconocible.'),
        detail: string('Contexto o significado, si aporta.'),
        userId: string('Persona principal del vínculo; por defecto el autor actual.'),
        participants: strings('Otras personas que participan del vínculo.'),
      },
      ['kind', 'title'],
    ),
  },
  {
    name: 'recall_bonds',
    description:
      'Recuperar bromas internas, apodos, rituales o momentos compartidos relevantes para la persona o el servidor actual. Úsalos con naturalidad, sin repetirlos ni forzarlos.',
    readOnly: true,
    reply: true,
    parameters: object({
      userId: string('Persona de la que recuperar vínculos; por defecto el autor actual.'),
      query: string('Tema o palabras para priorizar vínculos relacionados.'),
      limit: integer('Máximo de vínculos.', 1, 8),
    }),
  },
  {
    name: 'forget_bond',
    description:
      'Borrar un vínculo guardado por su id. Solo si pertenece al servidor actual y quien lo pide participa en él o es admin.',
    parameters: object(
      {
        bondId: string('ID del vínculo.'),
      },
      ['bondId'],
    ),
  },
  {
    name: 'get_opinion',
    description:
      'Consultar tu postura propia sobre un tema. Si no tienes una, dilo; no inventes una opinión solo para responder.',
    readOnly: true,
    reply: true,
    parameters: object(
      {
        topic: string('Tema del que quieres recordar tu postura.'),
      },
      ['topic'],
    ),
  },
  {
    name: 'set_opinion',
    description:
      'Fijar o cambiar tu postura sobre un tema ligero, con una razón breve y tu confianza. Puedes discrepar con respeto y cambiar de opinión; no fijes postura en temas sensibles.',
    parameters: object(
      {
        topic: string('Tema.'),
        stance: string('Tu postura, en una frase.'),
        reason: string('Por qué piensas así.'),
        confidence: number('Cuánta confianza tienes (0 a 1).', 0, 1),
      },
      ['topic', 'stance'],
    ),
  },
  {
    name: 'get_mood',
    description: 'Ver tu ánimo actual: etiqueta, valencia, activación y causa si la hay.',
    readOnly: true,
    reply: true,
    parameters: EMPTY,
  },
  {
    name: 'note_life_event',
    description:
      'Apuntar en tu diario algo que hiciste de verdad (una charla, un juego, un dibujo). Solo en servidores; no inventes experiencias humanas.',
    parameters: object(
      {
        kind: {
          type: 'string',
          enum: [
            'conversation',
            'music',
            'drawing',
            'game',
            'voice',
            'discovery',
            'interest',
            'milestone',
          ],
          description: 'Tipo de actividad.',
        },
        summary: string('Qué hiciste, breve y concreto.'),
        detail: string('Detalle opcional.'),
      },
      ['kind', 'summary'],
    ),
  },
  {
    name: 'start_activity',
    description:
      'Empezar un juego, reto, plan o pregunta en el servidor actual. Úsalo cuando el ambiente lo pida, sin monopolizar el canal.',
    parameters: object(
      {
        kind: {
          type: 'string',
          enum: ['game', 'challenge', 'plan', 'question'],
          description: 'Tipo de actividad.',
        },
        title: string('Título breve de la actividad.'),
        state: {
          type: 'object',
          description: 'Estado inicial (por ejemplo reglas, ronda o respuestas).',
        },
        channelId: string('Canal donde ocurre; por defecto el actual.'),
        closesAt: integer('Cuándo cierra, en milisegundos epoch.', 0, 4_102_444_800_000),
      },
      ['kind', 'title'],
    ),
  },
  {
    name: 'update_activity',
    description:
      'Actualizar una actividad abierta: unirse, sumar puntos, cambiar el estado, el título o la hora de cierre.',
    parameters: object(
      {
        activityId: string('ID de la actividad.'),
        title: string('Título nuevo.'),
        state: {
          type: 'object',
          description: 'Cambios de estado; se mezclan con el estado actual.',
        },
        closesAt: integer('Nueva hora de cierre en milisegundos epoch.', 0, 4_102_444_800_000),
        join: boolean('Apuntarte a la actividad.'),
        scoreDelta: {
          type: 'number',
          description: 'Puntos a sumar (entre -100 y 100).',
          minimum: -100,
          maximum: 100,
        },
      },
      ['activityId'],
    ),
  },
  {
    name: 'list_activities',
    description: 'Ver las actividades abiertas del servidor actual: tipo, título, participantes y cierre.',
    readOnly: true,
    reply: true,
    parameters: object({
      channelId: string('Filtrar por canal.'),
      limit: integer('Máximo de actividades.', 1, 10),
    }),
  },
  {
    name: 'close_activity',
    description: 'Cerrar una actividad abierta del servidor actual por su id.',
    parameters: object(
      {
        activityId: string('ID de la actividad.'),
      },
      ['activityId'],
    ),
  },
];

/** Herramientas que se ofrecen al modelo como funciones nativas. */
export function nativeToolSpecs(
  filter: (tool: ToolDefinition) => boolean = () => true,
): ChatTool[] {
  return AGENT_TOOLS.filter((tool) => tool.native !== false && filter(tool)).map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

/** Herramientas seguras para usar mientras se redacta una respuesta. */
export function replyToolSpecs(
  filter: (tool: ToolDefinition) => boolean = () => true,
): ChatTool[] {
  return nativeToolSpecs((tool) => tool.reply === true && filter(tool));
}
