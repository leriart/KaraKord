import { describe, expect, it } from 'vitest';
import {
  InitiativeService,
  defaultInitiativeConfig,
  type InitiativeCommitment,
  type InitiativeCommitmentQuery,
  type InitiativeConfig,
  type InitiativeDataPort,
  type InitiativeIsQuiet,
  type InitiativeKind,
  type InitiativeLogEntry,
  type InitiativeOutboundMessage,
  type InitiativeProfile,
  type InitiativeRelationship,
  type InitiativeSendPort,
  type InitiativeSocialEvent,
  type InitiativeSocialEventQuery,
  type InitiativeTextContext,
  type InitiativeTextPort,
} from '../src/human/initiative.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = new Date('2026-12-04T18:00:00Z');

class FakeData implements InitiativeDataPort {
  commitments: InitiativeCommitment[] = [];
  profiles: InitiativeProfile[] = [];
  relationships: InitiativeRelationship[] = [];
  socialEvents: InitiativeSocialEvent[] = [];
  logs: InitiativeLogEntry[] = [];
  marked: Array<{ id: string; at: number }> = [];

  async listCommitments(query: InitiativeCommitmentQuery = {}): Promise<InitiativeCommitment[]> {
    return this.commitments.filter((commitment) => {
      if (query.status && commitment.status !== query.status) return false;
      if (query.guildId && commitment.guildId !== query.guildId) return false;
      if (query.dueAtOrBefore !== undefined) {
        const at = commitment.followUpAt ?? commitment.dueAt;
        if (at === null || at === undefined || at > query.dueAtOrBefore) return false;
      }
      return true;
    });
  }

  async listProfiles(guildId?: string): Promise<InitiativeProfile[]> {
    return this.profiles.filter(
      (profile) => !guildId || !profile.guildId || profile.guildId === guildId,
    );
  }

  async listRelationships(guildId?: string): Promise<InitiativeRelationship[]> {
    return this.relationships.filter(
      (relationship) => !guildId || !relationship.guildId || relationship.guildId === guildId,
    );
  }

  async listSocialEvents(query: InitiativeSocialEventQuery): Promise<InitiativeSocialEvent[]> {
    return this.socialEvents.filter(
      (event) =>
        event.startsAt >= query.from &&
        event.startsAt <= query.to &&
        (!query.guildId || !event.guildId || event.guildId === query.guildId),
    );
  }

  async getLastInitiative(
    userId: string,
    guildId?: string,
  ): Promise<InitiativeLogEntry | null> {
    const entries = this.logs
      .filter(
        (entry) =>
          entry.userId === userId &&
          (!guildId || !entry.guildId || entry.guildId === guildId) &&
          isSent(entry),
      )
      .sort((a, b) => (b.sentAt ?? b.createdAt) - (a.sentAt ?? a.createdAt));
    return entries[0] ?? null;
  }

  async countInitiativesSince(since: number, guildId?: string): Promise<number> {
    return this.logs.filter(
      (entry) =>
        isSent(entry) &&
        entry.createdAt >= since &&
        (!guildId || !entry.guildId || entry.guildId === guildId),
    ).length;
  }

  async listInitiativesSince(since: number, guildId?: string): Promise<InitiativeLogEntry[]> {
    return this.logs.filter(
      (entry) =>
        entry.createdAt >= since && (!guildId || !entry.guildId || entry.guildId === guildId),
    );
  }

  async appendInitiativeLog(entry: InitiativeLogEntry): Promise<void> {
    this.logs.push(entry);
  }

  async hasInitiative(dedupeKey: string): Promise<boolean> {
    return this.logs.some((entry) => entry.dedupeKey === dedupeKey && isSent(entry));
  }

  async markCommitmentFollowedUp(commitmentId: string, at: number): Promise<void> {
    this.marked.push({ id: commitmentId, at });
    const commitment = this.commitments.find((item) => item.id === commitmentId);
    if (commitment) commitment.status = 'done';
  }
}

class FakeSend implements InitiativeSendPort {
  channel: InitiativeOutboundMessage[] = [];
  dm: InitiativeOutboundMessage[] = [];
  failChannel = false;

  async sendMessage(message: InitiativeOutboundMessage): Promise<{ messageId: string }> {
    if (this.failChannel) throw new Error('canal eliminado');
    this.channel.push(message);
    return { messageId: `channel-${this.channel.length}` };
  }

  async sendDm(message: InitiativeOutboundMessage): Promise<{ messageId: string }> {
    this.dm.push(message);
    return { messageId: `dm-${this.dm.length}` };
  }
}

class FakeText implements InitiativeTextPort {
  calls: Array<{ kind: InitiativeKind; context: InitiativeTextContext }> = [];
  fail = false;
  reply?: string;

  async generate(kind: InitiativeKind, context: InitiativeTextContext): Promise<string> {
    this.calls.push({ kind, context });
    if (this.fail) throw new Error('generador caído');
    return this.reply ?? `generado:${kind}`;
  }
}

function makeProfile(overrides: Partial<InitiativeProfile> = {}): InitiativeProfile {
  return {
    userId: 'u1',
    guildId: 'g1',
    displayName: 'Ana',
    timezone: 'UTC',
    dmConsent: true,
    proactiveConsent: true,
    ...overrides,
  };
}

function makeRelationship(
  overrides: Partial<InitiativeRelationship> = {},
): InitiativeRelationship {
  return {
    userId: 'u1',
    guildId: 'g1',
    warmth: 0.8,
    lastInteractionAt: NOW.getTime(),
    ...overrides,
  };
}

function makeCommitment(overrides: Partial<InitiativeCommitment> = {}): InitiativeCommitment {
  return {
    id: 'cm1',
    userId: 'u1',
    guildId: 'g1',
    channelId: 'c1',
    description: 'arreglar la bici',
    dueAt: NOW.getTime() - DAY,
    followUpAt: NOW.getTime() - DAY,
    status: 'open',
    ...overrides,
  };
}

function makeLog(overrides: Partial<InitiativeLogEntry> = {}): InitiativeLogEntry {
  return {
    id: 'log-1',
    dedupeKey: 'log-1',
    kind: 'follow_up',
    reason: 'prueba',
    status: 'sent',
    createdAt: NOW.getTime(),
    sentAt: NOW.getTime(),
    ...overrides,
  };
}

function isSent(entry: InitiativeLogEntry): boolean {
  return entry.status === 'sent' || entry.status === 'planned';
}

function createHarness(
  config: Partial<InitiativeConfig> = {},
  now: Date = NOW,
  isQuiet?: InitiativeIsQuiet,
  canDm?: (userId: string) => boolean,
) {
  const data = new FakeData();
  const send = new FakeSend();
  const text = new FakeText();
  const service = new InitiativeService({
    data,
    send,
    text,
    now: () => now,
    ...(isQuiet ? { isQuiet } : {}),
    ...(canDm ? { canDm } : {}),
    config: defaultInitiativeConfig({
      timezone: 'UTC',
      dmEnabled: true,
      maxPerDay: 3,
      cooldownMs: 0,
      dailyBudget: Number.POSITIVE_INFINITY,
      minScore: 0,
      checkIns: false,
      quietHours: null,
      ...config,
    }),
  });
  return { service, data, send, text, now };
}

describe('InitiativeService: consentimiento y límites', () => {
  it('retoma un compromiso en su canal aunque no haya consentimiento proactivo', async () => {
    const h = createHarness({ maxPerDay: 5, maxPerUserPerDay: 5 });
    h.data.profiles = [makeProfile({ userId: 'u-cold', proactiveConsent: false })];
    h.data.commitments = [
      makeCommitment({ id: 'c-cold', userId: 'u-cold', channelId: 'c-cold' }),
    ];

    const result = await h.service.run();

    expect(result.sent).toHaveLength(1);
    expect(h.send.channel).toHaveLength(1);
    expect(h.send.dm).toHaveLength(0);
  });

  it('si el canal falla, reintenta por DM cuando hay consentimiento', async () => {
    const h = createHarness({ maxPerDay: 5, maxPerUserPerDay: 5 });
    h.data.profiles = [
      makeProfile({ userId: 'u-dm', dmConsent: true, proactiveConsent: false }),
    ];
    h.data.commitments = [
      makeCommitment({ id: 'c-dm', userId: 'u-dm', channelId: 'canal-borrado' }),
    ];
    h.send.failChannel = true;

    const result = await h.service.run();

    expect(result.sent).toHaveLength(1);
    expect(h.send.channel).toHaveLength(0);
    expect(h.send.dm).toHaveLength(1);
  });

  it('no manda DMs sin dmConsent', async () => {
    const h = createHarness({ maxPerDay: 5, maxPerUserPerDay: 5 });
    h.data.profiles = [makeProfile({ userId: 'u-nodm', dmConsent: false, proactiveConsent: true })];
    h.data.commitments = [
      makeCommitment({ id: 'c-nodm', userId: 'u-nodm', channelId: undefined }),
    ];

    const result = await h.service.run();

    expect(result.sent).toHaveLength(0);
    expect(h.send.dm).toHaveLength(0);
  });

  it('no manda DMs si la política de acceso los bloquea', async () => {
    const h = createHarness(
      { checkIns: true, maxPerDay: 3, maxPerUserPerDay: 5 },
      NOW,
      undefined,
      () => false,
    );
    h.data.profiles = [makeProfile({ dmConsent: true, proactiveConsent: true })];
    h.data.relationships = [
      makeRelationship({ warmth: 0.9, lastInteractionAt: NOW.getTime() - 10 * DAY }),
    ];

    const plan = await h.service.plan();
    const result = await h.service.run();

    expect(plan).toHaveLength(0);
    expect(result.sent).toHaveLength(0);
    expect(h.send.dm).toHaveLength(0);
    expect(h.data.logs.filter((entry) => entry.status === 'sent')).toHaveLength(0);
  });

  it('no cae a DM si el canal falla y la política bloquea los DMs', async () => {
    const h = createHarness(
      { maxPerDay: 5, maxPerUserPerDay: 5 },
      NOW,
      undefined,
      () => false,
    );
    h.data.profiles = [
      makeProfile({ userId: 'u-dm', dmConsent: true, proactiveConsent: false }),
    ];
    h.data.commitments = [
      makeCommitment({ id: 'c-dm', userId: 'u-dm', channelId: 'canal-borrado' }),
    ];
    h.send.failChannel = true;

    const result = await h.service.run();

    expect(result.sent).toHaveLength(0);
    expect(result.failed).toHaveLength(1);
    expect(h.send.dm).toHaveLength(0);
    expect(h.data.logs.filter((entry) => entry.status === 'sent')).toHaveLength(0);
  });

  it('registra como omitido un DM bloqueado entre plan y envío, con motivo visible', async () => {
    let calls = 0;
    const h = createHarness(
      { checkIns: true, maxPerDay: 3, maxPerUserPerDay: 5 },
      NOW,
      undefined,
      () => calls++ < 1,
    );
    h.data.profiles = [makeProfile({ dmConsent: true, proactiveConsent: true })];
    h.data.relationships = [
      makeRelationship({ warmth: 0.9, lastInteractionAt: NOW.getTime() - 10 * DAY }),
    ];

    const result = await h.service.run();

    expect(result.sent).toHaveLength(0);
    expect(result.skipped[0]?.reason).toContain('dmPolicy');
    expect(h.send.dm).toHaveLength(0);
    const skipped = h.data.logs.find((entry) => entry.status === 'skipped');
    expect(skipped?.reason).toContain('política de acceso');
    expect(skipped?.payload?.blocked).toBe('dm_policy');
  });

  it('respeta las quiet hours configuradas', async () => {
    const h = createHarness({
      quietHours: { enabled: true, start: '00:00', end: '23:59' },
    });
    h.data.profiles = [makeProfile()];
    h.data.commitments = [makeCommitment()];

    const result = await h.service.run();

    expect(result.sent).toHaveLength(0);
    expect(h.send.channel).toHaveLength(0);
  });

  it('permite inyectar isQuiet', async () => {
    const h = createHarness({}, NOW, () => true);
    h.data.profiles = [makeProfile()];
    h.data.commitments = [makeCommitment()];

    expect(await h.service.plan()).toHaveLength(0);
    expect((await h.service.run()).sent).toHaveLength(0);
  });

  it('no supera el máximo diario', async () => {
    const h = createHarness({
      maxPerDay: 1,
      maxPerUserPerDay: 5,
      maxPerChannelPerDay: 5,
    });
    h.data.profiles = [makeProfile({ userId: 'u1' }), makeProfile({ userId: 'u2' })];
    h.data.commitments = [
      makeCommitment({ id: 'c1', userId: 'u1', channelId: 'c1' }),
      makeCommitment({ id: 'c2', userId: 'u2', channelId: 'c2' }),
    ];

    const plan = await h.service.plan();
    const result = await h.service.run();

    expect(plan).toHaveLength(1);
    expect(result.sent).toHaveLength(1);
    expect(h.send.channel).toHaveLength(1);
  });

  it('respeta el cooldown por usuario en follow-ups recientes', async () => {
    const h = createHarness({
      cooldownMs: 6 * HOUR,
      maxPerDay: 3,
      maxPerUserPerDay: 5,
    });
    h.data.profiles = [makeProfile()];
    h.data.commitments = [makeCommitment()];
    h.data.logs = [
      makeLog({
        userId: 'u1',
        guildId: 'g1',
        dedupeKey: 'initiative-anterior',
        kind: 'greeting',
        createdAt: NOW.getTime() - HOUR / 2,
        sentAt: NOW.getTime() - HOUR / 2,
      }),
    ];

    expect(await h.service.plan()).toHaveLength(0);
    expect((await h.service.run()).sent).toHaveLength(0);
  });

  it('retoma un compromiso aunque el cooldown venga de otra iniciativa', async () => {
    const h = createHarness({
      cooldownMs: 6 * HOUR,
      maxPerDay: 3,
      maxPerUserPerDay: 5,
    });
    h.data.profiles = [makeProfile()];
    h.data.commitments = [makeCommitment()];
    h.data.logs = [
      makeLog({
        userId: 'u1',
        guildId: 'g1',
        dedupeKey: 'initiative-anterior',
        kind: 'greeting',
        createdAt: NOW.getTime() - 2 * HOUR,
        sentAt: NOW.getTime() - 2 * HOUR,
      }),
    ];

    const planned = await h.service.plan();
    expect(planned).toHaveLength(1);
    expect((await h.service.run()).sent).toHaveLength(1);
  });

  it('respeta el presupuesto diario de iniciativa', async () => {
    const h = createHarness({
      maxPerDay: 5,
      maxPerUserPerDay: 5,
      maxPerChannelPerDay: 5,
      dailyBudget: 1,
    });
    h.data.profiles = [makeProfile({ userId: 'u1' }), makeProfile({ userId: 'u2' })];
    h.data.commitments = [
      makeCommitment({ id: 'c1', userId: 'u1', channelId: 'c1' }),
      makeCommitment({ id: 'c2', userId: 'u2', channelId: 'c2' }),
    ];

    expect(await h.service.plan()).toHaveLength(1);
  });
});

describe('InitiativeService: candidatos y orden', () => {
  it('calcula el cumpleaños en la zona horaria del perfil', async () => {
    const now = new Date('2026-12-04T02:00:00Z');
    const h = createHarness({ maxPerDay: 5, maxPerUserPerDay: 5 }, now);
    h.data.profiles = [
      makeProfile({
        userId: 'u-mx',
        timezone: 'America/Mexico_City',
        birthday: '12-03',
        preferredChannelId: 'c-mx',
      }),
      makeProfile({
        userId: 'u-utc',
        timezone: 'UTC',
        birthday: '12-03',
        preferredChannelId: 'c-utc',
      }),
    ];

    const plan = await h.service.plan();
    const result = await h.service.run();

    expect(plan).toHaveLength(1);
    expect(plan[0]?.kind).toBe('birthday');
    expect(plan[0]?.userId).toBe('u-mx');
    expect(result.sent).toHaveLength(1);
    expect(h.send.channel[0]?.channelId).toBe('c-mx');

    const message = h.service.birthdayMessage(makeProfile({ displayName: 'Bea' }));
    expect(message).toContain('Feliz cumpleaños');
    expect(message).toContain('Bea');
    expect(message).not.toMatch(/\b(?:19|20)\d{2}\b/);
  });

  it('genera seguimiento de un compromiso vencido', async () => {
    const h = createHarness({ maxPerDay: 3, maxPerUserPerDay: 5 });
    h.data.profiles = [makeProfile()];
    h.data.commitments = [
      makeCommitment({
        followUpAt: NOW.getTime() - 3 * DAY,
        dueAt: NOW.getTime() - 3 * DAY,
      }),
    ];

    const plan = await h.service.plan();
    const result = await h.service.run();

    expect(plan).toHaveLength(1);
    expect(plan[0]?.kind).toBe('follow_up');
    expect(plan[0]?.reason).toContain('Compromiso vencido');
    expect(result.sent).toHaveLength(1);
    expect(h.text.calls[0]?.kind).toBe('follow_up');
    expect(h.text.calls[0]?.context.commitment?.id).toBe('cm1');
    expect(result.sent[0]?.candidate.fallbackText).toContain('arreglar la bici');
    expect(h.data.marked).toHaveLength(1);
  });

  it('retoma una charla que quedó en «al rato»', async () => {
    const h = createHarness({ maxPerDay: 3, maxPerUserPerDay: 5 });
    h.data.profiles = [makeProfile()];
    h.data.commitments = [
      makeCommitment({
        kind: 'open_loop',
        description: 'Retomar la charla que quedó para más tarde',
        followUpAt: NOW.getTime() - 60_000,
        dueAt: NOW.getTime() - 60_000,
      }),
    ];

    const plan = await h.service.plan();

    expect(plan[0]?.kind).toBe('follow_up');
    expect(plan[0]?.reason).toContain('Charla que quedó pendiente');
    expect(plan[0]?.fallbackText).toContain('seguimos con la charla');
  });

  it('ordena los candidatos por puntuación descendente', async () => {
    const h = createHarness({
      maxPerDay: 5,
      maxPerUserPerDay: 5,
      maxPerChannelPerDay: 5,
      minScore: 0,
    });
    h.data.profiles = [
      makeProfile({
        userId: 'u-bday',
        displayName: 'Bea',
        birthday: '12-04',
        preferredChannelId: 'c-bday',
      }),
      makeProfile({ userId: 'u-follow', displayName: 'Carlos', birthday: null }),
    ];
    h.data.relationships = [
      makeRelationship({ userId: 'u-bday', warmth: 0.5 }),
      makeRelationship({ userId: 'u-follow', warmth: 0.9 }),
    ];
    h.data.commitments = [
      makeCommitment({
        id: 'c-follow',
        userId: 'u-follow',
        channelId: 'c-follow',
        followUpAt: NOW.getTime() - DAY,
        dueAt: NOW.getTime() - DAY,
      }),
    ];

    const plan = await h.service.plan();

    expect(plan.length).toBeGreaterThanOrEqual(2);
    expect(plan[0]?.kind).toBe('birthday');
    for (let index = 0; index < plan.length - 1; index += 1) {
      expect(plan[index]?.score).toBeGreaterThanOrEqual(plan[index + 1]?.score ?? 0);
    }
  });

  it('deduplica por usuario y día', async () => {
    const h = createHarness({
      maxPerDay: 5,
      maxPerUserPerDay: 1,
      maxPerChannelPerDay: 5,
    });
    h.data.profiles = [makeProfile()];
    h.data.commitments = [
      makeCommitment({ id: 'c1', description: 'una cosa' }),
      makeCommitment({ id: 'c2', description: 'otra cosa' }),
    ];

    expect(await h.service.plan()).toHaveLength(1);
  });

  it('es idempotente y no repite una iniciativa ya registrada', async () => {
    const h = createHarness({ maxPerDay: 5, maxPerUserPerDay: 5 });
    h.data.profiles = [makeProfile({ birthday: '12-04', preferredChannelId: 'c-bday' })];

    const first = await h.service.run();
    const second = await h.service.run();

    expect(first.sent).toHaveLength(1);
    expect(second.sent).toHaveLength(0);
    expect(h.send.channel).toHaveLength(1);
  });

  it('hace check-in solo a relaciones cálidas con consentimiento', async () => {
    const h = createHarness({
      checkIns: true,
      maxPerDay: 3,
      maxPerUserPerDay: 5,
    });
    h.data.profiles = [makeProfile({ dmConsent: true, proactiveConsent: true })];
    h.data.relationships = [
      makeRelationship({
        warmth: 0.9,
        lastInteractionAt: NOW.getTime() - 10 * DAY,
      }),
    ];

    const plan = await h.service.plan();
    const result = await h.service.run();

    expect(plan).toHaveLength(1);
    expect(plan[0]?.kind).toBe('check_in');
    expect(plan[0]?.delivery).toBe('dm');
    expect(result.sent).toHaveLength(1);
    expect(h.send.dm).toHaveLength(1);
    expect(h.send.channel).toHaveLength(0);
  });

  it('no repite el check-in del mismo episodio en días posteriores', async () => {
    const h = createHarness({
      checkIns: true,
      maxPerDay: 3,
      maxPerUserPerDay: 5,
    });
    h.data.profiles = [makeProfile()];
    h.data.relationships = [
      makeRelationship({
        warmth: 0.9,
        lastInteractionAt: NOW.getTime() - 10 * DAY,
      }),
    ];

    const first = await h.service.run();
    expect(first.sent).toHaveLength(1);

    const later = new InitiativeService({
      data: h.data,
      send: h.send,
      text: h.text,
      now: () => new Date(NOW.getTime() + 2 * DAY),
      config: defaultInitiativeConfig({
        timezone: 'UTC',
        dmEnabled: true,
        maxPerDay: 3,
        cooldownMs: 0,
        dailyBudget: Number.POSITIVE_INFINITY,
        minScore: 0,
        checkIns: true,
        quietHours: null,
      }),
    });
    const second = await later.run();

    expect(second.sent).toHaveLength(0);
    expect(h.send.dm).toHaveLength(1);
  });

  it('anuncia un evento programado', async () => {
    const h = createHarness({ events: true, maxPerDay: 3 });
    h.data.socialEvents = [
      {
        key: 'event-1',
        kind: 'scheduled_event',
        guildId: 'g1',
        channelId: 'c-events',
        title: 'Noche de juegos',
        description: 'Trae tu juego favorito',
        startsAt: NOW.getTime() + 3 * HOUR,
      },
    ];
    h.text.fail = true;

    const result = await h.service.run();

    expect(result.sent).toHaveLength(1);
    expect(result.sent[0]?.candidate.kind).toBe('event');
    expect(h.send.channel[0]?.text).toContain('Noche de juegos');
  });

  it('solo saluda si el saludo está configurado y según la hora', async () => {
    const morning = new Date('2026-12-04T08:00:00Z');
    const h = createHarness(
      { greetings: true, greetingChannelId: 'c-general', maxPerDay: 3 },
      morning,
    );

    const plan = await h.service.plan();
    expect(plan).toHaveLength(1);
    expect(plan[0]?.kind).toBe('greeting');
    expect(plan[0]?.fallbackText).toContain('Buenos días');

    const disabled = createHarness({ greetings: false }, morning);
    expect(await disabled.service.plan()).toHaveLength(0);
  });
});

describe('InitiativeService: cumpleaños', () => {
  it('respeta la zona horaria del servidor cuando el perfil no la tiene', async () => {
    const now = new Date('2026-12-04T02:00:00Z');
    const h = createHarness(
      { timezone: 'America/Mexico_City', maxPerDay: 5, maxPerUserPerDay: 5 },
      now,
    );
    h.data.profiles = [
      makeProfile({
        birthday: '12-03',
        timezone: null,
        preferredChannelId: 'c-bday',
      }),
    ];

    const plan = await h.service.plan();
    expect(plan).toHaveLength(1);
    expect(plan[0]?.kind).toBe('birthday');
  });

  it('no felicita dos veces el mismo año', async () => {
    const h = createHarness({ maxPerDay: 5, maxPerUserPerDay: 5 });
    h.data.profiles = [
      makeProfile({ birthday: '12-04', preferredChannelId: 'c-bday' }),
    ];

    const first = await h.service.run();
    expect(first.sent).toHaveLength(1);
    expect(first.sent[0]?.candidate.dedupeKey).toContain('2026');

    const later = new InitiativeService({
      data: h.data,
      send: h.send,
      text: h.text,
      now: () => new Date(NOW.getTime() + 2 * HOUR),
      config: defaultInitiativeConfig({
        timezone: 'UTC',
        dmEnabled: true,
        maxPerDay: 3,
        cooldownMs: 0,
        dailyBudget: Number.POSITIVE_INFINITY,
        minScore: 0,
        checkIns: false,
        quietHours: null,
      }),
    });
    const second = await later.run();

    expect(second.sent).toHaveLength(0);
    expect(h.send.channel).toHaveLength(1);
  });

  it('celebra el 29 de febrero el 28 en años no bisiestos', async () => {
    const nonLeap = new Date('2027-02-28T12:00:00Z');
    const h = createHarness({ maxPerDay: 5, maxPerUserPerDay: 5 }, nonLeap);
    h.data.profiles = [
      makeProfile({ birthday: '02-29', timezone: 'UTC', preferredChannelId: 'c-bday' }),
    ];

    expect((await h.service.plan()).map((candidate) => candidate.kind)).toEqual(['birthday']);
  });

  it('en año bisiesto espera al 29 y no felicita el 28', async () => {
    const leap = new Date('2028-02-29T12:00:00Z');
    const h = createHarness({ maxPerDay: 5, maxPerUserPerDay: 5 }, leap);
    h.data.profiles = [
      makeProfile({ birthday: '02-29', timezone: 'UTC', preferredChannelId: 'c-bday' }),
    ];

    expect((await h.service.plan()).map((candidate) => candidate.kind)).toEqual(['birthday']);

    const dayBefore = createHarness(
      { maxPerDay: 5, maxPerUserPerDay: 5 },
      new Date('2028-02-28T12:00:00Z'),
    );
    dayBefore.data.profiles = [
      makeProfile({ birthday: '02-29', timezone: 'UTC', preferredChannelId: 'c-bday' }),
    ];
    expect(await dayBefore.service.plan()).toHaveLength(0);
  });

  it('no felicita a quien desactivó el consentimiento proactivo', async () => {
    const h = createHarness({ maxPerDay: 5, maxPerUserPerDay: 5 });
    h.data.profiles = [
      makeProfile({
        birthday: '12-04',
        proactiveConsent: false,
        preferredChannelId: 'c-bday',
      }),
    ];

    expect(await h.service.plan()).toHaveLength(0);
  });
});

describe('InitiativeService: generador y bienvenida', () => {
  it('usa la plantilla breve si el generador falla', async () => {
    const h = createHarness({ maxPerDay: 3, maxPerUserPerDay: 5 });
    h.data.profiles = [makeProfile()];
    h.data.commitments = [makeCommitment()];
    h.text.fail = true;

    const result = await h.service.run();

    expect(result.sent).toHaveLength(1);
    expect(result.sent[0]?.fallback).toBe(true);
    expect(h.send.channel[0]?.text).toContain('arreglar la bici');
    expect(h.send.channel[0]?.text).toContain('Sin prisa');
  });

  it('descarta texto manipulador del generador y usa la plantilla', async () => {
    const h = createHarness({ maxPerDay: 3, maxPerUserPerDay: 5 });
    h.data.profiles = [makeProfile()];
    h.data.commitments = [makeCommitment()];
    h.text.reply = 'No me ignores, necesito que me respondas ahora.';

    const result = await h.service.run();

    expect(result.sent).toHaveLength(1);
    expect(result.sent[0]?.fallback).toBe(true);
    expect(h.send.channel[0]?.text).not.toContain('No me ignores');
    expect(h.send.channel[0]?.text).toContain('Sin prisa');
  });

  it('personaliza la bienvenida y no inventa datos', async () => {
    const h = createHarness({
      welcome: true,
      welcomeChannelId: 'c-welcome',
      maxPerUserPerDay: 5,
    });
    const member = {
      userId: '123456789012345678',
      guildId: 'g1',
      displayName: 'Ana',
    };
    h.data.socialEvents = [
      {
        key: 'join-1',
        kind: 'member_join',
        guildId: 'g1',
        channelId: 'c-welcome',
        userId: member.userId,
        displayName: member.displayName,
        startsAt: NOW.getTime() - 5 * 60_000,
      },
    ];
    h.text.fail = true;

    const result = await h.service.run();

    expect(result.sent).toHaveLength(1);
    expect(result.sent[0]?.candidate.kind).toBe('welcome');
    expect(h.send.channel[0]?.text).toContain('Ana');
    expect(h.send.channel[0]?.text).toContain('Bienvenido/a');
    expect(h.send.channel[0]?.text).not.toContain('undefined');

    const pure = h.service.welcomeMessage(member);
    expect(pure).toContain('Ana');
    expect(pure).toContain('Bienvenido/a');
    expect(pure).not.toContain('undefined');
  });
});
