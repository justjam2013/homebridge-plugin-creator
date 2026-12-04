import type { Logging, PlatformConfig, PluginInitializer, API } from 'homebridge' with { "resolution-mode": "import" };
import { DynamicPlatform } from './dynamic-platform.js';
import type { PluginDefinition } from './dynamic-platform.js';

export function createPlugin(definition: PluginDefinition): PluginInitializer {
  const { pluginName, platformName } = definition;

  return (api) => {
    api.registerPlatform(pluginName, platformName, class extends DynamicPlatform {
      constructor(log: Logging, config: PlatformConfig, platformApi: API) {
        super(definition, log, config, platformApi);
      }
    });
  };
}
