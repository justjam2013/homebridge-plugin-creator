import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

export interface GeneratePluginOptions {
  readonly packageName: string;
  readonly displayName: string;
  readonly platformAlias: string;
  readonly accessoryType?: 'Switch';
  readonly destination: string;
}

const pluginSource: string = `import { createPlugin } from './config.generated.js';
import { MySwitch } from './switch.js';

export = createPlugin({ moduleLocation: __filename, accessories: { mySwitch: MySwitch } });
`;

const switchSource: string = `import type { Switch, SwitchContext } from './config.generated.js';

export class MySwitch implements Switch {
  public readonly type: 'switch' = 'switch';
  #on: boolean = false;

  public setup(_context: SwitchContext): void {}

  public async getOn(): Promise<boolean> {
    return this.#on;
  }

  public async setOn(value: boolean): Promise<void> {
    this.#on = value;
  }
}
`;

export async function generatePlugin(options: GeneratePluginOptions): Promise<string> {
  const { packageName, displayName, platformAlias, accessoryType = 'Switch', destination } = options;
  if (typeof packageName !== 'string' || packageName.length > 214
    || !/^homebridge-[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(packageName)
    || packageName.trim() !== packageName) {
    throw new Error('Package name must use the form homebridge-my-switch (up to 214 characters)');
  }
  if (packageName === 'homebridge-plugin-framework') {
    throw new Error('Package name is reserved for the framework dependency');
  }
  if (typeof displayName !== 'string' || !displayName.trim()) {
    throw new Error('Display name must be non-empty');
  }
  if (typeof platformAlias !== 'string' || !platformAlias.trim() || platformAlias !== platformAlias.trim()) {
    throw new Error('Platform alias must be non-empty and have no surrounding whitespace');
  }
  if (accessoryType !== 'Switch') {
    throw new Error('Switch is the only supported accessory type');
  }
  if (typeof destination !== 'string' || !destination.trim() || destination.includes('\0')
    || destination.split(/[\\/]/u).includes('..')) {
    throw new Error('Destination must name a new directory without parent traversal');
  }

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
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        name: { title: 'Name', type: 'string', default: displayName.trim() },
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
      noEmitOnError: true,
    },
    include: ['src'],
  };

  const files: Readonly<Record<string, string>> = {
    'package.json': JSON.stringify(packageJson, null, 2) + '\n',
    'config.schema.json': JSON.stringify(schema, null, 2) + '\n',
    'tsconfig.json': JSON.stringify(tsconfig, null, 2) + '\n',
    '.gitignore': 'node_modules/\ndist/\n/src/config.generated.ts\n',
    'src/index.ts': pluginSource,
    'src/switch.ts': switchSource,
  };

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
