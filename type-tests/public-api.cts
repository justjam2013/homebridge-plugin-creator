import { createPlugin, type Switch, type SwitchContext } from '../src/creator/config.generated.js';
// @ts-expect-error Factory context is internal.
import type { PlatformContext } from 'homebridge-plugin-creator/framework';
// @ts-expect-error Lifecycle is internal.
import type { PlatformLifecycle } from 'homebridge-plugin-creator/framework';
// @ts-expect-error The former generic plugin definition is gone.
import type { PluginDefinition } from 'homebridge-plugin-creator/framework';
// @ts-expect-error Metadata is internal.
import type { PluginMetadata } from 'homebridge-plugin-creator/framework';
// @ts-expect-error Module location needs no separately exported type.
import type { ModuleLocation } from 'homebridge-plugin-creator/framework';
// @ts-expect-error The platform implementation is internal.
import { Platform } from 'homebridge-plugin-creator/framework';

class MySwitch implements Switch {
  public readonly type = 'switch';
  public setup(context: SwitchContext): void {
    const id: string = context.config.id;
    // @ts-expect-error Context carries only config.
    context.api;
    // @ts-expect-error Schema-specific fields require narrowing.
    const channel: number = context.config.channel;
  }
  public async getOn(): Promise<boolean> { return false; }
  public async setOn(_value: boolean): Promise<void> {}
}

const initializer: ReturnType<typeof createPlugin> = createPlugin({ moduleLocation: __filename, accessories: { mySwitch: MySwitch } });
createPlugin({ moduleLocation: new URL('file:///example/index.js'), accessories: {} });
// @ts-expect-error The module location is required.
createPlugin({});
// @ts-expect-error Consumers cannot provide a platform factory.
createPlugin({ moduleLocation: __filename, accessories: {}, createPlatform: () => ({}) });
// @ts-expect-error Consumers cannot supply a config type.
createPlugin<{ enabled: boolean }>({ moduleLocation: __filename, accessories: { mySwitch: MySwitch } });
// @ts-expect-error The initializer does not expose the Homebridge API.
initializer.api;
// @ts-expect-error The initializer does not expose the Homebridge logger.
initializer.log;
// @ts-expect-error The initializer does not expose a platform object.
initializer.platform;

class WrongType {
  public readonly type = 'mySwitch';
  public setup = MySwitch.prototype.setup;
  public getOn = MySwitch.prototype.getOn;
  public setOn = MySwitch.prototype.setOn;
}
class MissingMethods { public readonly type = 'switch'; }
class NeedsArgument extends MySwitch {
  constructor(_required: string) { super(); }
}
// @ts-expect-error Only the HAP Switch discriminator is supported.
createPlugin({ moduleLocation: __filename, accessories: { wrong: WrongType } });
// @ts-expect-error Switch behavior must be complete.
createPlugin({ moduleLocation: __filename, accessories: { missing: MissingMethods } });
// @ts-expect-error The framework constructs the implementation without arguments.
createPlugin({ moduleLocation: __filename, accessories: { required: NeedsArgument } });
// @ts-expect-error The registration map is required.
createPlugin({ moduleLocation: __filename });

class NarrowContext extends MySwitch {
  public override setup(_context: SwitchContext & { config: { channel: number } }): void {}
}
// @ts-expect-error Registration cannot assume fields absent from the schema.
createPlugin({ moduleLocation: __filename, accessories: { narrow: NarrowContext } });

class NarrowSet extends MySwitch {
  public override async setOn(_value: true): Promise<void> {}
}
// @ts-expect-error The implementation must support both boolean values.
createPlugin({ moduleLocation: __filename, accessories: { narrow: NarrowSet } });
