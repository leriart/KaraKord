import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { SocialMemory } from '../src/memory/social.js';

let env: TestEnv;
let social: SocialMemory;

beforeEach(() => {
  env = createTestEnv();
  social = new SocialMemory(env.db, { timezone: 'UTC' });
});

afterEach(() => {
  env?.cleanup();
});

describe('SocialMemory', () => {
  it('aplica la migración v7 y acepta timezone como opción o string', () => {
    expect(env.db.version).toBeGreaterThanOrEqual(7);
    expect(social.timezone).toBe('UTC');
    expect(new SocialMemory(env.db, 'America/Mexico_City').timezone).toBe('America/Mexico_City');
  });

  it('usa el perfil, relación y compromisos de otro servidor como contexto', () => {
    social.upsertProfile({ userId: 'u1', guildId: 'g1', interests: ['anime'], notes: 'del server' });
    social.upsertRelationship({ userId: 'u1', guildId: 'g1', warmth: 0.8, familiarity: 0.7 });
    social.addCommitment({ userId: 'u1', guildId: 'g1', description: 'contar el examen' });

    expect(social.getProfileForContext('u1', 'g2')?.interests).toEqual(['anime']);
    expect(social.getRelationshipForContext('u1', 'g2')?.warmth).toBe(0.8);
    expect(social.listOpenCommitments({ userId: 'u1', allGuilds: true })).toHaveLength(1);
    expect(social.listOpenCommitments({ userId: 'u1', guildId: 'g2' })).toHaveLength(0);
  });

  it('guarda, actualiza y lee perfiles con listas JSON robustas', () => {
    const created = social.upsertProfile({
      userId: 'u1',
      guildId: 'g1',
      timezone: 'Europe/Madrid',
      birthday: '1994-05-04',
      pronouns: 'ella',
      interests: ['anime', 'anime', ' música '],
      dislikes: 'spoilers',
      boundaries: 'No hablar de trabajo después de las 22:00',
      dmConsent: true,
    });

    expect(created.interests).toEqual(['anime', 'música']);
    expect(created.dislikes).toEqual(['spoilers']);
    expect(created.memoryConsent).toBe(true);
    expect(created.proactiveConsent).toBe(false);
    expect(created.voiceConsent).toBe(false);

    const updated = social.upsertProfile({
      userId: 'u1',
      guildId: 'g1',
      proactiveConsent: true,
    });
    expect(updated.dmConsent).toBe(true);
    expect(updated.interests).toEqual(['anime', 'música']);
    expect(updated.birthday).toBe('1994-05-04');

    // Datos corruptos o antiguos: la lectura no debe lanzar.
    env.db
      .prepare(
        'UPDATE user_profiles SET interests = ?, dislikes = ? WHERE user_id = ? AND guild_id = ?',
      )
      .run('{roto', '["spoilers","spoilers",42]', 'u1', 'g1');
    const recovered = social.getProfile('u1', 'g1');
    expect(recovered?.interests).toEqual(['{roto']);
    expect(recovered?.dislikes).toEqual(['spoilers', '42']);

    expect(social.listProfiles('g1')).toHaveLength(1);
    expect(social.listProfiles('otro')).toHaveLength(0);
  });

  it('respeta consentimientos con fallback al perfil global', () => {
    expect(social.canDm('nadie', 'g1')).toBe(false);
    expect(social.canProactive('nadie', 'g1')).toBe(false);
    expect(social.canRemember('nadie', 'g1')).toBe(true);

    social.upsertProfile({ userId: 'u1', dmConsent: true, proactiveConsent: true });
    expect(social.canDm('u1', 'g1')).toBe(true);
    expect(social.canProactive('u1', 'g1')).toBe(true);

    social.upsertProfile({ userId: 'u1', guildId: 'g1', memoryConsent: false });
    expect(social.canDm('u1', 'g1')).toBe(false);
    expect(social.canProactive('u1', 'g1')).toBe(false);
    expect(social.canRemember('u1', 'g1')).toBe(false);

    social.upsertProfile({ userId: 'u2', guildId: 'g1', dmConsent: true });
    expect(social.canDm('u2', 'g1')).toBe(true);
    expect(social.getProfile('u2', 'g1')?.guildId).toBe('g1');
  });

  it('borra el perfil en cascada sin tocar a otras personas', () => {
    social.upsertProfile({ userId: 'u1', guildId: 'g1', dmConsent: true });
    social.upsertRelationship({ userId: 'u1', guildId: 'g1', warmth: 0.9 });
    social.addCommitment({ userId: 'u1', guildId: 'g1', description: 'contar el examen' });
    social.recordFeedback({
      userId: 'u1',
      guildId: 'g1',
      channelId: 'c1',
      outcome: 'reply',
      sentiment: 0.5,
    });
    social.upsertJoke({ guildId: 'g1', userId: 'u1', text: 'el pato de la nevera' });

    social.upsertProfile({ userId: 'u2', guildId: 'g1' });
    social.upsertJoke({ guildId: 'g1', userId: 'u2', text: 'otra broma' });
    social.recordFeedback({
      userId: 'u2',
      guildId: 'g1',
      channelId: 'c1',
      outcome: 'silence',
    });

    expect(social.deleteProfile('u1')).toBe(true);
    expect(social.getProfile('u1', 'g1')).toBeNull();
    expect(social.getRelationship('u1', 'g1')).toBeNull();
    expect(social.listOpenCommitments({ userId: 'u1' })).toHaveLength(0);
    expect(social.feedbackSummary('u1', 'g1').total).toBe(0);
    expect(social.listJokes('g1', 'u1')).toHaveLength(0);

    // Los datos de otra persona siguen ahí.
    expect(social.getProfile('u2', 'g1')).not.toBeNull();
    expect(social.listJokes('g1', 'u2')).toHaveLength(1);
    expect(social.feedbackSummary('u2', 'g1').total).toBe(1);
  });

  it('acota relaciones, cuenta interacciones y ordena por calidez', () => {
    const created = social.upsertRelationship({
      userId: 'u1',
      guildId: 'g1',
      warmth: 1.4,
      familiarity: -0.2,
      trust: 0.8,
      energy: 2,
    });
    expect(created.warmth).toBe(1);
    expect(created.familiarity).toBe(0);
    expect(created.trust).toBe(0.8);
    expect(created.energy).toBe(1);

    const bumped = social.bumpRelationship(
      'u1',
      'g1',
      { warmth: -0.5, familiarity: 0.4, trust: -1, interaction: true },
      1_000,
    );
    expect(bumped.warmth).toBe(0.5);
    expect(bumped.familiarity).toBeCloseTo(0.4);
    expect(bumped.trust).toBe(0);
    expect(bumped.interactions).toBe(1);
    expect(bumped.lastInteractionAt).toBe(1_000);

    const floored = social.bumpRelationship('u1', 'g1', { warmth: -10, interaction: 2 });
    expect(floored.warmth).toBe(0);
    expect(floored.familiarity).toBeCloseTo(0.4);
    expect(floored.interactions).toBe(3);

    social.upsertRelationship({ userId: 'u2', guildId: 'g1', warmth: 0.9 });
    social.upsertRelationship({ userId: 'u3', guildId: 'g2', warmth: 1 });
    const top = social.topRelationships('g1', 2);
    expect(top[0]?.userId).toBe('u2');
    expect(top).toHaveLength(2);
    expect(top.some((relation) => relation.userId === 'u3')).toBe(false);
    expect(social.getRelationship('u3', 'g2')?.warmth).toBe(1);
  });

  it('decae relaciones suavemente hacia la línea base', () => {
    social.upsertRelationship({
      userId: 'u1',
      guildId: 'g1',
      warmth: 0.9,
      familiarity: 0.9,
      trust: 0.9,
      energy: 0.9,
    });

    expect(social.decayRelationships(0)).toBe(0);
    const affected = social.decayRelationships(30, 2_000);
    expect(affected).toBe(1);

    const decayed = social.getRelationship('u1', 'g1');
    expect(decayed?.warmth).toBeLessThan(0.9);
    expect(decayed?.warmth).toBeGreaterThan(0.5);
    expect(decayed?.familiarity).toBeLessThan(0.9);
    expect(decayed?.familiarity).toBeGreaterThan(0.1);
    expect(decayed?.trust).toBeLessThan(0.9);
    expect(decayed?.energy).toBeLessThan(0.9);
    expect(decayed?.updatedAt).toBe(2_000);
  });

  it('el decaimiento no toca a quien interactuó hoy ni sube valores bajos', () => {
    const now = Date.parse('2026-12-09T18:00:00Z');
    social.upsertRelationship({
      userId: 'hoy',
      guildId: 'g1',
      warmth: 0.9,
      familiarity: 0.9,
      lastInteractionAt: now,
    });
    social.upsertRelationship({
      userId: 'inactivo',
      guildId: 'g1',
      warmth: 0.9,
      familiarity: 0.9,
      lastInteractionAt: now - 30 * 86_400_000,
    });
    social.upsertRelationship({
      userId: 'bajo',
      guildId: 'g1',
      warmth: 0.2,
      familiarity: 0.05,
      lastInteractionAt: now - 30 * 86_400_000,
    });

    const affected = social.decayRelationships(1_000, now);
    expect(affected).toBe(2);

    const hoy = social.getRelationship('hoy', 'g1');
    expect(hoy?.warmth).toBe(0.9);
    expect(hoy?.familiarity).toBe(0.9);

    const inactivo = social.getRelationship('inactivo', 'g1');
    expect(inactivo?.warmth).toBeCloseTo(0.5);
    expect(inactivo?.familiarity).toBeCloseTo(0.1);

    const bajo = social.getRelationship('bajo', 'g1');
    expect(bajo?.warmth).toBe(0.2);
    expect(bajo?.familiarity).toBe(0.05);
  });

  it('lista y vence compromisos, y permite completarlos o cancelarlos', () => {
    const now = 10_000;
    const dueFirst = social.addCommitment({
      userId: 'u1',
      guildId: 'g1',
      channelId: 'c1',
      description: 'contarle lo del examen',
      followUpAt: now - 1_000,
    });
    const dueSecond = social.addCommitment({
      userId: 'u1',
      guildId: 'g1',
      description: 'preguntar por su gato',
      dueAt: now - 500,
    });
    const future = social.addCommitment({
      userId: 'u1',
      guildId: 'g1',
      description: 'recomendarle un disco',
      followUpAt: now + 60_000,
    });
    const other = social.addCommitment({
      userId: 'u2',
      guildId: 'g2',
      description: 'promesa de otra persona',
      dueAt: now - 2_000,
    });

    expect(dueFirst.kind).toBe('follow_up');
    expect(dueFirst.status).toBe('open');
    expect(social.listOpenCommitments({ userId: 'u1', guildId: 'g1', limit: 2 })).toHaveLength(2);
    expect(social.listOpenCommitments({ userId: 'u1' }).map((item) => item.id)).toEqual([
      dueFirst.id,
      dueSecond.id,
      future.id,
    ]);

    const due = social.dueCommitments(now, 10);
    expect(due.map((item) => item.id)).toEqual([other.id, dueFirst.id, dueSecond.id]);
    expect(due.some((item) => item.id === future.id)).toBe(false);

    expect(social.completeCommitment(dueFirst.id, now)).toBe(true);
    expect(social.completeCommitment(dueFirst.id, now)).toBe(false);
    expect(social.cancelCommitment(dueSecond.id, now)).toBe(true);
    expect(social.cancelCommitment(dueSecond.id, now)).toBe(false);

    expect(social.dueCommitments(now, 10).map((item) => item.id)).toEqual([other.id]);
    expect(social.listOpenCommitments({ userId: 'u1' }).map((item) => item.id)).toEqual([future.id]);

    expect(social.dismissCommitment(future.id, now)).toBe(true);
    expect(social.dismissCommitment(future.id, now)).toBe(false);
    expect(social.listOpenCommitments({ userId: 'u1' })).toHaveLength(0);
    expect(env.db.prepare('SELECT status FROM commitments WHERE id = ?').get(future.id)).toEqual({
      status: 'dismissed',
    });
  });

  it('deduplica eventos sociales por clave', () => {
    expect(
      social.recordEvent('welcome:g1:u1', {
        guildId: 'g1',
        channelId: 'c1',
        kind: 'welcome',
        actorId: 'u1',
        targetId: 'u1',
        detail: { source: 'guildMemberAdd' },
      }),
    ).toBe(true);
    expect(social.hasEvent('welcome:g1:u1')).toBe(true);

    expect(
      social.recordEvent('welcome:g1:u1', {
        guildId: 'g1',
        kind: 'welcome',
        detail: 'duplicado',
      }),
    ).toBe(false);
    expect(social.hasEvent('welcome:g1:u2')).toBe(false);
  });

  it('registra feedback y resume sentimiento por outcome', () => {
    social.recordFeedback({
      messageId: 'm1',
      replyId: 'r1',
      userId: 'u1',
      guildId: 'g1',
      channelId: 'c1',
      outcome: 'reply',
      sentiment: 0.8,
      detail: { reaccion: 'corazón' },
    });
    social.recordFeedback({
      userId: 'u1',
      guildId: 'g1',
      channelId: 'c1',
      outcome: 'reaction',
      sentiment: -0.2,
    });
    social.recordFeedback({
      userId: 'u2',
      guildId: 'g1',
      channelId: 'c2',
      outcome: 'silence',
      sentiment: 0,
    });

    const channel = social.feedbackFor('c1', 10);
    expect(channel).toHaveLength(2);
    expect(channel[0]?.outcome).toBe('reaction');
    expect(channel[1]?.detail).toEqual({ reaccion: 'corazón' });

    const summary = social.feedbackSummary('u1', 'g1');
    expect(summary.total).toBe(2);
    expect(summary.byOutcome.reply).toBe(1);
    expect(summary.byOutcome.reaction).toBe(1);
    expect(summary.positive).toBe(1);
    expect(summary.negative).toBe(1);
    expect(summary.neutral).toBe(0);
    expect(summary.averageSentiment).toBeCloseTo(0.3);

    expect(social.feedbackSummary(undefined, 'g1').total).toBe(3);
    expect(social.feedbackSummary('u2', 'g1').total).toBe(1);
  });

  it('guarda chistes internos, los reutiliza y cuenta usos', () => {
    const joke = social.upsertJoke({
      guildId: 'g1',
      userId: 'u1',
      text: 'el pato de la nevera',
      meaning: 'broma recurrente del servidor',
      originMessageId: 'm1',
    });
    expect(joke.uses).toBe(0);
    expect(joke.meaning).toContain('broma');

    const same = social.upsertJoke({
      guildId: 'g1',
      userId: 'u1',
      text: 'el pato de la nevera',
      meaning: 'broma actualizada',
    });
    expect(same.id).toBe(joke.id);
    expect(same.uses).toBe(0);
    expect(same.meaning).toBe('broma actualizada');
    expect(social.listJokes('g1', 'u1')).toHaveLength(1);

    const used = social.useJoke(joke.id, 5_000);
    expect(used?.uses).toBe(1);
    expect(used?.updatedAt).toBe(5_000);
    expect(social.useJoke(joke.id)?.uses).toBe(2);
    expect(social.useJoke('no-existe')).toBeNull();

    expect(social.listJokes('g1', 'u2')).toHaveLength(0);
    expect(social.listJokes('g2')).toHaveLength(0);
  });

  it('registra iniciativa, cambia estado y cuenta por ventana y guild', () => {
    const first = social.logInitiative({
      kind: 'follow_up',
      userId: 'u1',
      guildId: 'g1',
      channelId: 'c1',
      reason: 'compromiso vencido',
      payload: { commitmentId: 'c1' },
      createdAt: 1_000,
    });
    const second = social.logInitiative({
      kind: 'greeting',
      guildId: 'g1',
      reason: 'buenos días',
      createdAt: 2_000,
    });
    social.logInitiative({
      kind: 'check_in',
      guildId: 'g2',
      createdAt: 3_000,
    });

    expect(first.status).toBe('pending');
    expect(first.payload).toEqual({ commitmentId: 'c1' });
    expect(social.initiativeCountSince(0, 'g1')).toBe(2);
    expect(social.initiativeCountSince(1_500, 'g1')).toBe(1);
    expect(social.initiativeCountSince(0, 'g2')).toBe(1);

    social.logInitiative({ kind: 'agent.react', guildId: 'g1', createdAt: 3_500 });
    expect(social.initiativeCountSince(0, 'g1')).toBe(2);

    expect(social.markInitiative(first.id, 'sent', 4_000)).toBe(true);
    const sent = social.getInitiative(first.id);
    expect(sent?.status).toBe('sent');
    expect(sent?.sentAt).toBe(4_000);

    expect(social.markInitiative(second.id, 'sent')).toBe(true);
    expect(social.getInitiative(second.id)?.sentAt).toBeTypeOf('number');
    expect(social.markInitiative('no-existe', 'failed')).toBe(false);
  });

  it('mantiene atención por canal, backfill y respuesta pendiente', () => {
    expect(social.getAttention('c1')).toBeNull();

    const touched = social.touchAttention('c1', 1_000);
    expect(touched.lastSeenAt).toBe(1_000);
    expect(touched.updatedAt).toBe(1_000);

    const backfilled = social.setBackfill('c1', 2_000);
    expect(backfilled.lastSeenAt).toBe(1_000);
    expect(backfilled.lastBackfillAt).toBe(2_000);
    expect(backfilled.updatedAt).toBe(2_000);

    const pending = social.setPendingReply('c1', 'm1', 3_000);
    expect(pending.pendingReplyId).toBe('m1');
    expect(pending.lastSeenAt).toBe(1_000);
    expect(pending.updatedAt).toBe(3_000);

    const cleared = social.setPendingReply('c1', null, 4_000);
    expect(cleared.pendingReplyId).toBeUndefined();
    expect(cleared.updatedAt).toBe(4_000);
  });
});
