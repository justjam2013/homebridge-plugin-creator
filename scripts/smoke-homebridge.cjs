const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createPlugin } = require('../dist/create-plugin.js');

const framework = resolve(__dirname, '../vendor/homebridge-plugin-framework-0.1.0.tgz');
const packageName = 'homebridge-step-7a-switch';
const platformAlias = 'Step7ASwitch';
const pin = '031-45-154';
const switchType = '49';
const onType = '25';

function npm(cwd, ...args) {
  execFileSync('npm', args, { cwd, stdio: 'inherit' });
}

async function runBridge(host, storage, version, verify) {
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

async function smoke(version) {
  const root = await mkdtemp(join(tmpdir(), 'homebridge-7a-'));
  try {
    const source = await createPlugin({
      packageName, platformAlias, displayName: 'Step 7A Switch', destination: join(root, 'source'),
    });
    npm(source, 'install', '--no-save', framework, 'homebridge@' + version);
    assert.equal(require(join(source, 'node_modules/homebridge/package.json')).version, version);
    npm(source, 'pack', '--pack-destination', root);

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
    await writeFile(join(storage, 'config.json'), JSON.stringify({
      bridge: { name: 'Step 7A Smoke', username: '02:00:00:00:07:0A', pin, port: 0, bind: ['127.0.0.1'] },
      platforms: [{ platform: platformAlias, accessories: [
        { id: 'first', name: 'First Switch' },
        { id: 'second', name: 'Second Switch' },
      ] }],
    }));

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
    await runBridge(host, storage, version, async request => {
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
    await runBridge(host, storage, version, async request => {
      assert.deepEqual(await switches(request), firstLaunch);
    });
    console.log('Homebridge ' + version + ' passed generated plugin build, pack, live GET/SET, and restart');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function main() {
  const versions = process.argv.slice(2);
  assert.ok(versions.length > 0 && versions.every(version => /^2\.\d+\.\d+$/u.test(version)),
    'Supply one or more exact Homebridge 2.x versions');
  for (const version of versions) {
    await smoke(version);
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
