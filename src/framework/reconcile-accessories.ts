import type { API, Logging, PlatformAccessory } from 'homebridge' with { "resolution-mode": "import" };
import { isObject } from './package-schema.js';
import type { PluginMetadata } from './package-schema.js';

interface AccessoryConfig {
  readonly id: string;
  readonly name: string;
}

function isAccessoryConfig(value: unknown): value is AccessoryConfig {
  return isObject(value) && typeof value.id === 'string' && value.id.length > 0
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

export function reconcileAccessories(
  api: API,
  log: Logging,
  metadata: PluginMetadata,
  configured: readonly AccessoryConfig[],
  cached: readonly PlatformAccessory[],
): void {
  const { pluginName, platformName }: PluginMetadata = metadata;
  // Homebridge routes by package and alias. Each bridge process has its own cache.
  const uuidFor = (id: string): string =>
    api.hap.uuid.generate(JSON.stringify([ownershipKey, pluginName, platformName, id]));

  const owned: Map<string, PlatformAccessory> = new Map();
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
      owned.set(accessory.UUID, accessory);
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

  const created: PlatformAccessory[] = [];
  const updated: PlatformAccessory[] = [];
  const { Service, Characteristic }: API['hap'] = api.hap;
  for (const [uuid, config] of desired) {
    const accessory: PlatformAccessory | undefined = owned.get(uuid);
    if (accessory === undefined) {
      const newAccessory: PlatformAccessory = new api.platformAccessory(config.name, uuid);
      newAccessory.context[ownershipKey] = config.id;
      created.push(newAccessory);
      continue;
    }
    const info = accessory.getService(Service.AccessoryInformation);
    if (accessory.displayName === config.name
      && accessory._associatedHAPAccessory.displayName === config.name
      && info?.getCharacteristic(Characteristic.Name).value === config.name) {
      continue;
    }
    if (typeof accessory.updateDisplayName === 'function') {
      accessory.updateDisplayName(config.name);
    } else {
      // Homebridge 1.x exposes both display names but has no updateDisplayName.
      accessory.displayName = config.name;
      accessory._associatedHAPAccessory.displayName = config.name;
    }
    info?.updateCharacteristic(Characteristic.Name, config.name);
    updated.push(accessory);
  }

  if (updated.length > 0) {
    api.updatePlatformAccessories(updated);
  }
  const obsolete: PlatformAccessory[] = [...owned.values()].filter(
    (accessory: PlatformAccessory): boolean => !desired.has(accessory.UUID),
  );
  if (obsolete.length > 0) {
    api.unregisterPlatformAccessories(pluginName, platformName, obsolete);
  }
  // Free bridge capacity for replacements before registering them.
  if (created.length > 0) {
    api.registerPlatformAccessories(pluginName, platformName, created);
  }
}
