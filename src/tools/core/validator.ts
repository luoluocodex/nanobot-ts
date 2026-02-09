/**
 * 简化版 JSON Schema 校验器（对齐上游 Tool.validate_params 语义）。
 *
 * 说明：
 * 1. 只覆盖当前工具参数用到的 schema 子集（type/required/properties/items/enum/range/length）。
 * 2. 未声明在 properties 中的字段会被忽略（与上游一致）。
 */
export function validateToolParameters(
  value: Record<string, unknown>,
  schema: Record<string, unknown>,
): string[] {
  const normalized = { ...schema, type: 'object' as const };
  return validateNode(value, normalized, '');
}

function validateNode(value: unknown, schema: Record<string, unknown>, path: string): string[] {
  const type = schema.type;
  const label = path || 'parameter';
  const errors: string[] = [];

  if (type === 'string' && typeof value !== 'string') {
    return [`${label} should be string`];
  }
  if (type === 'integer' && (!Number.isInteger(value) || typeof value !== 'number')) {
    return [`${label} should be integer`];
  }
  if (type === 'number' && typeof value !== 'number') {
    return [`${label} should be number`];
  }
  if (type === 'boolean' && typeof value !== 'boolean') {
    return [`${label} should be boolean`];
  }
  if (type === 'array' && !Array.isArray(value)) {
    return [`${label} should be array`];
  }
  if (type === 'object' && (typeof value !== 'object' || value === null || Array.isArray(value))) {
    return [`${label} should be object`];
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${label} must be one of ${JSON.stringify(schema.enum)}`);
  }

  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      errors.push(`${label} must be >= ${schema.minimum}`);
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      errors.push(`${label} must be <= ${schema.maximum}`);
    }
  }

  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      errors.push(`${label} must be at least ${schema.minLength} chars`);
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      errors.push(`${label} must be at most ${schema.maxLength} chars`);
    }
  }

  if (type === 'object') {
    const objectValue = value as Record<string, unknown>;
    const required = Array.isArray(schema.required) ? schema.required : [];
    const properties =
      schema.properties && typeof schema.properties === 'object'
        ? (schema.properties as Record<string, Record<string, unknown>>)
        : {};

    for (const key of required) {
      if (typeof key === 'string' && !(key in objectValue)) {
        errors.push(`missing required ${path ? `${path}.${key}` : key}`);
      }
    }

    for (const [key, childValue] of Object.entries(objectValue)) {
      const childSchema = properties[key];
      if (!childSchema) {
        continue;
      }
      errors.push(...validateNode(childValue, childSchema, path ? `${path}.${key}` : key));
    }
  }

  if (type === 'array' && schema.items && typeof schema.items === 'object') {
    const itemSchema = schema.items as Record<string, unknown>;
    for (const [index, item] of (value as unknown[]).entries()) {
      const itemPath = path ? `${path}[${index}]` : `[${index}]`;
      errors.push(...validateNode(item, itemSchema, itemPath));
    }
  }

  return errors;
}
