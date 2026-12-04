const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { createPlugin } = require('homebridge-plugin-framework');

test('registers the consumer platform and delivers lifecycle events to each instance', () => {
  const api = new EventEmitter();
  const contexts = [];
  const calls = [];
  const log = {};
  let Platform;
  api.registerPlatform = (pluginName, platformName, constructor) => {
    assert.equal(pluginName, 'homebridge-example');
    assert.equal(platformName, 'Example');
    Platform = constructor;
  };

  const initialize = createPlugin({
    pluginName: 'homebridge-example',
    platformName: 'Example',
    createPlatform(context) {
      contexts.push(context);
      const accessories = [];

      const lifecycle = {
        configureAccessory(accessory) {
          assert.equal(this, lifecycle);
          accessories.push(accessory);
        },
        didFinishLaunching() {
          calls.push([context.config.name, ...accessories]);
        },
        shutdown() {
          calls.push([context.config.name]);
        },
      };

      return lifecycle;
    },
  });

  initialize(api);
  const firstConfig = { name: 'First', platform: 'Example' };
  const first = new Platform(log, firstConfig, api);
  const second = new Platform(log, { name: 'Second', platform: 'Example' }, api);
  assert.deepEqual(contexts[0], {
    pluginName: 'homebridge-example',
    platformName: 'Example',
    log,
    config: firstConfig,
    api,
  });

  const firstAccessory = { UUID: 'first' };
  const secondAccessory = { UUID: 'second' };
  first.configureAccessory(firstAccessory);
  second.configureAccessory(secondAccessory);
  assert.deepEqual(calls, []);
  api.emit('didFinishLaunching');
  api.emit('shutdown');
  assert.deepEqual(calls, [
    ['First', firstAccessory],
    ['Second', secondAccessory],
    ['First'],
    ['Second'],
  ]);
});
