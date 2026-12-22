// Preloaded by `npm test`: every test process works in a throwaway CODING_HOME, never in ~/.coding.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.CODING_HOME) {
  const dir = mkdtempSync(join(tmpdir(), 'coding-test-'));
  process.env.CODING_HOME = dir;
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
}
