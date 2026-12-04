import type { DeviceConfiguration } from './device-schema.js';

export interface CatalogEntry {
  readonly label: string;
  readonly required: readonly string[];
  readonly optional: readonly string[];
  readonly companions: readonly string[];
  readonly subtypes?: Readonly<Record<string, readonly string[]>>;
}

export type CreatorCatalog = Readonly<Record<string, CatalogEntry>>;

export interface CreateArchiveRequest {
  readonly packageName: string;
  readonly displayName: string;
  readonly platformAlias: string;
  readonly services: readonly Readonly<Record<string, readonly string[] | Record<string, readonly string[]>>>[];
  readonly devices: DeviceConfiguration;
}

export interface ArchiveResponse {
  readonly filename: string;
  readonly base64: string;
}
