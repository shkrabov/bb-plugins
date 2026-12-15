type JSONObject = Record<string, unknown>;

export function validate(value: unknown, shape: JSONObject, path: string): void {
  const invalid = (why: string): never => { throw new Error(`${path}: ${why}`); };
  if (shape.type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid('expected an object');
    const data = value as Record<string, unknown>;
    const properties = shape.properties as Record<string, JSONObject>;
    for (const key of (shape.required ?? []) as string[]) {
      if (!Object.hasOwn(data, key)) invalid(`missing ${key}`);
    }
    for (const [key, child] of Object.entries(data)) {
      if (!Object.hasOwn(properties, key)) invalid(`unknown field ${key}`);
      validate(child, properties[key], `${path}.${key}`);
    }
  } else if (shape.type === 'array') {
    if (!Array.isArray(value)) invalid('expected an array');
    const items = value as unknown[];
    if (items.length < Number(shape.minItems)) invalid(`expected at least ${shape.minItems} items`);
    if (items.length > Number(shape.maxItems)) invalid(`expected at most ${shape.maxItems} items`);
    items.forEach((item, index) => validate(item, shape.items as JSONObject, `${path}[${index}]`));
  } else if (shape.type === 'integer') {
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) invalid('expected an integer');
    if ((value as number) < Number(shape.minimum)) invalid(`minimum is ${shape.minimum}`);
    if ((value as number) > Number(shape.maximum)) invalid(`maximum is ${shape.maximum}`);
  } else if (shape.type === 'string') {
    if (typeof value !== 'string') invalid('expected a string');
    const length = (value as string).length;
    if (length < Number(shape.minLength)) invalid(`minimum length is ${shape.minLength}`);
    if (length > Number(shape.maxLength)) invalid(`maximum length is ${shape.maxLength}`);
  } else if (shape.type === 'boolean') {
    if (typeof value !== 'boolean') invalid('expected a boolean');
  } else {
    invalid('unsupported schema type');
  }
  if (Array.isArray(shape.enum) && !shape.enum.includes(value as never)) invalid(`expected one of: ${shape.enum.join(', ')}`);
}
