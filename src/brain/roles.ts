import type { ModelRole, RuntimeSettings } from '../settings/service.js';
import { providerFor, type ModelProvider } from './catalog.js';

/**
 * Roles del cerebro que usan un modelo de chat. `image` queda fuera: la
 * generación de imágenes tiene su propio servicio y no pasa por `Brain`.
 */
export type BrainRole = Exclude<ModelRole, 'image'>;

/** APIs que sabe construir el enrutador. */
export type BrainApi = 'openai-compatible' | 'anthropic' | 'openclaw' | 'copilot';

/** Parámetros de la conexión principal; se heredan aunque cambie el modelo. */
export type AiConnectionSettings = RuntimeSettings['connections']['ai'];

/** Nombre del secreto que guarda la clave (o el token OAuth) de un proveedor. */
export function providerSecretName(providerId: string): string {
  return `provider.${providerId}.apiKey`;
}

export interface ResolvedConnection {
  source: 'role' | 'legacy';
  /** Id de catálogo, o '' cuando se hereda la conexión antigua. */
  providerId: string;
  api: BrainApi;
  baseUrl: string;
  model: string;
  /** Secreto que contiene la clave de esta conexión. */
  secretName: string;
  /** Temperatura, maxTokens, timeout, etc. El modelo y la baseUrl van aparte. */
  params: AiConnectionSettings;
}

/**
 * Decide qué conexión usa un rol. Es una función pura: no lee secretos ni red.
 *
 * - Rol asignado (proveedor conocido + modelo no vacío): usa el catálogo y
 *   hereda los parámetros de `connections.ai`.
 * - Cualquier otra cosa: hereda la conexión antigua. Para `judge` con
 *   `useSeparateJudge` usa `judgeAi`; el resto usa `connections.ai`.
 *
 * Un proveedor desconocido o un modelo vacío cae a legacy sin lanzar.
 */
export function resolveConnection(settings: RuntimeSettings, role: ModelRole): ResolvedConnection {
  const connections = settings.connections;
  const assigned = connections.roles[role];
  const provider = assigned?.provider ? providerFor(assigned.provider) : undefined;
  const model = assigned?.model?.trim() ?? '';

  if (assigned?.provider && provider && model) {
    return {
      source: 'role',
      providerId: provider.id,
      api: apiOf(provider),
      baseUrl: connections.providers[provider.id]?.baseUrl || provider.baseUrl,
      model,
      secretName: providerSecretName(provider.id),
      params: connections.ai,
    };
  }

  const useJudge = role === 'judge' && connections.useSeparateJudge;
  const legacy = useJudge ? connections.judgeAi : connections.ai;
  return {
    source: 'legacy',
    providerId: '',
    api: apiOfProviderName(legacy.provider),
    baseUrl: legacy.baseUrl,
    model: legacy.model,
    secretName: useJudge ? 'judgeAi.apiKey' : 'ai.apiKey',
    params: legacy,
  };
}

function apiOf(provider: ModelProvider): BrainApi {
  return apiOfProviderName(String(provider.api));
}

/**
 * El catálogo puede crecer antes que este tipo; se compara como string para no
 * depender del orden de integración.
 */
function apiOfProviderName(value: string): BrainApi {
  switch (value) {
    case 'anthropic':
      return 'anthropic';
    case 'openclaw':
      return 'openclaw';
    case 'copilot':
      return 'copilot';
    default:
      return 'openai-compatible';
  }
}
