import { HomebridgePluginUiServer, RequestError } from '@homebridge/plugin-ui-utils';
import { strToU8, zipSync } from 'fflate';
import { serviceCatalog } from 'homebridge-plugin-framework';
import { renderPlugin } from './create-plugin.js';
import type { ArchiveResponse, CatalogEntry, CreatorCatalog } from './ui-contract.js';

const catalog: CreatorCatalog = Object.fromEntries(Object.entries(serviceCatalog).map(([key, spec]): [string, CatalogEntry] => [
  key,
  {
    label: spec.hapService,
    required: spec.required,
    optional: spec.optional,
    companions: spec.companions,
    ...('subtypes' in spec && {
      subtypes: Object.fromEntries(Object.entries(spec.subtypes).map(([name, subtype]) => [name, subtype.thresholds])),
    }),
  },
]));

function createArchive(payload: unknown): ArchiveResponse {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Expected a plugin definition');
  }
  const input = payload as Record<string, unknown>;
  if (Object.keys(input).some(key => !['packageName', 'displayName', 'platformAlias', 'services', 'devices'].includes(key))
    || !Array.isArray(input.services) || input.services.length > 50 || input.devices === undefined) {
    throw new Error('Provide a device configuration and up to 50 service instances');
  }
  const { packageName, files } = renderPlugin({
    packageName: input.packageName,
    displayName: input.displayName,
    platformAlias: input.platformAlias,
    services: input.services,
    devices: input.devices,
  }, true);
  const contents = Object.fromEntries(Object.entries(files).map(([path, content]) => [
    `${packageName}/${path}`, strToU8(content),
  ]));
  return {
    filename: `${packageName}.zip`,
    base64: Buffer.from(zipSync(contents)).toString('base64'),
  };
}

class CreatorUiServer extends HomebridgePluginUiServer {
  constructor() {
    super();
    this.onRequest('/catalog', (): CreatorCatalog => catalog);
    this.onRequest('/create', (payload: unknown): ArchiveResponse => {
      try {
        return createArchive(payload);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Unable to create the project archive';
        throw new RequestError(message, { message });
      }
    });
    this.ready();
  }
}

new CreatorUiServer();
