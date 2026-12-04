import { parseArgs } from 'node:util';
import type { Services } from 'homebridge-plugin-framework';
import { createPlugin } from './create-plugin.js';

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'package-name': { type: 'string' },
      'display-name': { type: 'string' },
      'platform-alias': { type: 'string' },
      destination: { type: 'string' },
      services: { type: 'string' },
    },
  });
  const {
    'package-name': packageName,
    'display-name': displayName,
    'platform-alias': platformAlias,
    destination,
    services: serviceJson,
  } = values;
  if (packageName === undefined || displayName === undefined || platformAlias === undefined
    || destination === undefined) {
    throw new Error('Usage: node dist/generate-cli.js --package-name NAME --display-name NAME --platform-alias ALIAS --destination DIRECTORY [--services JSON]');
  }
  // createPlugin validates the decoded declaration against the framework catalog.
  const services = serviceJson === undefined ? undefined : JSON.parse(serviceJson) as Services;
  console.log(await createPlugin({ packageName, displayName, platformAlias, destination, services }));
}

main().catch((error: unknown): void => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
