import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

/**
 * Configuracion de KaraKord.
 *
 * El token de Discord NO se exige al importar el modulo: los tests y el build
 * deben poder cargar la configuracion sin credenciales. El arranque real llama
 * a assertRuntimeConfig() y falla con un mensaje claro si falta.
 */

const boolFromEnv = z
  .union([z.boolean(), z.string()])
  .transform((value) => {
    if (typeof value === 'boolean') return value;
    return ['1', 'true', 'yes', 'si', 'sí', 'on'].includes(value.toLowerCase());
  });

/** Un booleano opcional que trata la cadena vacía como “no definido”. */
const optionalBoolFromEnv = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  boolFromEnv.optional(),
);

const intFromEnv = (fallback: number, min = 0) =>
  z.coerce.number().int().min(min).default(fallback);
const numberFromEnv = (fallback: number, min = 0) =>
  z.coerce.number().min(min).default(fallback);

export const envSchema = z.object({
  NODE_ENV: z.string().default('development'),
  LOG_LEVEL: z.string().default('info'),
  LOG_PRETTY: boolFromEnv.default(true),

  // --- Discord ---
  DISCORD_TOKEN: z.string().optional(),
  DISCORD_CLIENT_ID: z.string().optional(),
  DISCORD_GUILD_ID: z.string().optional(),
  KARAKORD_MEMBER_EVENTS: boolFromEnv.default(false),
  KARAKORD_PRESENCE_EVENTS: boolFromEnv.default(false),

  // --- Proveedor de IA (compatible con OpenClaw) ---
  KARAKORD_GATEWAY_URL: z.string().url().default('http://127.0.0.1:18789'),
  KARAKORD_GATEWAY_TOKEN: z.string().optional(),
  KARAKORD_AGENT_ID: z.string().default('default'),
  KARAKORD_SESSION_PREFIX: z.string().default('karakord'),
  KARAKORD_GATEWAY_TIMEOUT_MS: intFromEnv(30_000, 1_000),
  KARAKORD_GATEWAY_MAX_RETRIES: intFromEnv(2),
  KARAKORD_GATEWAY_RETRY_BASE_MS: intFromEnv(400, 10),
  KARAKORD_STREAM_REPLIES: boolFromEnv.default(true),
  KARAKORD_MAX_CONCURRENT_BRAIN: intFromEnv(4, 1),

  // --- Identidad ---
  BOT_NAME: z.string().min(1).max(32).default('KaraKord'),
  BOT_NICKNAME: z.string().max(32).default(''),
  BOT_SYSTEM_PROMPT_FILE: z.string().default(''),

  // --- Acceso / whitelists ---
  KARAKORD_GUILD_POLICY: z.enum(['whitelist', 'all']).optional(),
  KARAKORD_GUILD_WHITELIST: z.string().default(''),
  KARAKORD_DM_POLICY: z.enum(['whitelist', 'all', 'off']).default('whitelist'),
  KARAKORD_DM_WHITELIST: z.string().default(''),
  KARAKORD_OWNER_IDS: z.string().default(''),
  KARAKORD_ADMIN_IDS: z.string().default(''),

  // --- IA (valores iniciales; el dashboard puede sobreescribirlos) ---
  AI_PROVIDER: z.enum(['openclaw', 'openai-compatible', 'anthropic']).default('openclaw'),
  AI_BASE_URL: z.string().url().optional(),
  AI_MODEL: z.string().default('openclaw/default'),
  AI_AGENT_ID: z.string().default('default'),
  AI_API_KEY: z.string().optional(),
  AI_TEMPERATURE: numberFromEnv(0.7).pipe(z.number().max(2)),
  AI_TOP_P: numberFromEnv(1).pipe(z.number().max(1)),
  AI_FREQUENCY_PENALTY: z.coerce.number().min(-2).max(2).default(0),
  AI_PRESENCE_PENALTY: z.coerce.number().min(-2).max(2).default(0),
  AI_STOP: z.string().default(''),
  AI_SEED: z.coerce.number().int().optional(),
  AI_MAX_TOKENS: intFromEnv(1_024, 1),
  AI_TIMEOUT_MS: intFromEnv(30_000, 1_000),
  AI_MAX_RETRIES: intFromEnv(2),
  AI_STREAMING: boolFromEnv.default(true),

  // --- Secretos y seguridad del dashboard ---
  KARAKORD_SECRET_KEY: z.string().optional(),
  KARAKORD_SECRET_FILE: z.string().default('./data/secret.key'),
  DASHBOARD_ALLOWED_IPS: z.string().default(''),
  DASHBOARD_TRUST_PROXY: boolFromEnv.default(false),
  DASHBOARD_TOTP_ISSUER: z.string().default('KaraKord'),

  // --- Participation ---
  KARAKORD_SOCIAL_CHANNELS: z.string().default(''),
  KARAKORD_IGNORED_CHANNELS: z.string().default(''),
  KARAKORD_REPLY_COOLDOWN_MS: intFromEnv(90_000),
  KARAKORD_CHIME_COOLDOWN_MS: intFromEnv(600_000),
  KARAKORD_REACT_COOLDOWN_MS: intFromEnv(120_000),
  KARAKORD_QUIET_HOURS: z.string().default(''),
  KARAKORD_TIMEZONE: z.string().default('UTC'),
  KARAKORD_MAX_RESPONSE_CHARS: intFromEnv(1_900, 100),
  KARAKORD_HISTORY_WINDOW: intFromEnv(12, 0),
  KARAKORD_TENOR_API_KEY: z.string().optional(),

  // --- Búsqueda web (SearXNG, open source y autoalojable) ---
  KARAKORD_SEARCH_PROVIDER: z.enum(['searxng', 'duckduckgo', 'auto']).default('searxng'),
  KARAKORD_SEARCH_URL: z
    .string()
    .default('')
    .refine(
      (value) => value.trim() === '' || /^https?:\/\//i.test(value.trim()),
      'KARAKORD_SEARCH_URL debe empezar por http:// o https://',
    ),
  KARAKORD_SEARCH_DUCKDUCKGO_URL: z
    .string()
    .default('https://r.jina.ai/http://duckduckgo.com/html/')
    .refine(
      (value) => value.trim() === '' || /^https?:\/\//i.test(value.trim()),
      'KARAKORD_SEARCH_DUCKDUCKGO_URL debe empezar por http:// o https://',
    ),
  KARAKORD_SEARCH_ENABLED: optionalBoolFromEnv,
  KARAKORD_SEARCH_MAX_RESULTS: z.coerce.number().int().min(1).max(10).default(5),
  KARAKORD_SEARCH_LANGUAGE: z.string().default('auto'),
  KARAKORD_SEARCH_SAFESEARCH: z.coerce.number().int().min(0).max(2).default(1),
  KARAKORD_SEARCH_TIME_RANGE: z.enum(['', 'day', 'month', 'year']).default(''),
  KARAKORD_SEARCH_CATEGORY: z.enum(['general', 'news']).default('general'),
  KARAKORD_SEARCH_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(30_000).default(6_000),

  // --- Presupuesto y coste (centavos de USD) ---
  KARAKORD_DAILY_BUDGET_CENTS: numberFromEnv(200),
  KARAKORD_COST_INPUT_PER_MTOK: numberFromEnv(0.14),
  KARAKORD_COST_OUTPUT_PER_MTOK: numberFromEnv(0.28),

  // --- Memoria ---
  KARAKORD_MEMORY_PATH: z.string().default('./data/karakord.db'),
  KARAKORD_BACKUP_DIR: z.string().default('./data/backups'),
  KARAKORD_BACKUP_KEEP: intFromEnv(7, 1),
  KARAKORD_RECALL_TOP_K: intFromEnv(6, 1),
  KARAKORD_RECALL_MIN_CONFIDENCE: numberFromEnv(0.35).pipe(z.number().max(1)),
  KARAKORD_RETENTION_DAYS: intFromEnv(180, 1),
  KARAKORD_EMBEDDINGS_URL: z.string().url().optional(),
  KARAKORD_EMBEDDINGS_MODEL: z.string().default('paraphrase-multilingual-MiniLM-L12-v2'),
  KARAKORD_EMBEDDINGS_TOKEN: z.string().optional(),
  KARAKORD_EMBEDDINGS_DIM: intFromEnv(256, 16),

  // --- Voz: TTS ---
  KARAKORD_TTS_PROVIDER: z
    .enum(['none', 'edge', 'piper', 'elevenlabs', 'http', 'openai', 'abacus', 'supertonic'])
    .default('none'),
  KARAKORD_TTS_VOICE: z.string().default('es-MX-DaliaNeural'),
  KARAKORD_TTS_EDGE_PITCH: z.string().default('+8Hz'),
  KARAKORD_TTS_EDGE_RATE: z.string().default('+5%'),
  KARAKORD_TTS_MAX_CHARS: intFromEnv(500, 1),
  KARAKORD_TTS_CACHE_DIR: z.string().default('./data/tts-cache'),
  KARAKORD_TTS_PIPER_BIN: z.string().default('piper'),
  KARAKORD_TTS_PIPER_MODEL: z.string().optional(),
  KARAKORD_TTS_PIPER_SPEAKER: z.string().optional(),
  KARAKORD_TTS_ELEVENLABS_API_KEY: z.string().optional(),
  KARAKORD_TTS_ELEVENLABS_VOICE_ID: z.string().optional(),
  KARAKORD_TTS_ELEVENLABS_MODEL: z.string().default('eleven_multilingual_v2'),
  KARAKORD_TTS_PITCH_SEMITONES: z.coerce.number().min(-12).max(12).default(0),
  KARAKORD_TTS_ELEVENLABS_STABILITY: z.coerce.number().min(0).max(1).default(0.55),
  KARAKORD_TTS_ELEVENLABS_SIMILARITY: z.coerce.number().min(0).max(1).default(0.9),
  KARAKORD_TTS_ELEVENLABS_STYLE: z.coerce.number().min(0).max(1).default(0.35),
  KARAKORD_TTS_ELEVENLABS_SPEAKER_BOOST: boolFromEnv.default(true),
  // 0-4; 4 reduce la latencia a costa de algo de calidad.
  KARAKORD_TTS_ELEVENLABS_OPTIMIZE: z.coerce.number().int().min(0).max(4).default(3),
  KARAKORD_TTS_ELEVENLABS_LANGUAGE: z.string().default('es'),
  // 1.0 es la velocidad natural de ElevenLabs; no usar el 1.2 de Supertonic.
  KARAKORD_TTS_ELEVENLABS_SPEED: z.coerce.number().min(0.7).max(1.2).default(1),
  // --- Imágenes: generación con Abacus (modelo permisivo) ---
  KARAKORD_IMAGE_ENABLED: boolFromEnv.default(false),
  KARAKORD_IMAGE_API_URL: z.string().url().default('https://routellm.abacus.ai/v1/chat/completions'),
  KARAKORD_IMAGE_API_KEY: z.string().optional(),
  KARAKORD_IMAGE_MODEL: z.string().default('grok_imagine_image_quality'),
  KARAKORD_IMAGE_NSFW_MODEL: z.string().optional(),
  KARAKORD_IMAGE_FALLBACK_MODELS: z.string().default('grok_imagine_image,flux2_pro'),
  KARAKORD_IMAGE_STYLE_REFERENCES: z.string().default(''),
  KARAKORD_IMAGE_OUTPUT_DIR: z.string().default('./data/generated'),
  // Intentos por persona y día: servidor y MD. Configurables.
  KARAKORD_IMAGE_DAILY_LIMIT: intFromEnv(2, 0),
  KARAKORD_IMAGE_DM_DAILY_LIMIT: intFromEnv(2, 0),
  // Correcciones por dibujo.
  KARAKORD_IMAGE_MAX_CORRECTIONS: intFromEnv(1, 0),
  KARAKORD_IMAGE_TIMEOUT_MS: intFromEnv(120_000, 10_000),
  // --- Imágenes locales (ComfyUI en la PC del owner) ---
  KARAKORD_IMAGE_LOCAL_ENABLED: boolFromEnv.default(false),
  KARAKORD_IMAGE_LOCAL_URL: z.string().url().default('http://127.0.0.1:8188'),
  KARAKORD_IMAGE_LOCAL_MODEL: z.enum(['flux', 'sdxl']).default('flux'),
  KARAKORD_IMAGE_LOCAL_ENGINE: z.enum(['qwen', 'kontext', 'sdxl', 'flux2']).default('qwen'),
  // Con referencias se usa Kontext: es el unico que las aplica de verdad.
  KARAKORD_IMAGE_LOCAL_ENGINE_WITH_REFS: z.enum(['qwen', 'kontext', 'sdxl', 'flux2']).default('flux2'),
  KARAKORD_IMAGE_LOCAL_QWEN_MODEL: z.string().default('diffusion_models/qwen_image_2.1_turbo_int8_convrot.safetensors'),
  KARAKORD_IMAGE_LOCAL_QWEN_TEXT_ENCODER: z.string().default('text_encoders/qwen3vl_8b_int8_convrot.safetensors'),
  KARAKORD_IMAGE_LOCAL_QWEN_VAE: z.string().default('vae/qwen_image_2.1_vae_bf16.safetensors'),
  KARAKORD_IMAGE_LOCAL_QWEN_STEPS: intFromEnv(8, 4),
  KARAKORD_IMAGE_LOCAL_QWEN_CFG: z.coerce.number().min(1).max(10).default(4),
  KARAKORD_IMAGE_LOCAL_FLUX2_MODEL: z.string().default('split_files/diffusion_models/flux-2-klein-base-4b.safetensors'),
  KARAKORD_IMAGE_LOCAL_FLUX2_TEXT_ENCODER: z.string().default('split_files/text_encoders/qwen_3_4b.safetensors'),
  KARAKORD_IMAGE_LOCAL_FLUX2_VAE: z.string().default('split_files/vae/flux2-vae.safetensors'),
  KARAKORD_IMAGE_LOCAL_FLUX2_STEPS: intFromEnv(26, 4),
  KARAKORD_IMAGE_LOCAL_FLUX2_SAMPLER: z.string().default('euler'),
  KARAKORD_IMAGE_LOCAL_FLUX2_SCHEDULER: z.string().default('beta'),
  KARAKORD_IMAGE_LOCAL_FLUX2_CFG: z.coerce.number().min(1).max(10).default(4.5),
  KARAKORD_IMAGE_LOCAL_FLUX2_NSFW_MODEL: z.string().default(''),
  KARAKORD_IMAGE_LOCAL_FLUX2_LORA: z.string().default(''),
  KARAKORD_IMAGE_LOCAL_FLUX2_LORA_STRENGTH: z.coerce.number().min(0).max(2).default(1),
  KARAKORD_IMAGE_LOCAL_HIRES: boolFromEnv.default(true),
  KARAKORD_IMAGE_LOCAL_HIRES_SCALE: z.coerce.number().min(1).max(2).default(1.35),
  KARAKORD_IMAGE_LOCAL_HIRES_DENOISE: z.coerce.number().min(0.1).max(0.9).default(0.42),
  KARAKORD_IMAGE_LOCAL_HIRES_STEPS: intFromEnv(10, 4),
  KARAKORD_IMAGE_LOCAL_KONTEXT_MODEL: z.string().default('split_files/diffusion_models/flux1-dev-kontext_fp8_scaled.safetensors'),
  KARAKORD_IMAGE_LOCAL_CHROMA_MODEL: z.string().default('split_files/diffusion_models/Chroma1-HD-fp8mixed.safetensors'),
  KARAKORD_IMAGE_SIGNATURE: z.string().default(''),
  KARAKORD_IMAGE_VISION_PROMPTS: boolFromEnv.default(true),
  // Con el modelo 9B la referencia aporta estilo sin copiar la imagen.
  KARAKORD_IMAGE_FLUX2_REFERENCES: boolFromEnv.default(true),
  KARAKORD_IMAGE_NEGATIVE_PROMPT: z.string().default(
    'manos deformes, dedos fusionados, dedos de más, dedos de menos, miembros extra, extremidades duplicadas, cuerpo deforme, proporciones incorrectas, anatomía incorrecta, cara deformada, texto, marca de agua, firma, ruido, grano, baja calidad, borroso',
  ),
  KARAKORD_IMAGE_STYLE_PROMPT: z.string().default(
    'ilustración anime luminosa, paleta magenta y rosa con morados profundos, saturación equilibrada y natural, luz cálida de tarde, tonos claros y piel iluminada, contraste medio, acabado limpio',
  ),
  KARAKORD_IMAGE_SIGNATURE_SIZE: intFromEnv(64, 12),
  KARAKORD_IMAGE_SIGNATURE_OPACITY: z.coerce.number().min(0.05).max(1).default(0.55),
  KARAKORD_IMAGE_SIGNATURE_MARGIN: intFromEnv(28, 0),
  KARAKORD_IMAGE_LOCAL_WIDTH: intFromEnv(896, 256),
  KARAKORD_IMAGE_LOCAL_HEIGHT: intFromEnv(1152, 256),
  KARAKORD_IMAGE_LOCAL_FLUX_MODEL: z.string().default('flux1-dev-fp8.safetensors'),
  KARAKORD_IMAGE_LOCAL_STYLE_WEIGHT: z.coerce.number().min(0).max(2).default(0.85),
  KARAKORD_IMAGE_LOCAL_STEPS: intFromEnv(28, 8),
  KARAKORD_IMAGE_LOCAL_MAX_REFERENCES: intFromEnv(4, 1),
  KARAKORD_IMAGE_LOCAL_CONCURRENCY: intFromEnv(1, 1),
  KARAKORD_IMAGE_LOCAL_SDXL_MODEL: z.string().default('waiNSFWIllustrious_v14.safetensors'),
  KARAKORD_IMAGE_LOCAL_T5_MODEL: z.string().default('t5xxl_fp8_e4m3fn.safetensors'),
  KARAKORD_IMAGE_LOCAL_CLIP_MODEL: z.string().default('clip_l.safetensors'),
  KARAKORD_IMAGE_LOCAL_VAE_MODEL: z.string().default('split_files/vae/ae.safetensors'),
  KARAKORD_IMAGE_LOCAL_TIMEOUT_MS: intFromEnv(480_000, 30_000),
  KARAKORD_TTS_HTTP_URL: z.string().url().optional(),
  KARAKORD_TTS_HTTP_TOKEN: z.string().optional(),
  KARAKORD_TTS_HTTP_MODEL: z.string().default('tts-1'),
  KARAKORD_TTS_ABACUS_STYLE: z.string().optional(),
  KARAKORD_TTS_SUPERTONIC_URL: z.string().url().default('http://127.0.0.1:2710'),
  KARAKORD_TTS_SUPERTONIC_VOICE: z.string().default('F1'),
  KARAKORD_TTS_SUPERTONIC_LANG: z.string().default('es'),
  KARAKORD_TTS_SUPERTONIC_SPEED: numberFromEnv(1.2).pipe(z.number().min(0.7).max(2)),

  // --- Voz: STT ---
  KARAKORD_STT_PROVIDER: z.enum(['none', 'whisper', 'http', 'abacus', 'elevenlabs']).default('none'),
  KARAKORD_STT_WHISPER_BIN: z.string().default('whisper-cli'),
  KARAKORD_STT_WHISPER_MODEL: z.string().optional(),
  KARAKORD_STT_HTTP_URL: z.string().url().optional(),
  KARAKORD_STT_HTTP_TOKEN: z.string().optional(),
  KARAKORD_STT_HTTP_MODEL: z.string().default('whisper-1'),
  KARAKORD_STT_ELEVENLABS_API_KEY: z.string().optional(),
  KARAKORD_STT_ELEVENLABS_MODEL: z.string().default('scribe_v3'),
  // Términos clave (nombres del canal): mejor acierto, +20 % de coste en ElevenLabs.
  KARAKORD_STT_ELEVENLABS_KEYTERMS: boolFromEnv.default(true),
  // Detecta varias voces en un mismo micrófono.
  KARAKORD_STT_ELEVENLABS_DIARIZE: boolFromEnv.default(false),
  KARAKORD_STT_LANGUAGE: z.string().default('es'),
  // --- STT en streaming (opcional, local) ---
  KARAKORD_STT_STREAMING_PROVIDER: z.enum(['none', 'vosk', 'sherpa', 'elevenlabs']).default('none'),
  KARAKORD_STT_ELEVENLABS_LIVE_MODEL: z.string().default('scribe_v3_live'),
  // El modelo predice cuándo terminó de hablar la persona.
  KARAKORD_STT_ELEVENLABS_TURN_PREDICTION: boolFromEnv.default(true),
  KARAKORD_STT_VOSK_URL: z.string().default('127.0.0.1:2700'),
  KARAKORD_STT_STREAMING_URL: z.string().default('127.0.0.1:2700'),
  KARAKORD_STT_STREAMING_MIN_CONFIDENCE: numberFromEnv(0.45).pipe(z.number().max(1)),
  KARAKORD_STT_STREAMING_TIMEOUT_MS: intFromEnv(1500, 200),
  /** Si es false, el streaming solo aporta parciales y cierre de turno; el texto final viene del STT por lotes. */
  KARAKORD_STT_STREAMING_FINAL: boolFromEnv.default(true),
  /** Si el streaming tiene alta confianza, usarlo como final aunque streamingFinal=false. */
  KARAKORD_STT_STREAMING_FAST_FINAL: boolFromEnv.default(true),
  /** Confianza mínima para el final rápido de Sherpa. */
  KARAKORD_STT_STREAMING_FAST_CONFIDENCE: numberFromEnv(0.9).pipe(z.number().max(1)),
  /** Smart Turn v3: modelo semántico de fin de turno. */
  KARAKORD_SMART_TURN_ENABLED: boolFromEnv.default(true),
  KARAKORD_SMART_TURN_MODEL: z.string().default('./models/smart-turn-v3.2-cpu.onnx'),

  // --- Voz: canal ---
  KARAKORD_VOICE_ENABLED: boolFromEnv.default(false),
  KARAKORD_VOICE_MAX_SESSION_MINUTES: intFromEnv(30, 1),
  KARAKORD_VOICE_IDLE_TIMEOUT_SECONDS: intFromEnv(120, 10),
  KARAKORD_VOICE_BARGE_IN: boolFromEnv.default(true),
  KARAKORD_VOICE_RESPOND_TO_ALL: boolFromEnv.default(false),
  KARAKORD_VOICE_STREAMING: boolFromEnv.default(true),
  KARAKORD_VOICE_TURN_QUIET_MS: intFromEnv(900, 200),
  KARAKORD_VOICE_END_SILENCE_MS: intFromEnv(1_200, 400),
  KARAKORD_VOICE_DM_ANNOUNCE: boolFromEnv.default(true),
  KARAKORD_VOICE_MIN_RMS: numberFromEnv(0.012),
  KARAKORD_VOICE_MIN_SPEECH_RATIO: numberFromEnv(0.12),
  KARAKORD_VOICE_MAX_UTTERANCE_SECONDS: intFromEnv(45, 5),
  KARAKORD_VOICE_FFMPEG: z.string().default('ffmpeg'),
  KARAKORD_VOICE_FFPROBE: z.string().default('ffprobe'),

  // --- Dashboard ---
  DASHBOARD_ENABLED: boolFromEnv.default(true),
  DASHBOARD_HOST: z.string().default('127.0.0.1'),
  DASHBOARD_PORT: intFromEnv(8787, 1),
  DASHBOARD_PASSWORD: z.string().optional(),
  DASHBOARD_SESSION_HOURS: intFromEnv(12, 1),
  DASHBOARD_SECURE_COOKIE: boolFromEnv.default(false),
  DASHBOARD_PUBLIC_DIR: z.string().default('./dashboard'),
  METRICS_TOKEN: z.string().optional(),

  // --- Alertas y jobs ---
  KARAKORD_ALERT_WEBHOOK: z.string().url().optional(),
  KARAKORD_PRESENCE_ROTATION: z
    .string()
    .default('escuchando al server|leyendo el ambiente|vigilando el chat|en modo chill'),
  KARAKORD_PRESENCE_INTERVAL_MS: intFromEnv(300_000, 10_000),
  KARAKORD_SUMMARY_HOUR: intFromEnv(4, 0),
  /** Cadena de respaldo: "provider:modelo,provider:modelo". */
  KARAKORD_AI_FALLBACK_CHAIN: z.string().default(''),
  // Fuerza el esfuerzo de razonamiento en proveedores que lo admiten
  // (DeepSeek V4.1 Flash). «none» es el más rápido para conversar.
  KARAKORD_AI_REASONING_EFFORT: z.enum(['none', 'low', 'high', 'max']).optional(),
  KARAKORD_SUMMARY_MIN_MESSAGES: intFromEnv(20, 1),
  KARAKORD_MODERATION_ENABLED: boolFromEnv.default(false),
  KARAKORD_MODERATION_DELETE_SPAM: boolFromEnv.default(true),
});

export type Env = z.infer<typeof envSchema>;

export interface VoiceConfig {
  readonly enabled: boolean;
  readonly maxSessionMinutes: number;
  readonly idleTimeoutSeconds: number;
  readonly bargeIn: boolean;
  readonly respondToAll: boolean;
  readonly streaming: boolean;
  readonly turnQuietMs: number;
  /** Silencio que Discord espera antes de cerrar el audio de un hablante. */
  readonly endSilenceMs: number;
  readonly dmAnnounce: boolean;
  readonly minRms: number;
  readonly minSpeechRatio: number;
  readonly maxUtteranceSeconds: number;
  readonly ffmpeg: string;
  readonly ffprobe: string;
}

export interface TtsConfig {
  readonly provider: 'none' | 'edge' | 'piper' | 'elevenlabs' | 'http' | 'openai' | 'abacus' | 'supertonic';
  readonly voice: string;
  readonly maxChars: number;
  readonly cacheDir: string;
  readonly piperBin: string;
  readonly piperModel?: string;
  readonly piperSpeaker?: string;
  readonly elevenLabsApiKey?: string;
  readonly elevenLabsVoiceId?: string;
  readonly elevenLabsModel: string;
  readonly elevenLabsStability?: number;
  readonly elevenLabsSimilarity?: number;
  readonly elevenLabsStyle?: number;
  readonly elevenLabsSpeakerBoost?: boolean;
  readonly elevenLabsOptimize?: number;
  readonly elevenLabsSpeed?: number;
  readonly elevenLabsLanguage?: string;
  /** Desplazamiento de tono en semitonos aplicado tras sintetizar (0 = sin cambio). */
  readonly pitchSemitones?: number;
  readonly edgePitch: string;
  readonly edgeRate: string;
  readonly httpUrl?: string;
  readonly httpToken?: string;
  readonly httpModel: string;
  readonly abacusStyle?: string;
  readonly supertonicUrl?: string;
  readonly supertonicVoice?: string;
  readonly supertonicLang?: string;
  readonly supertonicSpeed: number;
  readonly ffmpeg: string;
  readonly ffprobe: string;
}

export interface ImageConfig {
  readonly enabled: boolean;
  readonly apiUrl: string;
  readonly apiKey?: string;
  readonly model: string;
  /** Modelo para contenido adulto: suele necesitar menos filtro. */
  readonly nsfwModel?: string;
  readonly fallbackModels: readonly string[];
  readonly styleReferences: readonly string[];
  readonly outputDir: string;
  readonly maxCorrections: number;
  /** Dibujos por persona y día en un servidor. */
  readonly dailyLimit: number;
  /** Dibujos por persona y día por MD. */
  readonly dmDailyLimit: number;
  readonly timeoutMs: number;
  /** Generación en la PC del owner con ComfyUI (sin filtro de proveedor). */
  readonly localEnabled: boolean;
  readonly localUrl: string;
  readonly localModel: 'flux' | 'sdxl';
  readonly localEngine: 'qwen' | 'kontext' | 'sdxl' | 'flux2';
  readonly localEngineWithRefs: 'qwen' | 'kontext' | 'sdxl' | 'flux2';
  readonly localQwenModel: string;
  readonly localQwenTextEncoder: string;
  readonly localQwenVae: string;
  readonly localQwenSteps: number;
  readonly localQwenCfg: number;
  readonly localFlux2Model: string;
  readonly localFlux2TextEncoder: string;
  readonly localFlux2Vae: string;
  readonly localFlux2Steps: number;
  readonly localFlux2Sampler: string;
  readonly localFlux2Scheduler: string;
  readonly localFlux2Cfg: number;
  /** LoRA opcional para FLUX.2 (p. ej. el que desbloquea contenido adulto). */
  /** Modelo NSFW alternativo para FLUX.2 (fine-tune sin el sesgo de seguridad). */
  readonly localFlux2NsfwModel: string;
  readonly localFlux2Lora: string;
  readonly localFlux2LoraStrength: number;
  readonly localHires: boolean;
  readonly localHiresScale: number;
  readonly localHiresDenoise: number;
  readonly localHiresSteps: number;
  readonly localKontextModel: string;
  readonly localChromaModel: string;
  readonly signature: string;
  readonly stylePrompt: string;
  readonly visionPrompts: boolean;
  readonly flux2References: boolean;
  readonly negativePrompt: string;
  readonly signatureSize: number;
  readonly signatureOpacity: number;
  readonly signatureMargin: number;
  readonly localWidth: number;
  readonly localHeight: number;
  readonly localFluxModel: string;
  readonly localStyleWeight: number;
  readonly localSteps: number;
  readonly localMaxReferences: number;
  readonly localConcurrency: number;
  readonly localSdxlModel: string;
  readonly localT5Model: string;
  readonly localClipModel: string;
  readonly localVaeModel: string;
  readonly localTimeoutMs: number;
}

export interface SttConfig {
  readonly provider: 'none' | 'whisper' | 'http' | 'abacus' | 'elevenlabs';
  readonly whisperBin: string;
  readonly whisperModel?: string;
  readonly httpUrl?: string;
  readonly httpToken?: string;
  readonly httpModel: string;
  readonly elevenLabsApiKey?: string;
  readonly elevenLabsModel?: string;
  readonly elevenLabsKeyterms?: boolean;
  readonly elevenLabsDiarize?: boolean;
  readonly language: string;
  readonly streamingProvider?: 'none' | 'vosk' | 'sherpa' | 'elevenlabs';
  readonly elevenLabsLiveModel?: string;
  readonly elevenLabsTurnPrediction?: boolean;
  readonly voskUrl?: string;
  readonly streamingUrl?: string;
  readonly streamingMinConfidence?: number;
  readonly streamingTimeoutMs?: number;
  readonly streamingFinal?: boolean;
  readonly streamingFastFinal?: boolean;
  readonly streamingFastConfidence?: number;
  readonly smartTurnEnabled?: boolean;
  readonly smartTurnModel?: string;
}

export type AiProvider = 'openclaw' | 'openai-compatible' | 'anthropic';

export interface AiConfig {
  readonly provider: AiProvider;
  readonly baseUrl: string;
  readonly model: string;
  readonly agentId: string;
  readonly apiKey?: string;
  readonly temperature: number;
  readonly topP: number;
  readonly frequencyPenalty: number;
  readonly presencePenalty: number;
  readonly stop: readonly string[];
  readonly seed?: number;
  readonly reasoningEffort?: 'none' | 'low' | 'high' | 'max';
  readonly maxTokens: number;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly streaming: boolean;
}

export interface AccessConfig {
  readonly guildPolicy: 'whitelist' | 'all';
  readonly guildWhitelist: ReadonlySet<string>;
  readonly dmPolicy: 'whitelist' | 'all' | 'off';
  readonly dmWhitelist: ReadonlySet<string>;
  readonly ownerIds: ReadonlySet<string>;
  readonly adminIds: ReadonlySet<string>;
}

export interface SearchConfig {
  readonly enabled: boolean;
  readonly provider: 'searxng' | 'duckduckgo' | 'auto';
  readonly url: string;
  readonly duckduckgoUrl: string;
  readonly maxResults: number;
  readonly language: string;
  readonly safeSearch: 0 | 1 | 2;
  readonly timeRange: '' | 'day' | 'month' | 'year';
  readonly category: 'general' | 'news';
  readonly timeoutMs: number;
}

export interface AppConfig {
  readonly env: Env;
  readonly identity: {
    readonly name: string;
    readonly nickname: string;
    readonly systemPrompt: string;
  };
  readonly discord: {
    readonly token?: string;
    readonly clientId?: string;
    readonly guildId?: string;
    readonly memberEvents: boolean;
  readonly presenceEvents: boolean;
  };
  readonly access: AccessConfig;
  readonly ai: AiConfig;
  readonly search: SearchConfig;
  readonly image: ImageConfig;
  readonly secrets: {
    readonly key?: string;
    readonly file: string;
  };
  readonly karakord: {
    readonly gatewayUrl: string;
    readonly gatewayToken?: string;
    readonly agentId: string;
    readonly sessionPrefix: string;
    readonly gatewayTimeoutMs: number;
    readonly gatewayMaxRetries: number;
    readonly gatewayRetryBaseMs: number;
    readonly streamReplies: boolean;
    readonly maxConcurrentBrain: number;
    readonly socialChannels: ReadonlySet<string>;
    readonly ignoredChannels: ReadonlySet<string>;
    readonly replyCooldownMs: number;
    readonly chimeCooldownMs: number;
    readonly reactCooldownMs: number;
    readonly quietHours: string;
    readonly timezone: string;
    readonly maxResponseChars: number;
    readonly historyWindow: number;
    readonly tenorApiKey?: string;
    readonly dailyBudgetCents: number;
    readonly costInputPerMTok: number;
    readonly costOutputPerMTok: number;
  };
  readonly memoryPath: string;
  readonly backupDir: string;
  readonly backupKeep: number;
  readonly recallTopK: number;
  readonly recallMinConfidence: number;
  readonly retentionDays: number;
  readonly embeddings: {
    readonly url?: string;
    readonly model: string;
    readonly token?: string;
    readonly dim: number;
  };
  readonly tts: TtsConfig;
  readonly stt: SttConfig;
  readonly voice: VoiceConfig;
  readonly dashboard: {
    readonly enabled: boolean;
    readonly host: string;
    readonly port: number;
    readonly password?: string;
    readonly sessionHours: number;
    readonly secureCookie: boolean;
    readonly publicDir: string;
    readonly metricsToken?: string;
    readonly allowedIps: ReadonlySet<string>;
    readonly trustProxy: boolean;
    readonly totpIssuer: string;
  };
  readonly alerts: { readonly webhook?: string };
  readonly presence: {
    readonly activities: readonly string[];
    readonly intervalMs: number;
  };
  readonly summaryHour: number;
  /** Respaldo ordenado por rol: proveedor y modelo. */
  readonly fallbackChain: Array<{ provider: string; model: string }>;
  readonly summaryMinMessages: number;
  readonly moderation: {
    readonly enabled: boolean;
    readonly deleteSpam: boolean;
  };
  readonly logLevel: string;
  readonly logPretty: boolean;
}

const splitIds = (value: string): Set<string> =>
  new Set(
    value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );

function loadSystemPrompt(file: string): string {
  try {
    const content = readFileSync(file, 'utf8').trim();
    if (content) return content.slice(0, 20_000);
  } catch {
    // Si el archivo no existe, se usa el prompt por defecto del servicio.
  }
  return '';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const raw = envSchema.parse(env);
  const guildWhitelist = splitIds(raw.KARAKORD_GUILD_WHITELIST);
  if (raw.DISCORD_GUILD_ID) guildWhitelist.add(raw.DISCORD_GUILD_ID);
  const ownerIds = splitIds(raw.KARAKORD_OWNER_IDS);
  const adminIds = splitIds(raw.KARAKORD_ADMIN_IDS);
  const dmWhitelist = splitIds(raw.KARAKORD_DM_WHITELIST);
  return {
    env: raw,
    identity: {
      name: raw.BOT_NAME,
      nickname: raw.BOT_NICKNAME,
      systemPrompt: loadSystemPrompt(raw.BOT_SYSTEM_PROMPT_FILE),
    },
    discord: {
      token: raw.DISCORD_TOKEN,
      clientId: raw.DISCORD_CLIENT_ID,
      guildId: raw.DISCORD_GUILD_ID,
      memberEvents: raw.KARAKORD_MEMBER_EVENTS,
    presenceEvents: raw.KARAKORD_PRESENCE_EVENTS,
    },
    access: {
      guildPolicy: raw.KARAKORD_GUILD_POLICY ?? (guildWhitelist.size > 0 ? 'whitelist' : 'all'),
      guildWhitelist,
      dmPolicy: raw.KARAKORD_DM_POLICY,
      dmWhitelist,
      ownerIds,
      adminIds,
    },
    ai: {
      provider: raw.AI_PROVIDER,
      baseUrl: (raw.AI_BASE_URL ?? raw.KARAKORD_GATEWAY_URL).replace(/\/+$/, ''),
      model: raw.AI_MODEL,
      agentId: raw.AI_AGENT_ID,
      apiKey: raw.AI_API_KEY,
      temperature: raw.AI_TEMPERATURE,
      topP: raw.AI_TOP_P,
      frequencyPenalty: raw.AI_FREQUENCY_PENALTY,
      presencePenalty: raw.AI_PRESENCE_PENALTY,
      stop: raw.AI_STOP.split(',').map((s) => s.trim()).filter(Boolean),
      seed: raw.AI_SEED,
      reasoningEffort: raw.KARAKORD_AI_REASONING_EFFORT,
      maxTokens: raw.AI_MAX_TOKENS,
      timeoutMs: raw.AI_TIMEOUT_MS,
      maxRetries: raw.AI_MAX_RETRIES,
      streaming: raw.AI_STREAMING,
    },
    search: {
      enabled:
        raw.KARAKORD_SEARCH_ENABLED ??
        Boolean(
          raw.KARAKORD_SEARCH_URL.trim() ||
            (raw.KARAKORD_SEARCH_PROVIDER !== 'searxng' &&
              raw.KARAKORD_SEARCH_DUCKDUCKGO_URL.trim()),
        ),
      provider: raw.KARAKORD_SEARCH_PROVIDER,
      url: raw.KARAKORD_SEARCH_URL.trim(),
      duckduckgoUrl: raw.KARAKORD_SEARCH_DUCKDUCKGO_URL.trim(),
      maxResults: raw.KARAKORD_SEARCH_MAX_RESULTS,
      language: raw.KARAKORD_SEARCH_LANGUAGE.trim() || 'auto',
      safeSearch: raw.KARAKORD_SEARCH_SAFESEARCH as 0 | 1 | 2,
      timeRange: raw.KARAKORD_SEARCH_TIME_RANGE,
      category: raw.KARAKORD_SEARCH_CATEGORY,
      timeoutMs: raw.KARAKORD_SEARCH_TIMEOUT_MS,
    },
    secrets: {
      key: raw.KARAKORD_SECRET_KEY,
      file: raw.KARAKORD_SECRET_FILE,
    },
    karakord: {
      gatewayUrl: raw.KARAKORD_GATEWAY_URL.replace(/\/+$/, ''),
      gatewayToken: raw.KARAKORD_GATEWAY_TOKEN,
      agentId: raw.KARAKORD_AGENT_ID,
      sessionPrefix: raw.KARAKORD_SESSION_PREFIX,
      gatewayTimeoutMs: raw.KARAKORD_GATEWAY_TIMEOUT_MS,
      gatewayMaxRetries: raw.KARAKORD_GATEWAY_MAX_RETRIES,
      gatewayRetryBaseMs: raw.KARAKORD_GATEWAY_RETRY_BASE_MS,
      streamReplies: raw.KARAKORD_STREAM_REPLIES,
      maxConcurrentBrain: raw.KARAKORD_MAX_CONCURRENT_BRAIN,
      socialChannels: splitIds(raw.KARAKORD_SOCIAL_CHANNELS),
      ignoredChannels: splitIds(raw.KARAKORD_IGNORED_CHANNELS),
      replyCooldownMs: raw.KARAKORD_REPLY_COOLDOWN_MS,
      chimeCooldownMs: raw.KARAKORD_CHIME_COOLDOWN_MS,
      reactCooldownMs: raw.KARAKORD_REACT_COOLDOWN_MS,
      quietHours: raw.KARAKORD_QUIET_HOURS,
      timezone: raw.KARAKORD_TIMEZONE,
      maxResponseChars: raw.KARAKORD_MAX_RESPONSE_CHARS,
      historyWindow: raw.KARAKORD_HISTORY_WINDOW,
      tenorApiKey: raw.KARAKORD_TENOR_API_KEY,
      dailyBudgetCents: raw.KARAKORD_DAILY_BUDGET_CENTS,
      costInputPerMTok: raw.KARAKORD_COST_INPUT_PER_MTOK,
      costOutputPerMTok: raw.KARAKORD_COST_OUTPUT_PER_MTOK,
    },
    memoryPath: raw.KARAKORD_MEMORY_PATH,
    backupDir: raw.KARAKORD_BACKUP_DIR,
    backupKeep: raw.KARAKORD_BACKUP_KEEP,
    recallTopK: raw.KARAKORD_RECALL_TOP_K,
    recallMinConfidence: raw.KARAKORD_RECALL_MIN_CONFIDENCE,
    retentionDays: raw.KARAKORD_RETENTION_DAYS,
    embeddings: {
      url: raw.KARAKORD_EMBEDDINGS_URL,
      model: raw.KARAKORD_EMBEDDINGS_MODEL,
      token: raw.KARAKORD_EMBEDDINGS_TOKEN,
      dim: raw.KARAKORD_EMBEDDINGS_DIM,
    },
    image: {
      enabled: raw.KARAKORD_IMAGE_ENABLED,
      apiUrl: raw.KARAKORD_IMAGE_API_URL,
      apiKey: raw.KARAKORD_IMAGE_API_KEY ?? raw.KARAKORD_TTS_HTTP_TOKEN,
      model: raw.KARAKORD_IMAGE_MODEL,
      nsfwModel: raw.KARAKORD_IMAGE_NSFW_MODEL,
      fallbackModels: raw.KARAKORD_IMAGE_FALLBACK_MODELS.split(',')
        .map((value) => value.trim())
        .filter(Boolean),
      styleReferences: raw.KARAKORD_IMAGE_STYLE_REFERENCES.split(',')
        .map((value) => value.trim())
        .filter(Boolean),
      outputDir: raw.KARAKORD_IMAGE_OUTPUT_DIR,
      maxCorrections: raw.KARAKORD_IMAGE_MAX_CORRECTIONS,
      dailyLimit: raw.KARAKORD_IMAGE_DAILY_LIMIT,
      dmDailyLimit: raw.KARAKORD_IMAGE_DM_DAILY_LIMIT,
      timeoutMs: raw.KARAKORD_IMAGE_TIMEOUT_MS,
      localEnabled: raw.KARAKORD_IMAGE_LOCAL_ENABLED,
      localUrl: raw.KARAKORD_IMAGE_LOCAL_URL,
      localModel: raw.KARAKORD_IMAGE_LOCAL_MODEL,
      localEngine: raw.KARAKORD_IMAGE_LOCAL_ENGINE,
      localEngineWithRefs: raw.KARAKORD_IMAGE_LOCAL_ENGINE_WITH_REFS,
      localQwenModel: raw.KARAKORD_IMAGE_LOCAL_QWEN_MODEL,
      localQwenTextEncoder: raw.KARAKORD_IMAGE_LOCAL_QWEN_TEXT_ENCODER,
      localQwenVae: raw.KARAKORD_IMAGE_LOCAL_QWEN_VAE,
      localQwenSteps: raw.KARAKORD_IMAGE_LOCAL_QWEN_STEPS,
      localQwenCfg: raw.KARAKORD_IMAGE_LOCAL_QWEN_CFG,
      localFlux2Model: raw.KARAKORD_IMAGE_LOCAL_FLUX2_MODEL,
      localFlux2TextEncoder: raw.KARAKORD_IMAGE_LOCAL_FLUX2_TEXT_ENCODER,
      localFlux2Vae: raw.KARAKORD_IMAGE_LOCAL_FLUX2_VAE,
      localFlux2Steps: raw.KARAKORD_IMAGE_LOCAL_FLUX2_STEPS,
      localFlux2Sampler: raw.KARAKORD_IMAGE_LOCAL_FLUX2_SAMPLER,
      localFlux2Scheduler: raw.KARAKORD_IMAGE_LOCAL_FLUX2_SCHEDULER,
      localFlux2Cfg: raw.KARAKORD_IMAGE_LOCAL_FLUX2_CFG,
      localFlux2NsfwModel: raw.KARAKORD_IMAGE_LOCAL_FLUX2_NSFW_MODEL,
      localFlux2Lora: raw.KARAKORD_IMAGE_LOCAL_FLUX2_LORA,
      localFlux2LoraStrength: raw.KARAKORD_IMAGE_LOCAL_FLUX2_LORA_STRENGTH,
      localHires: raw.KARAKORD_IMAGE_LOCAL_HIRES,
      localHiresScale: raw.KARAKORD_IMAGE_LOCAL_HIRES_SCALE,
      localHiresDenoise: raw.KARAKORD_IMAGE_LOCAL_HIRES_DENOISE,
      localHiresSteps: raw.KARAKORD_IMAGE_LOCAL_HIRES_STEPS,
      localKontextModel: raw.KARAKORD_IMAGE_LOCAL_KONTEXT_MODEL,
      localChromaModel: raw.KARAKORD_IMAGE_LOCAL_CHROMA_MODEL,
      signature: raw.KARAKORD_IMAGE_SIGNATURE,
      stylePrompt: raw.KARAKORD_IMAGE_STYLE_PROMPT,
      visionPrompts: raw.KARAKORD_IMAGE_VISION_PROMPTS,
      flux2References: raw.KARAKORD_IMAGE_FLUX2_REFERENCES,
      negativePrompt: raw.KARAKORD_IMAGE_NEGATIVE_PROMPT,
      signatureSize: raw.KARAKORD_IMAGE_SIGNATURE_SIZE,
      signatureOpacity: raw.KARAKORD_IMAGE_SIGNATURE_OPACITY,
      signatureMargin: raw.KARAKORD_IMAGE_SIGNATURE_MARGIN,
      localWidth: raw.KARAKORD_IMAGE_LOCAL_WIDTH,
      localHeight: raw.KARAKORD_IMAGE_LOCAL_HEIGHT,
      localFluxModel: raw.KARAKORD_IMAGE_LOCAL_FLUX_MODEL,
      localStyleWeight: raw.KARAKORD_IMAGE_LOCAL_STYLE_WEIGHT,
      localSteps: raw.KARAKORD_IMAGE_LOCAL_STEPS,
      localMaxReferences: raw.KARAKORD_IMAGE_LOCAL_MAX_REFERENCES,
      localConcurrency: raw.KARAKORD_IMAGE_LOCAL_CONCURRENCY,
      localSdxlModel: raw.KARAKORD_IMAGE_LOCAL_SDXL_MODEL,
      localT5Model: raw.KARAKORD_IMAGE_LOCAL_T5_MODEL,
      localClipModel: raw.KARAKORD_IMAGE_LOCAL_CLIP_MODEL,
      localVaeModel: raw.KARAKORD_IMAGE_LOCAL_VAE_MODEL,
      localTimeoutMs: raw.KARAKORD_IMAGE_LOCAL_TIMEOUT_MS,
    },
    tts: {
      provider: raw.KARAKORD_TTS_PROVIDER,
      voice: raw.KARAKORD_TTS_VOICE,
      maxChars: raw.KARAKORD_TTS_MAX_CHARS,
      cacheDir: raw.KARAKORD_TTS_CACHE_DIR,
      piperBin: raw.KARAKORD_TTS_PIPER_BIN,
      piperModel: raw.KARAKORD_TTS_PIPER_MODEL,
      piperSpeaker: raw.KARAKORD_TTS_PIPER_SPEAKER,
      elevenLabsApiKey: raw.KARAKORD_TTS_ELEVENLABS_API_KEY,
      elevenLabsVoiceId: raw.KARAKORD_TTS_ELEVENLABS_VOICE_ID,
      elevenLabsModel: raw.KARAKORD_TTS_ELEVENLABS_MODEL,
      elevenLabsStability: raw.KARAKORD_TTS_ELEVENLABS_STABILITY,
      elevenLabsSimilarity: raw.KARAKORD_TTS_ELEVENLABS_SIMILARITY,
      elevenLabsStyle: raw.KARAKORD_TTS_ELEVENLABS_STYLE,
      elevenLabsSpeakerBoost: raw.KARAKORD_TTS_ELEVENLABS_SPEAKER_BOOST,
      elevenLabsOptimize: raw.KARAKORD_TTS_ELEVENLABS_OPTIMIZE,
      elevenLabsSpeed: raw.KARAKORD_TTS_ELEVENLABS_SPEED,
      elevenLabsLanguage: raw.KARAKORD_TTS_ELEVENLABS_LANGUAGE,
      pitchSemitones: raw.KARAKORD_TTS_PITCH_SEMITONES,
      edgePitch: raw.KARAKORD_TTS_EDGE_PITCH,
      edgeRate: raw.KARAKORD_TTS_EDGE_RATE,
      httpUrl: raw.KARAKORD_TTS_HTTP_URL,
      httpToken: raw.KARAKORD_TTS_HTTP_TOKEN,
      httpModel: raw.KARAKORD_TTS_HTTP_MODEL,
      abacusStyle: raw.KARAKORD_TTS_ABACUS_STYLE,
      supertonicUrl: raw.KARAKORD_TTS_SUPERTONIC_URL,
      supertonicVoice: raw.KARAKORD_TTS_SUPERTONIC_VOICE,
      supertonicLang: raw.KARAKORD_TTS_SUPERTONIC_LANG,
      supertonicSpeed: raw.KARAKORD_TTS_SUPERTONIC_SPEED,
      ffmpeg: raw.KARAKORD_VOICE_FFMPEG,
      ffprobe: raw.KARAKORD_VOICE_FFPROBE,
    },
    stt: {
      provider: raw.KARAKORD_STT_PROVIDER,
      whisperBin: raw.KARAKORD_STT_WHISPER_BIN,
      whisperModel: raw.KARAKORD_STT_WHISPER_MODEL,
      httpUrl: raw.KARAKORD_STT_HTTP_URL,
      httpToken: raw.KARAKORD_STT_HTTP_TOKEN,
      httpModel: raw.KARAKORD_STT_HTTP_MODEL,
      elevenLabsApiKey:
        raw.KARAKORD_STT_ELEVENLABS_API_KEY ?? raw.KARAKORD_TTS_ELEVENLABS_API_KEY,
      elevenLabsModel: raw.KARAKORD_STT_ELEVENLABS_MODEL,
      elevenLabsKeyterms: raw.KARAKORD_STT_ELEVENLABS_KEYTERMS,
      elevenLabsDiarize: raw.KARAKORD_STT_ELEVENLABS_DIARIZE,
      language: raw.KARAKORD_STT_LANGUAGE,
      streamingProvider: raw.KARAKORD_STT_STREAMING_PROVIDER,
      elevenLabsLiveModel: raw.KARAKORD_STT_ELEVENLABS_LIVE_MODEL,
      elevenLabsTurnPrediction: raw.KARAKORD_STT_ELEVENLABS_TURN_PREDICTION,
      voskUrl: raw.KARAKORD_STT_VOSK_URL,
      streamingUrl: raw.KARAKORD_STT_STREAMING_URL,
      streamingMinConfidence: raw.KARAKORD_STT_STREAMING_MIN_CONFIDENCE,
      streamingTimeoutMs: raw.KARAKORD_STT_STREAMING_TIMEOUT_MS,
      streamingFinal: raw.KARAKORD_STT_STREAMING_FINAL,
      streamingFastFinal: raw.KARAKORD_STT_STREAMING_FAST_FINAL,
      streamingFastConfidence: raw.KARAKORD_STT_STREAMING_FAST_CONFIDENCE,
      smartTurnEnabled: raw.KARAKORD_SMART_TURN_ENABLED,
      smartTurnModel: raw.KARAKORD_SMART_TURN_MODEL,
    },
    voice: {
      enabled: raw.KARAKORD_VOICE_ENABLED,
      maxSessionMinutes: raw.KARAKORD_VOICE_MAX_SESSION_MINUTES,
      idleTimeoutSeconds: raw.KARAKORD_VOICE_IDLE_TIMEOUT_SECONDS,
      bargeIn: raw.KARAKORD_VOICE_BARGE_IN,
      respondToAll: raw.KARAKORD_VOICE_RESPOND_TO_ALL,
      streaming: raw.KARAKORD_VOICE_STREAMING,
      turnQuietMs: raw.KARAKORD_VOICE_TURN_QUIET_MS,
      endSilenceMs: raw.KARAKORD_VOICE_END_SILENCE_MS,
      dmAnnounce: raw.KARAKORD_VOICE_DM_ANNOUNCE,
      minRms: raw.KARAKORD_VOICE_MIN_RMS,
      minSpeechRatio: raw.KARAKORD_VOICE_MIN_SPEECH_RATIO,
      maxUtteranceSeconds: raw.KARAKORD_VOICE_MAX_UTTERANCE_SECONDS,
      ffmpeg: raw.KARAKORD_VOICE_FFMPEG,
      ffprobe: raw.KARAKORD_VOICE_FFPROBE,
    },
    dashboard: {
      enabled: raw.DASHBOARD_ENABLED,
      host: raw.DASHBOARD_HOST,
      port: raw.DASHBOARD_PORT,
      password: raw.DASHBOARD_PASSWORD,
      sessionHours: raw.DASHBOARD_SESSION_HOURS,
      secureCookie: raw.DASHBOARD_SECURE_COOKIE,
      publicDir: raw.DASHBOARD_PUBLIC_DIR,
      metricsToken: raw.METRICS_TOKEN,
      allowedIps: splitIds(raw.DASHBOARD_ALLOWED_IPS),
      trustProxy: raw.DASHBOARD_TRUST_PROXY,
      totpIssuer: raw.DASHBOARD_TOTP_ISSUER,
    },
    alerts: { webhook: raw.KARAKORD_ALERT_WEBHOOK },
    presence: {
      activities: raw.KARAKORD_PRESENCE_ROTATION.split('|')
        .map((s) => s.trim())
        .filter(Boolean),
      intervalMs: raw.KARAKORD_PRESENCE_INTERVAL_MS,
    },
    summaryHour: raw.KARAKORD_SUMMARY_HOUR,
    fallbackChain: raw.KARAKORD_AI_FALLBACK_CHAIN.split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const index = entry.indexOf(':');
        return index > 0
          ? { provider: entry.slice(0, index).trim(), model: entry.slice(index + 1).trim() }
          : { provider: entry, model: '' };
      })
      .filter((entry) => entry.provider.length > 0 && entry.model.length > 0),
    summaryMinMessages: raw.KARAKORD_SUMMARY_MIN_MESSAGES,
    moderation: {
      enabled: raw.KARAKORD_MODERATION_ENABLED,
      deleteSpam: raw.KARAKORD_MODERATION_DELETE_SPAM,
    },
    logLevel: raw.LOG_LEVEL,
    logPretty: raw.LOG_PRETTY,
  };
}

export const config: AppConfig = loadConfig();

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export interface RuntimeOverrides {
  discordToken?: string;
  hasDashboardUsers?: boolean;
  allowMissingDiscord?: boolean;
}

/**
 * Comprueba lo imprescindible para arrancar de verdad.
 * Las credenciales de IA pueden configurarse despues desde el dashboard; el
 * token de Discord tambien puede venir del almacen de secretos.
 */
export function assertRuntimeConfig(app: AppConfig = config, overrides: RuntimeOverrides = {}): void {
  const problems: string[] = [];
  const discordToken = overrides.discordToken ?? app.discord.token;
  if (!discordToken && !overrides.allowMissingDiscord) {
    problems.push('DISCORD_TOKEN es obligatorio (o configúralo desde el dashboard antes de arrancar)');
  }
  if (app.dashboard.enabled && !overrides.hasDashboardUsers && !app.dashboard.password) {
    problems.push(
      'DASHBOARD_PASSWORD es obligatorio la primera vez que arranca el dashboard (crea el owner)',
    );
  }
  if (app.voice.enabled && app.tts.provider === 'none') {
    problems.push('KARAKORD_VOICE_ENABLED=true requiere configurar KARAKORD_TTS_PROVIDER');
  }
  if (app.voice.enabled && app.stt.provider === 'none') {
    problems.push('KARAKORD_VOICE_ENABLED=true requiere configurar KARAKORD_STT_PROVIDER');
  }
  if (problems.length > 0) {
    throw new ConfigError('Configuracion incompleta:\n- ' + problems.join('\n- '));
  }
}
