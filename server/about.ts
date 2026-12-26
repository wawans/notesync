import { readFileSync } from 'node:fs';

interface PackageFile {
  version: string;
  repository: string;
}

const file = readFileSync(new URL('../package.json', import.meta.url), 'utf8');

/** Where everyone who uses this copy gets its source code. The licence demands that. */
export const { version, repository } = JSON.parse(file) as PackageFile;
