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
  assert.match(entry, /createAccessory\(\{ implementation: MySwitch, services: \[\{ switch: \[\] \}\] \}\)/);
  const implementation = await readFile(join(options.destination, 'src/switch.ts'), 'utf8');
  assert.match(implementation, /readonly switch: SwitchHandlers/);
  assert.match(implementation, /getOn: async \(\).*=> this\.#on/);
  assert.match(implementation, /setOn: async \(value: boolean\).*=> \{/);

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
    [{ accessoryType: 'Light' }, /only supported accessory/],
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
