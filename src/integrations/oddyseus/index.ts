/**
 * Adaptador de Oddyseus.
 *
 * Oddyseus es un servicio externo (AGPL-3.0). No se copia su codigo ni se
 * inventa su contrato: este stub declara la interfaz comun y falla de forma
 * explicita hasta que el operador configure MCP/HTTP y sus credenciales.
 *
 * Cuando exista, se implementa un cliente aislado aqui y se registra como
 * capacidad con permisos, coste y tests, sin tocar el nucleo.
 */

export interface ExternalCapability {
  id: string;
  name: string;
  description: string;
  permissions: string[];
  inputs: Record<string, string>;
  outputs: Record<string, string>;
}

export interface OddyseusAdapter {
  readonly configured: boolean;
  readonly source: string;
  capabilities(): Promise<ExternalCapability[]>;
  invoke(capabilityId: string, input: Record<string, unknown>): Promise<unknown>;
  health(): Promise<boolean>;
}

export class OddyseusNotConfiguredError extends Error {
  constructor(message = 'Oddyseus no tiene una fuente/API confirmada; adaptador en stub.') {
    super(message);
    this.name = 'OddyseusNotConfiguredError';
  }
}

export class OddyseusStubAdapter implements OddyseusAdapter {
  readonly configured = false;
  readonly source = 'https://github.com/odysseus-dev/odysseus (AGPL-3.0)';

  async capabilities(): Promise<ExternalCapability[]> {
    return [];
  }

  async invoke(): Promise<unknown> {
    throw new OddyseusNotConfiguredError();
  }

  async health(): Promise<boolean> {
    return false;
  }
}

export function createOddyseusAdapter(): OddyseusAdapter {
  return new OddyseusStubAdapter();
}
