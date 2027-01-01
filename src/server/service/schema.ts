// One small JSON Schema dialect that every command is validated against.
export interface Schema {
  type: 'string' | 'integer' | 'number' | 'boolean' | 'object' | 'array';
  description?: string;
  nullable?: boolean;
  enum?: readonly string[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  properties?: Record<string, Schema>;
  required?: readonly string[];
  /** Extra keys are rejected unless a schema is given for their values. */
  values?: Schema;
  maxProperties?: number;
  items?: Schema;
  maxItems?: number;
  default?: unknown;
}

export class ServiceError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** Text as people compare it: case, width and spacing do not matter. */
export const fold = (value: unknown): string =>
  String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

const invalid = (field: string, message: string): never => {
  throw new ServiceError(400, 'invalid_input', `${field || 'input'}: ${message}`, { field });
};

export function check(value: unknown, schema: Schema, field = ''): unknown {
  if (value === null) return schema.nullable ? null : invalid(field, 'null is not allowed');
  switch (schema.type) {
    case 'string': {
      if (typeof value !== 'string') return invalid(field, 'expected text');
      if (value.includes('\0')) return invalid(field, 'contains an invalid character');
      const length = value.trim().length;
      if (schema.enum && !schema.enum.includes(value)) return invalid(field, 'expected one of ' + schema.enum.join(', '));
      if (length < (schema.minLength ?? 0)) return invalid(field, 'must not be empty');
      if (value.length > (schema.maxLength ?? 2000)) return invalid(field, `is longer than ${schema.maxLength ?? 2000} characters`);
      if (schema.pattern && !new RegExp(schema.pattern).test(value)) return invalid(field, 'has an unexpected format');
      return schema.enum ? value : value.trim();
    }
    case 'integer':
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value) || (schema.type === 'integer' && !Number.isSafeInteger(value))) {
        return invalid(field, 'expected ' + (schema.type === 'integer' ? 'a whole number' : 'a number'));
      }
      if (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity)) {
        return invalid(field, `allowed range is ${schema.minimum ?? '…'} to ${schema.maximum ?? '…'}`);
      }
      return value;
    case 'boolean':
      return typeof value === 'boolean' ? value : invalid(field, 'expected true or false');
    case 'array':
      if (!Array.isArray(value)) return invalid(field, 'expected a list');
      if (value.length > (schema.maxItems ?? 100)) return invalid(field, 'has too many entries');
      return value.map((v, i) => check(v, schema.items!, `${field}[${i}]`));
    case 'object': {
      if (typeof value !== 'object' || Array.isArray(value)) return invalid(field, 'expected an object');
      const out: Record<string, unknown> = {};
      const entries = Object.entries(value as Record<string, unknown>);
      if (entries.length > (schema.maxProperties ?? 60)) return invalid(field, 'has too many fields');
      const names = new Set<string>();
      for (const [key, v] of entries) {
        if (v === undefined) continue;
        const name = field ? field + '.' + key : key;
        if (key === '__proto__') return invalid(name, 'unknown field');
        const child = Object.hasOwn(schema.properties || {}, key) ? schema.properties![key] : schema.values;
        if (!child) return invalid(name, 'unknown field');
        if (!Object.hasOwn(schema.properties || {}, key)) {
          // Free names keep their spelling, but two that read the same would hide one of the values.
          const folded = fold(key);
          if (key.length > 60 || !folded || key.includes('\0')) return invalid(field, 'contains an invalid name');
          if (names.has(folded)) return invalid(field, `names "${folded}" more than once`);
          names.add(folded);
        }
        out[key] = check(v, child, name);
      }
      for (const key of schema.required || []) {
        if (!(key in out)) return invalid(field ? field + '.' + key : key, 'is required');
      }
      return out;
    }
  }
}

/** Query strings carry text. Convert by the declared type, then validate as usual. */
export function fromQuery(params: URLSearchParams, schema: Schema): Record<string, unknown> {
  const out = new Map<string, unknown>();
  for (const key of new Set(params.keys())) {
    const raw = params.get(key)!;
    if (params.getAll(key).length > 1) invalid(key, 'was given more than once');
    const type = Object.hasOwn(schema.properties || {}, key) ? schema.properties![key].type : 'string';
    if (type === 'integer') out.set(key, /^-?\d{1,15}$/.test(raw) ? Number(raw) : raw);
    else if (type === 'boolean') out.set(key, raw === 'true' ? true : raw === 'false' ? false : raw);
    else if (type === 'object') {
      try {
        out.set(key, JSON.parse(raw));
      } catch {
        invalid(key, 'expected JSON');
      }
    } else out.set(key, raw);
  }
  return Object.fromEntries(out);
}

/** The same schema as standard JSON Schema. */
export function publish(schema: Schema): Record<string, unknown> {
  const { nullable, values, properties, items, type, required, ...rest } = schema;
  const out: Record<string, unknown> = { ...rest, type: nullable ? [type, 'null'] : type };
  if (nullable && rest.enum) out.enum = [...rest.enum, null];
  if (type === 'object') {
    out.properties = Object.fromEntries(Object.entries(properties || {}).map(([k, v]) => [k, publish(v)]));
    if (required?.length) out.required = required;
    out.additionalProperties = values ? publish(values) : false;
  }
  if (items) out.items = publish(items);
  return out;
}

export const text = (description: string, maxLength = 200, extra: Partial<Schema> = {}): Schema => ({
  type: 'string',
  description,
  maxLength,
  ...extra,
});
export const optional = (schema: Schema): Schema => ({ ...schema, nullable: true });
export const flag = (description: string, nullable = false): Schema => ({ type: 'boolean', description, nullable });
export const whole = (description: string, minimum: number, maximum: number): Schema => ({
  type: 'integer',
  description,
  minimum,
  maximum,
});
export const object = (properties: Record<string, Schema>, required: readonly string[] = [], description?: string): Schema => ({
  type: 'object',
  properties,
  required,
  ...(description ? { description } : {}),
});
