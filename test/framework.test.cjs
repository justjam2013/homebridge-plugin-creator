const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { createSchemaPlugin } = require('homebridge-plugin-creator/framework');

function consumerFixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'homebridge-consumer-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, 'package.json'), JSON.stringify({
    name: 'homebridge-example',
  }));
  mkdirSync(join(directory, 'node_modules'));
  symlinkSync(join(__dirname, '..'), join(directory, 'node_modules', 'homebridge-plugin-creator'), 'dir');
  copyFileSync(join(__dirname, 'fixtures/config.schema.json'), join(directory, 'config.schema.json'));
  const moduleLocation = join(directory, 'dist', 'nested', 'index.js');
  mkdirSync(join(directory, 'dist', 'nested'), { recursive: true });
  writeFileSync(moduleLocation, '');
  return { directory, moduleLocation };
}

async function loadHomebridgeAPI() {
  const { dirname } = require('node:path');
  const { HomebridgeAPI } = await import(pathToFileURL(join(dirname(require.resolve('homebridge')), 'api.js')).href);
  return HomebridgeAPI;
}

const { loadPackageSchema, schemaFingerprint } = require('../dist/framework/package-schema.js');
const { compileConfigValidator, validateConfigCopy } = require('../dist/framework/validate-config.js');

// These runtime tests isolate validation/reconciliation from generation.
function createPlugin(options) {
  return createSchemaPlugin(schemaFingerprint(loadPackageSchema(options.moduleLocation).schema), options);
}

test('registers the consumer platform and accepts Homebridge lifecycle calls', async (t) => {
  const { moduleLocation } = consumerFixture(t);
  const { createSchemaPlugin: createEsmPlugin } = await import('homebridge-plugin-creator/framework');
  const api = new EventEmitter();
  let Platform;
  api.registerPlatform = (plugin, alias, constructor) => {
    assert.equal(plugin, 'homebridge-example');
    assert.equal(alias, 'Example');
    Platform = constructor;
  };

  createEsmPlugin(schemaFingerprint(loadPackageSchema(moduleLocation).schema), { moduleLocation: pathToFileURL(moduleLocation).href, accessories: {} })(api);
  const log = { error: message => assert.fail(message) };
  const first = new Platform(log, { platform: 'Example', token: 'first-token' }, api);
  first.configureAccessory({ UUID: 'first' });
  api.emit('didFinishLaunching');
  api.emit('shutdown');
  assert.deepEqual(api.eventNames(), []);
  assert.deepEqual(Object.keys(first), []);
});

test('loads package metadata and applies defaults to independent copies', (t) => {
  const { moduleLocation } = consumerFixture(t);
  const { metadata, schema } = loadPackageSchema(moduleLocation);
  assert.deepEqual(metadata, {
    pluginName: 'homebridge-example',
    platformName: 'Example',
  });
  const validate = compileConfigValidator(schema);
  const raw = {
    name: 'Kitchen',
    platform: 'homebridge-example.Example',
    _bridge: { username: 'AA:BB:CC:DD:EE:FF' },
    enabled: false,
    token: 'configured',
    devices: [{ id: 'first' }],
  };
  const first = validateConfigCopy(raw, validate);
  const second = validateConfigCopy(raw, validate);
  assert.deepEqual(first, {
    ...raw,
    devices: [{ id: 'first', active: true }],
    settings: { interval: 5, label: 'device' },
  });
  assert.equal(raw.settings, undefined);
  assert.deepEqual(raw.devices, [{ id: 'first' }]);
  assert.notStrictEqual(first.settings, second.settings);
  assert.notStrictEqual(first._bridge, raw._bridge);
});

test('normalizes nullable without relaxing enum, const or string constraints', (t) => {
  const { moduleLocation } = consumerFixture(t);
  const { schema } = loadPackageSchema(moduleLocation);
  assert.deepEqual(schema.properties.note, { type: ['string', 'null'], minLength: 2 });
  assert.deepEqual(schema.properties.mode.enum, ['auto', 'manual']);
  assert.equal(schema.properties.constant.const, 'fixed');
  const validate = compileConfigValidator(schema);
  const raw = { platform: 'Example', token: 'configured' };
  assert.ok(validateConfigCopy({ ...raw, note: null, clearable: null, mode: 'auto', constant: 'fixed' }, validate));
  for (const invalid of [{ note: 'x' }, { note: 2 }, { mode: null }, { constant: null }, { constant: 'other' }]) {
    assert.equal(validateConfigCopy({ ...raw, ...invalid }, validate), undefined);
  }
});

test('applies defaults in local references and allOf without creating optional objects', (t) => {
  const { moduleLocation } = consumerFixture(t);
  const validate = compileConfigValidator(loadPackageSchema(moduleLocation).schema);
  const raw = { platform: 'Example', token: 'configured', refSettings: {}, combined: { count: 3 } };
  const result = validateConfigCopy(raw, validate);
  assert.deepEqual(result.refSettings, { count: 2, text: 'ready' });
  assert.deepEqual(result.combined, { count: 3, text: 'ready', enabled: true, unit: 'items' });
  assert.deepEqual(raw.refSettings, {});
  assert.deepEqual(raw.combined, { count: 3 });
  const absent = validateConfigCopy({ platform: 'Example', token: 'configured' }, validate);
  assert.equal(absent.refSettings, undefined);
  assert.equal(absent.combined, undefined);
});

test('protects platform and _bridge through root composition and local references', (t) => {
  const { directory, moduleLocation } = consumerFixture(t);
  const path = join(directory, 'config.schema.json');
  function useSchema(schema) {
    writeFileSync(path, JSON.stringify({ pluginType: 'platform', pluginAlias: 'Example', schema: { type: 'object', ...schema } }));
  }

  for (const field of ['platform', '_bridge']) {
    const properties = { [field]: { type: 'number' } };
    for (const schema of [
      { properties },
      { allOf: [{ properties }] },
      { if: { properties } },
      { allOf: [{ $ref: '#/$defs/Override' }], $defs: { Override: { properties } } },
      { patternProperties: { [`^${field}$`]: {} } },
    ]) {
      useSchema(schema);
      assert.throws(() => createPlugin({ moduleLocation, accessories: {} }), new RegExp(`reserved Homebridge field "${field}"`));
    }
  }

  useSchema({ properties: { name: { default: 'Kitchen', minLength: 2 } } });
  const validate = compileConfigValidator(loadPackageSchema(moduleLocation).schema);
  assert.deepEqual(validateConfigCopy({ platform: 'Example', _bridge: {} }, validate),
    { platform: 'Example', _bridge: {}, name: 'Kitchen' });
  assert.equal(validateConfigCopy({ platform: 1 }, validate), undefined);
  assert.equal(validateConfigCopy({ platform: 'Example', _bridge: 'bridge' }, validate), undefined);
  assert.equal(validateConfigCopy({ platform: 'Example', name: 'x' }, validate), undefined);
  useSchema({ allOf: [{ properties: { name: { type: 'string', nullable: true } } }] });
  assert.throws(() => createPlugin({ moduleLocation, accessories: {} }), /Homebridge field "name" must use type "string"/);
});

test('logs validation errors without changing input and accepts later valid instances', (t) => {
  const { moduleLocation } = consumerFixture(t);
  const api = new EventEmitter();
  let Platform;
  api.registerPlatform = (_plugin, _alias, constructor) => { Platform = constructor; };
  createPlugin({ moduleLocation, accessories: {} })(api);

  const errors = [];
  const log = { error: message => errors.push(message) };
  const raw = {
    platform: 'Example',
    enabled: 'true',
    unexpected: 'preserve me',
    settings: { interval: null },
    devices: [{ id: 'duplicate' }, { id: 'duplicate' }],
  };
  const invalid = new Platform(log, raw, api);
  invalid.configureAccessory({});
  api.emit('didFinishLaunching');
  api.emit('shutdown');
  assert.deepEqual(api.eventNames(), []);
  assert.match(errors.join('\n'), /\[Example\].*required.*"token"/);
  assert.match(errors.join('\n'), /additional properties.*"unexpected"/);
  assert.match(errors.join('\n'), /\/enabled: must be boolean/);
  assert.match(errors.join('\n'), /\/settings\/interval: must be integer/);
  assert.match(errors.join('\n'), /\/devices:.*uniqueItemProperties/);
  assert.equal(raw.unexpected, 'preserve me');
  assert.equal(raw.settings.label, undefined);
  assert.equal(raw.enabled, 'true');

  const errorCount = errors.length;
  const nextApi = new EventEmitter();
  nextApi.registerPlatform = api.registerPlatform;
  createPlugin({ moduleLocation, accessories: {} })(nextApi);
  new Platform(log, { platform: 'Example', token: 'configured' }, api);
  assert.equal(errors.length, errorCount);
});

test('resolves deterministically and reports a missing schema at the nearest package boundary', (t) => {
  const { directory, moduleLocation } = consumerFixture(t);
  const definition = { moduleLocation: pathToFileURL(moduleLocation), accessories: {} };
  assert.equal(typeof createPlugin(definition), 'function');
  assert.throws(() => createPlugin({ ...definition, moduleLocation: 'dist/index.js' }), /absolute module filename/);

  mkdirSync(join(directory, 'dist'), { recursive: true });
  writeFileSync(join(directory, 'dist', 'package.json'), '{"name":"nested","version":"1.0.0"}');
  assert.throws(() => createPlugin(definition), error => {
    assert.ok(error.message.includes(join(directory, 'dist', 'config.schema.json')));
    return true;
  });
});

test('generates Config with the required fields and materialized defaults', (t) => {
  const { directory, moduleLocation } = consumerFixture(t);
  const root = join(__dirname, '..');
  const output = join(directory, 'config.generated.ts');
  execFileSync(process.execPath, [
    '--import', 'tsx', 'src/framework/generate-config.ts', moduleLocation, output,
  ], { cwd: root });

  const check = join(directory, 'check.ts');
  writeFileSync(check, `
    import type { Config } from './config.generated.js';
    // @ts-expect-error Referenced helper declarations are private to the generated module.
    import type { Referenced } from './config.generated.js';
    const validated: Config = {
      platform: 'Example', token: 'secret', enabled: true,
      settings: { interval: 5, label: 'device' }, devices: [{ id: 'a', active: true }],
      accessories: [{ id: 'serial', name: 'Lamp', type: 'mySwitch', channel: 2, enabled: true }],
    };
    const { platform, token, enabled: defaulted, ...withoutRequiredFields } = validated;
    // @ts-expect-error Homebridge supplies the required platform field.
    const missingPlatform: Config = { ...withoutRequiredFields, token, enabled: defaulted };
    // @ts-expect-error Legacy property-level required is reflected in Config.
    const missingToken: Config = { ...withoutRequiredFields, platform, enabled: defaulted };
    // @ts-expect-error The default makes enabled required in Config.
    const missingDefault: Config = { ...withoutRequiredFields, platform, token };
    const nullable: Config = { ...validated, note: null, clearable: null };
    // @ts-expect-error Nullable does not widen enum.
    const invalidEnum: Config = { ...validated, mode: null };
    // @ts-expect-error Nullable does not widen const.
    const invalidConst: Config = { ...validated, constant: null };
    // @ts-expect-error A default inside a reference is materialized.
    const missingRefDefault: Config = { ...validated, refSettings: { count: 2 } };
    // @ts-expect-error A default from allOf is materialized.
    const missingAllOfDefault: Config = { ...validated, combined: { count: 2, text: 'ready', unit: 'items' } };
    const combined: Config = { ...validated, combined: { count: 2, text: 'ready', enabled: true, unit: 'items' } };
    if (combined.combined) {
      const count: number = combined.combined.count;
      const enabled: boolean = combined.combined.enabled;
      const unit: string = combined.combined.unit;
    }
    // @ts-expect-error The framework requires a string ID.
    const wrongId: Config = { ...validated, accessories: [{ id: 1, name: 'Lamp', type: 'mySwitch', channel: 2, enabled: true }] };
    // @ts-expect-error The framework requires a name.
    const missingName: Config = { ...validated, accessories: [{ id: 'serial', type: 'mySwitch', channel: 2, enabled: true }] };
    // @ts-expect-error The framework requires an implementation key.
    const missingType: Config = { ...validated, accessories: [{ id: 'serial', name: 'Lamp', channel: 2, enabled: true }] };
    // @ts-expect-error The developer's channel is required.
    const missingChannel: Config = { ...validated, accessories: [{ id: 'serial', name: 'Lamp', type: 'mySwitch', enabled: true }] };
    // @ts-expect-error The developer's enabled default is materialized.
    const missingAccessoryDefault: Config = { ...validated, accessories: [{ id: 'serial', name: 'Lamp', type: 'mySwitch', channel: 2 }] };
    if (validated.accessories) {
      const id: string = validated.accessories[0].id;
      const name: string = validated.accessories[0].name;
      const channel: number = validated.accessories[0].channel;
    }
    const enabled: boolean = validated.enabled;
    const interval: number = validated.settings.interval;
    if (validated.devices) {
      const active: boolean = validated.devices[0].active;
    }
    // @ts-expect-error An optional array is still optional after validation.
    validated.devices[0];
  `);
  execFileSync(process.execPath, [
    require.resolve('typescript/bin/tsc'), '--noEmit', '--strict', '--skipLibCheck', '--module', 'Node16', check,
  ], { cwd: directory, stdio: 'inherit' });
});

test('binds generated Switch contracts to runtime config and rejects stale schemas', async (t) => {
  const { directory, moduleLocation } = consumerFixture(t);
  const root = join(__dirname, '..');
  const schemaPath = join(directory, 'config.schema.json');
  const document = require(schemaPath);
  const item = document.schema.properties.accessories.items;
  item.required.push('settings');
  item.properties.settings = {
    properties: { host: { type: 'string', default: 'local.example' } },
  };
  item.properties.optionalSettings = {
    type: 'object', nullable: true, properties: { host: { type: 'string' } },
  };
  writeFileSync(schemaPath, JSON.stringify(document));
  execFileSync(process.execPath, [
    '--import', 'tsx', 'src/framework/generate-config.ts', moduleLocation,
    join(directory, 'config.generated.ts'),
  ], { cwd: root });

  const consumer = join(directory, 'consumer.ts');
  writeFileSync(consumer, `
    import { createPlugin, type Switch, type SwitchContext } from './config.generated.js';

    export const calls: string[] = [];

    class LanSwitch implements Switch {
      public readonly type = 'switch';
      public async setup({ config }: SwitchContext): Promise<void> {
        calls.push('lan:' + config.settings.host.toUpperCase() + ':' + config.channel.toFixed());
      }
      public async getOn(): Promise<boolean> { return false; }
      public async setOn(_value: boolean): Promise<void> {}
    }

    class BackupSwitch extends LanSwitch {
      public override setup({ config }: SwitchContext): Promise<void> {
        const settings = config.optionalSettings;
        calls.push('backup:' + config.settings.host + ':' + (settings === null));
        return Promise.resolve();
      }
    }

    export const register = (moduleLocation: string) =>
      createPlugin({ moduleLocation, accessories: { lan: LanSwitch, backup: BackupSwitch } });
  `);
  execFileSync(process.execPath, [
    require.resolve('typescript/bin/tsc'), '--strict', '--skipLibCheck', '--module', 'Node16', consumer,
  ], { cwd: directory, stdio: 'inherit' });
  const { register, calls } = require(join(directory, 'consumer.js'));
  const HomebridgeAPI = await loadHomebridgeAPI();
  const errors = [];
  const log = { error: message => errors.push(message) };
  const registered = [];

  async function launch(accessories) {
    const api = new HomebridgeAPI();
    api.on('registerPlatformAccessories', entries => registered.push(...entries));
    api.on('registerPlatform', (_alias, Platform) => {
      new Platform(log, { platform: 'Example', token: 'configured', accessories });
    });
    register(moduleLocation)(api);
    api.signalFinished();
    await new Promise(setImmediate);
  }

  const first = { id: 'a', name: 'First', type: 'lan', channel: 2, settings: {} };
  const second = { id: 'b', name: 'Backup', type: 'backup', channel: 3, settings: {}, optionalSettings: null };
  for (const invalid of [{ ...first, settings: 123 }, { ...first, channel: undefined }]) {
    await launch([invalid]);
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(registered, []);
  assert.match(errors.join('\n'), /settings: must be object/);
  assert.match(errors.join('\n'), /required.*"channel"/);

  await launch([first, second]);
  assert.deepEqual(calls, ['lan:LOCAL.EXAMPLE:2', 'backup:local.example:true']);
  assert.deepEqual(registered.map(accessory => accessory.displayName), ['First', 'Backup']);
  assert.deepEqual(first.settings, {});

  item.properties.settings.properties.host.default = 'changed.example';
  writeFileSync(schemaPath, JSON.stringify(document));
  assert.throws(() => register(moduleLocation), /Regenerate config.generated.ts/);

  for (const incompatible of ['string', ['object', 'integer']]) {
    item.properties.settings.type = incompatible;
    writeFileSync(schemaPath, JSON.stringify(document));
    assert.throws(() => loadPackageSchema(moduleLocation), /"properties" must use an object type/);
  }
});

test('generation reports defaults whose guarantees depend on a branch or evaluation order', (t) => {
  const { directory, moduleLocation } = consumerFixture(t);
  const defaultBranch = { properties: { value: { type: 'number', default: 1 } } };
  const cases = [
    [{ if: { required: ['other'] }, then: defaultBranch }, /conditional or competing default/],
    [{ allOf: [defaultBranch, { required: ['value'] }] }, /required in a separate subschema/],
    [{ allOf: [defaultBranch, defaultBranch] }, /conditional or competing default/],
    [{ properties: { tuple: {
      type: 'array', items: [{ type: 'number', default: 1 }], minItems: 1, additionalItems: false,
    } } }, /tuple item defaults/],
  ];
  for (const [schema, expected] of cases) {
    writeFileSync(join(directory, 'config.schema.json'), JSON.stringify({
      pluginType: 'platform', pluginAlias: 'Example', schema: { type: 'object', ...schema },
    }));
    assert.throws(() => execFileSync(process.execPath, [
      '--import', 'tsx', 'src/framework/generate-config.ts', moduleLocation, join(directory, 'generated.ts'),
    ], { cwd: join(__dirname, '..'), encoding: 'utf8', stdio: 'pipe' }),
    error => {
      assert.match(error.stderr, expected);
      return true;
    });
  }
});

test('package root is the Creator Homebridge initializer', () => {
  const { name } = require('../package.json');
  const { pluginAlias } = require('../config.schema.json');
  const api = new EventEmitter();
  let Platform;
  api.registerPlatform = (plugin, alias, constructor) => {
    assert.equal(plugin, name);
    assert.equal(alias, pluginAlias);
    Platform = constructor;
  };
  require('homebridge-plugin-creator')(api);
  assert.doesNotThrow(() => new Platform({}, { platform: pluginAlias }, api));
});

test('the framework entry point exposes only the initializer factory', () => {
  assert.deepEqual(Object.keys(require('homebridge-plugin-creator/framework')), ['createSchemaPlugin']);
});

test('validates standard accessory fields with developer extras and reserves identity declarations', (t) => {
  const { directory, moduleLocation } = consumerFixture(t);
  const validate = compileConfigValidator(loadPackageSchema(moduleLocation).schema);
  const base = { platform: 'Example', token: 'configured' };
  const first = { id: '__proto__', name: 'Kitchen', type: 'mySwitch', channel: 1 };
  const second = { id: ' __proto__ ', name: 'Kitchen', type: 'mySwitch', channel: 2 };
  assert.deepEqual(validateConfigCopy({ ...base, accessories: [first, second] }, validate).accessories,
    [{ ...first, enabled: true }, { ...second, enabled: true }]);
  assert.equal(first.enabled, undefined);
  for (const accessories of [
    null, {},
    [{ ...first, id: undefined }], [{ ...first, id: '' }], [{ ...first, id: 7 }],
    [{ ...first, name: undefined }], [{ ...first, name: '  ' }], [{ ...first, name: 7 }],
    [{ ...first, channel: '1' }], [{ ...first, extra: 'unexpected' }],
    [first, { ...first, name: 'Different' }],
  ]) {
    assert.equal(validateConfigCopy({ ...base, accessories }, validate), undefined);
  }

  for (const spec of [
    { properties: { accessories: { default: [] } } },
    { properties: { accessories: { items: { properties: { id: { default: 'assigned' } } } } } },
    { properties: { accessories: { items: { required: ['name'] } } } },
    { properties: { accessories: { items: { properties: { type: { const: 'mySwitch' } } } } } },
    { allOf: [{ properties: { accessories: { type: 'null' } } }] },
    { patternProperties: { '^accessories$': { type: 'null' } } },
  ]) {
    writeFileSync(join(directory, 'config.schema.json'), JSON.stringify({
      pluginAlias: 'Example', pluginType: 'platform', schema: { type: 'object', ...spec },
    }));
    assert.throws(() => createPlugin({ moduleLocation, accessories: {} }), /framework owns|reserved.*field/i);
  }
});

test('reconciles serialized Homebridge accessories only with valid config and established ownership', async () => {
  const HomebridgeAPI = await loadHomebridgeAPI();
  const initializer = require('homebridge-plugin-creator');
  const errors = [];
  const log = { error: message => errors.push(message) };
  const base = { platform: 'PluginCreator', name: 'First platform name' };
  const keep = { id: 'serial-1', name: 'First name', type: 'mySwitch' };
  const remove = { id: 'serial-2', name: 'Obsolete', type: 'mySwitch' };
  const add = { id: 'serial-3', name: 'New', type: 'mySwitch' };

  function prepare(config, cached = [], secondConfig) {
    const api = new HomebridgeAPI();
    const calls = { registered: [], updated: [], removed: [] };
    let Platform;
    api.on('registerPlatform', (_alias, constructor) => { Platform = constructor; });
    api.on('registerPlatformAccessories', entries => calls.registered.push(...entries));
    api.on('updatePlatformAccessories', entries => calls.updated.push(...entries));
    api.on('unregisterPlatformAccessories', entries => calls.removed.push(...entries));
    initializer(api);
    const platform = new Platform(log, config);
    cached.forEach(entry => platform.configureAccessory(entry));
    if (secondConfig) {
      const second = new Platform(log, secondConfig);
      cached.forEach(entry => second.configureAccessory(entry));
    }
    return { api, calls, launch: async () => { api.signalFinished(); await new Promise(setImmediate); } };
  }

  const first = prepare({ ...base, accessories: [keep, remove] });
  assert.deepEqual(first.calls.registered, []);
  await first.launch();
  await first.launch();
  const [original, obsolete] = first.calls.registered;
  assert.equal(first.calls.registered.length, 2);
  const { platformAccessory: Accessory, hap } = first.api;
  const getOn = accessory => accessory.getService(hap.Service.Switch).getCharacteristic(hap.Characteristic.On);
  assert.equal(await getOn(original).handleGetRequest(), false);
  await getOn(original).handleSetRequest(true);
  assert.equal(await getOn(original).handleGetRequest(), true);
  assert.equal(await getOn(obsolete).handleGetRequest(), false);
  const restore = accessory => Accessory.deserialize(JSON.parse(JSON.stringify(Accessory.serialize(accessory))));
  const restored = restore(original);
  const old = restore(obsolete);
  const foreign = new Accessory('Foreign', hap.uuid.generate('foreign'));
  foreign.context = { ...original.context };
  const renamed = { ...keep, name: 'Renamed' };
  const nextConfig = { ...base, name: 'Renamed platform', accessories: [renamed, add] };
  const restart = prepare(nextConfig, [restored, old, foreign]);
  await restart.launch();
  assert.deepEqual(restart.calls.removed, [old]);
  assert.deepEqual(restart.calls.updated, [restored]);
  assert.equal(restart.calls.registered.length, 1);
  assert.equal(restart.calls.registered[0].displayName, add.name);
  assert.equal(restored.UUID, original.UUID);
  assert.equal(restored.services.filter(service => service.UUID === hap.Service.Switch.UUID).length, 1);
  await getOn(restored).handleSetRequest(true);
  assert.equal(await getOn(restored).handleGetRequest(), true);
  assert.match(errors.join('\n'), /^$/);
  assert.equal(restored.displayName, renamed.name);
  assert.equal(restored._associatedHAPAccessory.displayName, renamed.name);
  assert.equal(restored.getService(hap.Service.AccessoryInformation).getCharacteristic(hap.Characteristic.Name).value, renamed.name);

  const independent = prepare(nextConfig);
  await independent.launch();
  assert.equal(independent.calls.registered[0].UUID, original.UUID);
  assert.notEqual(independent.calls.registered[0], restored);

  const noChanges = { registered: [], updated: [], removed: [] };
  for (const invalid of [
    { ...base, accessories: [keep, renamed] },
    { ...base, accessories: [{ name: 'No ID', type: 'mySwitch' }] },
    { ...base, name: 9, accessories: [] },
    { ...base, accessories: [{ ...keep, type: 'toString' }] },
    { ...base, accessories: [{ ...keep, type: undefined }] },
    base,
  ]) {
    const unsafe = prepare(invalid, [restored, old]);
    await unsafe.launch();
    assert.deepEqual(unsafe.calls, noChanges);
    assert.equal(restored.displayName, renamed.name);
  }
  const duplicated = prepare(nextConfig, [restored, old], { ...base, accessories: [] });
  await duplicated.launch();
  assert.deepEqual(duplicated.calls, noChanges);
  assert.match(errors.join('\n'), /uniqueItemProperties/);
  assert.match(errors.join('\n'), /Unknown accessory implementation "toString"/);
  assert.match(errors.join('\n'), /Multiple platform instances/);

  const collision = new Accessory('Foreign with conflicting UUID', restored.UUID);
  const blocked = prepare(nextConfig, [collision, old]);
  await blocked.launch();
  assert.deepEqual(blocked.calls, noChanges);
  assert.match(errors.join('\n'), /Conflicting accessory UUID/);

  const legacy = new Accessory('Legacy', original.UUID);
  legacy.context = { ...original.context };
  const upgrade = prepare({ ...base, accessories: [keep] }, [legacy]);
  await upgrade.launch();
  assert.deepEqual(upgrade.calls.updated, [legacy]);
  assert.equal(await getOn(legacy).handleGetRequest(), false);

  const duplicate = restore(original);
  duplicate.addService(hap.Service.Switch, 'Duplicate', 'duplicate');
  const ambiguous = prepare({ ...base, accessories: [keep] }, [duplicate, old]);
  await ambiguous.launch();
  assert.deepEqual(ambiguous.calls, noChanges);
  assert.match(errors.join('\n'), /Multiple cached Switch services/);

  const empty = prepare({ ...base, accessories: [] }, [restored, old, foreign]);
  await empty.launch();
  assert.deepEqual(empty.calls.removed, [restored, old]);
});

test('awaits setup with the validated config and aborts reconciliation on implementation failures', async (t) => {
  const { moduleLocation } = consumerFixture(t);
  const { promise, resolve } = Promise.withResolvers();
  const configs = [];
  class WorkingSwitch {
    type = 'switch';
    setup(context) {
      assert.deepEqual(Object.keys(context), ['config']);
      configs.push(context.config);
      return promise;
    }
    async getOn() { throw new Error('read failed'); }
    async setOn() { throw new Error('write failed'); }
  }
  class FailedSwitch extends WorkingSwitch {
    async setup() { throw new Error('setup rejected'); }
  }
  class ThrowsDuringSetup extends WorkingSwitch {
    setup() { throw new Error('setup threw'); }
  }
  class WrongType extends WorkingSwitch { type = 'working'; }
  const implementations = {
    working: WorkingSwitch,
    failed: FailedSwitch,
    throws: ThrowsDuringSetup,
    wrongType: WrongType,
    invalid: class {},
    arrow: () => ({}),
  };
  for (const accessories of [null, [], { blank: null }, { ' ': WorkingSwitch }]) {
    assert.throws(() => createPlugin({ moduleLocation, accessories }), /[Aa]ccessory registration/);
  }

  const HomebridgeAPI = await loadHomebridgeAPI();
  function start(accessories, cached = []) {
    const api = new HomebridgeAPI();
    let Platform;
    const changes = [];
    const errors = [];
    api.on('registerPlatform', (_alias, constructor) => { Platform = constructor; });
    for (const event of ['registerPlatformAccessories', 'updatePlatformAccessories', 'unregisterPlatformAccessories']) {
      api.on(event, entries => changes.push(...entries));
    }
    createPlugin({ moduleLocation, accessories: implementations })(api);
    const platform = new Platform({ error: message => errors.push(message) }, {
      platform: 'Example', token: 'configured', accessories,
    });
    cached.forEach(accessory => platform.configureAccessory(accessory));
    api.signalFinished();
    return { api, changes, errors };
  }

  const config = { id: 'working', name: 'Working', type: 'working', channel: 1 };
  const running = start([config]);
  assert.deepEqual(configs, [{ ...config, enabled: true }]);
  assert.equal(Object.hasOwn(config, 'enabled'), false);
  assert.deepEqual(running.changes, []);
  resolve();
  await new Promise(setImmediate);
  assert.equal(running.changes.length, 1);
  const [original] = running.changes;
  const { Service, Characteristic } = running.api.hap;
  const on = original.getService(Service.Switch).getCharacteristic(Characteristic.On);
  await assert.rejects(on.handleGetRequest());
  await assert.rejects(on.handleSetRequest(true));
  assert.match(running.errors.join('\n'), /GET failed.*read failed/);
  assert.match(running.errors.join('\n'), /SET failed.*write failed/);

  for (const [type, failure] of [
    ['failed', /setup rejected/],
    ['throws', /setup threw/],
    ['wrongType', /Switch contract/],
    ['invalid', /Switch contract/],
    ['arrow', /not a constructor/],
  ]) {
    const Accessory = running.api.platformAccessory;
    const restored = Accessory.deserialize(JSON.parse(JSON.stringify(Accessory.serialize(original))));
    const failed = start([
      { ...config, name: 'Renamed' },
      { ...config, id: 'bad', type },
    ], [restored]);
    await new Promise(setImmediate);
    assert.deepEqual(failed.changes, []);
    assert.equal(restored.displayName, config.name);
    const restoredOn = restored.getService(Service.Switch).getCharacteristic(Characteristic.On);
    assert.equal(restoredOn.getHandler, undefined);
    assert.equal(restoredOn.setHandler, undefined);
    assert.match(failed.errors.join('\n'), failure);
  }
});

test('stops setup and leaves cached accessories untouched after shutdown', async (t) => {
  const { moduleLocation } = consumerFixture(t);
  const HomebridgeAPI = await loadHomebridgeAPI();
  const { promise, resolve } = Promise.withResolvers();
  const setups = [];
  class PendingSwitch {
    type = 'switch';
    setup({ config }) {
      setups.push(config.id);
      return promise;
    }
    async getOn() { return false; }
    async setOn() {}
  }

  const api = new HomebridgeAPI();
  const first = { id: 'first', name: 'Renamed', type: 'pending', channel: 1 };
  const second = { ...first, id: 'second' };
  const marker = 'homebridge-plugin-creator:accessory:v1';
  const uuid = api.hap.uuid.generate(JSON.stringify([marker, 'homebridge-example', 'Example', first.id]));
  const cached = new api.platformAccessory('Original', uuid);
  cached.context[marker] = first.id;
  const service = cached.addService(api.hap.Service.Switch, 'Original');
  api.on('registerPlatform', (_alias, Platform) => {
    const platform = new Platform({ error: assert.fail }, {
      platform: 'Example', token: 'configured', accessories: [first, second],
    });
    platform.configureAccessory(cached);
  });
  for (const event of ['registerPlatformAccessories', 'updatePlatformAccessories', 'unregisterPlatformAccessories']) {
    api.on(event, () => assert.fail(event));
  }

  createPlugin({ moduleLocation, accessories: { pending: PendingSwitch } })(api);
  api.signalFinished();
  assert.deepEqual(setups, ['first']);
  api.signalShutdown();
  resolve();
  await new Promise(setImmediate);
  assert.deepEqual(setups, ['first']);
  assert.equal(cached.displayName, 'Original');
  assert.equal(service.getCharacteristic(api.hap.Characteristic.On).getHandler, undefined);
  api.signalFinished();
  await new Promise(setImmediate);
  assert.deepEqual(setups, ['first']);
});

test('reports failed cache apply operation and IDs after earlier changes', async () => {
  const HomebridgeAPI = await loadHomebridgeAPI();
  const api = new HomebridgeAPI();
  const errors = [];
  const calls = [];
  const marker = 'homebridge-plugin-creator:accessory:v1';
  const { name } = require('../package.json');
  const { pluginAlias } = require('../config.schema.json');
  const obsolete = new api.platformAccessory('Obsolete', api.hap.uuid.generate(
    JSON.stringify([marker, name, pluginAlias, 'obsolete']),
  ));
  obsolete.context[marker] = 'obsolete';
  api.on('registerPlatform', (_alias, Platform) => {
    const platform = new Platform({ error: message => errors.push(message) }, {
      platform: pluginAlias,
      accessories: [
        { id: 'new-1', name: 'New One', type: 'mySwitch' },
        { id: 'new-2', name: 'New Two', type: 'mySwitch' },
      ],
    });
    platform.configureAccessory(obsolete);
  });
  api.on('unregisterPlatformAccessories', entries => {
    assert.deepEqual(entries, [obsolete]);
    calls.push('removed');
  });
  api.on('registerPlatformAccessories', () => {
    calls.push('registration attempted');
    throw new Error('injected registration failure');
  });
  require('homebridge-plugin-creator')(api);
  api.signalFinished();
  await new Promise(setImmediate);
  assert.deepEqual(calls, ['removed', 'registration attempted']);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Register new accessories failed.*"new-1", "new-2".*injected registration failure/);
});
