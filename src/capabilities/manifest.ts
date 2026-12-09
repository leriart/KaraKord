import { z } from 'zod';

export const permissions = [
  'network:local',
  'network:external',
  'filesystem:read',
  'filesystem:write',
  'env:read',
  'process:spawn',
  'exec:amp',
  'exec:shell',
  'discord:read',
  'discord:write',
  'memory:read',
  'memory:write',
  'secrets:read',
] as const;

/**
 * Clasificacion de permisos por categoria de acceso. Sirve para auditar y
 * explicar que concede cada manifiesto, no para autorizarlo: la autorizacion
 * efectiva vive en la allowlist del registro.
 */
export const permissionCategories = {
  'network:local': 'network',
  'network:external': 'network',
  'filesystem:read': 'filesystem',
  'filesystem:write': 'filesystem',
  'env:read': 'env',
  'process:spawn': 'process',
  'exec:amp': 'process',
  'exec:shell': 'process',
  'discord:read': 'discord',
  'discord:write': 'discord',
  'memory:read': 'memory',
  'memory:write': 'memory',
  'secrets:read': 'secrets',
} as const;

export const ioFieldSchema = z.object({
  type: z.enum(['string', 'number', 'boolean', 'array', 'object']),
  required: z.boolean().optional(),
  description: z.string().max(300).optional(),
});

export const capabilityManifestSchema = z.object({
  id: z
    .string()
    .min(3)
    .max(80)
    .regex(/^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+$/, 'Usa un id con namespace, por ejemplo minecraft.status'),
  name: z.string().min(2).max(100),
  description: z.string().min(10).max(1_000),
  permissions: z.array(z.enum(permissions)).default([]),
  inputs: z.record(z.string(), ioFieldSchema).default({}),
  outputs: z.record(z.string(), ioFieldSchema).default({}),
  cost: z.enum(['low', 'medium', 'high']).default('low'),
  risk: z.enum(['read-only', 'write', 'dangerous']).default('read-only'),
  tests: z.array(z.string().max(300)).default([]),
  version: z.number().int().positive().default(1),
  runtime: z.enum(['builtin', 'sandbox']).default('sandbox'),
  code: z.string().max(20_000).optional(),
});

export type CapabilityManifest = z.infer<typeof capabilityManifestSchema>;
export type CapabilityPermission = (typeof permissions)[number];
export type CapabilityPermissionCategory = (typeof permissionCategories)[CapabilityPermission];
export type CapabilityStatus = 'proposed' | 'enabled' | 'disabled' | 'rejected';

export interface CapabilityRecord {
  id: string;
  manifest: CapabilityManifest;
  code?: string;
  status: CapabilityStatus;
  version: number;
  proposedBy?: string;
  approvedBy?: string;
  createdAt: number;
  updatedAt: number;
}

export function parseManifest(value: unknown): CapabilityManifest {
  return capabilityManifestSchema.parse(value);
}

export function validateInput(manifest: CapabilityManifest, input: unknown): Record<string, unknown> {
  const source = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  const result: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(manifest.inputs)) {
    const value = source[name];
    const required = field.required ?? false;
    if (value === undefined || value === null) {
      if (required) throw new Error(`Falta el campo obligatorio "${name}"`);
      continue;
    }
    switch (field.type) {
      case 'string':
        if (typeof value !== 'string') throw new Error(`"${name}" debe ser string`);
        break;
      case 'number':
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`"${name}" debe ser number`);
        break;
      case 'boolean':
        if (typeof value !== 'boolean') throw new Error(`"${name}" debe ser boolean`);
        break;
      case 'array':
        if (!Array.isArray(value)) throw new Error(`"${name}" debe ser array`);
        break;
      case 'object':
        if (typeof value !== 'object' || Array.isArray(value) || value === null) {
          throw new Error(`"${name}" debe ser object`);
        }
        break;
    }
    result[name] = value;
  }
  return result;
}

export function validateOutput(manifest: CapabilityManifest, output: unknown): unknown {
  if (Object.keys(manifest.outputs).length === 0) return output;
  if (typeof output !== 'object' || output === null) {
    throw new Error('La capacidad devolvio un valor que no es objeto');
  }
  const record = output as Record<string, unknown>;
  for (const [name, field] of Object.entries(manifest.outputs)) {
    const value = record[name];
    if ((field.required ?? false) && value === undefined) {
      throw new Error(`La salida no incluye "${name}"`);
    }
  }
  return output;
}
