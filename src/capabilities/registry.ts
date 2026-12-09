import type { Db } from '../memory/db.js';
import type { Logger } from '../logger.js';
import type { MemoryStore } from '../memory/store.js';
import type { Metrics } from '../observability/metrics.js';
import { newId } from '../util/ids.js';
import {
  parseManifest,
  permissionCategories,
  validateInput,
  validateOutput,
  type CapabilityManifest,
  type CapabilityPermission,
  type CapabilityRecord,
  type CapabilityStatus,
} from './manifest.js';
import { runSandboxed } from './sandbox.js';

export type ActorRole = 'owner' | 'admin' | 'viewer' | 'bot' | 'system';

export interface CapabilityRegistryOptions {
  /**
   * Permisos que el registro autoriza a declarar a capacidades de sandbox.
   * Por defecto no se autoriza ninguno: el sandbox solo ejecuta computo puro.
   * Un permiso autorizado aqui sigue sin conceder acceso fisico por si mismo;
   * documenta que el operador acepta el riesgo y que existe un adaptador que
   * lo aplica fuera del sandbox.
   */
  sandboxPermissions?: readonly CapabilityPermission[];
}

/** El sandbox base no concede permisos de red, filesystem, env ni procesos. */
export const DEFAULT_SANDBOX_PERMISSIONS: readonly CapabilityPermission[] = Object.freeze([]);

export interface CapabilityContext {
  actor: string;
  role: ActorRole;
  userId?: string;
  channelId?: string;
  guildId?: string;
  ip?: string;
}

export interface CapabilityProposal {
  id: string;
  capabilityId: string;
  manifest: CapabilityManifest;
  code?: string;
  status: 'proposed' | 'approved' | 'rejected';
  proposedBy?: string;
  createdAt: number;
  reviewedBy?: string;
  reviewedAt?: number;
}

export interface BuiltinCapability {
  manifest: CapabilityManifest;
  execute: (input: Record<string, unknown>, context: CapabilityContext) => Promise<unknown>;
}

interface CapabilityRow {
  id: string;
  manifest: string;
  code: string | null;
  status: string;
  version: number;
  proposed_by: string | null;
  approved_by: string | null;
  created_at: number;
  updated_at: number;
}

interface ProposalRow {
  id: string;
  capability_id: string;
  manifest: string;
  code: string | null;
  status: string;
  proposed_by: string | null;
  created_at: number;
  reviewed_by: string | null;
  reviewed_at: number | null;
}

interface VersionRow {
  id: string;
  capability_id: string;
  version: number;
  manifest: string;
  code: string | null;
  status: string;
  created_at: number;
}

export class CapabilityRegistry {
  private readonly builtins = new Map<string, BuiltinCapability>();
  private readonly sandboxPermissions: ReadonlySet<CapabilityPermission>;

  constructor(
    private readonly db: Db,
    private readonly memory: MemoryStore,
    private readonly logger: Logger,
    private readonly metrics?: Metrics,
    options: CapabilityRegistryOptions = {},
  ) {
    this.sandboxPermissions = new Set(options.sandboxPermissions ?? DEFAULT_SANDBOX_PERMISSIONS);
  }

  /**
   * Verifica que una capacidad de sandbox no declare permisos fuera de la
   * allowlist del registro. Los builtins son de confianza y no pasan por aqui.
   */
  private assertSandboxPermissions(manifest: CapabilityManifest): void {
    if (manifest.runtime !== 'sandbox') return;
    const denied = manifest.permissions.filter((permission) => !this.sandboxPermissions.has(permission));
    if (denied.length === 0) return;
    const categories = [...new Set(denied.map((permission) => permissionCategories[permission]))];
    const allowed = [...this.sandboxPermissions];
    throw new Error(
      `Permisos no autorizados para "${manifest.id}": ${denied.join(', ')} ` +
        `(categorias: ${categories.join(', ')}). ` +
        `El registro solo autoriza: ${allowed.length > 0 ? allowed.join(', ') : 'ninguno'}`,
    );
  }

  /** Capacidades de confianza que vienen con el bot. */
  registerBuiltin(capability: BuiltinCapability): void {
    const manifest = parseManifest({ ...capability.manifest, runtime: 'builtin' });
    this.builtins.set(manifest.id, { manifest, execute: capability.execute });
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO capabilities(id, manifest, code, status, version, proposed_by, approved_by, created_at, updated_at)
         VALUES (?, ?, NULL, 'enabled', 1, 'system', 'system', ?, ?)
         ON CONFLICT(id) DO UPDATE SET manifest = excluded.manifest, status = 'enabled', updated_at = excluded.updated_at`,
      )
      .run(manifest.id, JSON.stringify(manifest), now, now);
    this.db
      .prepare(
        `INSERT INTO capability_versions(id, capability_id, version, manifest, code, status, created_at)
         VALUES (?, ?, 1, ?, NULL, 'enabled', ?)
         ON CONFLICT(capability_id, version) DO UPDATE SET manifest = excluded.manifest, status = 'enabled'`,
      )
      .run(newId('capv'), manifest.id, JSON.stringify(manifest), now);
  }

  propose(rawManifest: unknown, actor: CapabilityContext): CapabilityProposal {
    const manifest = parseManifest(rawManifest);
    if (manifest.runtime === 'builtin' || this.builtins.has(manifest.id)) {
      throw new Error('Las capacidades builtin solo las registra el operador del bot');
    }
    if (!manifest.code || manifest.code.trim().length === 0) {
      throw new Error('Una capacidad nueva necesita code para ejecutarse en el sandbox');
    }
    if (manifest.permissions.includes('secrets:read')) {
      throw new Error('secrets:read no se puede aprobar desde una propuesta automatica');
    }
    const id = newId('prop');
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO capability_proposals(id, capability_id, manifest, code, status, proposed_by, created_at)
         VALUES (?, ?, ?, ?, 'proposed', ?, ?)`,
      )
      .run(id, manifest.id, JSON.stringify(manifest), manifest.code, actor.actor, now);
    this.memory.audit({
      actor: actor.actor,
      action: 'capability.propose',
      target: manifest.id,
      detail: { proposalId: id, risk: manifest.risk, permissions: manifest.permissions },
      ip: actor.ip,
    });
    this.metrics?.counter('karakord_capability_proposals_total', { risk: manifest.risk });
    this.logger.info({ proposalId: id, capabilityId: manifest.id, actor: actor.actor }, 'Capacidad propuesta');
    return this.getProposal(id) as CapabilityProposal;
  }

  approve(proposalId: string, actor: CapabilityContext): CapabilityRecord {
    requireAdmin(actor);
    const proposal = this.getProposal(proposalId);
    if (!proposal) throw new Error('Propuesta no encontrada');
    if (proposal.status !== 'proposed') throw new Error('La propuesta ya fue revisada');
    const manifest = proposal.manifest;
    this.assertSandboxPermissions(manifest);
    if (manifest.risk === 'dangerous' && actor.role !== 'owner' && actor.role !== 'system') {
      throw new Error('Solo el owner puede aprobar capacidades peligrosas');
    }
    const now = Date.now();
    const existing = this.get(manifest.id);
    const version = (existing?.version ?? 0) + 1;

    this.db.transaction(() => {
      if (existing) {
        this.db
          .prepare(
            `INSERT INTO capability_versions(id, capability_id, version, manifest, code, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(capability_id, version) DO NOTHING`,
          )
          .run(
            newId('capv'),
            existing.id,
            existing.version,
            JSON.stringify(existing.manifest),
            existing.code ?? null,
            existing.status,
            now,
          );
      }
      this.db
        .prepare(
          `INSERT INTO capabilities(id, manifest, code, status, version, proposed_by, approved_by, created_at, updated_at)
           VALUES (?, ?, ?, 'enabled', ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET manifest = excluded.manifest, code = excluded.code,
             status = 'enabled', version = excluded.version, approved_by = excluded.approved_by,
             updated_at = excluded.updated_at`,
        )
        .run(
          manifest.id,
          JSON.stringify(manifest),
          proposal.code ?? null,
          version,
          proposal.proposedBy ?? null,
          actor.actor,
          existing?.createdAt ?? now,
          now,
        );
      this.db
        .prepare(
          `INSERT INTO capability_versions(id, capability_id, version, manifest, code, status, created_at)
           VALUES (?, ?, ?, ?, ?, 'enabled', ?)
           ON CONFLICT(capability_id, version) DO UPDATE SET manifest = excluded.manifest, code = excluded.code, status = 'enabled'`,
        )
        .run(newId('capv'), manifest.id, version, JSON.stringify(manifest), proposal.code ?? null, now);
      this.db
        .prepare(
          "UPDATE capability_proposals SET status = 'approved', reviewed_by = ?, reviewed_at = ? WHERE id = ?",
        )
        .run(actor.actor, now, proposalId);
    });

    this.memory.audit({
      actor: actor.actor,
      action: 'capability.approve',
      target: manifest.id,
      detail: { proposalId, version, risk: manifest.risk },
      ip: actor.ip,
    });
    this.metrics?.counter('karakord_capability_approvals_total', { risk: manifest.risk });
    return this.get(manifest.id) as CapabilityRecord;
  }

  reject(proposalId: string, actor: CapabilityContext): void {
    requireAdmin(actor);
    const result = this.db
      .prepare(
        "UPDATE capability_proposals SET status = 'rejected', reviewed_by = ?, reviewed_at = ? WHERE id = ? AND status = 'proposed'",
      )
      .run(actor.actor, Date.now(), proposalId);
    if (result.changes === 0) throw new Error('Propuesta no encontrada o ya revisada');
    this.memory.audit({ actor: actor.actor, action: 'capability.reject', target: proposalId, ip: actor.ip });
  }

  setEnabled(id: string, enabled: boolean, actor: CapabilityContext): CapabilityRecord {
    requireAdmin(actor);
    const record = this.get(id);
    if (!record) throw new Error('Capacidad no encontrada');
    if (enabled) this.assertSandboxPermissions(record.manifest);
    if (record.manifest.risk === 'dangerous' && actor.role !== 'owner' && actor.role !== 'system') {
      throw new Error('Solo el owner puede tocar capacidades peligrosas');
    }
    this.db
      .prepare('UPDATE capabilities SET status = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 'enabled' : 'disabled', Date.now(), id);
    this.memory.audit({
      actor: actor.actor,
      action: enabled ? 'capability.enable' : 'capability.disable',
      target: id,
      ip: actor.ip,
    });
    return this.get(id) as CapabilityRecord;
  }

  rollback(id: string, actor: CapabilityContext): CapabilityRecord {
    requireAdmin(actor);
    const record = this.get(id);
    if (!record) throw new Error('Capacidad no encontrada');
    const previous = this.db
      .prepare(
        'SELECT * FROM capability_versions WHERE capability_id = ? AND version < ? ORDER BY version DESC LIMIT 1',
      )
      .get(id, record.version) as VersionRow | undefined;
    if (!previous) {
      this.setEnabled(id, false, actor);
      return this.get(id) as CapabilityRecord;
    }
    const manifest = parseManifest(JSON.parse(previous.manifest) as unknown);
    this.assertSandboxPermissions(manifest);
    const now = Date.now();
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO capability_versions(id, capability_id, version, manifest, code, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(capability_id, version) DO NOTHING`,
        )
        .run(newId('capv'), id, record.version, JSON.stringify(record.manifest), record.code ?? null, record.status, now);
      this.db
        .prepare(
          'UPDATE capabilities SET manifest = ?, code = ?, version = ?, status = ?, updated_at = ? WHERE id = ?',
        )
        .run(previous.manifest, previous.code, previous.version, 'enabled', now, id);
    });
    this.memory.audit({
      actor: actor.actor,
      action: 'capability.rollback',
      target: id,
      detail: { from: record.version, to: previous.version, manifest },
      ip: actor.ip,
    });
    this.metrics?.counter('karakord_capability_rollbacks_total');
    return this.get(id) as CapabilityRecord;
  }

  async invoke(
    id: string,
    rawInput: unknown,
    context: CapabilityContext,
  ): Promise<{ ok: boolean; output?: unknown; error?: string; ms: number }> {
    const record = this.get(id);
    if (!record) throw new Error('Capacidad no encontrada');
    if (record.status !== 'enabled') throw new Error('Capacidad deshabilitada');
    if (record.manifest.risk !== 'read-only' && context.role === 'viewer') {
      throw new Error('Un viewer no puede ejecutar capacidades de escritura');
    }
    if (record.manifest.risk === 'dangerous' && context.role !== 'owner' && context.role !== 'system') {
      throw new Error('Solo el owner puede ejecutar capacidades peligrosas');
    }
    let input: Record<string, unknown> = {};
    const started = Date.now();
    let output: unknown;
    let ok = true;
    let error: string | undefined;

    try {
      this.assertSandboxPermissions(record.manifest);
      input = validateInput(record.manifest, rawInput);
      if (record.manifest.runtime === 'builtin') {
        const builtin = this.builtins.get(id);
        if (!builtin) throw new Error('Builtin no cargado');
        output = await builtin.execute(input, context);
      } else {
        if (!record.code) throw new Error('La capacidad no tiene codigo');
        const result = await runSandboxed(record.code, input, { timeoutMs: 2_000 });
        if (!result.ok) throw new Error(result.error ?? 'Sandbox fallo');
        output = result.output;
      }
      output = validateOutput(record.manifest, output);
    } catch (caught) {
      ok = false;
      error = caught instanceof Error ? caught.message : String(caught);
    }

    const ms = Date.now() - started;
    this.db
      .prepare(
        'INSERT INTO capability_runs(capability_id, actor, input, output, ok, error, ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        id,
        context.actor,
        safeJson(input),
        ok ? safeJson(output) : null,
        ok ? 1 : 0,
        error ?? null,
        ms,
        Date.now(),
      );
    this.memory.audit({
      actor: context.actor,
      action: 'capability.invoke',
      target: id,
      detail: { ok, ms, error },
      ip: context.ip,
    });
    this.metrics?.counter('karakord_capability_runs_total', { capability: id, status: ok ? 'ok' : 'error' });
    this.metrics?.observe('karakord_capability_duration_ms', ms, { capability: id });
    if (!ok) return { ok: false, error, ms };
    return { ok: true, output, ms };
  }

  get(id: string): CapabilityRecord | null {
    const row = this.db.prepare('SELECT * FROM capabilities WHERE id = ?').get(id) as
      | CapabilityRow
      | undefined;
    return row ? mapCapability(row) : null;
  }

  getProposal(id: string): CapabilityProposal | null {
    const row = this.db.prepare('SELECT * FROM capability_proposals WHERE id = ?').get(id) as
      | ProposalRow
      | undefined;
    return row ? mapProposal(row) : null;
  }

  list(): CapabilityRecord[] {
    return (this.db.prepare('SELECT * FROM capabilities ORDER BY id').all() as CapabilityRow[]).map(
      mapCapability,
    );
  }

  listProposals(status?: string): CapabilityProposal[] {
    const rows = status
      ? (this.db
          .prepare('SELECT * FROM capability_proposals WHERE status = ? ORDER BY created_at DESC')
          .all(status) as ProposalRow[])
      : (this.db
          .prepare('SELECT * FROM capability_proposals ORDER BY created_at DESC LIMIT 100')
          .all() as ProposalRow[]);
    return rows.map(mapProposal);
  }

  listRuns(capabilityId?: string, limit = 50): Array<{
    id: number;
    capabilityId: string;
    actor?: string;
    ok: boolean;
    error?: string;
    ms: number;
    createdAt: number;
  }> {
    const rows = capabilityId
      ? this.db
          .prepare('SELECT * FROM capability_runs WHERE capability_id = ? ORDER BY id DESC LIMIT ?')
          .all(capabilityId, limit)
      : this.db.prepare('SELECT * FROM capability_runs ORDER BY id DESC LIMIT ?').all(limit);
    return (rows as Array<Record<string, unknown>>).map((row) => ({
      id: Number(row.id),
      capabilityId: String(row.capability_id),
      actor: row.actor ? String(row.actor) : undefined,
      ok: Number(row.ok) === 1,
      error: row.error ? String(row.error) : undefined,
      ms: Number(row.ms),
      createdAt: Number(row.created_at),
    }));
  }

  proposeFromBot(manifest: unknown, source: { userId: string; channelId: string }): CapabilityProposal | null {
    try {
      return this.propose(manifest, {
        actor: `bot:${source.userId}`,
        role: 'bot',
        userId: source.userId,
        channelId: source.channelId,
      });
    } catch (error) {
      this.logger.warn({ err: error, userId: source.userId }, 'Propuesta de capacidad invalida');
      this.metrics?.counter('karakord_capability_proposals_invalid_total');
      return null;
    }
  }
}

function requireAdmin(context: CapabilityContext): void {
  if (!['owner', 'admin', 'system'].includes(context.role)) {
    throw new Error('Se requiere rol admin u owner');
  }
}

function mapCapability(row: CapabilityRow): CapabilityRecord {
  return {
    id: row.id,
    manifest: parseManifest(JSON.parse(row.manifest) as unknown),
    code: row.code ?? undefined,
    status: normalizeStatus(row.status),
    version: row.version,
    proposedBy: row.proposed_by ?? undefined,
    approvedBy: row.approved_by ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapProposal(row: ProposalRow): CapabilityProposal {
  return {
    id: row.id,
    capabilityId: row.capability_id,
    manifest: parseManifest(JSON.parse(row.manifest) as unknown),
    code: row.code ?? undefined,
    status: row.status === 'approved' || row.status === 'rejected' ? row.status : 'proposed',
    proposedBy: row.proposed_by ?? undefined,
    createdAt: row.created_at,
    reviewedBy: row.reviewed_by ?? undefined,
    reviewedAt: row.reviewed_at ?? undefined,
  };
}

function normalizeStatus(value: string): CapabilityStatus {
  return value === 'proposed' || value === 'disabled' || value === 'rejected' ? value : 'enabled';
}

function safeJson(value: unknown): string | null {
  try {
    const text = JSON.stringify(value ?? null);
    return text.length > 20_000 ? text.slice(0, 20_000) : text;
  } catch {
    return null;
  }
}
