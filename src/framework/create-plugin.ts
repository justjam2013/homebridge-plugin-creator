import type { API, DynamicPlatformPlugin, Logging, PlatformAccessory, PluginInitializer } from 'homebridge' with { "resolution-mode": "import" };
import type { ErrorObject, ValidateFunction } from 'ajv';
import { loadPackageSchema } from './package-schema.js';
import { configuredAccessories, reconcileAccessories } from './reconcile-accessories.js';
import { compileConfigValidator, validateConfigCopy } from './validate-config.js';

export function createPlugin(options: { readonly moduleLocation: string | URL }): PluginInitializer {
  const { metadata, schema }: ReturnType<typeof loadPackageSchema> = loadPackageSchema(options.moduleLocation);
  const validate: ValidateFunction<unknown> = compileConfigValidator(schema);

  return (api: API): void => {
    let instances: number = 0;

    class Platform implements DynamicPlatformPlugin {
      #cached: PlatformAccessory[] | undefined;

      constructor(log: Logging, rawConfig: unknown) {
        instances += 1;
        if (instances > 1) {
          log.error(`[${metadata.platformName}] Multiple platform instances on one bridge. Skipping accessory reconciliation.`);
        }
        const config: unknown = validateConfigCopy(rawConfig, validate);
        if (config === undefined) {
          const errors: ErrorObject<string, Record<string, unknown>>[] = validate.errors ?? [];
          for (const error of errors) {
            const path: string = error.instancePath || '/';
            const property: unknown = error.keyword === 'required' ? error.params.missingProperty
              : error.keyword === 'additionalProperties' ? error.params.additionalProperty : undefined;
            const detail: string = typeof property === 'string' ? ` (${JSON.stringify(property)})` : '';
            log.error(`[${metadata.platformName}] Invalid configuration at ${path}: ${error.message}${detail}`);
          }
          return;
        }
        const accessories: ReturnType<typeof configuredAccessories> = configuredAccessories(config);
        if (accessories === undefined || instances > 1) {
          return;
        }
        const cached: PlatformAccessory[] = [];
        this.#cached = cached;
        api.once('didFinishLaunching', (): void => {
          try {
            if (instances === 1) {
              reconcileAccessories(api, log, metadata, accessories, cached);
            }
          } catch (error: unknown) {
            log.error(`[${metadata.platformName}] Accessory reconciliation failed: ${error instanceof Error ? error.message : String(error)}`);
          } finally {
            this.#cached = undefined;
          }
        });
      }

      public configureAccessory(accessory: PlatformAccessory): void {
        this.#cached?.push(accessory);
      }
    }

    api.registerPlatform(metadata.pluginName, metadata.platformName, Platform);
  };
}
