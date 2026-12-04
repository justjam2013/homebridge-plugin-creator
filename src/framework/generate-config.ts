import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { compile } from 'json-schema-to-typescript';
import type { JSONSchema } from 'json-schema-to-typescript';
import { isObject, loadPackageSchema, localReference, schemaChildren, schemaFingerprint } from './package-schema.js';
import type { Schema } from './package-schema.js';
import { compileConfigValidator } from './validate-config.js';

function describeDefaults(root: Schema): void {
  const visited: Set<Schema> = new Set();
  const conditional: Set<Schema> = new Set();
  const reachable: Set<Schema> = new Set();
  const requirements: Map<Schema, string[]> = new Map();

  function sameInstance(schema: Schema, group: Set<Schema>): void {
    if (group.has(schema)) {
      return;
    }
    group.add(schema);
    reachable.add(schema);
    if (typeof schema.$ref === 'string') {
      const target: unknown = localReference(root, schema.$ref);
      if (isObject(target)) {
        sameInstance(target, group);
      }
    }
    for (const child of schemaChildren(schema, 'allOf')) {
      sameInstance(child, group);
    }
  }

  function visit(schema: Schema, unconditional: boolean): void {
    const seen: Set<Schema> = unconditional ? visited : conditional;
    if (seen.has(schema)) {
      return;
    }
    seen.add(schema);

    const group: Set<Schema> = new Set();
    sameInstance(schema, group);
    const defaults: Map<string, Schema> = new Map();
    for (const member of group) {
      const properties: unknown = member.properties;
      for (const [key, property] of Object.entries(isObject(properties) ? properties : {})) {
        if (!isObject(property) || !Object.hasOwn(property, 'default')) {
          continue;
        }
        if (!unconditional || defaults.has(key)) {
          throw new Error(`Cannot generate types for conditional or competing default on property "${key}"`);
        }
        defaults.set(key, member);
      }
    }
    for (const member of group) {
      const required: Set<string> = new Set(Array.isArray(member.required) ? member.required : []);
      for (const [key, owner] of defaults) {
        if (owner !== member && required.has(key)) {
          throw new Error(`Cannot generate types for default on "${key}" with required in a separate subschema`);
        }
        if (owner === member) {
          required.add(key);
        }
      }
      if (isObject(member.properties)) {
        requirements.set(member, [...required]);
      }
      for (const child of schemaChildren(member, 'properties')) {
        visit(child, unconditional);
      }
      // Tuple defaults can change the length of the array itself.
      for (const child of schemaChildren(member, 'items')) {
        if (Array.isArray(member.items) && Object.hasOwn(child, 'default')) {
          throw new Error('Cannot generate types for tuple item defaults');
        }
        visit(child, unconditional);
      }
      for (const key of ['anyOf', 'oneOf', 'not', 'if', 'then', 'else', 'dependencies',
        'patternProperties', 'additionalProperties', 'additionalItems', 'contains', 'propertyNames']) {
        for (const child of schemaChildren(member, key)) {
          visit(child, false);
        }
      }
    }
  }

  visit(root, true);
  for (const [schema, required] of requirements) {
    schema.required = required;
  }
  for (const schema of reachable) {
    describeLiterals(schema);
    // Dereferencing merges sibling keys and can discard one side's properties.
    if (typeof schema.$ref === 'string' && Object.keys(schema).length > 1) {
      const ref: string = schema.$ref;
      delete schema.$ref;
      schema.allOf = [...(Array.isArray(schema.allOf) ? schema.allOf : []), { $ref: ref }];
    }
    if (schema !== root && Array.isArray(schema.allOf) && isObject(schema.properties)) {
      // The compiler can omit inline properties beside allOf on unnamed objects.
      // Keep those properties at their original paths for JSON Pointer references.
      schema.allOf = [...schema.allOf, {
        type: schema.type ?? 'object',
        properties: schema.properties,
        required: schema.required,
        ...(schema.additionalProperties !== undefined ? { additionalProperties: schema.additionalProperties } : {}),
        ...(schema.patternProperties !== undefined ? { patternProperties: schema.patternProperties } : {}),
      }];
    }
  }
}

// The declaration compiler treats a type array and enum as alternative shapes.
function describeLiterals(schema: Schema): void {
  if (!Array.isArray(schema.type) || (!Object.hasOwn(schema, 'const') && !Array.isArray(schema.enum))) {
    return;
  }
  const types: Set<unknown> = new Set(schema.type);
  const values: unknown[] = Object.hasOwn(schema, 'const')
    ? (Array.isArray(schema.enum) ? schema.enum.filter((value: unknown): boolean => isDeepStrictEqual(value, schema.const))
      : [schema.const])
    : Array.isArray(schema.enum) ? schema.enum : [];
  const literals: unknown[] = values.filter((value: unknown): boolean => {
    const type: string = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    return types.has(type) || (typeof value === 'number' && Number.isInteger(value) && types.has('integer'));
  });
  delete schema.type;
  delete schema.const;
  schema.enum = literals;
  if (literals.length === 0) {
    schema.tsType = 'never';
  }
}

async function generateConfig(moduleFilename: string, outputFilename: string): Promise<void> {
  const { schema }: ReturnType<typeof loadPackageSchema> = loadPackageSchema(resolve(moduleFilename));
  const fingerprint: string = schemaFingerprint(schema);
  compileConfigValidator(schema);

  const shape: Schema = structuredClone(schema);
  shape.title = 'Config';
  describeDefaults(shape);
  const declarations: string = await compile(shape as JSONSchema, 'Config', {
    bannerComment: '',
    $refOptions: { resolve: { external: false } },
  });

  // Keep the compiler's helper declarations private to the generated module.
  const configModule: string = `import { createSchemaPlugin } from 'homebridge-plugin-creator/framework';
import type { Switch as FrameworkSwitch, SwitchContext as FrameworkSwitchContext } from 'homebridge-plugin-creator/framework';

${declarations.replace(/^export /gm, '')}
export type { Config };
export type AccessoryConfig = NonNullable<Config['accessories']>[number];
export type Switch = FrameworkSwitch<AccessoryConfig>;
export type SwitchContext = FrameworkSwitchContext<AccessoryConfig>;

export function createPlugin(options: {
  readonly moduleLocation: string | URL;
  readonly accessories: Readonly<Record<string, new () => Switch>>;
}): ReturnType<typeof createSchemaPlugin> {
  return createSchemaPlugin(${JSON.stringify(fingerprint)}, options);
}
`;
  await mkdir(dirname(outputFilename), { recursive: true });
  await writeFile(outputFilename, `// Generated from config.schema.json. Do not edit.\n\n${configModule}`);
}

const [, , moduleFilename, outputFilename]: string[] = process.argv;
if (!moduleFilename || !outputFilename) {
  console.error('Usage: generate-config <consumer-module-filename> <output-ts-filename>');
  process.exitCode = 1;
} else {
  generateConfig(moduleFilename, outputFilename).catch((error: unknown): void => {
    console.error(error);
    process.exitCode = 1;
  });
}
