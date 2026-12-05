export interface ModelProvider {
  id: string;
  name: string;
  api: 'openai-compatible' | 'anthropic' | 'openclaw';
  baseUrl: string;
  notes?: string;
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  baseUrl?: string;
  context: number;
  maxOutput: number;
  vision: boolean;
  reasoning: boolean;
  pricing?: { inputPerMTok: number; outputPerMTok: number };
  recommended?: { temperature?: number; topP?: number; maxTokens?: number };
  notes?: string;
}

export const MODEL_PROVIDERS: ModelProvider[] = [
  { id: 'deepseek', name: 'DeepSeek', api: 'openai-compatible', baseUrl: 'https://api.deepseek.com' },
  { id: 'openai', name: 'OpenAI', api: 'openai-compatible', baseUrl: 'https://api.openai.com/v1' },
  { id: 'anthropic', name: 'Anthropic', api: 'anthropic', baseUrl: 'https://api.anthropic.com' },
  { id: 'google', name: 'Google Gemini', api: 'openai-compatible', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  { id: 'groq', name: 'Groq', api: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1' },
  { id: 'openrouter', name: 'OpenRouter', api: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1' },
  { id: 'moonshot', name: 'Moonshot / Kimi', api: 'openai-compatible', baseUrl: 'https://api.moonshot.ai/v1' },
  { id: 'minimax', name: 'MiniMax', api: 'openai-compatible', baseUrl: 'https://api.minimax.io/v1' },
  { id: 'mistral', name: 'Mistral', api: 'openai-compatible', baseUrl: 'https://api.mistral.ai/v1' },
  { id: 'ollama', name: 'Local (Ollama)', api: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1' },
  { id: 'openclaw', name: 'OpenClaw Gateway', api: 'openclaw', baseUrl: 'http://127.0.0.1:18789' },
];

export const MODEL_CATALOG: ModelInfo[] = [
  // DeepSeek — proveedor compatible con OpenAI.
  { id: 'deepseek-flash', name: 'DeepSeek Flash', provider: 'deepseek', context: 128_000, maxOutput: 8_192, vision: false, reasoning: false, pricing: { inputPerMTok: 0.14, outputPerMTok: 0.28 }, recommended: { temperature: 0.7, topP: 1, maxTokens: 1024 } },
  { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', provider: 'deepseek', context: 128_000, maxOutput: 8_192, vision: false, reasoning: false, pricing: { inputPerMTok: 0.14, outputPerMTok: 0.28 }, recommended: { temperature: 0.7, topP: 1, maxTokens: 2048 } },
  { id: 'deepseek-v4-flash-vision-exp', name: 'DeepSeek V4 Flash Vision', provider: 'deepseek', context: 128_000, maxOutput: 8_192, vision: true, reasoning: false, pricing: { inputPerMTok: 0.14, outputPerMTok: 0.28 }, recommended: { temperature: 0.7, topP: 1, maxTokens: 2048 } },
  { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', provider: 'deepseek', context: 128_000, maxOutput: 16_384, vision: false, reasoning: true, pricing: { inputPerMTok: 0.28, outputPerMTok: 0.42 }, recommended: { temperature: 0.6, topP: 0.95, maxTokens: 4096 } },
  { id: 'deepseek-chat', name: 'DeepSeek Chat', provider: 'deepseek', context: 128_000, maxOutput: 8_192, vision: false, reasoning: false, pricing: { inputPerMTok: 0.27, outputPerMTok: 1.1 } },
  { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', provider: 'deepseek', context: 128_000, maxOutput: 32_000, vision: false, reasoning: true, pricing: { inputPerMTok: 0.55, outputPerMTok: 2.19 }, recommended: { temperature: 0.3, maxTokens: 8192 } },

  // OpenAI
  { id: 'gpt-4o-mini', name: 'GPT-4o mini', provider: 'openai', context: 128_000, maxOutput: 16_384, vision: true, reasoning: false, pricing: { inputPerMTok: 0.15, outputPerMTok: 0.6 }, recommended: { temperature: 0.7, maxTokens: 1024 } },
  { id: 'gpt-4o', name: 'GPT-4o', provider: 'openai', context: 128_000, maxOutput: 16_384, vision: true, reasoning: false, pricing: { inputPerMTok: 2.5, outputPerMTok: 10 } },
  { id: 'gpt-4.1', name: 'GPT-4.1', provider: 'openai', context: 1_000_000, maxOutput: 32_768, vision: true, reasoning: false, pricing: { inputPerMTok: 2, outputPerMTok: 8 } },
  { id: 'gpt-4.1-mini', name: 'GPT-4.1 mini', provider: 'openai', context: 1_000_000, maxOutput: 32_768, vision: true, reasoning: false, pricing: { inputPerMTok: 0.4, outputPerMTok: 1.6 } },
  { id: 'o3-mini', name: 'o3-mini', provider: 'openai', context: 200_000, maxOutput: 100_000, vision: false, reasoning: true, pricing: { inputPerMTok: 1.1, outputPerMTok: 4.4 }, recommended: { temperature: 0.4, maxTokens: 4096 } },
  { id: 'o4-mini', name: 'o4-mini', provider: 'openai', context: 200_000, maxOutput: 100_000, vision: true, reasoning: true },

  // Anthropic
  { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', provider: 'anthropic', context: 200_000, maxOutput: 64_000, vision: true, reasoning: true, pricing: { inputPerMTok: 3, outputPerMTok: 15 }, recommended: { temperature: 0.7, maxTokens: 2048 } },
  { id: 'claude-opus-4-1', name: 'Claude Opus 4.1', provider: 'anthropic', context: 200_000, maxOutput: 32_000, vision: true, reasoning: true, pricing: { inputPerMTok: 15, outputPerMTok: 75 } },
  { id: 'claude-3-5-haiku', name: 'Claude 3.5 Haiku', provider: 'anthropic', context: 200_000, maxOutput: 8_192, vision: true, reasoning: false, pricing: { inputPerMTok: 0.8, outputPerMTok: 4 } },

  // Google
  { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', provider: 'google', context: 1_048_576, maxOutput: 65_536, vision: true, reasoning: true, pricing: { inputPerMTok: 1.25, outputPerMTok: 10 } },
  { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', provider: 'google', context: 1_048_576, maxOutput: 65_536, vision: true, reasoning: true, pricing: { inputPerMTok: 0.3, outputPerMTok: 2.5 } },

  // Groq (modelos abiertos servidos rápido)
  { id: 'llama-3.3-70b-versatile', name: 'Llama 3.3 70B (Groq)', provider: 'groq', context: 128_000, maxOutput: 32_768, vision: false, reasoning: false },
  { id: 'qwen/qwen3-32b', name: 'Qwen3 32B (Groq)', provider: 'groq', context: 128_000, maxOutput: 16_384, vision: false, reasoning: true },
  { id: 'moonshotai/kimi-k2-instruct', name: 'Kimi K2 (Groq)', provider: 'groq', context: 128_000, maxOutput: 16_384, vision: false, reasoning: false },

  // OpenRouter
  { id: 'deepseek/deepseek-chat-v3.1', name: 'DeepSeek Chat v3.1 (OpenRouter)', provider: 'openrouter', context: 163_840, maxOutput: 16_384, vision: false, reasoning: false },
  { id: 'anthropic/claude-sonnet-4.5', name: 'Claude Sonnet 4.5 (OpenRouter)', provider: 'openrouter', context: 200_000, maxOutput: 64_000, vision: true, reasoning: true },
  { id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash (OpenRouter)', provider: 'openrouter', context: 1_048_576, maxOutput: 65_536, vision: true, reasoning: true },
  { id: 'meta-llama/llama-3.3-70b-instruct', name: 'Llama 3.3 70B (OpenRouter)', provider: 'openrouter', context: 131_072, maxOutput: 16_384, vision: false, reasoning: false },
  { id: 'qwen/qwen3-235b-a22b', name: 'Qwen3 235B (OpenRouter)', provider: 'openrouter', context: 131_072, maxOutput: 16_384, vision: false, reasoning: true },

  // Moonshot / Kimi
  { id: 'kimi-k2-0905-preview', name: 'Kimi K2', provider: 'moonshot', context: 256_000, maxOutput: 16_384, vision: false, reasoning: false },
  { id: 'moonshot-v1-128k', name: 'Moonshot v1 128k', provider: 'moonshot', context: 128_000, maxOutput: 8_192, vision: false, reasoning: false },

  // MiniMax
  { id: 'MiniMax-M2', name: 'MiniMax M2', provider: 'minimax', context: 204_800, maxOutput: 16_384, vision: false, reasoning: true },
  { id: 'MiniMax-Text-01', name: 'MiniMax Text 01', provider: 'minimax', context: 1_000_000, maxOutput: 16_384, vision: false, reasoning: false },

  // Mistral
  { id: 'mistral-large-latest', name: 'Mistral Large', provider: 'mistral', context: 128_000, maxOutput: 8_192, vision: false, reasoning: false },
  { id: 'mistral-small-latest', name: 'Mistral Small', provider: 'mistral', context: 128_000, maxOutput: 8_192, vision: false, reasoning: false },

  // Local
  { id: 'llama3.2', name: 'Llama 3.2 (Ollama)', provider: 'ollama', context: 131_072, maxOutput: 8_192, vision: false, reasoning: false, notes: 'Requiere Ollama con el modelo descargado.' },
  { id: 'qwen2.5:7b', name: 'Qwen 2.5 7B (Ollama)', provider: 'ollama', context: 32_768, maxOutput: 8_192, vision: false, reasoning: false },
  { id: 'mistral:7b', name: 'Mistral 7B (Ollama)', provider: 'ollama', context: 32_768, maxOutput: 8_192, vision: false, reasoning: false },

  // OpenClaw
  { id: 'openclaw/default', name: 'Agente por defecto (OpenClaw)', provider: 'openclaw', context: 200_000, maxOutput: 8_192, vision: false, reasoning: false },
];

export function providerFor(id: string): ModelProvider | undefined {
  return MODEL_PROVIDERS.find((provider) => provider.id === id);
}
