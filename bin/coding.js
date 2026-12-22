#!/usr/bin/env node
// Launcher for the bundled CLI. Keeps startup lean: no TypeScript at runtime.
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 20 || (major === 20 && minor < 10)) {
  console.error(`coding requires Node.js >= 20.10 (found ${process.versions.node})`);
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
await import(pathToFileURL(join(here, '..', 'dist', 'coding.js')).href);
