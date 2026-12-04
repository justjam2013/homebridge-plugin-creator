import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { characteristicCatalog, characteristicHandlerSuffix, parseServices, planServiceTopology, serviceCatalog } from 'homebridge-plugin-framework';
import type { CheckServices, Services } from 'homebridge-plugin-framework';

import { renderDeviceSchema } from './device-schema.js';
import type { DeviceConfiguration } from './device-schema.js';

export interface PluginDefinition<Selection extends Services = Services> {
  readonly packageName: string;
  readonly displayName: string;
  readonly platformAlias: string;
  readonly services?: Selection & CheckServices<NoInfer<Selection>>;
  readonly devices?: DeviceConfiguration;
}

export interface CreatePluginOptions<Selection extends Services = Services> extends PluginDefinition<Selection> {
  readonly destination: string;
}

function renderSources(declarations: ReturnType<typeof parseServices>): Record<string, string> {
  const { primaryIndex } = planServiceTopology(declarations);
  const primary = declarations[primaryIndex]?.key;
  if (!primary) {
    throw new Error('Select at least one eligible primary service');
  }
  const className = `My${serviceCatalog[primary].hapService}`;
  const selection = declarations.map(({ key, subtype, optional }) => {
    const list = JSON.stringify(optional);
    return `{ ${key}: ${subtype === undefined ? list : `{ ${subtype}: ${list} }`} }`;
  }).join(', ');

  const stateTypes: string[] = [];
  const stateValues: string[] = [];
  const services = declarations.map(({ instanceKey: key, characteristics, subtypeDefaults }) => {
    const contract: string = `Handlers['${key}']`;
    const updates: string = `ServiceUpdates['${key}']`;
    const types: string[] = [];
    const values: string[] = [];
    const handlers: string[] = [];
    for (const characteristic of characteristics) {
      const suffix = characteristicHandlerSuffix(characteristic);
      const { writable, defaultValue } = characteristicCatalog[characteristic];
      const initialValue = JSON.stringify(subtypeDefaults?.[characteristic] ?? defaultValue);
      const valueType: string = `Awaited<ReturnType<${contract}['get${suffix}']>>`;
      const get: string = `    get${suffix}: async (): Promise<${valueType}> => `;
      if (writable) {
        const field = `this.state.${key}.${characteristic}`;
        types.push(`      ${characteristic}: ${valueType};`);
        values.push(`      ${characteristic}: ${initialValue},`);
        handlers.push(`${get}${field},`);
        handlers.push(`    set${suffix}: async (value: ${valueType}): Promise<void> => { ${field} = value; },`);
      } else {
        handlers.push(`${get}${initialValue},`);
      }
    }
    if (types.length) {
      stateTypes.push(`    ${key}: {`, ...types, '    };');
      stateValues.push(`    ${key}: {`, ...values, '    },');
    }
    return [`  public readonly ${key}: ${updates} = createServiceHandlers(services, '${key}', {`, ...handlers, '  });'].join('\n');
  });
  const state = stateTypes.length ? [
    '  // Temporary state used only to make the generated accessory functional.',
    '  // Replace this with communication with the physical device.',
    '  private readonly state: {', ...stateTypes, '  } = {', ...stateValues, '  };', '', '',
  ].join('\n') : '';

  return {
    'src/index.ts': `import { createAccessory } from './config.generated.js';
import { ${className}, services } from './${primary}.js';

export = createAccessory({ implementation: ${className}, services });
`,
    [`src/${primary}.ts`]: `import { createServiceHandlers } from 'homebridge-plugin-framework';
import type { DeclaredHandlers, DeclaredServiceUpdates } from 'homebridge-plugin-framework';
import type { AccessoryContext, AccessoryLifecycle } from './config.generated.js';

export const services = [${selection}] as const;
type Handlers = DeclaredHandlers<typeof services>;
type ServiceUpdates = DeclaredServiceUpdates<typeof services>;

export class ${className} implements AccessoryLifecycle, ServiceUpdates {
${state}  public setup(_context: AccessoryContext): void {}

${services.join('\n\n')}
}
`,
  };
}

export function renderPlugin(options: {
  readonly packageName: unknown;
  readonly displayName: unknown;
  readonly platformAlias: unknown;
  readonly services?: unknown;
  readonly devices?: unknown;
}, requireFirstPrimary = false): { packageName: string; files: Readonly<Record<string, string>> } {
  const { packageName, displayName, platformAlias, services = [{ switch: [] }], devices } = options;
  if (typeof packageName !== 'string' || packageName.length > 214
    || !/^homebridge-[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(packageName)
    || packageName.trim() !== packageName) {
    throw new Error('Package name must use the form homebridge-my-switch (up to 214 characters)');
  }
  if (packageName === 'homebridge-plugin-framework') {
    throw new Error('Package name is reserved for the framework dependency');
  }
  if (typeof displayName !== 'string' || !displayName.trim() || displayName.length > 200) {
    throw new Error('Display name must be non-empty');
  }
  if (typeof platformAlias !== 'string' || !platformAlias.trim() || platformAlias !== platformAlias.trim() || platformAlias.length > 200) {
    throw new Error('Platform alias must be non-empty and have no surrounding whitespace');
  }
  const declarations = parseServices(services);
  if (requireFirstPrimary && planServiceTopology(declarations).primaryIndex !== 0) {
    throw new Error('The selected primary service would be linked as a companion. Choose a different primary service.');
  }
  const deviceSchema = devices === undefined ? undefined : renderDeviceSchema(devices);

  const packageJson = {
    name: packageName,
    version: '0.1.0',
    displayName: displayName.trim(),
    type: 'commonjs',
    main: './dist/index.js',
    files: ['dist', 'config.schema.json'],
    scripts: {
      build: 'homebridge-generate-config src/index.ts src/config.generated.ts && tsc -p tsconfig.json',
      prepack: 'npm run build',
    },
    keywords: ['homebridge-plugin'],
    engines: { node: '^22.12.0 || ^24 || ^26', homebridge: '^2.0.0' },
    peerDependencies: { homebridge: '^2.0.0' },
    dependencies: { 'homebridge-plugin-framework': '0.1.0' },
    devDependencies: { '@types/node': '^22.20.7', typescript: '~5.9.3' },
  };
  const schema = {
    pluginAlias: platformAlias,
    pluginType: 'platform',
    ...(deviceSchema && { deviceConfiguration: deviceSchema.deviceConfiguration }),
    schema: {
      type: 'object',
      additionalProperties: false,
      ...(deviceSchema?.required && { required: deviceSchema.required }),
      properties: {
        name: { title: 'Name', type: 'string', default: displayName.trim() },
        ...deviceSchema?.properties,
      },
    },
  };
  const tsconfig = {
    compilerOptions: {
      target: 'ES2022',
      module: 'Node16',
      rootDir: 'src',
      outDir: 'dist',
      strict: true,
      skipLibCheck: true,
      noEmitOnError: true,
    },
    include: ['src'],
  };

  const files: Readonly<Record<string, string>> = {
    'package.json': JSON.stringify(packageJson, null, 2) + '\n',
    'config.schema.json': JSON.stringify(schema, null, 2) + '\n',
    'tsconfig.json': JSON.stringify(tsconfig, null, 2) + '\n',
    '.gitignore': 'node_modules/\ndist/\n/src/config.generated.ts\n',
    ...renderSources(declarations),
  };

  return { packageName, files };
}

export async function createPlugin<const Selection extends Services>(
  options: CreatePluginOptions<Selection>,
): Promise<string> {
  const { destination } = options;
  if (typeof destination !== 'string' || !destination.trim() || destination.includes('\0')
    || destination.split(/[\\/]/u).includes('..')) {
    throw new Error('Destination must name a new directory without parent traversal');
  }

  const { files } = renderPlugin(options);
  const output: string = resolve(destination);
  const directory: string = join(await realpath(dirname(output)), basename(output));
  // A single non-recursive mkdir reserves the destination, including against concurrent calls.
  await mkdir(directory);
  await mkdir(join(directory, 'src'));
  for (const [filename, content] of Object.entries(files)) {
    await writeFile(join(directory, filename), content, { flag: 'wx' });
  }
  return directory;
}
