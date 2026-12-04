import type { API, DynamicPlatformPlugin, Logging, PlatformAccessory, PluginInitializer } from 'homebridge' with { "resolution-mode": "import" };
import type { ErrorObject, ValidateFunction } from 'ajv';
import { isObject, loadPackageSchema, schemaFingerprint } from './package-schema.js';
import { configuredAccessories, reconcileAccessories } from './reconcile-accessories.js';
import type { AccessoryConfig, SwitchConstructor } from './switch.js';
import { compileConfigValidator, validateConfigCopy } from './validate-config.js';

// Entry point used by generated modules. The generated wrapper checks each
// constructor against its concrete schema type before erasing that type here.
export function createSchemaPlugin(fingerprint: string, options: {
  readonly moduleLocation: string | URL;
  readonly accessories: Readonly<Record<string, SwitchConstructor<never>>>;
}): PluginInitializer {
  if (!isObject(options.accessories)) {
    throw new Error('Accessory registrations must be an object');
  }
  const registry: Map<string, SwitchConstructor<never>> = new Map();
  for (const [key, implementation] of Object.entries(options.accessories)) {
    if (key.trim().length === 0 || typeof implementation !== 'function') {
      throw new Error(`Invalid accessory registration for ${JSON.stringify(key)}`);
    }
    registry.set(key, implementation);
  }
  const { metadata, schema }: ReturnType<typeof loadPackageSchema> = loadPackageSchema(options.moduleLocation);
  if (schemaFingerprint(schema) !== fingerprint) {
    throw new Error(`[${metadata.platformName}] Configuration schema changed. Regenerate config.generated.ts and rebuild the plugin.`);
  }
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
        let config: unknown;
        try {
          config = validateConfigCopy(rawConfig, validate);
        } catch (error: unknown) {
          log.error(`[${metadata.platformName}] Failed to validate configuration: ${error instanceof Error ? error.message : String(error)}`);
          return;
        }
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
        for (const accessory of accessories) {
          if (!registry.has(accessory.type)) {
            log.error(`[${metadata.platformName}] Unknown accessory implementation ${JSON.stringify(accessory.type)} for ${JSON.stringify(accessory.id)}.`);
            return;
          }
        }
        this.#cached = [];
        let shuttingDown = false;
        api.on('shutdown', (): void => {
          shuttingDown = true;
          this.#cached = undefined;
        });
        api.on('didFinishLaunching', async (): Promise<void> => {
          const cached = this.#cached;
          if (cached === undefined) {
            return;
          }
          this.#cached = undefined;
          try {
            if (instances === 1) {
              // The fingerprint matched and Ajv validated the cloned config.
              // The generated module checked the registry against that shape.
              const validatedRegistry = registry as unknown as ReadonlyMap<string, SwitchConstructor<AccessoryConfig>>;
              await reconcileAccessories(api, log, metadata, accessories, cached, validatedRegistry, () => shuttingDown);
            }
          } catch (error: unknown) {
            log.error(`[${metadata.platformName}] Accessory reconciliation failed: ${error instanceof Error ? error.message : String(error)}`);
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
