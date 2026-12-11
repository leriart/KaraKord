// Catálogo de proveedores y modelos de IA de KaraKord.
//
// Fuente: https://models.dev/api.json (consultado en diciembre de 2026),
// completado con la documentación oficial de cada proveedor para los IDs
// que models.dev no publica (imágenes y proveedores retirados).
// Actualiza con `tsx scripts/update-model-catalog.ts` cuando cambie el upstream.

export type ProviderApi = 'openai-compatible' | 'anthropic' | 'openclaw' | 'copilot';
export type ModelKind = 'chat' | 'image' | 'audio';

export interface ModelProvider {
  id: string;
  name: string;
  api: ProviderApi;
  baseUrl: string;
  auth: 'apiKey' | 'none' | 'device';
  kinds: ModelKind[];
  docsUrl?: string;
  notes?: string;
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  baseUrl?: string;
  kind: ModelKind;
  context: number;
  maxOutput: number;
  vision: boolean;
  reasoning: boolean;
  tools: boolean;
  pricing?: { inputPerMTok: number; outputPerMTok: number };
  recommended?: { temperature?: number; topP?: number; maxTokens?: number };
  notes?: string;
}

export const MODEL_PROVIDERS: ModelProvider[] = [
  { id: 'deepseek', name: 'DeepSeek', api: 'openai-compatible', baseUrl: 'https://api.deepseek.com', auth: 'apiKey', kinds: ['chat'], docsUrl: 'https://platform.deepseek.com/api_keys' },
  { id: 'openai', name: 'OpenAI', api: 'openai-compatible', baseUrl: 'https://api.openai.com/v1', auth: 'apiKey', kinds: ['chat', 'image'], docsUrl: 'https://platform.openai.com/api-keys' },
  { id: 'anthropic', name: 'Anthropic', api: 'anthropic', baseUrl: 'https://api.anthropic.com', auth: 'apiKey', kinds: ['chat'], docsUrl: 'https://console.anthropic.com/settings/keys' },
  { id: 'google', name: 'Google Gemini', api: 'openai-compatible', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', auth: 'apiKey', kinds: ['chat', 'image'], docsUrl: 'https://aistudio.google.com/apikey', notes: 'La API OpenAI-compatible usa la clave de Google AI Studio. Imagen fue retirado; usa los modelos Gemini con salida de imagen.' },
  { id: 'xai', name: 'xAI', api: 'openai-compatible', baseUrl: 'https://api.x.ai/v1', auth: 'apiKey', kinds: ['chat', 'image'], docsUrl: 'https://console.x.ai' },
  { id: 'mistral', name: 'Mistral', api: 'openai-compatible', baseUrl: 'https://api.mistral.ai/v1', auth: 'apiKey', kinds: ['chat'], docsUrl: 'https://console.mistral.ai/api-keys' },
  { id: 'groq', name: 'Groq', api: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1', auth: 'apiKey', kinds: ['chat'], docsUrl: 'https://console.groq.com/keys' },
  { id: 'pollinations', name: 'Pollinations', api: 'openai-compatible', baseUrl: 'https://image.pollinations.ai', auth: 'none', kinds: ['image'], docsUrl: 'https://pollinations.ai', notes: 'GET directo sin clave; rápido y gratis. Filtra contenido explícito.' },
  { id: 'replicate', name: 'Replicate', api: 'openai-compatible', baseUrl: 'https://api.replicate.com/v1', auth: 'apiKey', kinds: ['image'], docsUrl: 'https://replicate.com/account/api-tokens', notes: 'Cualquier modelo del catálogo (Nano Banana, FLUX, Seedream, Imagen, Kling, Grok…); pago por uso. El filtro SFW/NSFW depende del modelo elegido, no de la API.' },
  { id: 'aihorde', name: 'AI Horde', api: 'openai-compatible', baseUrl: 'https://aihorde.net/api/v2', auth: 'apiKey', kinds: ['image'], docsUrl: 'https://aihorde.net/api/', notes: 'GPUs comunitarias gratuitas; clave anónima 0000000000. Cola lenta; modelos NSFW disponibles.' },
  { id: 'elevenlabs', name: 'ElevenLabs', api: 'openai-compatible', baseUrl: 'https://api.elevenlabs.io', auth: 'apiKey', kinds: ['audio'], docsUrl: 'https://elevenlabs.io/app/settings/api-keys', notes: 'Solo voz: TTS, STT y música. No genera imágenes.' },
  { id: 'abacus', name: 'Abacus.AI (RouteLLM)', api: 'openai-compatible', baseUrl: 'https://routellm.abacus.ai/v1', auth: 'apiKey', kinds: ['chat', 'image'], docsUrl: 'https://abacus.ai/help/api', notes: 'Un solo endpoint para modelos de varios laboratorios; `route-llm` elige el modelo por ti. Las imágenes se piden por chat.' },
  { id: 'openrouter', name: 'OpenRouter', api: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1', auth: 'apiKey', kinds: ['chat', 'image'], docsUrl: 'https://openrouter.ai/keys' },
  { id: 'together', name: 'Together AI', api: 'openai-compatible', baseUrl: 'https://api.together.ai/v1', auth: 'apiKey', kinds: ['chat', 'image'], docsUrl: 'https://api.together.ai/settings/api-keys', notes: 'También acepta https://api.together.xyz/v1 como alias.' },
  { id: 'fireworks', name: 'Fireworks AI', api: 'openai-compatible', baseUrl: 'https://api.fireworks.ai/inference/v1', auth: 'apiKey', kinds: ['chat', 'image'], docsUrl: 'https://fireworks.ai/account/api-keys' },
  { id: 'cerebras', name: 'Cerebras', api: 'openai-compatible', baseUrl: 'https://api.cerebras.ai/v1', auth: 'apiKey', kinds: ['chat'], docsUrl: 'https://cloud.cerebras.ai' },
  { id: 'perplexity', name: 'Perplexity', api: 'openai-compatible', baseUrl: 'https://api.perplexity.ai', auth: 'apiKey', kinds: ['chat'], docsUrl: 'https://www.perplexity.ai/settings/api', notes: 'Sonar sigue aceptando Chat Completions; la Agent API nueva usa presets de esfuerzo en /v1.' },
  { id: 'cohere', name: 'Cohere', api: 'openai-compatible', baseUrl: 'https://api.cohere.ai/compatibility/v1', auth: 'apiKey', kinds: ['chat'], docsUrl: 'https://dashboard.cohere.com/api-keys' },
  { id: 'moonshot', name: 'Moonshot / Kimi (API Platform)', api: 'openai-compatible', baseUrl: 'https://api.moonshot.ai/v1', auth: 'apiKey', kinds: ['chat'], docsUrl: 'https://platform.moonshot.ai/console/api-keys', notes: 'Pay-as-you-go. No acepta claves de la suscripción Kimi Code.' },
  { id: 'kimi-code', name: 'Kimi Code (suscripción)', api: 'openai-compatible', baseUrl: 'https://api.kimi.ai/coding/v1', auth: 'apiKey', kinds: ['chat'], docsUrl: 'https://www.kimi.ai/code/console', notes: 'API de la suscripción Kimi Code (kimi.com/code), no la API Platform. Claves en kimi.ai/code/console. Exige temperature=1 y top_p=0.95 exactos; el uso va contra la cuota del plan. Fuera de Asia usa api.kimi.ai/coding/v1.' },
  { id: 'minimax', name: 'MiniMax', api: 'openai-compatible', baseUrl: 'https://api.minimax.io/v1', auth: 'apiKey', kinds: ['chat', 'image'], docsUrl: 'https://platform.minimax.io/user-center/basic-information/interface-key', notes: 'Chat OpenAI-compatible (M3.1-Flash es el más barato con visión y herramientas). Imagen por /v1/images/generations (H3-Image), compatible con OpenAI.' },
  { id: 'zhipu', name: 'Z.ai / Zhipu (GLM)', api: 'openai-compatible', baseUrl: 'https://api.z.ai/api/paas/v4', auth: 'apiKey', kinds: ['chat'], docsUrl: 'https://docs.z.ai/guides/overview/quick-start', notes: 'Endpoint internacional de Z.ai; en China usa https://open.bigmodel.cn/api/paas/v4.' },
  { id: 'alibaba', name: 'Alibaba Cloud (Qwen / DashScope)', api: 'openai-compatible', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', auth: 'apiKey', kinds: ['chat'], docsUrl: 'https://www.alibabacloud.com/help/en/model-studio/get-api-key' },
  { id: 'nvidia', name: 'NVIDIA NIM', api: 'openai-compatible', baseUrl: 'https://integrate.api.nvidia.com/v1', auth: 'apiKey', kinds: ['chat'], docsUrl: 'https://build.nvidia.com' },
  { id: 'huggingface', name: 'Hugging Face', api: 'openai-compatible', baseUrl: 'https://router.huggingface.co/v1', auth: 'apiKey', kinds: ['chat'], docsUrl: 'https://huggingface.co/settings/tokens' },
  { id: 'github-models', name: 'GitHub Models', api: 'openai-compatible', baseUrl: 'https://models.github.ai/inference', auth: 'apiKey', kinds: ['chat'], docsUrl: 'https://docs.github.com/en/github-models', notes: 'Retirado por GitHub el 30 de julio de 2026; se conserva para configuraciones antiguas.' },
  { id: 'copilot', name: 'GitHub Copilot', api: 'copilot', baseUrl: 'https://api.githubcopilot.com', auth: 'device', kinds: ['chat', 'image'], docsUrl: 'https://docs.github.com/en/copilot', notes: 'Requiere el flujo de dispositivo (device flow) de GitHub Copilot. La generación de imágenes está en vista previa, se cobra aparte en créditos de IA y no está en los planes Free ni Student.' },
  { id: 'azure-openai', name: 'Azure OpenAI', api: 'openai-compatible', baseUrl: 'https://example-resource.openai.azure.com/openai/v1', auth: 'apiKey', kinds: ['chat'], docsUrl: 'https://learn.microsoft.com/azure/ai-foundry/openai/', notes: 'Sustituye example-resource por el nombre de tu recurso Azure; los modelos se despliegan con nombres propios.' },
  { id: 'ollama', name: 'Local (Ollama)', api: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1', auth: 'none', kinds: ['chat'], docsUrl: 'https://ollama.com', notes: 'Requiere Ollama en ejecución y los modelos descargados localmente.' },
  { id: 'lmstudio', name: 'LM Studio', api: 'openai-compatible', baseUrl: 'http://127.0.0.1:1234/v1', auth: 'none', kinds: ['chat'], docsUrl: 'https://lmstudio.ai', notes: 'Requiere el servidor local de LM Studio y el modelo cargado.' },
  { id: 'openclaw', name: 'OpenClaw Gateway', api: 'openclaw', baseUrl: 'http://127.0.0.1:18789', auth: 'apiKey', kinds: ['chat'], docsUrl: 'https://docs.openclaw.ai', notes: 'Gateway local; usa el token configurado en OpenClaw.' },
];

export const MODEL_CATALOG: ModelInfo[] = [
  // DeepSeek
  { id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash 1017', provider: 'deepseek', kind: 'chat', context: 1_048_576, maxOutput: 393_216, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.15, outputPerMTok: 0.6 }, recommended: { temperature: 0.7, topP: 1, maxTokens: 1024 } },
  { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', provider: 'deepseek', kind: 'chat', context: 1_048_576, maxOutput: 393_216, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.15, outputPerMTok: 0.6 }, recommended: { temperature: 0.7, topP: 1, maxTokens: 2048 }, notes: 'Marcado como obsoleto por el proveedor; se conserva por compatibilidad.' },
  { id: 'deepseek-v4-flash-vision-exp', name: 'DeepSeek V4 Flash Vision Exp', provider: 'deepseek', kind: 'chat', context: 1_048_576, maxOutput: 393_216, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.15, outputPerMTok: 0.6 }, recommended: { temperature: 0.7, topP: 1, maxTokens: 2048 }, notes: 'Experimental y marcado como obsoleto; se conserva por compatibilidad.' },
  { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', provider: 'deepseek', kind: 'chat', context: 1_048_576, maxOutput: 393_216, vision: false, reasoning: true, tools: true, pricing: { inputPerMTok: 0.66, outputPerMTok: 1.98 }, recommended: { temperature: 0.6, topP: 0.95, maxTokens: 4096 } },
  { id: 'deepseek-chat', name: 'DeepSeek Chat', provider: 'deepseek', kind: 'chat', context: 128_000, maxOutput: 8_192, vision: false, reasoning: false, tools: true, pricing: { inputPerMTok: 0.27, outputPerMTok: 1.1 }, notes: 'Alias histórico conservado por compatibilidad.' },
  { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', provider: 'deepseek', kind: 'chat', context: 128_000, maxOutput: 32_000, vision: false, reasoning: true, tools: true, pricing: { inputPerMTok: 0.55, outputPerMTok: 2.19 }, recommended: { temperature: 0.3, maxTokens: 8192 }, notes: 'Alias histórico conservado por compatibilidad.' },

  // OpenAI
  { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', provider: 'openai', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 8, outputPerMTok: 40 } },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', provider: 'openai', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 10 } },
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', provider: 'openai', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 1, outputPerMTok: 5 } },
  { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', provider: 'openai', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 10 } },
  { id: 'gpt-6-luna', name: 'GPT-6 Luna', provider: 'openai', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.1, outputPerMTok: 0.5 } },
  { id: 'gpt-6-sol', name: 'GPT-6 Sol', provider: 'openai', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 10 } },
  { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna', provider: 'openai', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.2, outputPerMTok: 1.2 } },
  { id: 'gpt-5.5', name: 'GPT-5.5', provider: 'openai', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 5, outputPerMTok: 30 } },
  { id: 'flux', name: 'FLUX (Pollinations)', provider: 'pollinations', kind: 'image', context: 0, maxOutput: 0, vision: false, reasoning: false, tools: false, notes: 'Modelo rápido por GET; sin clave.' },
  { id: 'google/nano-banana', name: 'Nano Banana (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Ilustración de alta calidad y consistencia con imágenes de referencia; ideal para la apariencia de Neisa.' },
  { id: 'black-forest-labs/flux-3.1-image', name: 'FLUX 3.1 (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: false, reasoning: false, tools: false, notes: 'Frontier rápido: escena completa en ~6 s. Modelo general por defecto.' },
  { id: 'black-forest-labs/flux-2-max', name: 'FLUX 2 Max (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: false, reasoning: false, tools: false, notes: 'Máxima fidelidad y detalle; ~18 s por imagen. Se usa cuando piden alta calidad.' },
  { id: 'black-forest-labs/flux-1.1-pro', name: 'FLUX 1.1 Pro (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: false, reasoning: false, tools: false, notes: 'Máxima calidad general; ~0,04 USD por imagen.' },
  { id: 'black-forest-labs/flux-dev', name: 'FLUX Dev (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: false, reasoning: false, tools: false, notes: 'Equilibrio calidad/precio; ~0,025 USD por imagen.' },
  { id: 'aisha-ai-official/wai-nsfw-illustrious-v12', name: 'WAI Illustrious NSFW v12 (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: false, reasoning: false, tools: false, notes: 'Anime/ilustración NSFW de la comunidad; no acepta referencias, así que no conserva la apariencia.' },
  { id: 'datacte/proteus-v0.3', name: 'Proteus v0.3 (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: false, reasoning: false, tools: false, notes: 'Anime con interruptor de seguridad; para anime NSFW se desactiva el filtro.' },
  { id: 'lucataco/realistic-vision-v5.1', name: 'Realistic Vision 5.1 (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: false, reasoning: false, tools: false, notes: 'Fotorrealismo comunitario sin filtro del modelo base; admite NSFW. ~0,01 USD por imagen.' },
  { id: 'black-forest-labs/flux-schnell', name: 'FLUX Schnell (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: false, reasoning: false, tools: false, notes: 'Rápido y barato (~0,003 USD); para borradores.' },
  { id: 'google/nano-banana-3', name: 'Nano Banana 3 (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'El más nuevo de Google: referencias, edición, fondos transparentes y hasta 8K. Mejor opción general.' },
  { id: 'google/nano-banana-2.1', name: 'Nano Banana 2.1 (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Generación y edición con hasta 14 referencias y salida 4K; buen equilibrio.' },
  { id: 'google/nano-banana-2', name: 'Nano Banana 2 (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Segunda generación de Google: coherencia de personaje y edición con varias referencias.' },
  { id: 'google/nano-banana-pro', name: 'Nano Banana Pro (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Máxima calidad de Google para texto dentro de la imagen y detalle fino.' },
  { id: 'black-forest-labs/flux-2-pro', name: 'FLUX 2 Pro (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'FLUX 2 con referencias múltiples y buen seguimiento del prompt.' },
  { id: 'black-forest-labs/flux-2-flex', name: 'FLUX 2 Flex (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Variante configurable de FLUX 2; ajusta pasos y guía.' },
  { id: 'black-forest-labs/flux-2-klein-4b', name: 'FLUX 2 Klein 4B (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: false, reasoning: false, tools: false, notes: 'FLUX 2 abierto y ligero; rápido para borradores.' },
  { id: 'bytedance/seedream-4.5', name: 'Seedream 4.5 (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Generación y edición con 14 referencias y salida 4K; estética cinematográfica.' },
  { id: 'bytedance/seedream-5-lite', name: 'Seedream 5 Lite (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Versión ligera de Seedream 5; más rápida y económica.' },
  { id: 'kwaivgi/kling-v4-image', name: 'Kling v4 Image (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Escenas cinematográficas con referencias de imagen.' },
  { id: 'xai/grok-imagine-image', name: 'Grok Imagine Image (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Estilo expresivo de xAI; admite imágenes de referencia.' },
  { id: 'recraft-ai/recraft-v4.1', name: 'Recraft v4.1 (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: false, reasoning: false, tools: false, notes: 'Diseño gráfico y tipografía limpia; estilos ilustrados.' },
  { id: 'ideogram-ai/ideogram-4-5', name: 'Ideogram 4.5 (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Texto legible y logos; referencias de estilo.' },
  { id: 'wan-video/wan-2.7-image-pro', name: 'Wan 2.7 Image Pro (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Ilustración y detalle; acepta referencias.' },
  { id: 'prunaai/z-image-turbo', name: 'Z-Image Turbo (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: false, reasoning: false, tools: false, notes: 'Turbo muy rápido; bueno para probar ideas.' },
  { id: 'black-forest-labs/flux-kontext-pro', name: 'FLUX Kontext Pro (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Edición contextual: cambia una parte y conserva el resto.' },
  { id: 'black-forest-labs/flux-kontext-max', name: 'FLUX Kontext Max (Replicate)', provider: 'replicate', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Kontext de mayor fidelidad para ediciones precisas.' },
  { id: 'Juggernaut XL', name: 'Juggernaut XL (Horde)', provider: 'aihorde', kind: 'image', context: 0, maxOutput: 0, vision: false, reasoning: false, tools: false, notes: 'Fotorrealismo general; cola comunitaria.' },
  { id: 'WAI-NSFW-illustrious-SDXL', name: 'WAI Illustrious NSFW (Horde)', provider: 'aihorde', kind: 'image', context: 0, maxOutput: 0, vision: false, reasoning: false, tools: false, notes: 'Anime/ilustración sin filtro; modelos NSFW de la cola.' },
  { id: 'Flux.1-Schnell fp8 (Compact)', name: 'FLUX.1 Schnell compacto (Horde)', provider: 'aihorde', kind: 'image', context: 0, maxOutput: 0, vision: false, reasoning: false, tools: false, notes: 'Rápido y generalista.' },
  { id: 'gpt-image-2.6-sunburst', name: 'GPT Image 2.6 Sunburst', provider: 'openai', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Trabajo visual detallado; API de imágenes.' },
  { id: 'gpt-image-2.6-flare', name: 'GPT Image 2.6 Flare', provider: 'openai', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Iteración rápida; API de imágenes.' },
  { id: 'gpt-image-2.5-sunburst', name: 'GPT Image 2.5 Sunburst', provider: 'openai', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Máxima calidad y edición precisa; API de imágenes de OpenAI.' },
  { id: 'gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare', provider: 'openai', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Generación rápida para producción diaria; API de imágenes de OpenAI.' },
  { id: 'gpt-image-2', name: 'GPT Image 2', provider: 'openai', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Modelo anterior, aún disponible en la API de imágenes.' },

  // Anthropic
  { id: 'claude-fable-5-2', name: 'Claude Fable 5.2', provider: 'anthropic', kind: 'chat', context: 1_000_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 8, outputPerMTok: 40 } },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', provider: 'anthropic', kind: 'chat', context: 1_000_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 4, outputPerMTok: 20 } },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', provider: 'anthropic', kind: 'chat', context: 1_000_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 10 } },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', provider: 'anthropic', kind: 'chat', context: 1_000_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.1, outputPerMTok: 0.5 } },
  { id: 'claude-opus-5', name: 'Claude Opus 5', provider: 'anthropic', kind: 'chat', context: 1_000_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 5, outputPerMTok: 25 } },
  { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', provider: 'anthropic', kind: 'chat', context: 1_000_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 10 } },
  { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5 (latest)', provider: 'anthropic', kind: 'chat', context: 200_000, maxOutput: 64_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 1, outputPerMTok: 5 } },

  // Google Gemini
  { id: 'gemini-4-neon', name: 'Gemini 4 Neon', provider: 'google', kind: 'chat', context: 1_048_576, maxOutput: 65_536, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 3, outputPerMTok: 15 } },
  { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', provider: 'google', kind: 'chat', context: 1_048_576, maxOutput: 65_536, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 1.5, outputPerMTok: 7.5 } },
  { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', provider: 'google', kind: 'chat', context: 1_048_576, maxOutput: 32_768, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 4, outputPerMTok: 20 } },
  { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', provider: 'google', kind: 'chat', context: 1_048_576, maxOutput: 65_536, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.75, outputPerMTok: 3.75 } },
  { id: 'gemini-3.6-flash', name: 'Gemini 3.6 Flash', provider: 'google', kind: 'chat', context: 1_048_576, maxOutput: 65_536, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.75, outputPerMTok: 3.75 } },
  { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite', provider: 'google', kind: 'chat', context: 1_048_576, maxOutput: 65_536, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.3, outputPerMTok: 2.5 } },
  { id: 'gemini-3.1-flash-lite-image', name: 'Nano Banana 2 Lite', provider: 'google', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Gemini con salida de imagen (Nano Banana 2 Lite).' },
  { id: 'gemini-3-pro-image', name: 'Nano Banana Pro', provider: 'google', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Gemini con salida de imagen de alta calidad (Nano Banana Pro).' },

  // xAI
  { id: 'grok-4.7', name: 'Grok 4.7', provider: 'xai', kind: 'chat', context: 500_000, maxOutput: 500_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 6 } },
  { id: 'grok-4.6', name: 'Grok 4.6', provider: 'xai', kind: 'chat', context: 500_000, maxOutput: 500_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 6 } },
  { id: 'grok-4.5', name: 'Grok 4.5', provider: 'xai', kind: 'chat', context: 500_000, maxOutput: 500_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 6 } },
  { id: 'grok-4.3', name: 'Grok 4.3', provider: 'xai', kind: 'chat', context: 1_000_000, maxOutput: 30_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 1.25, outputPerMTok: 2.5 } },
  { id: 'grok-4.20-0309-reasoning', name: 'Grok 4.20 (Reasoning)', provider: 'xai', kind: 'chat', context: 1_000_000, maxOutput: 30_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 1.25, outputPerMTok: 2.5 } },
  { id: 'grok-imagine-image-2.0', name: 'Grok Imagine Image 2.0', provider: 'xai', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Generación y edición de imágenes; requiere API de imágenes de xAI.' },
  { id: 'grok-imagine-image', name: 'Grok Imagine Image', provider: 'xai', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Modelo de imagen anterior, aún disponible.' },

  // Mistral
  { id: 'mistral-large-latest', name: 'Mistral Large (latest)', provider: 'mistral', kind: 'chat', context: 1_048_576, maxOutput: 262_144, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.7, outputPerMTok: 2.1 } },
  { id: 'mistral-small-latest', name: 'Mistral Small (latest)', provider: 'mistral', kind: 'chat', context: 262_144, maxOutput: 256_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.15, outputPerMTok: 0.6 } },
  { id: 'ministral-14b-latest', name: 'Ministral 3 14B (latest)', provider: 'mistral', kind: 'chat', context: 262_144, maxOutput: 262_144, vision: true, reasoning: false, tools: true, pricing: { inputPerMTok: 0.2, outputPerMTok: 0.2 } },
  { id: 'ministral-8b-latest', name: 'Ministral 3 8B (latest)', provider: 'mistral', kind: 'chat', context: 262_144, maxOutput: 262_144, vision: true, reasoning: false, tools: true, pricing: { inputPerMTok: 0.15, outputPerMTok: 0.15 } },

  // Groq
  { id: 'openai/gpt-oss-120b', name: 'GPT OSS 120B', provider: 'groq', kind: 'chat', context: 131_072, maxOutput: 65_536, vision: false, reasoning: true, tools: true, pricing: { inputPerMTok: 0.33, outputPerMTok: 0.71 } },
  { id: 'openai/gpt-oss-20b', name: 'GPT OSS 20B', provider: 'groq', kind: 'chat', context: 131_072, maxOutput: 65_536, vision: false, reasoning: true, tools: true, pricing: { inputPerMTok: 0.17, outputPerMTok: 0.36 } },

  // OpenRouter
  { id: 'deepseek/deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash 1017', provider: 'openrouter', kind: 'chat', context: 1_048_576, maxOutput: 384_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.02, outputPerMTok: 0.2 } },
  { id: 'deepseek/deepseek-v4-pro', name: 'DeepSeek V4 Pro', provider: 'openrouter', kind: 'chat', context: 1_048_576, maxOutput: 393_216, vision: false, reasoning: true, tools: true, pricing: { inputPerMTok: 0.8688, outputPerMTok: 1.5217 } },
  { id: 'openai/gpt-6.2-sol', name: 'GPT-6.2 Sol', provider: 'openrouter', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 10 } },
  { id: 'openai/gpt-6.2-astra-pro', name: 'GPT-6.2 Astra Pro', provider: 'openrouter', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 8, outputPerMTok: 40 } },
  { id: 'anthropic/claude-fable-5.2', name: 'Claude Fable 5.2', provider: 'openrouter', kind: 'chat', context: 1_000_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 8, outputPerMTok: 40 } },
  { id: 'anthropic/claude-sonnet-5.5', name: 'Claude Sonnet 5.5', provider: 'openrouter', kind: 'chat', context: 1_000_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 10 } },
  { id: 'google/gemini-4-neon', name: 'Gemini 4 Neon', provider: 'openrouter', kind: 'chat', context: 1_048_576, maxOutput: 65_536, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 3, outputPerMTok: 15 } },
  { id: 'x-ai/grok-4.7', name: 'Grok 4.7', provider: 'openrouter', kind: 'chat', context: 500_000, maxOutput: 500_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 6 } },
  { id: 'qwen/qwen4-35b-a3b', name: 'Qwen4 35B-A3B', provider: 'openrouter', kind: 'chat', context: 1_048_576, maxOutput: 65_536, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.024, outputPerMTok: 0.144 } },
  { id: 'moonshotai/kimi-k3.1-pro', name: 'Kimi K3.1 Pro', provider: 'openrouter', kind: 'chat', context: 1_048_576, maxOutput: 770_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.253, outputPerMTok: 8.1 } },
  { id: 'minimax/minimax-m4', name: 'MiniMax-M4', provider: 'openrouter', kind: 'chat', context: 1_000_000, maxOutput: 524_288, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.8, outputPerMTok: 3.1 } },
  { id: 'google/gemini-nano-banana-3', name: 'Nano Banana 3 (OpenRouter)', provider: 'openrouter', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false },
  { id: 'google/gemini-nano-banana-2.1', name: 'Nano Banana 2.1 (OpenRouter)', provider: 'openrouter', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false },
  { id: 'google/gemini-3-pro-image', name: 'Nano Banana Pro (OpenRouter)', provider: 'openrouter', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false },
  { id: 'openai/gpt-5.4-image-2', name: 'GPT-5.4 Image 2 (OpenRouter)', provider: 'openrouter', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false },

  // Together AI
  { id: 'stepfun-ai/Step-5', name: 'Step 5', provider: 'together', kind: 'chat', context: 1_048_576, maxOutput: 65_536, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 1, outputPerMTok: 2.7 } },
  { id: 'Qwen/Qwen4-Max', name: 'Qwen4 Max', provider: 'together', kind: 'chat', context: 1_000_000, maxOutput: 262_144, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 1.5, outputPerMTok: 4.5 } },
  { id: 'moonshotai/Kimi-K3.1-Pro', name: 'Kimi K3.1 Pro', provider: 'together', kind: 'chat', context: 1_048_576, maxOutput: 1_048_576, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 10 } },
  { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017', name: 'DeepSeek V4.1 Flash 1017', provider: 'together', kind: 'chat', context: 1_048_576, maxOutput: 384_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.3, outputPerMTok: 1.2 } },
  { id: 'MiniMaxAI/MiniMax-M3.1-Flash', name: 'MiniMax-M3.1-Flash', provider: 'together', kind: 'chat', context: 1_048_576, maxOutput: 524_288, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.15, outputPerMTok: 0.6 } },
  { id: 'Qwen/Qwen3.8-Flash', name: 'Qwen3.8 Flash', provider: 'together', kind: 'chat', context: 1_000_000, maxOutput: 131_072, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.15, outputPerMTok: 0.47 } },
  { id: 'black-forest-labs/FLUX.2-pro', name: 'FLUX.2 Pro (Together)', provider: 'together', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Alta fidelidad y referencias múltiples.' },
  { id: 'black-forest-labs/FLUX.2-dev', name: 'FLUX.2 Dev (Together)', provider: 'together', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Open-weight; acepta guidance, steps y LoRAs.' },
  { id: 'black-forest-labs/FLUX.2-max', name: 'FLUX.2 Max (Together)', provider: 'together', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'La variante FLUX.2 de mayor fidelidad.' },

  // Fireworks AI
  { id: 'accounts/fireworks/models/inkling-2-mini', name: 'Inkling 2 Mini', provider: 'fireworks', kind: 'chat', context: 1_048_576, maxOutput: 65_536, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.15, outputPerMTok: 0.5 } },
  { id: 'accounts/fireworks/models/qwen4-max', name: 'Qwen4 Max', provider: 'fireworks', kind: 'chat', context: 262_144, maxOutput: 262_144, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 1.5, outputPerMTok: 4.5 } },
  { id: 'accounts/fireworks/models/kimi-k3p1-pro', name: 'Kimi K3.1 Pro', provider: 'fireworks', kind: 'chat', context: 1_048_576, maxOutput: 1_048_576, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 10 } },
  { id: 'accounts/fireworks/models/minimax-m3p1-flash', name: 'MiniMax-M3.1-Flash', provider: 'fireworks', kind: 'chat', context: 1_048_576, maxOutput: 524_288, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.15, outputPerMTok: 0.6 } },
  { id: 'accounts/fireworks/models/deepseek-v4p1-flash-1017', name: 'DeepSeek V4.1 Flash 1017', provider: 'fireworks', kind: 'chat', context: 1_048_576, maxOutput: 384_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.3, outputPerMTok: 1.2 } },
  { id: 'accounts/fireworks/models/glm-5p3', name: 'GLM 5.3', provider: 'fireworks', kind: 'chat', context: 1_048_573, maxOutput: 262_144, vision: false, reasoning: true, tools: true, pricing: { inputPerMTok: 1.4, outputPerMTok: 4.4 } },
  { id: 'accounts/fireworks/models/flux-kontext-pro', name: 'FLUX.1 Kontext Pro (Fireworks)', provider: 'fireworks', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false },
  { id: 'accounts/fireworks/models/flux-kontext-max', name: 'FLUX.1 Kontext Max (Fireworks)', provider: 'fireworks', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false },
  { id: 'accounts/fireworks/models/flux-1-dev-fp8', name: 'FLUX.1 Dev FP8 (Fireworks)', provider: 'fireworks', kind: 'image', context: 0, maxOutput: 0, vision: false, reasoning: false, tools: false },

  // Cerebras
  { id: 'qwen-3.8-27b', name: 'Qwen3.8 27B', provider: 'cerebras', kind: 'chat', context: 131_072, maxOutput: 40_960, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.99, outputPerMTok: 1.49 } },
  { id: 'gpt-oss-120b', name: 'GPT OSS 120B', provider: 'cerebras', kind: 'chat', context: 131_072, maxOutput: 40_960, vision: false, reasoning: true, tools: true, pricing: { inputPerMTok: 0.35, outputPerMTok: 0.75 } },

  // Perplexity
  { id: 'sonar', name: 'Perplexity Sonar', provider: 'perplexity', kind: 'chat', context: 128_000, maxOutput: 4_096, vision: false, reasoning: false, tools: false, pricing: { inputPerMTok: 1, outputPerMTok: 1 }, notes: 'Búsqueda web integrada; los antiguos sonar-pro y sonar-reasoning-pro ya no son enrutables.' },

  // Cohere
  { id: 'command-a-plus-05-2026', name: 'Command A Plus', provider: 'cohere', kind: 'chat', context: 128_000, maxOutput: 64_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0, outputPerMTok: 0 } },
  { id: 'north-mini-code-1.0', name: 'North Mini Code', provider: 'cohere', kind: 'chat', context: 256_000, maxOutput: 64_000, vision: false, reasoning: true, tools: true, pricing: { inputPerMTok: 0, outputPerMTok: 0 } },
  { id: 'command-a-reasoning-08-2025', name: 'Command A Reasoning', provider: 'cohere', kind: 'chat', context: 256_000, maxOutput: 32_000, vision: false, reasoning: true, tools: true, pricing: { inputPerMTok: 2.5, outputPerMTok: 10 } },
  { id: 'command-a-vision-07-2025', name: 'Command A Vision', provider: 'cohere', kind: 'chat', context: 128_000, maxOutput: 8_000, vision: true, reasoning: false, tools: false, pricing: { inputPerMTok: 2.5, outputPerMTok: 10 } },
  { id: 'command-a-03-2025', name: 'Command A', provider: 'cohere', kind: 'chat', context: 256_000, maxOutput: 8_000, vision: false, reasoning: false, tools: true, pricing: { inputPerMTok: 2.5, outputPerMTok: 10 } },

  // Kimi Code (suscripción kimi.com/code)
  { id: 'k3.1-pro', name: 'Kimi K3.1 Pro (Code)', provider: 'kimi-code', kind: 'chat', context: 262_144, maxOutput: 262_144, vision: true, reasoning: true, tools: true, notes: 'Flagship de la suscripción; 1M de contexto en planes superiores. Consume 1x de cuota.' },
  { id: 'k3', name: 'Kimi K3 (Code)', provider: 'kimi-code', kind: 'chat', context: 262_144, maxOutput: 262_144, vision: true, reasoning: true, tools: true, notes: 'Se retira el 2026-12-18: usa k3.1-pro.' },
  { id: 'k3-256k', name: 'Kimi K3 256K (Code)', provider: 'kimi-code', kind: 'chat', context: 262_144, maxOutput: 262_144, vision: true, reasoning: true, tools: true, notes: 'Consume ~la mitad de cuota que k3. Se retira el 2026-12-18.' },
  { id: 'kimi-for-coding', name: 'Kimi K2.8 Preview (Code)', provider: 'kimi-code', kind: 'chat', context: 1_048_576, maxOutput: 1_048_576, vision: true, reasoning: true, tools: true, notes: '1M de contexto; el más rápido de los disponibles en planes básicos.' },
  { id: 'kimi-for-coding-highspeed', name: 'Kimi K2.7 Code Highspeed', provider: 'kimi-code', kind: 'chat', context: 262_144, maxOutput: 262_144, vision: true, reasoning: false, tools: true, notes: 'Requiere plan Allegretto/Pro.' },
  { id: 'k3.1-pro-highspeed', name: 'Kimi K3.1 Pro Highspeed (Code)', provider: 'kimi-code', kind: 'chat', context: 1_048_576, maxOutput: 1_048_576, vision: true, reasoning: true, tools: true, notes: '2x de cuota; requiere plan Allegretto/Pro.' },

  // Moonshot / Kimi (API Platform, pay-as-you-go)
  { id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro (API)', provider: 'moonshot', kind: 'chat', context: 1_048_576, maxOutput: 1_048_576, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 10 } },
  { id: 'kimi-k3.1-pro-highspeed', name: 'Kimi K3.1 Pro Highspeed (API)', provider: 'moonshot', kind: 'chat', context: 1_048_576, maxOutput: 1_048_576, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 4, outputPerMTok: 20 } },
  { id: 'kimi-k3', name: 'Kimi K3', provider: 'moonshot', kind: 'chat', context: 1_048_576, maxOutput: 1_048_576, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 3, outputPerMTok: 15 } },

  // MiniMax
  { id: 'MiniMax-M4', name: 'MiniMax-M4', provider: 'minimax', kind: 'chat', context: 1_000_000, maxOutput: 262_144, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.8, outputPerMTok: 3.1 } },
  { id: 'MiniMax-M3.1-Flash', name: 'MiniMax-M3.1-Flash', provider: 'minimax', kind: 'chat', context: 1_000_000, maxOutput: 524_288, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.15, outputPerMTok: 0.6 }, notes: 'El más barato de MiniMax con visión y herramientas; 1M de contexto.' },
  { id: 'MiniMax-M3', name: 'MiniMax-M3', provider: 'minimax', kind: 'chat', context: 1_000_000, maxOutput: 524_288, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.3, outputPerMTok: 1.2 } },
  { id: 'MiniMax-H3-Image', name: 'MiniMax H3 Image', provider: 'minimax', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Texto a imagen compatible con /v1/images/generations; hasta 10 por petición y 4K. El servidor puede tardar hasta 600 s.' },
  { id: 'MiniMax-H3-Image-Highspeed', name: 'MiniMax H3 Image Highspeed', provider: 'minimax', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Variante rápida de MiniMax H3 Image, mismos parámetros y límites.' },

  // Z.ai / Zhipu (GLM)
  { id: 'glm-5.4', name: 'GLM-5.4', provider: 'zhipu', kind: 'chat', context: 1_000_000, maxOutput: 131_072, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 1.4, outputPerMTok: 4.4 } },
  { id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', provider: 'zhipu', kind: 'chat', context: 1_000_000, maxOutput: 131_072, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.15, outputPerMTok: 0.5 } },
  { id: 'glm-5.3', name: 'GLM-5.3', provider: 'zhipu', kind: 'chat', context: 1_000_000, maxOutput: 131_072, vision: false, reasoning: true, tools: true, pricing: { inputPerMTok: 1.4, outputPerMTok: 4.4 } },
  { id: 'glm-5.2', name: 'GLM-5.2', provider: 'zhipu', kind: 'chat', context: 1_000_000, maxOutput: 131_072, vision: false, reasoning: true, tools: true, pricing: { inputPerMTok: 1.4, outputPerMTok: 4.4 } },
  { id: 'glm-5v-turbo', name: 'GLM-5V-Turbo', provider: 'zhipu', kind: 'chat', context: 202_752, maxOutput: 131_072, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 1.2, outputPerMTok: 4 } },
  { id: 'glm-4.7', name: 'GLM-4.7', provider: 'zhipu', kind: 'chat', context: 202_752, maxOutput: 131_072, vision: false, reasoning: true, tools: true, pricing: { inputPerMTok: 0.6, outputPerMTok: 2.2 } },

  // Alibaba Cloud (Qwen / DashScope)
  { id: 'qwen4-35b-a3b', name: 'Qwen4 35B-A3B', provider: 'alibaba', kind: 'chat', context: 1_000_000, maxOutput: 262_144, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.06, outputPerMTok: 0.36 } },
  { id: 'qwen4-max', name: 'Qwen4 Max', provider: 'alibaba', kind: 'chat', context: 1_000_000, maxOutput: 262_144, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 1.413, outputPerMTok: 4.24 } },
  { id: 'qwen3.8-max', name: 'Qwen3.8 Max', provider: 'alibaba', kind: 'chat', context: 1_000_000, maxOutput: 131_072, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 6 } },
  { id: 'qwen3.8-flash', name: 'Qwen3.8 Flash', provider: 'alibaba', kind: 'chat', context: 1_000_000, maxOutput: 131_072, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.113, outputPerMTok: 0.382 } },
  { id: 'qwen3.8-omni-flash', name: 'Qwen3.8 Omni Flash', provider: 'alibaba', kind: 'chat', context: 1_000_000, maxOutput: 131_072, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.15, outputPerMTok: 0.47 } },
  { id: 'qwen3.7-plus', name: 'Qwen3.7 Plus', provider: 'alibaba', kind: 'chat', context: 1_000_000, maxOutput: 131_072, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.276, outputPerMTok: 1.101 } },
  { id: 'qwen3.7-max', name: 'Qwen3.7 Max', provider: 'alibaba', kind: 'chat', context: 1_000_000, maxOutput: 131_072, vision: false, reasoning: true, tools: true, pricing: { inputPerMTok: 2.5, outputPerMTok: 7.5 } },
  { id: 'qwen3.6-flash', name: 'Qwen3.6 Flash', provider: 'alibaba', kind: 'chat', context: 1_000_000, maxOutput: 65_536, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.25, outputPerMTok: 1.5 } },

  // NVIDIA NIM
  { id: 'nvidia/nemotron-3.5-super-vl-120b-a12b', name: 'Nemotron 3.5 Super VL 120B A12B', provider: 'nvidia', kind: 'chat', context: 1_048_576, maxOutput: 8_192, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0, outputPerMTok: 0 } },
  { id: 'nvidia/nemotron-3-ultra-550b-a55b', name: 'Nemotron 3 Ultra 550B A55B', provider: 'nvidia', kind: 'chat', context: 1_000_000, maxOutput: 65_536, vision: false, reasoning: true, tools: true, pricing: { inputPerMTok: 0, outputPerMTok: 0 } },
  { id: 'nvidia/nemotron-3.5-lightning-30b-a3b', name: 'Nemotron 3.5 Lightning 30B A3B', provider: 'nvidia', kind: 'chat', context: 262_144, maxOutput: 262_144, vision: false, reasoning: true, tools: true, pricing: { inputPerMTok: 0, outputPerMTok: 0 } },
  { id: 'nvidia/nemotron-3.5-bolt-e4b', name: 'Nemotron 3.5 Bolt E4B', provider: 'nvidia', kind: 'chat', context: 65_536, maxOutput: 65_536, vision: false, reasoning: true, tools: true, pricing: { inputPerMTok: 0, outputPerMTok: 0 } },
  { id: 'moonshotai/kimi-k3.1-pro', name: 'Kimi K3.1 Pro', provider: 'nvidia', kind: 'chat', context: 1_048_576, maxOutput: 65_536, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0, outputPerMTok: 0 } },
  { id: 'minimaxai/minimax-m3.1-flash', name: 'MiniMax-M3.1-Flash', provider: 'nvidia', kind: 'chat', context: 262_144, maxOutput: 262_144, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0, outputPerMTok: 0 } },

  // Hugging Face
  { id: 'Qwen/Qwen4-35B-A3B', name: 'Qwen4 35B-A3B', provider: 'huggingface', kind: 'chat', context: 1_048_576, maxOutput: 262_144, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.04, outputPerMTok: 0.3 } },
  { id: 'thinkingmachines/Inkling-2-Mini', name: 'Inkling 2 Mini', provider: 'huggingface', kind: 'chat', context: 1_048_576, maxOutput: 65_536, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.06, outputPerMTok: 0.24 } },
  { id: 'moonshotai/Kimi-K3.1-Pro', name: 'Kimi K3.1 Pro', provider: 'huggingface', kind: 'chat', context: 1_048_576, maxOutput: 1_048_576, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.253, outputPerMTok: 8.1 } },
  { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017', name: 'DeepSeek V4.1 Flash 1017', provider: 'huggingface', kind: 'chat', context: 1_048_576, maxOutput: 384_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.02, outputPerMTok: 0.2 } },
  { id: 'MiniMaxAI/MiniMax-M3.1-Flash', name: 'MiniMax-M3.1-Flash', provider: 'huggingface', kind: 'chat', context: 1_048_576, maxOutput: 524_288, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.1313, outputPerMTok: 0.525 } },
  { id: 'meta-models/Muse-Spark-Open-816B-A42B', name: 'Muse Spark Open', provider: 'huggingface', kind: 'chat', context: 1_048_576, maxOutput: 131_072, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 1.25, outputPerMTok: 4.25 } },

  // GitHub Copilot
  { id: 'gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare (Copilot)', provider: 'copilot', kind: 'image', context: 0, maxOutput: 0, vision: false, reasoning: false, tools: false, notes: 'Vista previa; depende del plan y de la política de modelos de la cuenta.' },
  { id: 'gemini-4-neon', name: 'Gemini 4 Neon', provider: 'copilot', kind: 'chat', context: 1_048_576, maxOutput: 65_536, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 3, outputPerMTok: 15 } },
  { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', provider: 'copilot', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 8, outputPerMTok: 40 } },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', provider: 'copilot', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 10 } },
  { id: 'claude-fable-5.2', name: 'Claude Fable 5.2', provider: 'copilot', kind: 'chat', context: 1_000_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 8, outputPerMTok: 40 } },
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', provider: 'copilot', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 1, outputPerMTok: 5 } },
  { id: 'claude-haiku-5.5', name: 'Claude Haiku 5.5', provider: 'copilot', kind: 'chat', context: 1_000_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.1, outputPerMTok: 0.5 } },
  { id: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5', provider: 'copilot', kind: 'chat', context: 1_000_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 10 } },
  { id: 'gpt-6-luna', name: 'GPT-6 Luna', provider: 'copilot', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.1, outputPerMTok: 0.5 } },
  { id: 'mai-code-2', name: 'MAI Code 2', provider: 'copilot', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.5, outputPerMTok: 2.5 } },
  { id: 'grok-4.7', name: 'Grok 4.7', provider: 'copilot', kind: 'chat', context: 500_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 6 } },

  // Azure OpenAI
  { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', provider: 'azure-openai', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 8, outputPerMTok: 40 } },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', provider: 'azure-openai', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 10 } },
  { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', provider: 'azure-openai', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 10 } },
  { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol', provider: 'azure-openai', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 4, outputPerMTok: 20 } },
  { id: 'gpt-5.4', name: 'GPT-5.4', provider: 'azure-openai', kind: 'chat', context: 1_050_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2.5, outputPerMTok: 15 } },

  // Local (Ollama)
  { id: 'llama3.2', name: 'Llama 3.2 (Ollama)', provider: 'ollama', kind: 'chat', context: 131_072, maxOutput: 8_192, vision: false, reasoning: false, tools: true, notes: 'Descarga el modelo con `ollama pull llama3.2`.' },
  { id: 'qwen2.5:7b', name: 'Qwen 2.5 7B (Ollama)', provider: 'ollama', kind: 'chat', context: 32_768, maxOutput: 8_192, vision: false, reasoning: false, tools: true, notes: 'Descarga el modelo con `ollama pull qwen2.5:7b`.' },
  { id: 'mistral:7b', name: 'Mistral 7B (Ollama)', provider: 'ollama', kind: 'chat', context: 32_768, maxOutput: 8_192, vision: false, reasoning: false, tools: true, notes: 'Descarga el modelo con `ollama pull mistral:7b`.' },

  // LM Studio
  { id: 'openai/gpt-oss-20b', name: 'GPT OSS 20B', provider: 'lmstudio', kind: 'chat', context: 131_072, maxOutput: 131_072, vision: false, reasoning: true, tools: true, pricing: { inputPerMTok: 0, outputPerMTok: 0 } },
  { id: 'qwen/qwen3-coder-30b', name: 'Qwen3 Coder 30B', provider: 'lmstudio', kind: 'chat', context: 262_144, maxOutput: 65_536, vision: false, reasoning: false, tools: true, pricing: { inputPerMTok: 0, outputPerMTok: 0 } },
  { id: 'qwen/qwen3-30b-a3b-2507', name: 'Qwen3 30B A3B 2507', provider: 'lmstudio', kind: 'chat', context: 262_144, maxOutput: 16_384, vision: false, reasoning: false, tools: true, pricing: { inputPerMTok: 0, outputPerMTok: 0 } },

  // OpenClaw Gateway
  { id: 'openclaw/default', name: 'Agente por defecto (OpenClaw)', provider: 'openclaw', kind: 'chat', context: 200_000, maxOutput: 8_192, vision: false, reasoning: false, tools: true, notes: 'El modelo real lo decide el gateway de OpenClaw.' },

  // Abacus.AI (RouteLLM)
  { id: 'route-llm', name: 'RouteLLM (Abacus)', provider: 'abacus', kind: 'chat', context: 128_000, maxOutput: 64_000, vision: true, reasoning: false, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 10 } },
  { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol (Abacus)', provider: 'abacus', kind: 'chat', context: 1_000_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 4, outputPerMTok: 20 } },
  { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna (Abacus)', provider: 'abacus', kind: 'chat', context: 1_000_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.2, outputPerMTok: 1.2 } },
  { id: 'gpt-5.4-mini', name: 'GPT-5.4 mini (Abacus)', provider: 'abacus', kind: 'chat', context: 400_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.75, outputPerMTok: 4.5 } },
  { id: 'claude-opus-5', name: 'Claude Opus 5 (Abacus)', provider: 'abacus', kind: 'chat', context: 1_000_000, maxOutput: 128_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 5, outputPerMTok: 25 } },
  { id: 'claude-sonnet-5', name: 'Claude Sonnet 5 (Abacus)', provider: 'abacus', kind: 'chat', context: 1_000_000, maxOutput: 64_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 10 } },
  { id: 'claude-haiku-4-5-20251001', name: 'Claude Haiku 4.5 (Abacus)', provider: 'abacus', kind: 'chat', context: 200_000, maxOutput: 64_000, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 1, outputPerMTok: 5 } },
  { id: 'gemini-3.7-flash', name: 'Gemini 3.7 Flash (Abacus)', provider: 'abacus', kind: 'chat', context: 1_048_576, maxOutput: 65_536, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.75, outputPerMTok: 3.75 } },
  { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite (Abacus)', provider: 'abacus', kind: 'chat', context: 1_048_576, maxOutput: 65_536, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.3, outputPerMTok: 2.5 } },
  { id: 'grok-4.6', name: 'Grok 4.6 (Abacus)', provider: 'abacus', kind: 'chat', context: 500_000, maxOutput: 32_768, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 6 } },
  { id: 'qwen3.8-max', name: 'Qwen3.8 Max (Abacus)', provider: 'abacus', kind: 'chat', context: 1_000_000, maxOutput: 131_072, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 2, outputPerMTok: 6 } },
  { id: 'moonshotai/Kimi-K3', name: 'Kimi K3 (Abacus)', provider: 'abacus', kind: 'chat', context: 1_048_576, maxOutput: 1_048_576, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 3, outputPerMTok: 15 } },
  { id: 'MiniMaxAI/MiniMax-M3', name: 'MiniMax-M3 (Abacus)', provider: 'abacus', kind: 'chat', context: 1_000_000, maxOutput: 131_072, vision: true, reasoning: true, tools: true, pricing: { inputPerMTok: 0.3, outputPerMTok: 1.2 } },
  { id: 'openai/gpt-oss-120b', name: 'GPT OSS 120B (Abacus)', provider: 'abacus', kind: 'chat', context: 128_000, maxOutput: 16_384, vision: false, reasoning: true, tools: true, pricing: { inputPerMTok: 0.037, outputPerMTok: 0.17 } },
  { id: 'gemini-3-pro-image', name: 'Nano Banana Pro (Abacus)', provider: 'abacus', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false },
  { id: 'gemini-2.5-flash-image', name: 'Nano Banana (Abacus)', provider: 'abacus', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false },
  { id: 'grok_imagine_image_quality', name: 'Grok Imagine Quality (Abacus)', provider: 'abacus', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false, notes: 'Modelo por defecto del backend clásico de imágenes.' },
  { id: 'grok_imagine_image', name: 'Grok Imagine (Abacus)', provider: 'abacus', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false },
  { id: 'flux2_pro', name: 'FLUX.2 Pro (Abacus)', provider: 'abacus', kind: 'image', context: 0, maxOutput: 0, vision: true, reasoning: false, tools: false },
];

export function providerFor(id: string): ModelProvider | undefined {
  return MODEL_PROVIDERS.find((provider) => provider.id === id);
}

export function modelsFor(providerId: string, kind?: ModelKind): ModelInfo[] {
  return MODEL_CATALOG.filter((model) => model.provider === providerId && (!kind || model.kind === kind));
}

export function findModel(providerId: string, modelId: string): ModelInfo | undefined {
  return MODEL_CATALOG.find((model) => model.provider === providerId && model.id === modelId);
}
