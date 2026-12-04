import type { API, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig } from 'homebridge' with { "resolution-mode": "import" };

export interface PlatformContext {
  readonly pluginName: string;
  readonly platformName: string;
  readonly log: Logging;
  readonly config: PlatformConfig;
  readonly api: API;
}

export interface PlatformLifecycle {
  /** Called once per cached accessory as Homebridge restores it. */
  configureAccessory(accessory: PlatformAccessory): void;

  /** Called after Homebridge has restored cached accessories. */
  didFinishLaunching?(): void;

  /** Called when Homebridge shuts down. */
  shutdown?(): void;
}

export interface PluginDefinition {
  /** The consuming plugin's package.json name. */
  readonly pluginName: string;

  /** The platform name used in Homebridge config. */
  readonly platformName: string;

  /** Creates the lifecycle hooks and state for one configured platform instance. */
  createPlatform(context: PlatformContext): PlatformLifecycle;
}

export class DynamicPlatform implements DynamicPlatformPlugin {
  private readonly lifecycle: PlatformLifecycle;

  constructor(definition: PluginDefinition, log: Logging, config: PlatformConfig, api: API) {
    const { pluginName, platformName } = definition;
    this.lifecycle = definition.createPlatform({ pluginName, platformName, log, config, api });

    if (this.lifecycle.didFinishLaunching) {
      api.on('didFinishLaunching', () => this.lifecycle.didFinishLaunching?.());
    }
    if (this.lifecycle.shutdown) {
      api.on('shutdown', () => this.lifecycle.shutdown?.());
    }
  }

  configureAccessory(accessory: PlatformAccessory): void {
    this.lifecycle.configureAccessory(accessory);
  }
}
