const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once, on } = require('node:events');
const { test } = require('node:test');
const { strFromU8, unzipSync } = require('fflate');
const { serviceCatalog } = require('homebridge-plugin-framework');

test('Custom UI serves the catalog and validated ZIPs through Homebridge IPC', { timeout: 10_000 }, async () => {
  const child = fork(require.resolve('../homebridge-ui/server.js'), [], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const messages = on(child, 'message');
  const exit = once(child, 'exit');
  try {
    assert.equal((await messages.next()).value[0].action, 'ready');
    let requestId = 0;
    async function request(path, body) {
      child.send({ action: 'request', requestId: ++requestId, path, body });
      const [response] = (await messages.next()).value;
      assert.equal(response.action, 'response');
      assert.equal(response.payload.requestId, requestId);
      return response.payload;
    }

    const catalog = await request('/catalog');
    assert.equal(catalog.success, true);
    assert.deepEqual(Object.keys(catalog.data), Object.keys(serviceCatalog));
    assert.deepEqual(catalog.data.heaterCooler.subtypes.heat, ['heatingThresholdTemperature']);

    const packageName = 'homebridge-ui-test-plugin';
    const payload = {
      packageName, displayName: 'UI Test', platformAlias: 'UiTest',
      services: [{ heaterCooler: { cool: [] } }, { fanv2: [] }, { fanv2: ['rotationSpeed'] }, { switch: [] }],
      devices: {
        mode: 'single',
        fields: [{ name: 'channel', type: 'integer', description: 'Device channel', minimum: 1, maximum: 5, default: 2 }],
      },
    };
    for (const mode of ['single', 'multiple']) {
      const response = await request('/create', { ...payload, devices: { ...payload.devices, mode } });
      assert.equal(response.success, true, JSON.stringify(response.data));
      assert.equal(response.data.filename, packageName + '.zip');
      const files = unzipSync(Buffer.from(response.data.base64, 'base64'));
      const read = file => strFromU8(files[packageName + '/' + file]);
      assert.deepEqual(Object.keys(files).sort(), [
        '.gitignore', 'config.schema.json', 'package.json', 'src/heaterCooler.ts', 'src/index.ts', 'tsconfig.json',
      ].map(file => packageName + '/' + file).sort());
      const config = JSON.parse(read('config.schema.json'));
      assert.equal(config.deviceConfiguration, mode);
      const item = mode === 'single' ? config.schema.properties.device : config.schema.properties.accessories.items;
      assert.deepEqual(item.required, ['id', 'name']);
      assert.deepEqual(item.properties.channel, {
        type: 'integer', description: 'Device channel', minimum: 1, maximum: 5, default: 2,
      });
      assert.match(read('src/heaterCooler.ts'), /public readonly fanv22: ServiceUpdates\['fanv22'\]/u);
      assert.deepEqual(JSON.parse(read('package.json')).dependencies, { 'homebridge-plugin-framework': '0.1.0' });
    }

    for (const [override, expected] of [
      [{ services: [{ fanv2: [] }, ...payload.services] }, /primary service/u],
      [{ devices: { mode: 'single', fields: [{ name: 'id', type: 'number' }] } }, /field names/u],
      [{ devices: { mode: 'single', fields: [{ name: 'retry', type: 'integer', minimum: 1, default: 0 }] } }, /default.*bounds/iu],
      [{ destination: '/tmp/unexpected' }, /device configuration/u],
    ]) {
      const response = await request('/create', { ...payload, ...override });
      assert.equal(response.success, false);
      assert.match(response.data.message, expected);
    }
    assert.equal((await request('/unregistered')).success, false);
  } finally {
    await messages.return();
    if (child.connected) child.disconnect();
    await exit;
  }
});
