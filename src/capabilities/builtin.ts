import type { Client } from 'discord.js';
import type { MemoryStore } from '../memory/store.js';
import type { ReminderService } from '../scheduler/reminders.js';
import type { CapabilityManifest } from './manifest.js';
import type { BuiltinCapability } from './registry.js';

export interface BuiltinDeps {
  memory: MemoryStore;
  client: Client;
  reminders?: ReminderService;
  startedAt?: number;
}

/** Capacidades de confianza disponibles desde el primer arranque. */
export function createBuiltinCapabilities(deps: BuiltinDeps): BuiltinCapability[] {
  const startedAt = deps.startedAt ?? Date.now();

  const status: BuiltinCapability = {
    manifest: manifest({
      id: 'karakord.status',
      name: 'Estado de KaraKord',
      description: 'Devuelve contadores de memoria, canales, mensajes y tiempo encendido.',
      permissions: ['memory:read'],
      risk: 'read-only',
      cost: 'low',
      outputs: {
        uptimeSeconds: { type: 'number', required: true },
        messages: { type: 'number', required: true },
        facts: { type: 'number', required: true },
        channels: { type: 'number', required: true },
      },
      tests: ['test/capabilities.test.ts'],
    }),
    async execute() {
      const stats = deps.memory.stats();
      return {
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1_000),
        messages: stats.messages,
        facts: stats.facts,
        channels: stats.channels,
        users: stats.users,
        episodes: stats.episodes,
        costTodayCents: stats.costTodayCents,
      };
    },
  };

  const search: BuiltinCapability = {
    manifest: manifest({
      id: 'memory.search',
      name: 'Buscar en la memoria',
      description: 'Busca hechos, mensajes y resumenes por relevancia en la memoria de KaraKord.',
      permissions: ['memory:read'],
      risk: 'read-only',
      cost: 'low',
      inputs: {
        query: { type: 'string', required: true, description: 'Texto a buscar' },
        limit: { type: 'number', description: 'Numero de resultados (1-20)' },
      },
      outputs: {
        count: { type: 'number', required: true },
      },
      tests: ['test/capabilities.test.ts', 'test/recall.test.ts'],
    }),
    async execute(input, context) {
      const query = String(input.query ?? '');
      const limit = Math.max(1, Math.min(20, Number(input.limit ?? 5)));
      const recall = await deps.memory.recall({
        query,
        topK: limit,
        minConfidence: 0.3,
        scope: context.guildId ? 'guild' : context.role === 'owner' || context.role === 'admin' ? 'all' : 'guild',
        channelId: context.channelId,
        guildId: context.guildId,
        userId: context.userId,
      });
      return {
        count: recall.hits.length,
        hits: recall.hits.map((hit) => ({
          kind: hit.kind,
          text: hit.text,
          score: Number(hit.score.toFixed(3)),
          confidence: hit.confidence,
        })),
      };
    },
  };

  const server: BuiltinCapability = {
    manifest: manifest({
      id: 'server.status',
      name: 'Estado del server',
      description: 'Cuenta guilds, canales y miembros visibles del bot en Discord.',
      permissions: ['discord:read'],
      risk: 'read-only',
      cost: 'low',
      outputs: {
        guilds: { type: 'number', required: true },
        members: { type: 'number', required: true },
      },
      tests: ['test/capabilities.test.ts'],
    }),
    async execute() {
      const guilds = deps.client.guilds.cache;
      let members = 0;
      let channels = 0;
      for (const guild of guilds.values()) {
        members += guild.memberCount;
        channels += guild.channels.cache.size;
      }
      return { guilds: guilds.size, members, channels };
    },
  };

  const reminder: BuiltinCapability = {
    manifest: manifest({
      id: 'reminder.create',
      name: 'Crear recordatorio',
      description: 'Programa un recordatorio que KaraKord enviara al canal indicado.',
      permissions: ['discord:write'],
      risk: 'write',
      cost: 'low',
      inputs: {
        text: { type: 'string', required: true },
        when: { type: 'string', required: true, description: 'Fecha humana, por ejemplo "en 10 minutos"' },
        channelId: { type: 'string', description: 'Canal destino; por defecto el contexto' },
      },
      outputs: {
        at: { type: 'number', required: true },
        description: { type: 'string', required: true },
      },
      tests: ['test/capabilities.test.ts', 'test/reminders.test.ts'],
    }),
    async execute(input, context) {
      if (!deps.reminders) throw new Error('Recordatorios no configurados');
      const channelId = String(input.channelId ?? context.channelId ?? '');
      if (!channelId) throw new Error('Falta channelId para el recordatorio');
      const result = deps.reminders.schedule({
        channelId,
        userId: context.userId ?? context.actor,
        text: String(input.text ?? ''),
        when: String(input.when ?? ''),
        timezone: deps.memory.timezone,
        actor: context.actor,
      });
      void startedAt;
      return result;
    },
  };

  return [status, search, server, reminder];
}

function manifest(
  value: Omit<CapabilityManifest, 'version' | 'runtime' | 'permissions' | 'inputs' | 'outputs' | 'tests'> &
    Partial<Pick<CapabilityManifest, 'version' | 'permissions' | 'inputs' | 'outputs' | 'tests'>>,
): CapabilityManifest {
  return {
    version: 1,
    runtime: 'builtin',
    permissions: [],
    inputs: {},
    outputs: {},
    tests: [],
    ...value,
  };
}
