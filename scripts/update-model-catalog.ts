/**
 * Compara el catálogo local con https://models.dev/api.json.
 *
 * Uso:
 *   tsx scripts/update-model-catalog.ts [--full]
 *
 * No modifica archivos: imprime los proveedores y modelos nuevos que aún no
 * están en `MODEL_CATALOG`, y los modelos locales que ya no aparecen en
 * models.dev. Con `--full` muestra todas las diferencias; sin el flag recorta
 * las listas largas para que el resumen sea legible.
 *
 * Sale con código 1 si la descarga falla, para que pueda usarse en CI.
 */

import { MODEL_CATALOG, MODEL_PROVIDERS } from '../src/brain/catalog.js';

const API_URL = 'https://models.dev/api.json';
const TIMEOUT_MS = 20_000;
const FULL = process.argv.includes('--full');
const MAX_PROVIDERS = 50;
const MAX_MODELS = 15;

interface RemoteModel {
  id?: string;
  name?: string;
  release_date?: string;
  status?: string;
}

interface RemoteProvider {
  id?: string;
  name?: string;
  models?: Record<string, RemoteModel>;
}

type RemoteCatalog = Record<string, RemoteProvider>;

/**
 * models.dev usa sus propios ids; aquí se traducen a los ids estables del
 * catálogo local. Los proveedores que no aparecen en el mapa se comparan por
 * su id remoto.
 */
const PROVIDER_ALIASES: Record<string, string> = {
  deepseek: 'deepseek',
  openai: 'openai',
  anthropic: 'anthropic',
  google: 'google',
  xai: 'xai',
  mistral: 'mistral',
  groq: 'groq',
  openrouter: 'openrouter',
  togetherai: 'together',
  'fireworks-ai': 'fireworks',
  cerebras: 'cerebras',
  perplexity: 'perplexity',
  cohere: 'cohere',
  moonshotai: 'moonshot',
  minimax: 'minimax',
  zai: 'zhipu',
  alibaba: 'alibaba',
  nvidia: 'nvidia',
  huggingface: 'huggingface',
  'github-copilot': 'copilot',
  azure: 'azure-openai',
  lmstudio: 'lmstudio',
};

/** Proveedores locales sin catálogo upstream (locales o retirados). */
const NO_UPSTREAM = new Set(['ollama', 'openclaw', 'github-models']);

function printBlock(title: string, lines: string[], limit: number): void {
  console.log(`\n${title}: ${lines.length}`);
  const visible = FULL ? lines : lines.slice(0, limit);
  for (const line of visible) console.log(`  ${line}`);
  if (visible.length < lines.length) console.log(`  … y ${lines.length - visible.length} más (usa --full)`);
}

function modelLabel(id: string, model: RemoteModel): string {
  const name = model.name && model.name !== id ? ` · ${model.name}` : '';
  const date = model.release_date ? ` · ${model.release_date}` : '';
  const status = model.status ? ` · ${model.status}` : '';
  return `${id}${name}${date}${status}`;
}

async function main(): Promise<void> {
  let response: Response;
  try {
    response = await fetch(API_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    console.error(`No se pudo descargar ${API_URL}: ${(error as Error).message}`);
    process.exitCode = 1;
    return;
  }

  if (!response.ok) {
    console.error(`No se pudo descargar ${API_URL}: HTTP ${response.status}`);
    process.exitCode = 1;
    return;
  }

  let remote: RemoteCatalog;
  try {
    remote = (await response.json()) as RemoteCatalog;
  } catch (error) {
    console.error(`Respuesta inválida de ${API_URL}: ${(error as Error).message}`);
    process.exitCode = 1;
    return;
  }

  const localProviderIds = new Set(MODEL_PROVIDERS.map((provider) => provider.id));
  const localModels = new Set(MODEL_CATALOG.map((model) => `${model.provider}\u0000${model.id}`));
  const mappedRemoteIds = new Set<string>();

  console.log(`Catálogo local: ${MODEL_PROVIDERS.length} proveedores, ${MODEL_CATALOG.length} modelos.`);
  console.log(`models.dev: ${Object.keys(remote).length} proveedores.`);

  const newProviders: string[] = [];
  const newModels: string[] = [];
  let upstreamModels = 0;

  for (const [remoteId, provider] of Object.entries(remote)) {
    const localId = PROVIDER_ALIASES[remoteId] ?? remoteId;
    if (NO_UPSTREAM.has(localId)) {
      mappedRemoteIds.add(localId);
      continue;
    }

    if (!localProviderIds.has(localId)) {
      const count = Object.keys(provider.models ?? {}).length;
      newProviders.push(`${localId} (models.dev: ${remoteId}, ${count} modelos)`);
      continue;
    }

    mappedRemoteIds.add(localId);
    for (const [modelId, model] of Object.entries(provider.models ?? {})) {
      upstreamModels += 1;
      if (!localModels.has(`${localId}\u0000${modelId}`)) {
        newModels.push(`${localId}: ${modelLabel(modelId, model)}`);
      }
    }
  }

  const missingFromUpstream: string[] = [];
  for (const model of MODEL_CATALOG) {
    const hasUpstream = mappedRemoteIds.has(model.provider);
    if (!hasUpstream) continue;
    const remoteProviderId = Object.keys(PROVIDER_ALIASES).find(
      (key) => PROVIDER_ALIASES[key] === model.provider && remote[key],
    );
    if (!remoteProviderId) continue;
    if (!remote[remoteProviderId]?.models?.[model.id]) {
      missingFromUpstream.push(`${model.provider}: ${model.id} · ${model.name}`);
    }
  }

  printBlock('Proveedores de models.dev sin equivalente local', newProviders, MAX_PROVIDERS);
  printBlock('Modelos de models.dev que no están en el catálogo', newModels, MAX_MODELS);
  printBlock('Modelos del catálogo que ya no aparecen en models.dev', missingFromUpstream, MAX_MODELS);

  console.log(`\nModelos remotos comparados: ${upstreamModels}.`);
  console.log('No se modificó ningún archivo.');
}

void main();
