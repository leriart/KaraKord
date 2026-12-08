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
    name: 'send_message',
    description:
      'Enviar un mensaje a un canal o iniciar un MD con una persona autorizada. Usa userId para MD y mentionUserId para mencionar en un canal.',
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
    name: 'reply_message',
    description:
      'Responder a un mensaje citándolo (reply de Discord). Úsalo cuando quieras dejar claro a qué mensaje contestas.',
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
      'Escribir por MD a otra persona. Si está autorizada se envía; si no, queda pendiente de aprobación del dueño.',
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
    name: 'list_dm_contacts',
    description:
      'Ver las personas con permiso para recibir tus MDs, con nombre, ID y origen del permiso.',
    readOnly: true,
    parameters: EMPTY,
  },
  {
    name: 'schedule_intent',
    description:
      'Programar una acción futura para ti misma. Tú eliges cuándo; no sigas una rutina fija.',
    reply: true,
    parameters: object(
      {
        when: string('Momento futuro, por ejemplo «en 2 horas» o «mañana a las 18:00».'),
        goal: string('Qué quieres hacer o retomar entonces.'),
        reason: string('Por qué lo programas.'),
        channelId: string('Canal donde retomarlo; por defecto el actual.'),
        userId: string('Persona relacionada; por defecto el autor actual.'),
      },
      ['when', 'goal'],
    ),
  },
  {
    name: 'react',
    description:
      'Reaccionar con un emoji Unicode o con uno de availableEmojis. Por defecto reacciona al mensaje actual.',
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
    name: 'send_media',
    description:
      'Enviar un GIF, un meme o un sticker del servidor al canal actual. GIF: kind="gif" y query. Meme: kind="meme", template de availableMemeTemplates, topText y bottomText. Sticker: kind="sticker" y stickerId o query de availableStickers.',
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
      'Grabar y enviar una nota de voz real al canal de texto. Úsalo cuando pidan un audio o cuando de verdad quieras hablar en vez de escribir. Devuelve ok=true solo si el audio se envió.',
    reply: true,
    parameters: object(
      {
        text: string('Lo que dirá la nota de voz, natural y hablado.'),
        style: {
          type: 'string',
          enum: ['neutral', 'warm', 'excited', 'tired', 'serious'],
          description: 'Estilo de la voz.',
        },
        channelId: string('Canal destino; por defecto el actual.'),
      },
      ['text'],
    ),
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
