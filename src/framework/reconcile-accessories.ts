import type { API, Logging, PlatformAccessory } from 'homebridge' with { "resolution-mode": "import" };
import { isObject } from './package-schema.js';
import type { PluginMetadata } from './package-schema.js';
import { isSwitch } from './switch.js';
import type { AccessoryConfig, Switch, SwitchConstructor } from './switch.js';

function isAccessoryConfig(value: unknown): value is AccessoryConfig {
  return isObject(value) && typeof value.id === 'string' && value.id.length > 0
    && typeof value.type === 'string' && value.type.trim().length > 0
    && typeof value.name === 'string' && value.name.trim().length > 0;
}

export function configuredAccessories(config: unknown): AccessoryConfig[] | undefined {
  if (!isObject(config) || !Array.isArray(config.accessories)) {
    return undefined;
  }
  const accessories: unknown[] = config.accessories;
  return accessories.every(isAccessoryConfig) ? accessories : undefined;
}

const ownershipKey: string = 'homebridge-plugin-creator:accessory:v1';

export async function reconcileAccessories(
  api: API,
  log: Logging,
  metadata: PluginMetadata,
  configured: readonly AccessoryConfig[],
  cached: readonly PlatformAccessory[],
  registry: ReadonlyMap<string, SwitchConstructor<AccessoryConfig>>,
  isShuttingDown: () => boolean,
): Promise<void> {
  const { pluginName, platformName }: PluginMetadata = metadata;
  // Homebridge routes by package and alias. Each bridge process has its own cache.
  const uuidFor = (id: string): string =>
    api.hap.uuid.generate(JSON.stringify([ownershipKey, pluginName, platformName, id]));

  const owned: Map<string, { accessory: PlatformAccessory; id: string }> = new Map();
  const occupied: Set<string> = new Set();
  for (const accessory of cached) {
    if (occupied.has(accessory.UUID)) {
      log.error(`[${platformName}] Duplicate cached accessory UUID. Skipping accessory reconciliation.`);
      return;
    }
    occupied.add(accessory.UUID);
    const context: unknown = accessory.context;
    const id: unknown = isObject(context) && Object.hasOwn(context, ownershipKey) ? context[ownershipKey] : undefined;
    if (typeof id === 'string' && id.length > 0 && accessory.UUID === uuidFor(id)) {
      owned.set(accessory.UUID, { accessory, id });
    }
  }

  const desired: Map<string, AccessoryConfig> = new Map();
  for (const config of configured) {
    const uuid: string = uuidFor(config.id);
    if (desired.has(uuid) || (occupied.has(uuid) && !owned.has(uuid))) {
      log.error(`[${platformName}] Conflicting accessory UUID ${uuid}. Skipping accessory reconciliation.`);
      return;
    }
    desired.set(uuid, config);
  }

  const { Service, Characteristic, HapStatusError, HAPStatus }: API['hap'] = api.hap;
  const prepared = [...desired].map(([uuid, config]) => {
    const restored: PlatformAccessory | undefined = owned.get(uuid)?.accessory;
    const accessory: PlatformAccessory = restored ?? new api.platformAccessory(config.name, uuid);
    const switches = accessory.services.filter(service => service.UUID === Service.Switch.UUID);
    if (switches.length > 1) {
      throw new Error(`Multiple cached Switch services for accessory ${JSON.stringify(config.id)}`);
    }
    return { accessory, config, restored, service: switches[0] };
  });

  // Finish setup for every instance before changing services or cached accessories.
  const ready: ((typeof prepared)[number] & { instance: Switch<AccessoryConfig> })[] = [];
  for (const entry of prepared) {
    if (isShuttingDown()) {
      return;
    }
    const { config } = entry;
    try {
      const Implementation: SwitchConstructor<AccessoryConfig> | undefined = registry.get(config.type);
      if (Implementation === undefined) {
        throw new Error('Missing implementation registration');
      }
      const instance: Switch<AccessoryConfig> = new Implementation();
      if (!isSwitch(instance)) {
        throw new Error('Implementation does not satisfy the Switch contract');
      }
      if (isShuttingDown()) {
        return;
      }
      await instance.setup({ config: Object.freeze(config) });
      ready.push({ ...entry, instance });
    } catch (error: unknown) {
      if (isShuttingDown()) {
        return;
      }
      throw new Error(`Setup failed for accessory ${JSON.stringify(config.id)} (${JSON.stringify(config.type)}): ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  type CacheEntry = { accessory: PlatformAccessory; id: string };
  const created: CacheEntry[] = [];
  const updated: CacheEntry[] = [];

  function apply(operation: string, entries: readonly CacheEntry[], action: (accessories: PlatformAccessory[]) => void): void {
    if (entries.length === 0 || isShuttingDown()) {
      return;
    }
    try {
      action(entries.map(entry => entry.accessory));
    } catch (error: unknown) {
      const ids = entries.map(entry => JSON.stringify(entry.id)).join(', ');
      throw new Error(`${operation} failed for accessory IDs [${ids}]: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }
  for (const { accessory, config, restored, service, instance } of ready) {
    const entry = { accessory, id: config.id };
    apply('Bind Switch', [entry], () => {
      const binding = service ?? accessory.addService(Service.Switch, config.name);
      const on = binding.getCharacteristic(Characteristic.On);
      const reportFailure = (operation: 'GET' | 'SET', error: unknown): never => {
        log.error(`[${platformName}] Switch ${operation} failed for ${JSON.stringify(config.id)}: ${error instanceof Error ? error.message : String(error)}`);
        throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
      };
      on.onGet(async (): Promise<boolean> => {
        try {
          const value: unknown = await instance.getOn();
          if (typeof value !== 'boolean') {
            throw new Error('getOn must return a boolean');
          }
          return value;
        } catch (error: unknown) {
          return reportFailure('GET', error);
        }
      });
      on.onSet(async (value): Promise<void> => {
        try {
          if (typeof value !== 'boolean') {
            throw new Error('On must be a boolean');
          }
          await instance.setOn(value);
        } catch (error: unknown) {
          reportFailure('SET', error);
        }
      });

      if (restored === undefined) {
        accessory.context[ownershipKey] = config.id;
        created.push(entry);
        return;
      }
      const info = accessory.getService(Service.AccessoryInformation);
      const renamed: boolean = accessory.displayName !== config.name
        || info?.getCharacteristic(Characteristic.Name).value !== config.name;
      accessory.updateDisplayName(config.name);
      if (renamed) {
        info?.updateCharacteristic(Characteristic.Name, config.name);
      }
      if (renamed || service === undefined) {
        updated.push(entry);
      }
    });
  }

  apply('Update cached accessories', updated, entries => api.updatePlatformAccessories(entries));
  const obsolete: CacheEntry[] = [...owned.values()].filter(entry => !desired.has(entry.accessory.UUID));
  apply('Unregister cached accessories', obsolete, entries => api.unregisterPlatformAccessories(pluginName, platformName, entries));
  // Free bridge capacity for replacements before registering them.
  apply('Register new accessories', created, entries => api.registerPlatformAccessories(pluginName, platformName, entries));
}
