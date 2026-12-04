import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Schema = Record<string, unknown>;

export function schemaFingerprint(schema: Schema): string {
  // Preserve schema evaluation order, including branches and default application.
  return createHash('sha256').update(JSON.stringify(schema)).digest('hex');
}

export interface PluginMetadata {
  readonly pluginName: string;
  readonly platformName: string;
}

export function isObject(value: unknown): value is Schema {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readObject(path: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!isObject(value)) {
      throw new Error('expected a JSON object');
    }
    return value;
  } catch (error) {
    throw new Error(`Cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

export function loadPackageSchema(moduleLocation: string | URL): {
  metadata: PluginMetadata;
  schema: Record<string, unknown>;
} {
  const filename: string = moduleLocation instanceof URL || moduleLocation.startsWith('file:')
    ? fileURLToPath(moduleLocation)
    : moduleLocation;
  if (!isAbsolute(filename)) {
    throw new Error('moduleLocation must be an absolute module filename or a file URL');
  }

  let directory: string = dirname(filename);
  let manifest: Record<string, unknown>;
  while (true) {
    try {
      manifest = readObject(join(directory, 'package.json'));
      break;
    } catch (error) {
      const parent: string = dirname(directory);
      const cause: unknown = error instanceof Error ? error.cause : undefined;
      if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT' && parent !== directory) {
        directory = parent;
        continue;
      }
      throw error;
    }
  }

  const { name } = manifest;
  if (typeof name !== 'string' || !name.trim()) {
    throw new Error(`${join(directory, 'package.json')} must declare a package name`);
  }

  const schemaPath: string = join(directory, 'config.schema.json');
  const { pluginAlias, pluginType, schema } = readObject(schemaPath);
  if (pluginType !== 'platform' || typeof pluginAlias !== 'string' || !pluginAlias.trim()) {
    throw new Error(`${schemaPath} must declare pluginType "platform" and a non-empty pluginAlias`);
  }
  if (!isObject(schema) || schema.type !== 'object') {
    throw new Error(`${schemaPath} must contain an object schema with type "object"`);
  }

  if ((schema.properties !== undefined && !isObject(schema.properties))
    || (schema.required !== undefined && !Array.isArray(schema.required))) {
    throw new Error(`${schemaPath} must declare properties as an object and required as an array`);
  }

  normalizeSchema(schema);
  protectPlatformFields(schema);
  const { properties, required }: Record<string, unknown> = schema;
  // These keys are accepted even when the plugin closes its root object.
  schema.properties = {
    ...(isObject(properties) ? properties : undefined),
    name: { ...(isObject(properties) && isObject(properties.name) ? properties.name : undefined), type: 'string' },
    _bridge: { type: 'object' },
    accessories: accessorySchema(isObject(properties) ? properties.accessories : undefined),
    platform: { type: 'string' },
  };
  schema.required = [...new Set([...(Array.isArray(required) ? required : []), 'platform'])];

  return { metadata: { pluginName: name, platformName: pluginAlias }, schema };
}

function accessorySchema(declaration: unknown): Schema {
  if (declaration !== undefined && (!isObject(declaration)
    || Object.keys(declaration).some((key: string): boolean => !['type', 'items'].includes(key))
    || (declaration.type !== undefined && declaration.type !== 'array'))) {
    throw new Error('The framework owns "accessories". Declare extra fields in accessories.items.properties.');
  }
  const items: unknown = declaration?.items;
  if (items !== undefined && (!isObject(items)
    || Object.keys(items).some((key: string): boolean => !['type', 'properties', 'required', 'additionalProperties'].includes(key))
    || (items.type !== undefined && items.type !== 'object')
    || (items.properties !== undefined && !isObject(items.properties))
    || (items.required !== undefined && !Array.isArray(items.required))
    || (items.additionalProperties !== undefined && typeof items.additionalProperties !== 'boolean'))) {
    throw new Error('accessories.items must declare a single object shape for extra accessory fields');
  }
  const properties: Schema = isObject(items?.properties) ? items.properties : {};
  const required: unknown[] = Array.isArray(items?.required) ? items.required : [];
  for (const field of ['id', 'name', 'type']) {
    if (Object.hasOwn(properties, field) || required.includes(field)) {
      throw new Error(`Consumer schema cannot redeclare reserved accessory field "${field}"`);
    }
  }
  return {
    type: 'array',
    uniqueItemProperties: ['id'],
    items: {
      ...items,
      type: 'object',
      additionalProperties: items?.additionalProperties ?? false,
      properties: {
        ...properties,
        type: { type: 'string', minLength: 1, pattern: '\\S' },
        id: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1, pattern: '\\S' },
      },
      required: [...required, 'id', 'name', 'type'],
    },
  };
}

const schemaMaps: readonly string[] = ['properties', 'patternProperties', 'dependencies', '$defs', 'definitions'];
const schemaKeywords: readonly string[] = ['items', 'additionalItems', 'additionalProperties', 'contains',
  'propertyNames', 'allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else'];

export function schemaChildren(schema: Schema, key: string): Schema[] {
  const value: unknown = schema[key];
  if (schemaMaps.includes(key)) {
    return isObject(value) ? Object.values(value).filter(isObject) : [];
  }
  return Array.isArray(value) ? value.filter(isObject) : isObject(value) ? [value] : [];
}

function normalizeSchema(schema: Schema, root: boolean = true): void {
  if (!root && Object.hasOwn(schema, '$id')) {
    throw new Error('Nested schema $id is unsupported. Use document-local JSON Pointer references.');
  }
  if (schema.nullable === true) {
    const type: unknown = schema.type;
    if (typeof type !== 'string' && !Array.isArray(type)) {
      throw new Error('nullable: true requires an explicit type');
    }
    const types: unknown[] = Array.isArray(type) ? type : [type];
    if (types.length === 0 || new Set(types).size !== types.length) {
      throw new Error('nullable: true requires a non-empty type with no duplicate members');
    }
    schema.type = types.includes('null') ? types : [...types, 'null'];
    delete schema.nullable;
  }

  if (Object.hasOwn(schema, 'properties')) {
    const type: unknown = schema.type;
    if (type === undefined) {
      schema.type = 'object';
    } else if (type !== 'object' && !(Array.isArray(type) && type.includes('object')
      && type.every(member => member === 'object' || member === 'null'))) {
      throw new Error('Schema with "properties" must use an object type (optionally nullable)');
    }
  }

  if (isObject(schema.properties)) {
    const required: Set<unknown> = new Set(Array.isArray(schema.required) ? schema.required : []);
    for (const [key, property] of Object.entries(schema.properties)) {
      if (isObject(property) && typeof property.required === 'boolean') {
        if (property.required) {
          required.add(key);
        }
        delete property.required;
      }
    }
    if (required.size && (schema.required === undefined || Array.isArray(schema.required))) {
      schema.required = [...required];
    }
  }

  for (const key of [...schemaMaps, ...schemaKeywords]) {
    for (const child of schemaChildren(schema, key)) {
      normalizeSchema(child, false);
    }
  }
}

export function localReference(root: Schema, ref: string): unknown {
  if (ref === '#') {
    return root;
  }
  if (!ref.startsWith('#/')) {
    throw new Error(`Unsupported schema reference "${ref}". Use a document-local JSON Pointer.`);
  }
  let target: unknown = root;
  for (const segment of decodeURIComponent(ref.slice(1)).slice(1).split('/')) {
    const key: string = segment.replaceAll('~1', '/').replaceAll('~0', '~');
    target = (isObject(target) || Array.isArray(target)) && Object.hasOwn(target, key)
      ? Reflect.get(target, key) : undefined;
  }
  if (!isObject(target) && typeof target !== 'boolean') {
    throw new Error(`Unresolved schema reference "${ref}"`);
  }
  return target;
}

function protectPlatformFields(root: Schema): void {
  const visited: Set<Schema> = new Set();
  const reserved: readonly string[] = ['platform', '_bridge', 'accessories'];

  function inspect(schema: Schema): void {
    if (visited.has(schema)) {
      return;
    }
    visited.add(schema);
    for (const field of reserved) {
      const allowDeclaration: boolean = schema === root && field === 'accessories';
      const patterns: unknown = schema.patternProperties;
      const dependencies: unknown = schema.dependencies;
      if ((!allowDeclaration && isObject(schema.properties) && Object.hasOwn(schema.properties, field))
        || (isObject(patterns) && Object.keys(patterns).some((pattern: string): boolean => new RegExp(pattern, 'u').test(field)))
        || (!allowDeclaration && Array.isArray(schema.required) && schema.required.includes(field))
        || (isObject(dependencies) && (Object.hasOwn(dependencies, field)
          || Object.values(dependencies).some((dependency: unknown): boolean => Array.isArray(dependency) && dependency.includes(field))))) {
        throw new Error(`Consumer schema cannot redeclare reserved ${field === 'accessories' ? 'framework' : 'Homebridge'} field "${field}"`);
      }
    }
    if (isObject(schema.properties) && Object.hasOwn(schema.properties, 'name')) {
      const name: unknown = schema.properties.name;
      if (!isObject(name) || (name.type !== undefined && name.type !== 'string')
        || (Object.hasOwn(name, 'default') && typeof name.default !== 'string')) {
        throw new Error('Homebridge field "name" must use type "string" and any default must be a string');
      }
    }
    if (schema.propertyNames !== undefined
      || (schema !== root && schema.additionalProperties !== undefined && schema.additionalProperties !== true)) {
      throw new Error('Platform-wide subschemas must leave Homebridge field names and additional properties unrestricted');
    }
    if (typeof schema.$ref === 'string') {
      const target: unknown = localReference(root, schema.$ref);
      if (isObject(target)) {
        inspect(target);
      }
    }
    for (const key of ['allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else', 'dependencies']) {
      schemaChildren(schema, key).forEach(inspect);
    }
  }

  inspect(root);
}
