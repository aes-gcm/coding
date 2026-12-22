import { setup } from './setup.js';

setup().catch((e: Error) => {
  process.stderr.write(`\n${e.message}\n`);
  process.exit(1);
});
