/**
 * Herramientas de "vida": vínculos, opiniones, ánimo, diario personal y
 * actividades de comunidad. La lógica vive aquí y `AgentService` solo valida
 * argumentos y permisos antes de delegar.
 *
 * Las implementaciones de opiniones, emociones y diario se inyectan como
 * puertos estructurales para no acoplar el agente a un módulo concreto.
 */
import type { Activity, ActivityKind, ActivityService } from '../community/activities.js';
import { ACTIVITY_KINDS } from '../community/activities.js';
import type { Bond, BondKind, BondMemory } from '../memory/bonds.js';
import { BOND_KINDS } from '../memory/bonds.js';
import { truncate } from '../util/text.js';

export interface LifeRead {
  kind: 'read';
  value: Record<string, unknown>;
}

export interface LifeWrite {
  kind: 'write';
  sent: false;
  ok: boolean;
  result?: unknown;
  error?: string;
}

// ------------------------------------------------------------------- puertos

export interface OpinionPort {
  get(
    topic: string,
    guildId?: string,
  ): {
    topic: string;
    stance: string;
    reason?: string;
    confidence: number;
    previousStance?: string;
  } | null;
  list(options?: {
    guildId?: string;
    limit?: number;
  }): Array<{ id: string; topic: string; stance: string; reason?: string; confidence: number }>;
  set(input: {
    topic: string;
    stance: string;
    reason?: string;
    confidence?: number;
    guildId?: string;
  }): { opinion: { id: string; topic: string; stance: string }; changed: boolean };
}

export interface EmotionPort {
  get(scope?: string): { valence: number; arousal: number; label: string; cause?: string };
  apply(event: {
    scope?: string;
    valenceDelta: number;
    arousalDelta?: number;
    cause?: string;
  }): { valence: number; arousal: number; label: string };
}

export interface LifeJournalPort {
  record(input: {
    kind: string;
    summary: string;
    detail?: string;
    guildId?: string;
  }): unknown;
  today(options?: { guildId?: string; limit?: number }): Array<{ kind: string; summary: string }>;
}

/** Valores que acepta el diario real; cualquier otro es un error de contrato. */
export const LIFE_EVENT_KINDS = [
  'conversation',
  'music',
  'drawing',
  'game',
  'voice',
  'discovery',
  'interest',
  'milestone',
] as const;

export type LifeEventKind = (typeof LIFE_EVENT_KINDS)[number];

// ------------------------------------------------------------------ vínculos

export function bondKind(value: unknown): BondKind | undefined {
  return typeof value === 'string' && BOND_KINDS.includes(value as BondKind)
    ? (value as BondKind)
    : undefined;
}

export function rememberBond(input: {
  bonds: BondMemory;
  guildId?: string;
  userId?: string;
  participants?: string[];
  kind?: string;
  title?: string;
  detail?: string;
  channelId?: string;
  sourceMessageId?: string;
  now?: number;
}): LifeWrite {
  const kind = bondKind(input.kind);
  if (!kind) return { kind: 'write', sent: false, ok: false, error: 'kind de vínculo inválido' };
  const title = input.title?.trim();
  if (!title) return { kind: 'write', sent: false, ok: false, error: 'falta title' };

  const bond = input.bonds.add(
    {
      guildId: input.guildId ?? '',
      ...(input.userId ? { userId: input.userId } : {}),
      kind,
      title,
      ...(input.detail ? { detail: input.detail } : {}),
      ...(input.participants && input.participants.length > 0
        ? { participants: input.participants }
        : {}),
      ...(input.channelId ? { channelId: input.channelId } : {}),
      ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
    },
    input.now,
  );
  if (!bond) {
    return {
      kind: 'write',
      sent: false,
      ok: false,
      error: 'no se guardó: falta consentimiento o los datos no son válidos',
    };
  }
  return {
    kind: 'write',
    sent: false,
    ok: true,
    result: {
      id: bond.id,
      kind: bond.kind,
      title: bond.title,
      guildId: bond.guildId || null,
      userId: bond.userId ?? null,
      participants: bond.participants,
    },
  };
}

export function recallBonds(input: {
  bonds: BondMemory;
  guildId?: string;
  userId?: string;
  query?: string;
  limit?: number;
  now?: number;
}): LifeRead {
  const bonds = input.bonds.relevant(
    {
      guildId: input.guildId ?? '',
      ...(input.userId ? { userId: input.userId } : {}),
      ...(input.query ? { text: input.query } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
    },
    input.now,
  );
  return {
    kind: 'read',
    value: {
      bonds: bonds.map((bond) => ({
        id: bond.id,
        kind: bond.kind,
        title: bond.title,
        detail: bond.detail ? truncate(bond.detail, 240) : null,
        participants: bond.participants,
        strength: Number(bond.strength.toFixed(2)),
      })),
      ...(bonds.length === 0 ? { hint: 'No hay vínculos relevantes para este momento.' } : {}),
    },
  };
}

export function forgetBond(input: {
  bonds: BondMemory;
  bondId?: string;
  guildId?: string;
  userId?: string;
  isAdmin: boolean;
  now?: number;
}): LifeWrite {
  const bondId = tokenId(input.bondId, 'bond');
  if (!bondId) return { kind: 'write', sent: false, ok: false, error: 'bondId inválido' };

  const bond = input.bonds.get(bondId);
  if (!bond) return { kind: 'write', sent: false, ok: false, error: 'vínculo no encontrado' };

  const scope = input.guildId ?? '';
  if (bond.guildId !== scope) {
    return {
      kind: 'write',
      sent: false,
      ok: false,
      error: 'ese vínculo no pertenece al contexto actual',
    };
  }

  const owner = Boolean(input.userId && bond.userId === input.userId);
  const participant = Boolean(input.userId && bond.participants.includes(input.userId));
  if (!input.isAdmin && !owner && !participant) {
    return {
      kind: 'write',
      sent: false,
      ok: false,
      error: 'solo puede borrarlo quien participa en él o un admin',
    };
  }

  if (!input.bonds.remove(bondId)) {
    return { kind: 'write', sent: false, ok: false, error: 'no se pudo borrar el vínculo' };
  }
  return {
    kind: 'write',
    sent: false,
    ok: true,
    result: { bondId, title: bond.title, forgotten: true },
  };
}

// ------------------------------------------------------------------ opiniones

export function getOpinion(input: {
  opinions: OpinionPort;
  topic?: string;
  guildId?: string;
}): LifeRead {
  const topic = input.topic?.trim();
  if (!topic) return { kind: 'read', value: { error: 'falta topic' } };
  try {
    const opinion = input.opinions.get(truncate(topic, 120), input.guildId ?? '');
    return {
      kind: 'read',
      value: { found: opinion !== null, opinion: opinion ?? null },
    };
  } catch (error) {
    return { kind: 'read', value: { error: message(error) } };
  }
}

export function setOpinion(input: {
  opinions: OpinionPort;
  topic?: string;
  stance?: string;
  reason?: string;
  confidence?: number;
  guildId?: string;
}): LifeWrite {
  const topic = input.topic?.trim();
  const stance = input.stance?.trim();
  if (!topic) return { kind: 'write', sent: false, ok: false, error: 'falta topic' };
  if (!stance) return { kind: 'write', sent: false, ok: false, error: 'falta stance' };
  try {
    const result = input.opinions.set({
      topic: truncate(topic, 120),
      stance: truncate(stance, 280),
      ...(input.reason ? { reason: truncate(input.reason, 400) } : {}),
      ...(input.confidence !== undefined && Number.isFinite(input.confidence)
        ? { confidence: Math.min(1, Math.max(0, input.confidence)) }
        : {}),
      guildId: input.guildId ?? '',
    });
    return {
      kind: 'write',
      sent: false,
      ok: true,
      result: { opinion: result.opinion, changed: result.changed },
    };
  } catch (error) {
    return { kind: 'write', sent: false, ok: false, error: message(error) };
  }
}

// --------------------------------------------------------------------- ánimo

export function getMood(input: { emotions: EmotionPort; scope?: string }): LifeRead {
  try {
    return { kind: 'read', value: { mood: input.emotions.get(input.scope ?? '') } };
  } catch (error) {
    return { kind: 'read', value: { error: message(error) } };
  }
}

// -------------------------------------------------------------------- diario

export function noteLifeEvent(input: {
  life: LifeJournalPort;
  kind?: string;
  summary?: string;
  detail?: string;
  guildId?: string;
}): LifeWrite {
  if (!input.guildId) {
    return { kind: 'write', sent: false, ok: false, error: 'no se registra lo de un MD' };
  }
  const kind = input.kind?.trim();
  const summary = input.summary?.trim();
  if (!kind) return { kind: 'write', sent: false, ok: false, error: 'falta kind' };
  if (!LIFE_EVENT_KINDS.includes(kind as LifeEventKind)) {
    return {
      kind: 'write',
      sent: false,
      ok: false,
      error: `kind inválido: usa ${LIFE_EVENT_KINDS.join(', ')}`,
    };
  }
  if (!summary) return { kind: 'write', sent: false, ok: false, error: 'falta summary' };
  try {
    const record = input.life.record({
      kind,
      summary: truncate(summary, 400),
      ...(input.detail ? { detail: truncate(input.detail, 1_000) } : {}),
      guildId: input.guildId,
    });
    return { kind: 'write', sent: false, ok: true, result: record ?? { saved: true } };
  } catch (error) {
    return { kind: 'write', sent: false, ok: false, error: message(error) };
  }
}

// --------------------------------------------------------------- actividades

export function activityKind(value: unknown): ActivityKind | undefined {
  return typeof value === 'string' && ACTIVITY_KINDS.includes(value as ActivityKind)
    ? (value as ActivityKind)
    : undefined;
}

export function startActivity(input: {
  activities: ActivityService;
  guildId?: string;
  channelId?: string;
  kind?: string;
  title?: string;
  state?: Record<string, unknown>;
  closesAt?: number;
  startedBy?: string;
  now?: number;
}): LifeWrite {
  if (!input.guildId) {
    return { kind: 'write', sent: false, ok: false, error: 'solo funciona en servidores' };
  }
  if (!input.channelId) {
    return { kind: 'write', sent: false, ok: false, error: 'falta channelId' };
  }
  const kind = activityKind(input.kind);
  if (!kind) return { kind: 'write', sent: false, ok: false, error: 'kind de actividad inválido' };
  const title = input.title?.trim();
  if (!title) return { kind: 'write', sent: false, ok: false, error: 'falta title' };
  try {
    const activity = input.activities.start(
      {
        guildId: input.guildId,
        channelId: input.channelId,
        kind,
        title,
        ...(input.state ? { state: input.state } : {}),
        ...(input.startedBy ? { startedBy: input.startedBy } : {}),
        ...(input.closesAt !== undefined ? { closesAt: input.closesAt } : {}),
      },
      input.now,
    );
    return { kind: 'write', sent: false, ok: true, result: activitySummary(activity) };
  } catch (error) {
    return { kind: 'write', sent: false, ok: false, error: message(error) };
  }
}

export function updateActivity(input: {
  activities: ActivityService;
  activityId?: string;
  guildId?: string;
  userId?: string;
  /** Quien ejecuta la acción; para cambios, debe ser quien la inició o un admin. */
  actorId?: string;
  admin?: boolean;
  title?: string;
  state?: Record<string, unknown>;
  closesAt?: number | null;
  join?: boolean;
  scoreDelta?: number;
  now?: number;
}): LifeWrite {
  if (!input.guildId) {
    return { kind: 'write', sent: false, ok: false, error: 'solo funciona en servidores' };
  }
  const activityId = tokenId(input.activityId, 'activity');
  if (!activityId) {
    return { kind: 'write', sent: false, ok: false, error: 'activityId inválido' };
  }
  const current = input.activities.get(activityId);
  if (!current || current.guildId !== input.guildId) {
    return { kind: 'write', sent: false, ok: false, error: 'actividad no encontrada en este servidor' };
  }
  const hasPatch =
    input.title !== undefined || input.state !== undefined || input.closesAt !== undefined;
  // Cambiar título, estado o cierre es de quien la inició o de un admin.
  const actorId = input.actorId ?? input.userId;
  const owns = !current.startedBy || (Boolean(actorId) && current.startedBy === actorId);
  if (hasPatch && !owns && input.admin !== true) {
    return {
      kind: 'write',
      sent: false,
      ok: false,
      error: 'solo quien inició la actividad (o un admin) puede cambiarla',
    };
  }

  let updated: Activity | null = current;
  let joined = false;
  let scored = false;

  if (input.join) {
    if (!input.userId) {
      return { kind: 'write', sent: false, ok: false, error: 'falta userId para unirse' };
    }
    const next = input.activities.join(activityId, input.userId, input.now);
    if (!next) {
      return {
        kind: 'write',
        sent: false,
        ok: false,
        error: 'la actividad está cerrada o ya venció',
      };
    }
    updated = next;
    joined = true;
  }

  if (input.scoreDelta !== undefined) {
    if (!input.userId) {
      return { kind: 'write', sent: false, ok: false, error: 'falta userId para puntuar' };
    }
    const next = input.activities.score(activityId, input.userId, input.scoreDelta, input.now);
    if (!next) {
      return {
        kind: 'write',
        sent: false,
        ok: false,
        error: 'la actividad está cerrada o ya venció',
      };
    }
    updated = next;
    scored = true;
  }

  if (hasPatch) {
    updated =
      input.activities.update(
        activityId,
        {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.state !== undefined ? { state: input.state } : {}),
          ...(input.closesAt !== undefined ? { closesAt: input.closesAt } : {}),
        },
        input.now,
      ) ?? updated;
  }

  if (!joined && !scored && !hasPatch) {
    return { kind: 'write', sent: false, ok: false, error: 'no hay cambios para la actividad' };
  }
  if (!updated) {
    return {
      kind: 'write',
      sent: false,
      ok: false,
      error: 'la actividad está cerrada o ya venció',
    };
  }
  return {
    kind: 'write',
    sent: false,
    ok: true,
    result: { ...activitySummary(updated), joined, scored },
  };
}

export function listActivities(input: {
  activities: ActivityService;
  guildId?: string;
  channelId?: string;
  limit?: number;
  now?: number;
}): LifeRead {
  if (!input.guildId) {
    return { kind: 'read', value: { error: 'solo funciona en servidores' } };
  }
  const activities = input.activities.listOpen(
    {
      guildId: input.guildId,
      ...(input.channelId ? { channelId: input.channelId } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
    },
    input.now,
  );
  return {
    kind: 'read',
    value: {
      activities: activities.map(activitySummary),
      ...(activities.length === 0 ? { hint: 'No hay actividades abiertas.' } : {}),
    },
  };
}

export function closeActivity(input: {
  activities: ActivityService;
  activityId?: string;
  guildId?: string;
  /** Quien cierra: debe ser quien la inició o un admin. */
  actorId?: string;
  admin?: boolean;
  now?: number;
}): LifeWrite {
  if (!input.guildId) {
    return { kind: 'write', sent: false, ok: false, error: 'solo funciona en servidores' };
  }
  const activityId = tokenId(input.activityId, 'activity');
  if (!activityId) {
    return { kind: 'write', sent: false, ok: false, error: 'activityId inválido' };
  }
  const current = input.activities.get(activityId);
  if (!current || current.guildId !== input.guildId) {
    return { kind: 'write', sent: false, ok: false, error: 'actividad no encontrada en este servidor' };
  }
  const owns =
    !current.startedBy || (Boolean(input.actorId) && current.startedBy === input.actorId);
  if (!owns && input.admin !== true) {
    return {
      kind: 'write',
      sent: false,
      ok: false,
      error: 'solo quien inició la actividad (o un admin) puede cerrarla',
    };
  }
  const closed = input.activities.close(activityId, input.now);
  if (!closed) {
    return { kind: 'write', sent: false, ok: false, error: 'no se pudo cerrar la actividad' };
  }
  return {
    kind: 'write',
    sent: false,
    ok: true,
    result: { ...activitySummary(closed), closed: true },
  };
}

function activitySummary(activity: Activity): Record<string, unknown> {
  return {
    id: activity.id,
    kind: activity.kind,
    title: activity.title,
    status: activity.status,
    channelId: activity.channelId,
    participants: Array.isArray(activity.state.participants)
      ? activity.state.participants
      : [],
    scores: activity.state.scores ?? {},
    closesAt: activity.closesAt ? new Date(activity.closesAt).toISOString() : null,
  };
}

function tokenId(value: unknown, prefix: string): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value.trim();
  if (!clean || clean.length > 100) return undefined;
  const pattern = new RegExp(`^${prefix}_[A-Za-z0-9-]+$`);
  return pattern.test(clean) ? clean : undefined;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'error inesperado';
}

/** Reexporta el tipo Bond para consumidores que solo importan lifeTools. */
export type { Bond };
