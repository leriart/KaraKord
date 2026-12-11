import { afterEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { migrations } from '../src/memory/db.js';
import { extractFacts } from '../src/memory/facts.js';
import { dayKey } from '../src/util/ids.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

async function seedUser(env: TestEnv, id = 'u1', name = 'Alex'): Promise<void> {
  env.memory.ensureUser(id, name);
  env.memory.ensureChannel('c1', 'g1', 'general');
}

describe('MemoryStore', () => {
  it('aplica migraciones versionadas y WAL', () => {
    env = createTestEnv();
    expect(env.db.version).toBeGreaterThanOrEqual(6);
    const mode = env.db.raw.pragma('journal_mode', { simple: true });
    expect(String(mode).toLowerCase()).toBe('wal');
  });

  it('guarda y deduplica hechos', async () => {
    env = createTestEnv();
    await seedUser(env);
    await env.memory.saveFacts('u1', extractFacts('me llamo Alex y me gusta el anime'), {
      scope: 'guild',
      channelId: 'c1',
      messageId: 'm1',
    });
    await env.memory.saveFacts('u1', extractFacts('me llamo Alex'), {
      scope: 'guild',
      channelId: 'c1',
      messageId: 'm2',
    });
    const facts = env.memory.listFacts({ userId: 'u1' });
    expect(facts.filter((fact) => fact.predicate === 'name')).toHaveLength(1);
    expect(facts.find((fact) => fact.predicate === 'likes')?.text).toContain('anime');
  });

  it('recupera hechos por FTS y vectores', async () => {
    env = createTestEnv();
    await seedUser(env);
    await env.memory.saveFacts('u1', extractFacts('vivo en Ciudad de Mexico'), {
      scope: 'guild',
      channelId: 'c1',
    });
    await env.memory.saveFacts('u1', extractFacts('me gusta el anime'), {
      scope: 'guild',
      channelId: 'c1',
    });
    const result = await env.memory.recall({
      query: 'donde vive Alex',
      topK: 5,
      scope: 'guild',
      channelId: 'c1',
    });
    expect(result.hits.length).toBeGreaterThan(0);
    expect(result.hits.some((hit) => hit.text.includes('Ciudad de Mexico'))).toBe(true);
    expect(result.context).toContain('Memoria relevante');
  });

  it('respeta la privacidad de DM en canales de guild', async () => {
    env = createTestEnv();
    await seedUser(env);
    await env.memory.saveFacts('u1', extractFacts('me llamo SecretoDM'), {
      scope: 'dm',
      channelId: 'dm1',
    });
    const guild = await env.memory.recall({
      query: 'como se llama',
      topK: 10,
      scope: 'guild',
      channelId: 'c1',
    });
    expect(guild.hits.some((hit) => hit.text.includes('SecretoDM'))).toBe(false);
    const dm = await env.memory.recall({ query: 'como se llama', topK: 10, scope: 'dm', channelId: 'dm1' });
    expect(dm.hits.some((hit) => hit.text.includes('SecretoDM'))).toBe(true);
  });

  it('comparte hechos globales del autor entre guild y DM sin exponer los de otros', async () => {
    env = createTestEnv();
    await seedUser(env);
    env.memory.ensureUser('u2', 'Bea');
    await env.memory.saveFacts('u1', extractFacts('me llamo Alex'), {
      scope: 'user',
      messageId: 'm1',
    });
    await env.memory.saveFacts('u2', extractFacts('me llamo Bea'), {
      scope: 'user',
      messageId: 'm2',
    });

    const dm = await env.memory.recall({
      query: 'como se llama Alex',
      topK: 10,
      scope: 'dm',
      channelId: 'dm1',
      userId: 'u1',
    });
    expect(dm.hits.some((hit) => hit.text.includes('Alex'))).toBe(true);
    expect(dm.hits.some((hit) => hit.text.includes('Bea'))).toBe(false);

    const guild = await env.memory.recall({
      query: 'como se llama Alex',
      topK: 10,
      scope: 'guild',
      channelId: 'c1',
      guildId: 'g1',
      userId: 'u1',
    });
    expect(guild.hits.some((hit) => hit.text.includes('Alex'))).toBe(true);
    expect(guild.hits.some((hit) => hit.text.includes('Bea'))).toBe(false);
  });

  it('separa los mensajes de voz del texto para el contexto entre superficies', () => {
    env = createTestEnv();
    env.memory.recordMessage({
      id: 'v1',
      channelId: 'vc1',
      guildId: 'g1',
      userId: 'u1',
      authorName: 'Alex',
      role: 'user',
      content: '[voz] probando el micro',
      surface: 'voice',
      createdAt: 1_000,
    });
    env.memory.recordMessage({
      id: 't1',
      channelId: 'c1',
      guildId: 'g1',
      userId: 'u1',
      authorName: 'Alex',
      role: 'user',
      content: 'mensaje de texto',
      createdAt: 2_000,
    });
    expect(env.memory.recentVoiceMessages('g1', 10).map((entry) => entry.id)).toEqual(['v1']);
    expect(env.memory.recentVoiceMessages('g1', 10)[0]?.surface).toBe('voice');
  });

  it('busca mensajes indexados en el canal', async () => {
    env = createTestEnv();
    await seedUser(env);
    env.memory.recordMessage({
      id: 'm1',
      channelId: 'c1',
      guildId: 'g1',
      userId: 'u1',
      authorName: 'Alex',
      role: 'user',
      content: 'el evento del server es el sabado',
    });
    await env.memory.indexText('message', 'm1', 'el evento del server es el sabado');
    const result = await env.memory.recall({
      query: 'cuando es el evento de minecraft',
      topK: 5,
      scope: 'guild',
      channelId: 'c1',
    });
    expect(result.hits.some((hit) => hit.kind === 'message' && hit.text.includes('sabado'))).toBe(true);
  });

  it('agrupa y lee conversaciones privadas para supervisión', () => {
    env = createTestEnv();
    env.memory.recordMessage({
      id: 'dm1',
      channelId: 'd1',
      userId: 'u1',
      authorName: 'Alex',
      role: 'user',
      content: 'hola en privado',
      isDm: true,
      createdAt: 1_000,
    });
    env.memory.recordMessage({
      id: 'dm2',
      channelId: 'd1',
      userId: 'bot',
      authorName: 'Asistente',
      role: 'assistant',
      content: 'hola Alex',
      isDm: true,
      createdAt: 1_001,
    });
    env.memory.recordMessage({
      id: 'dm3',
      channelId: 'd2',
      userId: 'u2',
      authorName: 'Bea',
      role: 'user',
      content: 'otra conversación',
      isDm: true,
      createdAt: 2_000,
    });

    const conversations = env.memory.listDmConversations('bot');
    expect(conversations).toHaveLength(2);
    const first = conversations.find((conversation) => conversation.channelId === 'd1');
    expect(first).toMatchObject({
      partnerId: 'u1',
      partnerName: 'Alex',
      messages: 2,
      lastRole: 'assistant',
    });
    expect(first?.lastPreview).toContain('hola Alex');
    expect(conversations[0]?.channelId).toBe('d2');

    const transcript = env.memory.dmTranscript('d1');
    expect(transcript.map((message) => message.content)).toEqual(['hola en privado', 'hola Alex']);
    expect(transcript.every((message) => message.isDm)).toBe(true);
  });

  it('crea y resuelve solicitudes de MD', () => {
    env = createTestEnv();
    const approval = env.memory.createDmApproval({
      targetUserId: 'u1',
      targetName: 'Alex',
      content: 'Hola Alex, ¿cómo estás?',
      reason: 'saludar',
    });
    expect(approval.status).toBe('pending');
    expect(approval.id).toHaveLength(8);
    env.memory.setDmApprovalRequestMessage(approval.id, 'msg-1');
    expect(env.memory.findDmApprovalByRequestMessage('msg-1')?.id).toBe(approval.id);
    expect(env.memory.listDmApprovals('pending')).toHaveLength(1);
    expect(env.memory.resolveDmApproval(approval.id, 'sent', 'owner-1')).toBe(true);
    expect(env.memory.getDmApproval(approval.id)?.status).toBe('sent');
    expect(env.memory.listDmApprovals('pending')).toHaveLength(0);
    expect(env.memory.resolveDmApproval(approval.id, 'sent', 'owner-1')).toBe(false);
  });

  it('deduplica mensajes y reclamos', async () => {
    env = createTestEnv();
    await seedUser(env);
    const inserted = env.memory.recordMessage({
      id: 'm1',
      channelId: 'c1',
      guildId: 'g1',
      userId: 'u1',
      authorName: 'Alex',
      role: 'user',
      content: 'hola',
    });
    const again = env.memory.recordMessage({
      id: 'm1',
      channelId: 'c1',
      guildId: 'g1',
      userId: 'u1',
      authorName: 'Alex',
      role: 'user',
      content: 'hola',
    });
    expect(inserted).toBe(true);
    expect(again).toBe(false);
    expect(env.memory.claimMessage('m1', 'c1', 'reply')).toBe(true);
    expect(env.memory.claimMessage('m1', 'c1', 'reply')).toBe(false);
  });

  it('messagesSince devuelve la cola reciente, no los primeros mensajes', async () => {
    env = createTestEnv();
    await seedUser(env);
    for (let index = 1; index <= 10; index += 1) {
      env.memory.recordMessage({
        id: `m${index}`,
        channelId: 'c1',
        guildId: 'g1',
        userId: 'u1',
        authorName: 'Alex',
        role: 'user',
        content: `mensaje ${index}`,
        createdAt: 1_000 + index,
      });
    }
    const recent = env.memory.messagesSince('c1', 0, 5);
    expect(recent.map((message) => message.content)).toEqual([
      'mensaje 6',
      'mensaje 7',
      'mensaje 8',
      'mensaje 9',
      'mensaje 10',
    ]);
  });

  it('guarda resumenes y los recupera', async () => {    env = createTestEnv();
    await seedUser(env);
    const episode = env.memory.saveEpisode({
      channelId: 'c1',
      guildId: 'g1',
      day: '2026-12-03',
      summary: 'Se hablo del evento del server y del cumpleaños de Alex.',
      topics: ['minecraft', 'cumpleaños'],
      messageCount: 42,
    });
    await env.memory.indexText('episode', episode.id, episode.summary);
    expect(env.memory.listEpisodes({ channelId: 'c1' })[0]?.summary).toContain("evento del server");
    const result = await env.memory.recall({
      query: 'que paso con el evento de minecraft',
      topK: 5,
      scope: 'guild',
      channelId: 'c1',
    });
    expect(result.hits.some((hit) => hit.kind === 'episode')).toBe(true);
  });

  it('calcula relaciones y puntuacion de familiaridad', async () => {
    env = createTestEnv();
    await seedUser(env);
    env.memory.upsertRelation('u1', 'u2', 'friend', 0.9);
    env.memory.upsertRelation('u1', 'u3', 'friend', 0.3);
    expect(env.memory.relationsFor('u1')[0]?.toUserId).toBe('u2');
    expect(env.memory.relationshipScore('u1', 'c1')).toBeGreaterThan(0);
  });

  it('registra coste por dia y canal', () => {
    env = createTestEnv();
    env.memory.ensureChannel('c1', 'g1');
    env.memory.recordCost({ channelId: 'c1', kind: 'reply', tokensIn: 100, tokensOut: 50, costCents: 0.5 });
    env.memory.recordCost({ channelId: 'c1', kind: 'reply', tokensIn: 100, tokensOut: 50, costCents: 0.25 });
    expect(env.memory.costTodayCents(dayKey(new Date(), 'UTC'))).toBeCloseTo(0.75);
    expect(env.memory.costByChannel(dayKey(new Date(), 'UTC'))[0]?.channelId).toBe('c1');
  });

  it('separa canales, hechos, personas, coste y recall por servidor', async () => {
    env = createTestEnv();
    env.memory.upsertGuild('g1', 'Servidor Uno');
    env.memory.upsertGuild('g2', 'Servidor Dos');
    env.memory.ensureUser('u1', 'Alex');
    env.memory.ensureUser('u2', 'Bea');
    env.memory.ensureChannel('c1', 'g1', 'general');
    env.memory.ensureChannel('c2', 'g2', 'otros');
    env.memory.recordMessage({
      id: 'm1', channelId: 'c1', guildId: 'g1', userId: 'u1', authorName: 'Alex',
      role: 'user', content: 'el evento de minecraft es el sabado',
    });
    env.memory.recordMessage({
      id: 'm2', channelId: 'c2', guildId: 'g2', userId: 'u2', authorName: 'Bea',
      role: 'user', content: 'la pizza del viernes',
    });
    await env.memory.saveFacts('u1', extractFacts('me gusta el anime'), { scope: 'guild', channelId: 'c1' });
    await env.memory.saveFacts('u2', extractFacts('me gusta la pizza'), { scope: 'guild', channelId: 'c2' });
    env.memory.recordCost({ channelId: 'c1', kind: 'reply', costCents: 0.5 });
    env.memory.recordCost({ channelId: 'c2', kind: 'reply', costCents: 0.25 });

    expect(env.memory.listGuilds().map((guild) => guild.name).sort()).toEqual(['Servidor Dos', 'Servidor Uno']);
    expect(env.memory.listChannels(200, 'g1').every((channel) => channel.guildId === 'g1')).toBe(true);
    expect(env.memory.listFacts({ guildId: 'g1' }).map((fact) => fact.channelId)).toEqual(['c1']);
    expect(env.memory.listUsers(10, 'g1').map((user) => user.id)).toEqual(['u1']);
    expect(env.memory.stats('g1')).toMatchObject({ channels: 1, messages: 1, users: 1, facts: 1 });
    expect(env.memory.costTodayCents(dayKey(new Date(), 'UTC'), 'g1')).toBeCloseTo(0.5);

    const recall = await env.memory.recall({
      query: 'que pasa con el evento',
      topK: 10,
      scope: 'guild',
      guildId: 'g1',
      channelId: 'c1',
    });
    expect(recall.hits.some((hit) => hit.text.includes('minecraft'))).toBe(true);
    expect(recall.hits.some((hit) => hit.text.includes('pizza'))).toBe(false);
  });

  it('borra todos los datos de un usuario', async () => {
    env = createTestEnv();
    await seedUser(env);
    await env.memory.saveFacts('u1', extractFacts('me llamo Alex'), { scope: 'guild', channelId: 'c1' });
    env.memory.recordMessage({
      id: 'm1',
      channelId: 'c1',
      guildId: 'g1',
      userId: 'u1',
      authorName: 'Alex',
      role: 'user',
      content: 'me llamo Alex',
    });
    const result = env.memory.deleteUserData('u1');
    expect(result.facts).toBeGreaterThan(0);
    expect(result.messages).toBe(1);
    expect(env.memory.listFacts({ userId: 'u1' })).toHaveLength(0);
  });

  it('deleteUserData con guildId solo borra lo de ese servidor', async () => {
    env = createTestEnv();
    env.memory.ensureUser('u1', 'Alex');
    env.memory.ensureChannel('c1', 'g1', 'general');
    env.memory.ensureChannel('c2', 'g2', 'general');
    env.memory.recordMessage({
      id: 'm1', channelId: 'c1', guildId: 'g1', userId: 'u1', role: 'user', content: 'hola',
    });
    env.memory.recordMessage({
      id: 'm2', channelId: 'c2', guildId: 'g2', userId: 'u1', role: 'user', content: 'hola',
    });
    await env.memory.saveFacts('u1', extractFacts('me gustan los gatos'), {
      scope: 'guild', channelId: 'c1',
    });
    await env.memory.saveFacts('u1', extractFacts('me gusta el anime'), {
      scope: 'guild', channelId: 'c2',
    });
    await env.memory.saveFacts('u1', extractFacts('me llamo Alex'), {
      scope: 'user', messageId: 'm1',
    });
    env.memory.saveEpisode({
      channelId: 'c1', guildId: 'g1', day: '2026-12-01', summary: 'Se habló de gatos.',
      topics: ['gatos'], messageCount: 3,
    });
    env.memory.saveEpisode({
      channelId: 'c2', guildId: 'g2', day: '2026-12-01', summary: 'Se habló de anime.',
      topics: ['anime'], messageCount: 3,
    });
    env.social.upsertProfile({ userId: 'u1', guildId: 'g1' });
    env.social.upsertProfile({ userId: 'u1', guildId: 'g2' });

    const result = env.memory.deleteUserData('u1', { guildId: 'g1' });
    expect(result.messages).toBe(1);
    expect(result.facts).toBe(2); // el de g1 y el global aprendido en g1
    expect(result.episodes).toBe(1);
    expect(env.memory.recentMessages('c1')).toHaveLength(0);
    expect(env.memory.recentMessages('c2')).toHaveLength(1);
    expect(env.memory.listFacts({ guildId: 'g2' })).toHaveLength(1);
    expect(env.memory.listEpisodes({ channelId: 'c1' })).toHaveLength(0);
    expect(env.memory.listEpisodes({ channelId: 'c2' })).toHaveLength(1);
    expect(env.memory.getUser('u1')).not.toBeNull();
  });

  it('el borrado con guildId no elimina jobs de otros servidores ni MD', () => {
    env = createTestEnv();
    env.memory.ensureUser('u1', 'Alex');
    env.memory.ensureChannel('c1', 'g1', 'general');
    env.memory.ensureChannel('c2', 'g2', 'general');
    env.memory.ensureChannel('dm-1', undefined, undefined);
    const insertJob = (id: string, payload: Record<string, unknown>): void => {
      env.db
        .prepare(
          `INSERT INTO jobs(id, type, run_at, payload, status, attempts, created_at, updated_at)
           VALUES (?, 'reminder', ?, ?, 'pending', 0, ?, ?)`,
        )
        .run(id, Date.now() + 60_000, JSON.stringify(payload), Date.now(), Date.now());
    };
    insertJob('j-g1-intent', { userId: 'u1', guildId: 'g1', goal: 'retomar' });
    insertJob('j-g1-reminder', { userId: 'u1', channelId: 'c1', text: 'beber agua' });
    insertJob('j-g2-intent', { userId: 'u1', guildId: 'g2', goal: 'retomar' });
    insertJob('j-dm-reminder', { userId: 'u1', channelId: 'dm-1', text: 'llamar' });
    insertJob('j-otro-g1', { userId: 'u2', guildId: 'g1', goal: 'ajeno' });

    const result = env.memory.deleteUserData('u1', { guildId: 'g1' });
    expect(result.jobs).toBe(2);
    const remaining = (
      env.db.prepare('SELECT id FROM jobs ORDER BY id').all() as Array<{ id: string }>
    ).map((row) => row.id);
    expect(remaining).toEqual(['j-dm-reminder', 'j-g2-intent', 'j-otro-g1']);
  });

  it('recall filtra por guild antes del LIMIT de hechos y episodios', async () => {
    env = createTestEnv();
    env.memory.ensureUser('u1', 'Alex');
    env.memory.ensureUser('u2', 'Bea');
    env.memory.ensureChannel('c1', 'g1', 'general');
    env.memory.ensureChannel('c2', 'g2', 'general');
    for (let index = 0; index < 45; index += 1) {
      await env.memory.saveFacts('u2', extractFacts(`me gustan los dragones ${index}`), {
        scope: 'guild',
        channelId: 'c2',
      });
    }
    await env.memory.saveFacts('u1', extractFacts('me gustan los dragones azules'), {
      scope: 'guild',
      channelId: 'c1',
    });
    for (let index = 0; index < 20; index += 1) {
      env.memory.saveEpisode({
        channelId: `c2-${index}`,
        guildId: 'g2',
        day: '2026-12-01',
        summary: `Resumen ${index} sobre dragones.`,
        topics: ['dragones'],
        messageCount: 5,
      });
    }
    env.memory.saveEpisode({
      channelId: 'c1',
      guildId: 'g1',
      day: '2026-12-01',
      summary: 'Resumen sobre dragones azules.',
      topics: ['dragones'],
      messageCount: 5,
    });

    const result = await env.memory.recall({
      query: 'dragones',
      topK: 20,
      scope: 'guild',
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u1',
      semantic: false,
    });
    const facts = result.hits.filter((hit) => hit.kind === 'fact');
    expect(facts.some((hit) => hit.text.includes('azules'))).toBe(true);
    expect(facts.every((hit) => hit.text.includes('azules'))).toBe(true);
    expect(
      result.hits.some((hit) => hit.kind === 'episode' && hit.text.includes('azules')),
    ).toBe(true);
    expect(
      result.hits.every((hit) => hit.kind !== 'episode' || hit.text.includes('azules')),
    ).toBe(true);
  });

  it('recall con visibleChannelIds filtra hechos y episodios de canales privados', async () => {
    env = createTestEnv();
    env.memory.ensureUser('u1', 'Alex');
    env.memory.ensureChannel('c1', 'g1', 'general');
    env.memory.ensureChannel('c2', 'g1', 'staff');
    await env.memory.saveFacts('u1', extractFacts('me gustan los dragones verdes'), {
      scope: 'guild',
      channelId: 'c1',
    });
    await env.memory.saveFacts('u1', extractFacts('me gustan los dragones secretos'), {
      scope: 'guild',
      channelId: 'c2',
    });
    env.memory.saveEpisode({
      channelId: 'c1',
      guildId: 'g1',
      day: '2026-12-01',
      summary: 'Hablamos de dragones verdes.',
      topics: ['dragones'],
      messageCount: 4,
    });
    env.memory.saveEpisode({
      channelId: 'c2',
      guildId: 'g1',
      day: '2026-12-01',
      summary: 'Hablamos de dragones secretos.',
      topics: ['dragones'],
      messageCount: 4,
    });

    const result = await env.memory.recall({
      query: 'dragones',
      topK: 20,
      scope: 'guild',
      guildId: 'g1',
      channelId: 'c1',
      userId: 'u1',
      semantic: false,
      visibleChannelIds: new Set(['c1']),
    });
    expect(result.hits.some((hit) => hit.text.includes('verdes'))).toBe(true);
    expect(result.hits.some((hit) => hit.text.includes('secretos'))).toBe(false);
  });

  it('crea backups y auditoria', async () => {
    env = createTestEnv();
    env.memory.audit({ actor: 'tester', action: 'test.action', target: 'x' });
    expect(env.memory.listAudit(1)[0]?.action).toBe('test.action');
    const target = join(env.dir, 'backup', 'copy.db');
    await env.db.backup(target);
    expect(existsSync(target)).toBe(true);
  });

  it('poda datos antiguos', () => {
    env = createTestEnv();
    env.memory.ensureChannel('c1', 'g1');
    env.memory.recordMessage({
      id: 'old',
      channelId: 'c1',
      guildId: 'g1',
      userId: 'u1',
      authorName: 'Alex',
      role: 'user',
      content: 'viejo',
      createdAt: Date.now() - 400 * 24 * 60 * 60 * 1_000,
    });
    const pruned = env.memory.prune(30);
    expect(pruned.messages).toBe(1);
  });
});

describe('llamadas de voz', () => {
  it('la retención poda las llamadas antiguas junto con sus mensajes', () => {
    env = createTestEnv();
    const now = Date.now();
    env.memory.upsertVoiceCall({
      id: 'vc:vieja',
      guildId: 'g1',
      channelId: 'c1',
      startedAt: now - 400 * 24 * 60 * 60 * 1_000,
    });
    env.memory.upsertVoiceCall({
      id: 'vc:nueva',
      guildId: 'g1',
      channelId: 'c1',
      startedAt: now,
    });
    const pruned = env.memory.prune(30, now);
    expect(pruned.voiceCalls).toBe(1);
    expect(env.memory.getVoiceCall('vc:vieja')).toBeNull();
    expect(env.memory.getVoiceCall('vc:nueva')).not.toBeNull();
  });

  it('la migración 21 crea voice_calls con sus índices y es idempotente', () => {
    env = createTestEnv();
    expect(env.db.version).toBeGreaterThanOrEqual(21);
    const columns = env.db.prepare('PRAGMA table_info(voice_calls)').all() as Array<{
      name: string;
    }>;
    expect(columns.map((column) => column.name)).toEqual([
      'id',
      'guild_id',
      'channel_id',
      'started_at',
      'ended_at',
      'participants',
      'summary',
      'topics',
      'message_count',
      'created_at',
      'updated_at',
    ]);
    const indexes = (
      env.db.prepare('PRAGMA index_list(voice_calls)').all() as Array<{ name: string }>
    ).map((index) => index.name);
    expect(indexes).toContain('idx_voice_calls_guild_started');
    expect(indexes).toContain('idx_voice_calls_channel_started');
    const migration = migrations.find((item) => item.version === 21);
    expect(migration?.name).toBe('llamadas_de_voz');
    expect(() => migration?.up(env.db.raw)).not.toThrow();
    expect(() => migration?.up(env.db.raw)).not.toThrow();
  });

  it('upsertVoiceCall inserta y actualiza sin perder campos y normaliza participantes', () => {
    env = createTestEnv();
    const longName = 'N'.repeat(120);
    env.memory.upsertVoiceCall({
      id: 'call-1',
      guildId: 'g1',
      channelId: 'vc1',
      startedAt: 1_000,
      participants: [
        { id: 'u1', name: '  Alex  ' },
        { id: 'u1', name: 'Duplicado' },
        { id: 'u2', name: longName },
        { id: '   ' },
        { name: 'sin id' } as unknown as { id: string },
      ],
      summary: 'Hablamos de anime',
      topics: ['anime', 'anime', '  ', 'planes'],
      messageCount: 4,
    });
    const created = env.memory.getVoiceCall('call-1');
    expect(created).not.toBeNull();
    expect(created?.participants).toEqual([
      { id: 'u1', name: 'Alex' },
      { id: 'u2', name: 'N'.repeat(80) },
    ]);
    expect(created?.topics).toEqual(['anime', 'planes']);
    expect(created?.summary).toBe('Hablamos de anime');
    expect(created?.messageCount).toBe(4);
    expect(created?.endedAt).toBeUndefined();

    env.memory.upsertVoiceCall({
      id: 'call-1',
      guildId: 'g1',
      channelId: 'vc1',
      startedAt: 1_000,
      summary: 'Resumen nuevo',
    });
    const updated = env.memory.getVoiceCall('call-1');
    expect(updated?.summary).toBe('Resumen nuevo');
    expect(updated?.participants).toEqual(created?.participants);
    expect(updated?.topics).toEqual(['anime', 'planes']);
    expect(updated?.messageCount).toBe(4);

    // Un upsert con participantes vacíos sí los limpia (se pasó el campo).
    env.memory.upsertVoiceCall({
      id: 'call-1',
      guildId: 'g1',
      channelId: 'vc1',
      startedAt: 1_000,
      participants: [],
    });
    expect(env.memory.getVoiceCall('call-1')?.participants).toEqual([]);
  });

  it('input inválido no escribe filas', () => {
    env = createTestEnv();
    env.memory.upsertVoiceCall({
      id: '   ',
      guildId: 'g1',
      channelId: 'vc1',
      startedAt: 1_000,
    });
    env.memory.upsertVoiceCall({
      id: 'call-x',
      guildId: 'g1',
      channelId: 'vc1',
      startedAt: Number.NaN,
    });
    env.memory.finishVoiceCall({ id: 'call-x', endedAt: 2_000 });
    expect(env.memory.getVoiceCall('call-x')).toBeNull();
    const count = env.db.prepare('SELECT COUNT(*) AS count FROM voice_calls').get() as {
      count: number;
    };
    expect(count.count).toBe(0);
  });

  it('finishVoiceCall fija endedAt, conserva lo existente y no crea filas', () => {
    env = createTestEnv();
    env.memory.finishVoiceCall({ id: 'fantasma', endedAt: 2_000 });
    expect(env.memory.getVoiceCall('fantasma')).toBeNull();

    env.memory.upsertVoiceCall({
      id: 'call-1',
      guildId: 'g1',
      channelId: 'vc1',
      startedAt: 1_000,
      participants: [{ id: 'u1', name: 'Alex' }],
      summary: 'Resumen previo',
      topics: ['anime'],
      messageCount: 3,
    });
    // endedAt anterior al inicio se ajusta al inicio.
    env.memory.finishVoiceCall({ id: 'call-1', endedAt: 500 });
    const closed = env.memory.getVoiceCall('call-1');
    expect(closed?.endedAt).toBe(1_000);
    expect(closed?.summary).toBe('Resumen previo');
    expect(closed?.topics).toEqual(['anime']);
    expect(closed?.participants).toEqual([{ id: 'u1', name: 'Alex' }]);
    expect(closed?.messageCount).toBe(3);

    env.memory.finishVoiceCall({ id: 'call-1', endedAt: 9_000, summary: 'Resumen final' });
    expect(env.memory.getVoiceCall('call-1')?.endedAt).toBe(9_000);
    expect(env.memory.getVoiceCall('call-1')?.summary).toBe('Resumen final');
  });

  it('listVoiceCalls filtra y ordena por guild, canal, participante y fecha', () => {
    env = createTestEnv();
    const seed = (
      id: string,
      guildId: string,
      channelId: string,
      startedAt: number,
      participants: Array<{ id: string; name?: string }>,
    ): void => {
      env.memory.upsertVoiceCall({ id, guildId, channelId, startedAt, participants });
    };
    seed('a', 'g1', 'vc1', 1_000, [{ id: 'u1' }]);
    seed('b', 'g1', 'vc1', 3_000, [{ id: 'u2' }]);
    seed('c', 'g2', 'vc2', 5_000, [{ id: 'u1' }]);
    seed('d', 'g1', 'vc1', 7_000, []);

    expect(env.memory.listVoiceCalls({ guildId: 'g1' }).map((call) => call.id)).toEqual([
      'd',
      'b',
      'a',
    ]);
    expect(env.memory.listVoiceCalls({ guildId: 'g1', channelId: 'vc1' }).map((c) => c.id)).toEqual([
      'd',
      'b',
      'a',
    ]);
    expect(env.memory.listVoiceCalls({ channelId: 'vc2' }).map((call) => call.id)).toEqual(['c']);
    expect(env.memory.listVoiceCalls({ participantId: 'u1' }).map((call) => call.id)).toEqual([
      'c',
      'a',
    ]);
    expect(
      env.memory.listVoiceCalls({ participantId: 'u1', limit: 1 }).map((call) => call.id),
    ).toEqual(['c']);
    expect(
      env.memory.listVoiceCalls({ guildId: 'g1', since: 2_000 }).map((call) => call.id),
    ).toEqual(['d', 'b']);
    expect(env.memory.listVoiceCalls({ guildId: 'g1', limit: 1 })).toHaveLength(1);
    expect(env.memory.listVoiceCalls({ guildId: '   ' })).toEqual([]);
  });

  it('searchVoiceCalls busca por resumen y temas, escapa comodines y filtra', () => {
    env = createTestEnv();
    env.memory.upsertVoiceCall({
      id: 'musica',
      guildId: 'g1',
      channelId: 'vc1',
      startedAt: 1_000,
      summary: 'Hablamos de Música y de la banda',
      topics: ['planes'],
    });
    env.memory.upsertVoiceCall({
      id: 'porcentaje',
      guildId: 'g1',
      channelId: 'vc1',
      startedAt: 3_000,
      summary: 'Un descuento del 50% en la tienda',
      topics: [],
    });
    env.memory.upsertVoiceCall({
      id: 'guion_bajo',
      guildId: 'g1',
      channelId: 'vc1',
      startedAt: 5_000,
      summary: 'Clave a_b para el juego',
      topics: [],
    });
    env.memory.upsertVoiceCall({
      id: 'otro-guild',
      guildId: 'g2',
      channelId: 'vc2',
      startedAt: 7_000,
      summary: 'Hablamos de Música',
      topics: [],
    });

    expect(env.memory.searchVoiceCalls({ guildId: 'g1', query: 'música' }).map((c) => c.id)).toEqual([
      'musica',
    ]);
    expect(env.memory.searchVoiceCalls({ guildId: 'g1', query: 'planes' }).map((c) => c.id)).toEqual([
      'musica',
    ]);
    expect(env.memory.searchVoiceCalls({ guildId: 'g2', query: 'música' }).map((c) => c.id)).toEqual([
      'otro-guild',
    ]);
    // '%' y '_' literales no deben actuar como comodines.
    expect(
      env.memory.searchVoiceCalls({ guildId: 'g1', query: '%' }).map((c) => c.id),
    ).toEqual(['porcentaje']);
    expect(
      env.memory.searchVoiceCalls({ guildId: 'g1', query: '_' }).map((c) => c.id),
    ).toEqual(['guion_bajo']);
    expect(
      env.memory.searchVoiceCalls({ guildId: 'g1', query: 'música', since: 2_000 }),
    ).toEqual([]);
    expect(
      env.memory.searchVoiceCalls({ guildId: 'g1', query: 'a', limit: 1 }),
    ).toHaveLength(1);
    expect(env.memory.searchVoiceCalls({ guildId: 'g1', query: '   ' })).toEqual([]);
  });

  it('listVoiceCallMessages devuelve solo voz dentro de la ventana y en orden', () => {
    env = createTestEnv();
    env.memory.upsertVoiceCall({
      id: 'call-1',
      guildId: 'g1',
      channelId: 'vc1',
      startedAt: 1_000,
      participants: [{ id: 'u1' }],
    });
    env.memory.finishVoiceCall({ id: 'call-1', endedAt: 5_000 });
    const say = (id: string, createdAt: number, surface: 'text' | 'voice', content = id): void => {
      env.memory.recordMessage({
        id,
        channelId: 'vc1',
        guildId: 'g1',
        userId: 'u1',
        role: 'user',
        content,
        surface,
        createdAt,
      });
    };
    say('antes', 900, 'voice');
    say('v1', 2_000, 'voice');
    say('texto', 2_100, 'text');
    say('v2', 4_000, 'voice');
    say('despues', 6_000, 'voice');

    expect(env.memory.listVoiceCallMessages('call-1').map((message) => message.id)).toEqual([
      'v1',
      'v2',
    ]);
    expect(
      env.memory.listVoiceCallMessages('call-1', 1).map((message) => message.id),
    ).toEqual(['v2']);
    expect(env.memory.listVoiceCallMessages('no-existe')).toEqual([]);

    env.memory.upsertVoiceCall({
      id: 'solo-texto',
      guildId: 'g2',
      channelId: 'vc2',
      startedAt: 1_000,
    });
    env.memory.recordMessage({
      id: 't2',
      channelId: 'vc2',
      guildId: 'g2',
      userId: 'u1',
      role: 'user',
      content: 'texto',
      createdAt: 2_000,
    });
    expect(env.memory.listVoiceCallMessages('solo-texto')).toEqual([]);
  });

  it('lee JSON corrupto como listas vacías y devuelve null para ids inexistentes', () => {
    env = createTestEnv();
    expect(env.memory.getVoiceCall('no-existe')).toBeNull();
    env.memory.upsertVoiceCall({
      id: 'call-1',
      guildId: 'g1',
      channelId: 'vc1',
      startedAt: 1_000,
      participants: [{ id: 'u1', name: 'Alex' }],
      topics: ['anime'],
    });
    env.db
      .prepare("UPDATE voice_calls SET participants = 'no-es-json', topics = '{roto' WHERE id = 'call-1'")
      .run();
    const call = env.memory.getVoiceCall('call-1');
    expect(call).not.toBeNull();
    expect(call?.participants).toEqual([]);
    expect(call?.topics).toEqual([]);
  });
});