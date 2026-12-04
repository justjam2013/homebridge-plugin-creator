# homebridge-plugin-creator
Create Homebridge plugins

A TypeScript library for Homebridge dynamic platform plugins. Homebridge provides the runtime through the API it passes to the initializer.

Export the initializer from your plugin's entry point.

```ts
import type { PlatformAccessory } from 'homebridge' with { "resolution-mode": "import" };
import { createPlugin } from 'homebridge-plugin-framework';

export = createPlugin({
  pluginName: 'homebridge-example', // Must match this plugin's package.json name.
  platformName: 'Example', // Must match the platform value in Homebridge config.

  createPlatform({ log }) {
    const cachedAccessories = new Map<string, PlatformAccessory>();

    return {
      configureAccessory(accessory) {
        cachedAccessories.set(accessory.UUID, accessory);
      },

      didFinishLaunching() {
        log.info('Restored %d cached accessories', cachedAccessories.size);
      },
    };
  },
});
```

Homebridge calls `configureAccessory` for each restored accessory before
`didFinishLaunching`. Use it to retain the cached accessory and reconnect its
handlers. Each configured platform gets its own lifecycle object. The optional
`shutdown` hook can release resources. The hooks run synchronously.
