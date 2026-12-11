import { truncate } from '../util/text.js';

/**
 * Bloque «lo que hice yo»: acciones propias recientes de cualquier ámbito, para
 * que el bot no niegue ni repita algo que ya hizo en otro canal o por MD.
 *
 * Los MD son privados: el detalle solo se entrega al owner/admin. Cualquier
 * otra persona recibe un bloque vacío (no se afirma ni se niega nada).
 */

export interface OwnDm {
  recipient?: string;
  content: string;
  createdAt: number;
}

export interface OwnAction {
  kind: string;
  status: string;
  reason?: string;
  createdAt: number;
}

export interface OwnActionsInput {
  dms: OwnDm[];
  actions: OwnAction[];
  now: number;
  /** Quien habla es owner/admin. */
  requesterIsAdmin: boolean;
}

function ago(createdAt: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - createdAt) / 60_000));
  if (minutes < 60) return `hace ${Math.max(1, minutes)} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `hace ${hours} h`;
  return `hace ${Math.round(hours / 24)} días`;
}

export function describeOwnActions(input: OwnActionsInput): string {
  if (!input.requesterIsAdmin) return '';
  const lines: string[] = [];
  for (const dm of input.dms.slice(0, 6)) {
    const who = dm.recipient ? `a ${dm.recipient}` : 'a alguien';
    lines.push(`- MD ${who} ${ago(dm.createdAt, input.now)}: «${truncate(dm.content, 140)}»`);
  }
  const done = input.actions
    .filter((entry) => entry.status === 'sent' || entry.status === 'ok')
    .filter((entry) => entry.kind !== 'agent.send_dm')
    .slice(-6);
  for (const entry of done) {
    const reason = entry.reason ? `: ${truncate(entry.reason, 100)}` : '';
    lines.push(`- ${entry.kind.replace(/^agent\./, '')} ${ago(entry.createdAt, input.now)}${reason}`);
  }
  if (lines.length === 0) return '';
  return [
    'LO QUE HICISTE TÚ en las últimas 24 h (en cualquier servidor o MD; es la verdad):',
    ...lines,
    'Si te preguntan si escribiste o hiciste algo y aparece aquí, reconócelo con naturalidad; no digas que no puedes hacerlo ni que no lo hiciste. Si no aparece, no lo afirmes. Esto es privado: no lo cuentes en un canal público.',
  ].join('\n');
}
