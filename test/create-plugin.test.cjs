const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { createPlugin } = require('../dist/create-plugin.js');

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'creator-test-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  return {
    root,
    options: {
      packageName: 'homebridge-example-switch',
      displayName: 'Example "Switch"',
      platformAlias: 'ExampleSwitch',
      destination: join(root, 'plugin'),
    },
  };
}

test('generation produces an independent Switch project with strict TypeScript', async (t) => {
  const { options } = await fixture(t);
  assert.equal(await createPlugin(options), options.destination);
  assert.deepEqual((await readdir(options.destination)).sort(),
    ['.gitignore', 'config.schema.json', 'package.json', 'src', 'tsconfig.json']);
  assert.deepEqual((await readdir(join(options.destination, 'src'))).sort(), ['index.ts', 'switch.ts']);

  const entry = await readFile(join(options.destination, 'src/index.ts'), 'utf8');
  assert.match(entry, /createAccessory\(\{ implementation: MySwitch, services \}\)/);
  const implementation = await readFile(join(options.destination, 'src/switch.ts'), 'utf8');
  assert.equal(implementation, `import { createServiceHandlers } from 'homebridge-plugin-framework';
import type { DeclaredHandlers, DeclaredServiceUpdates } from 'homebridge-plugin-framework';
import type { AccessoryContext, AccessoryLifecycle } from './config.generated.js';

export const services = [{ switch: [] }] as const;
type Handlers = DeclaredHandlers<typeof services>;
type ServiceUpdates = DeclaredServiceUpdates<typeof services>;

export class MySwitch implements AccessoryLifecycle, ServiceUpdates {
  // Temporary state used only to make the generated accessory functional.
  // Replace this with communication with the physical device.
  private readonly state: {
    switch: {
      on: Awaited<ReturnType<Handlers['switch']['getOn']>>;
    };
  } = {
    switch: {
      on: false,
    },
  };

  public setup(_context: AccessoryContext): void {}

  public readonly switch: ServiceUpdates['switch'] = createServiceHandlers(services, 'switch', {
    getOn: async (): Promise<Awaited<ReturnType<Handlers['switch']['getOn']>>> => this.state.switch.on,
    setOn: async (value: Awaited<ReturnType<Handlers['switch']['getOn']>>): Promise<void> => { this.state.switch.on = value; },
  });
}
`);

  const manifest = JSON.parse(await readFile(join(options.destination, 'package.json'), 'utf8'));
  assert.equal(manifest.name, options.packageName);
  assert.equal(manifest.displayName, options.displayName);
  assert.deepEqual(manifest.dependencies, { 'homebridge-plugin-framework': '0.1.0' });
  assert.match(manifest.scripts.build, /^homebridge-generate-config src\/index.ts src\/config.generated.ts /);
  const schema = JSON.parse(await readFile(join(options.destination, 'config.schema.json'), 'utf8'));
  assert.equal(schema.pluginAlias, options.platformAlias);
  assert.equal(schema.schema.properties.name.default, options.displayName);
  const tsconfig = JSON.parse(await readFile(join(options.destination, 'tsconfig.json'), 'utf8'));
  assert.equal(tsconfig.compilerOptions.strict, true);
});

test('invalid inputs and missing parents leave the filesystem untouched', async (t) => {
  const { root, options } = await fixture(t);
  for (const [override, message] of [
    [{ packageName: 'homebridge-../elsewhere' }, /Package name/],
    [{ packageName: 'homebridge-plugin-framework' }, /reserved/],
    [{ displayName: '  ' }, /Display name/],
    [{ platformAlias: '' }, /Platform alias/],
    [{ services: null }, /service declaration/],
    [{ services: [] }, /service declaration/],
    [{ services: [{ light: [] }] }, /supported service/],
    [{ services: [{ switch: [], fanv2: [] }] }, /supported service/],
    [{ services: [{ switch: ['name'] }] }, /optional characteristics/],
    [{ services: [{ heaterCooler: [] }] }, /subtype/],
    [{ services: [{ heaterCooler: { warm: [] } }] }, /subtype/],
    [{ services: [{ heaterCooler: { heat: [], cool: [] } }] }, /subtype/],
    [{ services: [{ heaterCooler: { heat: ['heatingThresholdTemperature'] } }] }, /optional characteristics/],
    [{ services: [{ fanv2: ['swingMode', 'swingMode'] }] }, /optional characteristics/],
    [{ services: [{ slat: Array(1) }] }, /optional characteristics/],
    [{ destination: root + '/../elsewhere' }, /parent traversal/],
    [{ destination: root + '\\..\\elsewhere' }, /parent traversal/],
    [{ destination: join(root, 'missing', 'plugin') }, { code: 'ENOENT' }],
  ]) {
    await assert.rejects(createPlugin({ ...options, ...override }), message);
    assert.deepEqual(await readdir(root), []);
  }
});

test('existing directories, files and dangling symlinks are preserved', async (t) => {
  const { root, options } = await fixture(t);
  await mkdir(options.destination);
  await writeFile(join(options.destination, 'package.json'), 'existing project');
  const file = join(root, 'existing-file');
  await writeFile(file, 'existing file');
  const link = join(root, 'dangling-link');
  await symlink(join(root, 'absent'), link);

  for (const destination of [options.destination, file, link]) {
    await assert.rejects(createPlugin({ ...options, destination }), { code: 'EEXIST' });
  }
  assert.equal(await readFile(join(options.destination, 'package.json'), 'utf8'), 'existing project');
  assert.equal(await readFile(file, 'utf8'), 'existing file');
  assert.deepEqual((await readdir(root)).sort(), ['dangling-link', 'existing-file', 'plugin']);
});

test('concurrent calls reserve the destination exactly once', async (t) => {
  const { options } = await fixture(t);
  const results = await Promise.allSettled([createPlugin(options), createPlugin(options)]);
  assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.equal(results.find(({ status }) => status === 'rejected').reason.code, 'EEXIST');
  assert.deepEqual((await readdir(join(options.destination, 'src'))).sort(), ['index.ts', 'switch.ts']);
});

test('development CLI creates a project and fails on a second run', async (t) => {
  const { options } = await fixture(t);
  const args = [
    require.resolve('../dist/generate-cli.js'),
    '--package-name', options.packageName,
    '--display-name', options.displayName,
    '--platform-alias', options.platformAlias,
    '--destination', options.destination,
  ];
  assert.equal(execFileSync(process.execPath, args, { encoding: 'utf8' }).trim(), options.destination);
  const retry = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(retry.status, 1);
  assert.match(retry.stderr, /EEXIST/);
});

function handlerNames(source) {
  return [...source.matchAll(/^    ((?:get|set)\w+):/gm)].map(match => match[1]);
}

const heaterCoolerRequired = [
  'getActive', 'setActive', 'getCurrentHeaterCoolerState', 'getTargetHeaterCoolerState',
  'setTargetHeaterCoolerState', 'getCurrentTemperature',
];
const heating = ['getHeatingThresholdTemperature', 'setHeatingThresholdTemperature'];
const cooling = ['getCoolingThresholdTemperature', 'setCoolingThresholdTemperature'];

for (const [subtype, thresholds, target] of [
  ['heat', heating, 1], ['cool', cooling, 2], ['heatCool', [...heating, ...cooling], 1], ['auto', [...heating, ...cooling], 0],
]) {
  test(`HeaterCooler ${subtype} emits only its required handlers and selected optionals`, async (t) => {
    const { options } = await fixture(t);
    const services = [{ heaterCooler: { [subtype]: ['rotationSpeed'] } }];
    await createPlugin({ ...options, services });
    const source = await readFile(join(options.destination, 'src/heaterCooler.ts'), 'utf8');
    assert.deepEqual(handlerNames(source), [
      ...heaterCoolerRequired, ...thresholds, 'getRotationSpeed', 'setRotationSpeed',
    ]);
    assert.ok(source.includes(`      targetHeaterCoolerState: ${target},`));
    assert.ok(source.includes("targetHeaterCoolerState: Awaited<ReturnType<Handlers['heaterCooler']['getTargetHeaterCoolerState']>>;"));
    assert.match(source, new RegExp(`\\{ ${subtype}: \\["rotationSpeed"\\] \\}`));
  });
}

test('composite keeps service order and overlapping handlers scoped to each service', async (t) => {
  const { options } = await fixture(t);
  await createPlugin({ ...options, services: [
    { fanv2: ['rotationSpeed', 'swingMode', 'currentFanState'] },
    { heaterCooler: { auto: ['rotationSpeed', 'swingMode'] } },
    { slat: ['swingMode', 'currentTiltAngle'] },
  ] });
  const source = await readFile(join(options.destination, 'src/heaterCooler.ts'), 'utf8');
  const index = await readFile(join(options.destination, 'src/index.ts'), 'utf8');
  assert.match(index, /import \{ MyHeaterCooler, services \} from '.\/heaterCooler\.js'/);
  assert.ok(source.includes(
    'export const services = [{ fanv2: ["rotationSpeed","swingMode","currentFanState"] }, '
    + '{ heaterCooler: { auto: ["rotationSpeed","swingMode"] } }, { slat: ["swingMode","currentTiltAngle"] }] as const;',
  ));
  assert.deepEqual([...source.matchAll(/public readonly (\w+): ServiceUpdates\['\w+'\] = createServiceHandlers\(services, '\w+', \{([\s\S]*?)^  \}\);/gm)]
    .map(([, service, body]) => [service, handlerNames(body)]), [
    ['fanv2', ['getActive', 'setActive', 'getRotationSpeed', 'setRotationSpeed',
      'getSwingMode', 'setSwingMode', 'getCurrentFanState']],
    ['heaterCooler', [...heaterCoolerRequired, ...heating, ...cooling,
      'getRotationSpeed', 'setRotationSpeed', 'getSwingMode', 'setSwingMode']],
    ['slat', ['getCurrentSlatState', 'getSlatType', 'getSwingMode', 'setSwingMode', 'getCurrentTiltAngle']],
  ]);
  assert.match(source, /setup\(_context: AccessoryContext\): void/);
  assert.match(source, /implements AccessoryLifecycle, ServiceUpdates/);
  assert.match(source, /getSwingMode: async \(\): Promise<.*> => this.state.slat.swingMode,/);
  assert.match(source, /setSwingMode: async \(value: .*\): Promise<void> => \{ this.state.slat.swingMode = value; \},/);
  assert.match(source, /getCurrentTiltAngle: async \(\): Promise<.*> => -90,/);
  assert.doesNotMatch(source, /throw new Error|currentTiltAngle:|getName|setName|\.update[A-Z]/);
});

test('repeated services generate distinct state and per-instance handler types', async (t) => {
  const { options } = await fixture(t);
  await createPlugin({ ...options, services: [
    { fanv2: ['rotationSpeed'] }, { switch: [] }, { heaterCooler: { heat: [] } },
    { slat: [] }, { fanv2: ['currentFanState'] }, { switch: [] },
  ] });
  const source = await readFile(join(options.destination, 'src/switch.ts'), 'utf8');
  for (const key of ['switch1', 'switch2', 'fanv21', 'fanv22']) {
    assert.ok(source.includes(`public readonly ${key}: ServiceUpdates['${key}'] = createServiceHandlers(services, '${key}'`));
    assert.ok(source.includes(`    ${key}: {`));
  }
  assert.match(source, /this.state.switch1.on = value/);
  assert.match(source, /this.state.switch2.on = value/);
  assert.match(source, /this.state.fanv21.rotationSpeed = value/);
  assert.doesNotMatch(source, /this.state.fanv22.rotationSpeed|Handlers\['fanv21'\]\['getCurrentFanState'\]/);
  assert.match(source, /Handlers\['fanv22'\]\['getCurrentFanState'\]/);
});

test('development CLI accepts catalog declarations as JSON', async (t) => {
  const { options } = await fixture(t);
  const args = [
    require.resolve('../dist/generate-cli.js'),
    '--package-name', options.packageName,
    '--display-name', options.displayName,
    '--platform-alias', options.platformAlias,
    '--destination', options.destination,
    '--services', '[{"fanv2":["currentFanState"]}]',
  ];
  execFileSync(process.execPath, args);
  const source = await readFile(join(options.destination, 'src/fanv2.ts'), 'utf8');
  assert.deepEqual(handlerNames(source), ['getActive', 'setActive', 'getCurrentFanState']);
});

test('TypeScript callers can infer ordered service tuples and reject unsupported selections', async (t) => {
  const { root, options } = await fixture(t);
  const filename = join(root, 'caller.cts');
  await writeFile(filename, `
import { createPlugin } from ${JSON.stringify(require.resolve('../dist/create-plugin.js'))};
const options = ${JSON.stringify(options)};
createPlugin({ ...options, services: [
  { heaterCooler: { heat: [] } }, { fanv2: ['rotationSpeed'] }, { slat: [] },
] });
createPlugin({ ...options, services: [{ switch: [] }, { heaterCooler: { heat: [] } }, { switch: [] }] });
createPlugin({ ...options, services: [{ heaterCooler: { heat: [] } }, { switch: [] }] });
// @ts-expect-error Unsupported optional characteristic
createPlugin({ ...options, services: [{ switch: ['rotationSpeed'] }] });
createPlugin({ ...options, services: [{ fanv2: [] }, { slat: [] }] });
const invalidSubtype = [{ heaterCooler: { heat: [], warm: [] } }] as const;
// @ts-expect-error Unknown subtype key even on a predeclared selection
createPlugin({ ...options, services: invalidSubtype });
`);
  execFileSync(process.execPath, [
    require.resolve('typescript/bin/tsc'), '--noEmit', '--strict', '--skipLibCheck',
    '--module', 'node16', filename,
  ]);
});
