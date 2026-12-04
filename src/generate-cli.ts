import { parseArgs } from 'node:util';
import { generatePlugin } from './generate-plugin.js';

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'package-name': { type: 'string' },
      'display-name': { type: 'string' },
      'platform-alias': { type: 'string' },
      destination: { type: 'string' },
    },
  });
  const {
    'package-name': packageName,
    'display-name': displayName,
    'platform-alias': platformAlias,
    destination,
  } = values;
  if (packageName === undefined || displayName === undefined || platformAlias === undefined
    || destination === undefined) {
    throw new Error('Usage: node dist/generate-cli.js --package-name NAME --display-name NAME --platform-alias ALIAS --destination DIRECTORY');
  }
  console.log(await generatePlugin({ packageName, displayName, platformAlias, destination }));
}

main().catch((error: unknown): void => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
