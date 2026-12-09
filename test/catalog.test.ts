import { describe, expect, it } from 'vitest';
import {
  MODEL_CATALOG,
  MODEL_PROVIDERS,
  findModel,
  modelsFor,
  providerFor,
} from '../src/brain/catalog.js';

const PROVIDER_ID = /^[a-z0-9-]+$/;

const REQUIRED_PROVIDERS = [
  'deepseek',
  'openai',
  'anthropic',
  'google',
  'xai',
  'mistral',
  'groq',
  'openrouter',
  'together',
  'fireworks',
  'cerebras',
  'perplexity',
  'cohere',
  'moonshot',
  'minimax',
  'zhipu',
  'alibaba',
  'nvidia',
  'huggingface',
  'github-models',
  'copilot',
  'azure-openai',
  'ollama',
  'lmstudio',
  'openclaw',
];

function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function collectStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(collectStrings);
  if (value && typeof value === 'object') {
    return Object.values(value).flatMap(collectStrings);
  }
  return [];
}

describe('catálogo de proveedores y modelos', () => {
  it('tiene ids de proveedor únicos y con formato válido', () => {
    const ids = MODEL_PROVIDERS.map((provider) => provider.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(PROVIDER_ID);
      expect(id.length).toBeLessThanOrEqual(40);
    }
  });

  it('incluye todos los proveedores obligatorios', () => {
    const ids = new Set(MODEL_PROVIDERS.map((provider) => provider.id));
    for (const id of REQUIRED_PROVIDERS) expect(ids.has(id), `falta ${id}`).toBe(true);
  });

  it('cada modelo referencia un proveedor existente', () => {
    const ids = new Set(MODEL_PROVIDERS.map((provider) => provider.id));
    for (const model of MODEL_CATALOG) {
      expect(ids.has(model.provider), `${model.id} -> ${model.provider}`).toBe(true);
    }
  });

  it('no repite el par (proveedor, modelo)', () => {
    const seen = new Set<string>();
    for (const model of MODEL_CATALOG) {
      const key = `${model.provider}/${model.id}`;
      expect(seen.has(key), `duplicado ${key}`).toBe(false);
      seen.add(key);
    }
  });

  it('usa URLs http(s) válidas en los proveedores y en los overrides', () => {
    for (const provider of MODEL_PROVIDERS) {
      expect(isValidHttpUrl(provider.baseUrl), `${provider.id}: ${provider.baseUrl}`).toBe(true);
    }
    for (const model of MODEL_CATALOG) {
      if (model.baseUrl) {
        expect(isValidHttpUrl(model.baseUrl), `${model.provider}/${model.id}`).toBe(true);
      }
    }
  });

  it('todo proveedor que anuncia imágenes tiene al menos un modelo de imagen', () => {
    for (const provider of MODEL_PROVIDERS) {
      if (!provider.kinds.includes('image')) continue;
      const images = modelsFor(provider.id, 'image');
      expect(images.length, `${provider.id} sin modelos de imagen`).toBeGreaterThan(0);
    }
  });

  it('GitHub Copilot usa la API y autenticación de dispositivo', () => {
    const copilot = providerFor('copilot');
    expect(copilot).toBeDefined();
    expect(copilot?.api).toBe('copilot');
    expect(copilot?.auth).toBe('device');
    expect(copilot?.kinds).toEqual(['chat', 'image']);
  });

  it('modelsFor filtra por proveedor y tipo', () => {
    const deepseek = modelsFor('deepseek');
    expect(deepseek.length).toBeGreaterThan(0);
    expect(deepseek.every((model) => model.provider === 'deepseek')).toBe(true);

    const images = modelsFor('openai', 'image');
    expect(images.length).toBeGreaterThan(0);
    expect(images.every((model) => model.kind === 'image')).toBe(true);
    expect(images.every((model) => model.provider === 'openai')).toBe(true);

    expect(modelsFor('no-existe')).toEqual([]);
  });

  it('findModel encuentra modelos y distingue proveedores', () => {
    const flash = findModel('deepseek', 'deepseek-flash');
    expect(flash?.provider).toBe('deepseek');
    expect(flash?.kind).toBe('chat');

    expect(findModel('deepseek', 'no-existe')).toBeUndefined();
    expect(findModel('openai', 'deepseek-flash')).toBeUndefined();
    expect(findModel('no-existe', 'deepseek-flash')).toBeUndefined();
  });

  it('no contiene claves ni datos privados', () => {
    const secretPatterns = [
      /sk-[A-Za-z0-9_-]{8,}/,
      /ghp_[A-Za-z0-9]{20,}/,
      /github_pat_[A-Za-z0-9_]{20,}/,
      /AIza[0-9A-Za-z_-]{20,}/,
      /xox[baprs]-[A-Za-z0-9-]{10,}/,
      /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
      /\bBearer\s+[A-Za-z0-9._-]{10,}/,
      /\b\d{17,20}\b/,
    ];
    const text = collectStrings({ providers: MODEL_PROVIDERS, models: MODEL_CATALOG });
    for (const value of text) {
      for (const pattern of secretPatterns) {
        expect(pattern.test(value), `posible secreto en: ${value}`).toBe(false);
      }
    }
  });
});
