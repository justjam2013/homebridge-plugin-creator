const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { createPlugin } = require('homebridge-plugin-creator/framework');

function consumerFixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'homebridge-consumer-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, 'package.json'), JSON.stringify({
    name: 'homebridge-example',
  }));
  copyFileSync(join(__dirname, 'fixtures/config.schema.json'), join(directory, 'config.schema.json'));
  const moduleLocation = join(directory, 'dist', 'nested', 'index.js');
  mkdirSync(join(directory, 'dist', 'nested'), { recursive: true });
  writeFileSync(moduleLocation, '');
  return { directory, moduleLocation };
}

const { loadPackageSchema } = require('../dist/framework/package-schema.js');
const { compileConfigValidator, validateConfigCopy } = require('../dist/framework/validate-config.js');

test('registers the consumer platform and accepts Homebridge lifecycle calls', async (t) => {
  const { moduleLocation } = consumerFixture(t);
  const { createPlugin: createEsmPlugin } = await import('homebridge-plugin-creator/framework');
  const api = new EventEmitter();
  let Platform;
  api.registerPlatform = (plugin, alias, constructor) => {
    assert.equal(plugin, 'homebridge-example');
    assert.equal(alias, 'Example');
    Platform = constructor;
  };

  createEsmPlugin({ moduleLocation: pathToFileURL(moduleLocation).href })(api);
  const log = { error: message => assert.fail(message) };
  const first = new Platform(log, { platform: 'Example', token: 'first-token' }, api);
  const second = new Platform(log, { platform: 'Example', token: 'second-token' }, api);
  first.configureAccessory({ UUID: 'first' });
  second.configureAccessory({ UUID: 'second' });
  api.emit('didFinishLaunching');
  api.emit('shutdown');
  assert.deepEqual(api.eventNames(), []);
  assert.deepEqual(Object.keys(first), []);
  assert.deepEqual(Object.keys(second), []);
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
      assert.throws(() => createPlugin({ moduleLocation }), new RegExp(`reserved Homebridge field "${field}"`));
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
  assert.throws(() => createPlugin({ moduleLocation }), /Homebridge field "name" must use type "string"/);
});

test('logs validation errors without changing input and accepts later valid instances', (t) => {
  const { moduleLocation } = consumerFixture(t);
  const api = new EventEmitter();
  let Platform;
  api.registerPlatform = (_plugin, _alias, constructor) => { Platform = constructor; };
  createPlugin({ moduleLocation })(api);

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
  new Platform(log, { platform: 'Example', token: 'configured' }, api);
  assert.equal(errors.length, errorCount);
});

test('resolves deterministically and reports a missing schema at the nearest package boundary', (t) => {
  const { directory, moduleLocation } = consumerFixture(t);
  const definition = { moduleLocation: pathToFileURL(moduleLocation) };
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
    const enabled: boolean = validated.enabled;
    const interval: number = validated.settings.interval;
    if (validated.devices) {
      const active: boolean = validated.devices[0].active;
    }
    // @ts-expect-error An optional array is still optional after validation.
    validated.devices[0];
  `);
  execFileSync(process.execPath, [
    require.resolve('typescript/bin/tsc'), '--noEmit', '--strict', '--module', 'Node16', check,
  ], { cwd: directory, stdio: 'inherit' });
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
  assert.deepEqual(Object.keys(require('homebridge-plugin-creator/framework')), ['createPlugin']);
});
