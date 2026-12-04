const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');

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
