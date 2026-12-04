const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createPlugin } = require('../dist/create-plugin.js');

const framework = resolve(__dirname, '../vendor/homebridge-plugin-framework-0.1.0.tgz');
const platformAlias = 'Step7Smoke';
const pin = '031-45-154';
const switchType = '49';
const onType = '25';

function npm(cwd, ...args) {
  execFileSync('npm', args, { cwd, stdio: 'inherit' });
}

async function runBridge(host, storage, packageName, version, verify) {
  const bridge = spawn(process.execPath, [
    '--require', join(host, 'loopback.cjs'),
    join(host, 'node_modules/homebridge/bin/homebridge.js'),
    '--strict-plugin-resolution', '-P', join(host, 'node_modules', packageName),
    '-U', storage, '-Q', '-I',
  ]);
  let log = '';
  for (const stream of [bridge.stdout, bridge.stderr]) {
    stream.on('data', chunk => { log += chunk; });
  }
  // Observe exit immediately so startup failures and cleanup use the same promise.
  const exited = once(bridge, 'exit');
  try {
    const deadline = Date.now() + 20_000;
    let port;
    while (Date.now() < deadline && bridge.exitCode === null && bridge.signalCode === null) {
      port = log.match(/is running on port (\d+)/u)?.[1];
      if (port) break;
      await delay(100);
    }
    assert.ok(port, 'Homebridge did not start');
    assert.ok(log.includes('Homebridge v' + version + ' '), 'Unexpected Homebridge version');
    await verify(async (path, init) => {
      const response = await fetch('http://127.0.0.1:' + port + path, {
        ...init,
        signal: AbortSignal.timeout(5_000),
        headers: { authorization: pin, 'content-type': 'application/hap+json' },
      });
      assert.ok(response.ok, path + ' returned HTTP ' + response.status);
      return response.status === 204 ? undefined : response.json();
    });
  } catch (error) {
    throw new Error('Homebridge ' + version + ' smoke failed\n' + log, { cause: error });
  } finally {
    if (bridge.exitCode === null && bridge.signalCode === null) {
      bridge.kill('SIGTERM');
      const kill = setTimeout(() => bridge.kill('SIGKILL'), 8_000);
      try {
        await exited;
      } finally {
        clearTimeout(kill);
      }
    }
  }
}

async function packPlugin(root, name, services, version, devices) {
  const packageName = 'homebridge-step-7-' + name;
  const source = await createPlugin({
    packageName, platformAlias, displayName: 'Step 7 ' + name,
    destination: join(root, name), services, devices,
  });
  npm(source, 'install', '--no-save', framework, 'homebridge@' + version);
  assert.equal(require(join(source, 'node_modules/homebridge/package.json')).version, version);
  npm(source, 'pack', '--pack-destination', root);
  return packageName;
}

async function smoke(version, name, services, verify, mode = 'multiple') {
  const root = await mkdtemp(join(tmpdir(), 'homebridge-step-7-'));
  try {
    const packageName = await packPlugin(root, name, services, version, {
      mode,
      fields: [{ name: 'channel', type: 'integer', required: true, minimum: 1, default: 2 }],
    });
    const host = join(root, 'host');
    const storage = join(root, 'storage');
    await mkdir(host);
    await mkdir(storage);
    await writeFile(join(host, 'package.json'), '{"private":true}');
    // HAP's bind setting limits advertisements but its server listens on a
    // wildcard address. Keep the smoke's insecure test bridge on loopback.
    await writeFile(join(host, 'loopback.cjs'), `
      const { Server } = require('node:net');
      const listen = Server.prototype.listen;
      Server.prototype.listen = function (...args) {
        if (args[1] === '0.0.0.0' || args[1] === '::') args[1] = '127.0.0.1';
        return listen.apply(this, args);
      };
    `);
    npm(host, 'install', framework, join(root, packageName + '-0.1.0.tgz'), 'homebridge@' + version);
    const firstDevice = { id: 'first', name: 'First Device' };
    await writeFile(join(storage, 'config.json'), JSON.stringify({
      bridge: { name: 'Step 7 Smoke', username: '02:00:00:00:07:0A', pin, port: 0, bind: ['127.0.0.1'] },
      platforms: [{ platform: platformAlias, ...(mode === 'single'
        ? { device: firstDevice }
        : { accessories: [firstDevice, { id: 'second', name: 'Second Device', channel: 3 }] }) }],
    }));

    await verify(callback => runBridge(host, storage, packageName, version, callback), storage);
    console.log(`Homebridge ${version} passed generated ${name} build, pack and live checks`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function verifySingle(run, storage) {
  async function identity(request) {
    const { accessories } = await request('/accessories');
    const devices = accessories.flatMap(({ aid, services }) =>
      services.filter(service => service.type === switchType).map(service => ({ aid, iid: service.iid })));
    assert.equal(devices.length, 1);
    return devices[0];
  }

  let first;
  await run(async request => { first = await identity(request); });
  const cachePath = join(storage, 'accessories', 'cachedAccessories');
  const [before] = JSON.parse(await readFile(cachePath, 'utf8'));
  const configPath = join(storage, 'config.json');
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  config.platforms[0].device.name = 'Renamed Device';
  await writeFile(configPath, JSON.stringify(config));
  await run(async request => assert.deepEqual(await identity(request), first));
  const [after] = JSON.parse(await readFile(cachePath, 'utf8'));
  assert.equal(after.UUID, before.UUID);
}

async function verifySwitch(run, storage) {
  async function switches(request) {
    const { accessories } = await request('/accessories');
    const devices = accessories.flatMap(({ aid, services }) =>
      services.filter(service => service.type === switchType).map(service => ({ aid, service })));
    assert.equal(devices.length, 2);
    assert.notEqual(devices[0].aid, devices[1].aid);
    return devices.map(({ aid, service }) => {
      assert.equal(service.primary, true);
      assert.deepEqual(service.characteristics.map(characteristic => characteristic.type), [onType]);
      const [on] = service.characteristics;
      return { aid, iid: on.iid, value: on.value };
    });
  }

  let firstLaunch;
  await run(async request => {
    firstLaunch = await switches(request);
    assert.deepEqual(firstLaunch.map(device => device.value), [0, 0]);
    const [{ aid, iid }] = firstLaunch;
    await request('/characteristics', { method: 'PUT', body: JSON.stringify({
      characteristics: [{ aid, iid, value: true }],
    }) });
    assert.deepEqual((await switches(request)).map(device => device.value), [1, 0]);
  });
  const cached = JSON.parse(await readFile(join(storage, 'accessories', 'cachedAccessories'), 'utf8'));
  assert.equal(cached.length, 2);
  await run(async request => {
    assert.deepEqual(await switches(request), firstLaunch);
  });
}

async function verifyComposite(run) {
  await run(async request => {
    const { accessories } = await request('/accessories');
    const devices = accessories.filter(({ services }) => services.some(service => service.type === 'BC'));
    assert.equal(devices.length, 2);
    // Each tuple contains the HAP type, initial value, and a new value if writable.
    const expected = [
      ['BC', [
        ['B0', 0, 1], ['B1', 0], ['B2', 0, 2], ['11', 0], ['12', 0, 18],
        ['D', 10, 23], ['A7', 0, 1], ['29', 0, 42], ['B6', 0, 1], ['36', 0, 1],
      ]],
      ['B7', [['B0', 0, 1], ['AF', 0], ['BF', 0, 1], ['A7', 0, 1], ['28', 0, 1], ['29', 0, 67], ['B6', 0, 1]]],
      ['B9', [['AA', 0], ['C0', 0], ['C1', -90], ['C2', -90, 12], ['B6', 0, 1]]],
      [switchType, [[onType, 0, 1]]],
    ];
    const reads = [];
    const writes = [];
    for (const { aid, services } of devices) {
      const byType = new Map(services.map(service => [service.type, service]));
      assert.equal(services.length, 5); // AccessoryInformation and four declared services.
      for (const [type, characteristics] of expected) {
        const service = byType.get(type);
        assert.equal(services.filter(item => item.type === type).length, 1);
        assert.equal(service.primary === true, type === 'BC');
        if (type !== 'BC') assert.equal(service.linked?.length ?? 0, 0);
        assert.deepEqual(service.characteristics.map(item => item.type).sort(),
          [...(type === switchType ? [] : ['23']), ...characteristics.map(([id]) => id)].sort());
        for (const [characteristicType, initial, next] of characteristics) {
          const characteristic = service.characteristics.find(item => item.type === characteristicType);
          const id = { aid, iid: characteristic.iid };
          assert.equal(characteristic.value, initial);
          assert.equal(characteristic.perms.includes('pw'), next !== undefined);
          if (characteristicType === 'B2') assert.deepEqual(characteristic['valid-values'], [0, 1, 2]);
          reads.push({ ...id, value: initial });
          if (aid === devices[0].aid && next !== undefined) writes.push({ ...id, value: next });
        }
      }
      assert.deepEqual(byType.get('BC').linked.toSorted(), ['B7', 'B9'].map(type => byType.get(type).iid).sort());
    }

    async function verifyReads(expectedValues) {
      const { characteristics } = await request('/characteristics?id='
        + expectedValues.map(({ aid, iid }) => `${aid}.${iid}`).join(','));
      const byId = (left, right) => left.aid - right.aid || left.iid - right.iid;
      assert.deepEqual(characteristics.toSorted(byId), expectedValues.toSorted(byId));
    }

    await verifyReads(reads);
    const changed = new Map();
    for (const write of writes) {
      // After each write, verify the peer services and the other device as well.
      assert.equal(await request('/characteristics', {
        method: 'PUT', body: JSON.stringify({ characteristics: [write] }),
      }), undefined);
      changed.set(`${write.aid}.${write.iid}`, write.value);
      await verifyReads(reads.map(read => ({
        ...read, value: changed.get(`${read.aid}.${read.iid}`) ?? read.value,
      })));
    }
  });
}

async function verifyRepeated(run) {
  async function read(request) {
    const { accessories } = await request('/accessories');
    const devices = accessories.filter(({ services }) => services.some(service => service.type === 'BC'));
    assert.equal(devices.length, 2);
    return devices.map(({ aid, services }) => {
      const heaters = services.filter(service => service.type === 'BC');
      assert.equal(heaters.length, 2);
      const [heater, secondHeater] = heaters;
      const fans = services.filter(service => service.type === 'B7');
      const slats = services.filter(service => service.type === 'B9');
      const switches = services.filter(service => service.type === switchType);
      assert.equal(fans.length, 2);
      assert.equal(slats.length, 1);
      assert.equal(switches.length, 2);
      assert.deepEqual(services.filter(service => service.primary).map(service => service.iid), [switches[0].iid]);
      assert.deepEqual(heater.linked.toSorted(), [...fans, ...slats].map(service => service.iid).toSorted());
      for (const service of [secondHeater, ...switches, ...fans, ...slats]) {
        assert.equal(service.linked?.length ?? 0, 0);
      }
      assert.deepEqual(fans.map(service => service.characteristics.map(item => item.type).sort()),
        [['23', '29', 'B0'], ['23', 'AF', 'B0']]);
      const onCharacteristics = switches.map(service => {
        assert.deepEqual(service.characteristics.map(item => item.type), [onType]);
        const [on] = service.characteristics;
        return { aid, serviceIid: service.iid, iid: on.iid, value: on.value };
      });
      const identities = services.map(({ iid, type, characteristics }) => ({
        iid, type, characteristics: characteristics.map(item => item.iid),
      }));
      return { aid, onCharacteristics, identities };
    });
  }

  let firstLaunch;
  await run(async request => {
    firstLaunch = await read(request);
    const values = devices => devices.flatMap(device => device.onCharacteristics.map(item => item.value));
    assert.deepEqual(values(firstLaunch), [0, 0, 0, 0]);
    const { aid, iid } = firstLaunch[0].onCharacteristics[1];
    await request('/characteristics', { method: 'PUT', body: JSON.stringify({
      characteristics: [{ aid, iid, value: true }],
    }) });
    assert.deepEqual(values(await read(request)), [0, 1, 0, 0]);
  });
  await run(async request => {
    assert.deepEqual(await read(request), firstLaunch);
  });
}

async function packStandalones(version) {
  const root = await mkdtemp(join(tmpdir(), 'homebridge-step-7-standalones-'));
  try {
    for (const subtype of ['heat', 'cool', 'heatCool', 'auto']) {
      await packPlugin(root, 'heater-cooler-' + subtype.toLowerCase(), [{ heaterCooler: {
        [subtype]: ['lockPhysicalControls', 'rotationSpeed', 'swingMode', 'temperatureDisplayUnits'],
      } }], version);
    }
    await packPlugin(root, 'fanv2', [{ fanv2: [
      'currentFanState', 'targetFanState', 'lockPhysicalControls', 'rotationDirection', 'rotationSpeed', 'swingMode',
    ] }], version);
    await packPlugin(root, 'slat', [{ slat: ['swingMode', 'currentTiltAngle', 'targetTiltAngle'] }], version);
    console.log(`Homebridge ${version} passed standalone HeaterCooler (four subtypes), Fanv2 and Slat builds and packs`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function main() {
  const versions = process.argv.slice(2);
  assert.ok(versions.length > 0 && versions.every(version => /^2\.\d+\.\d+$/u.test(version)),
    'Supply one or more exact Homebridge 2.x versions');
  await packStandalones(versions.at(-1));
  for (const version of versions) {
    await smoke(version, 'single', [{ switch: [] }], verifySingle, 'single');
    await smoke(version, 'switch', [{ switch: [] }], verifySwitch);
    await smoke(version, 'composite', [
      { fanv2: ['currentFanState', 'targetFanState', 'lockPhysicalControls', 'rotationDirection', 'rotationSpeed', 'swingMode'] },
      { slat: ['swingMode', 'currentTiltAngle', 'targetTiltAngle'] },
      { heaterCooler: { auto: ['lockPhysicalControls', 'rotationSpeed', 'swingMode', 'temperatureDisplayUnits'] } },
      { switch: [] },
    ], verifyComposite);
    await smoke(version, 'repeated', [
      { switch: [] }, { fanv2: ['rotationSpeed'] }, { heaterCooler: { heat: [] } },
      { slat: [] }, { switch: [] }, { heaterCooler: { cool: [] } }, { fanv2: ['currentFanState'] },
    ], verifyRepeated);
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
