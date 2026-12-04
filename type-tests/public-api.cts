import { createPlugin } from 'homebridge-plugin-creator/framework';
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

const initializer: ReturnType<typeof createPlugin> = createPlugin({ moduleLocation: __filename });
createPlugin({ moduleLocation: new URL('file:///example/index.js') });
// @ts-expect-error The module location is required.
createPlugin({});
// @ts-expect-error Consumers cannot provide a platform factory.
createPlugin({ moduleLocation: __filename, createPlatform: () => ({}) });
// @ts-expect-error Consumers cannot supply a config type.
createPlugin<{ enabled: boolean }>({ moduleLocation: __filename });
// @ts-expect-error The initializer does not expose the Homebridge API.
initializer.api;
// @ts-expect-error The initializer does not expose the Homebridge logger.
initializer.log;
// @ts-expect-error The initializer does not expose a platform object.
initializer.platform;
