import type { API, DynamicPlatformPlugin, Logging, PlatformAccessory, PluginInitializer } from 'homebridge' with { "resolution-mode": "import" };
import type { ErrorObject, ValidateFunction } from 'ajv';
import { loadPackageSchema } from './package-schema.js';
import { compileConfigValidator, validateConfigCopy } from './validate-config.js';

export function createPlugin(options: { readonly moduleLocation: string | URL }): PluginInitializer {
  const { metadata, schema }: ReturnType<typeof loadPackageSchema> = loadPackageSchema(options.moduleLocation);
  const validate: ValidateFunction<unknown> = compileConfigValidator(schema);

  class Platform implements DynamicPlatformPlugin {
    constructor(log: Logging, rawConfig: unknown) {
      if (validateConfigCopy(rawConfig, validate) === undefined) {
        const errors: ErrorObject<string, Record<string, unknown>>[] = validate.errors ?? [];
        for (const error of errors) {
          const path: string = error.instancePath || '/';
          const property: unknown = error.keyword === 'required' ? error.params.missingProperty
            : error.keyword === 'additionalProperties' ? error.params.additionalProperty : undefined;
          const detail: string = typeof property === 'string' ? ` (${JSON.stringify(property)})` : '';
          log.error(`[${metadata.platformName}] Invalid configuration at ${path}: ${error.message}${detail}`);
        }
      }
    }

    public configureAccessory(_accessory: PlatformAccessory): void {
      // Homebridge requires this callback for dynamic platforms.
    }
  }

  return (api: API): void => {
    api.registerPlatform(metadata.pluginName, metadata.platformName, Platform);
  };
}
