export interface ParsedSchemaParam {
  name: string;
  defaultValue: string | number | boolean;
  type: 'number' | 'boolean' | 'string' | 'select';
  description: string;
  options?: Array<string | number>;
}

export function parseLegacySchema(text: string): ParsedSchemaParam[] {
  const out: ParsedSchemaParam[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split('|');
    if (parts.length < 2) continue;
    const name = parts[0].trim();
    const rawDef = parts[1].trim();
    const description = parts.slice(2).join('|').trim();
    if (/^-?\d+$/.test(rawDef)) {
      out.push({ name, defaultValue: parseInt(rawDef, 10), type: 'number', description });
    } else if (/^-?\d*\.\d+$/.test(rawDef)) {
      out.push({ name, defaultValue: parseFloat(rawDef), type: 'number', description });
    } else if (rawDef.toLowerCase() === 'true' || rawDef.toLowerCase() === 'false') {
      out.push({ name, defaultValue: rawDef.toLowerCase() === 'true', type: 'boolean', description });
    } else {
      out.push({ name, defaultValue: rawDef, type: 'string', description });
    }
  }
  return out;
}

export function serializeLegacySchema(params: ParsedSchemaParam[]): string {
  return params.map((p) => `${p.name}|${p.defaultValue}|${p.description}`).join('\n') + '\n';
}

export function parseJsonSchema(jsonText: string): ParsedSchemaParam[] {
  const data = JSON.parse(jsonText) as {
    parameters?: Array<{
      name: string;
      type?: string;
      default?: string | number | boolean;
      description?: string;
      options?: Array<string | number>;
    }>;
  };
  if (!Array.isArray(data.parameters)) return [];
  return data.parameters.map((p) => ({
    name: p.name,
    defaultValue: p.default ?? '',
    type: p.options?.length
      ? 'select'
      : p.type === 'boolean'
        ? 'boolean'
        : p.type === 'number' || p.type === 'integer' || p.type === 'float' || typeof p.default === 'number'
          ? 'number'
          : 'string',
    description: p.description ?? '',
    options: p.options,
  }));
}

export function mergeParamsWithVariant(
  defaults: ParsedSchemaParam[],
  variant?: Record<string, string | number | boolean>,
): Record<string, string | number | boolean> {
  const merged: Record<string, string | number | boolean> = {};
  for (const p of defaults) {
    merged[p.name] = p.defaultValue;
  }
  if (variant) {
    for (const [k, v] of Object.entries(variant)) {
      merged[k] = v;
    }
  }
  return merged;
}
