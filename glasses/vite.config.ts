import { existsSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

// With --mode own: also the addresses in own.json (see own.example.json), for a package of one's own.
const version = (JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8')) as { version: string }).version;
export default defineConfig(({ mode }) => {
  const file = process.env.OWN ?? new URL('own.json', import.meta.url).pathname;
  const own = mode === 'own' && existsSync(file) ? readFileSync(file, 'utf8') : '[]';
  return {
    base: './',
    define: { __VERSION__: JSON.stringify(version), __OWN__: own },
    server: { host: '127.0.0.1', port: 5173 },
    build: { target: 'es2022', outDir: mode === 'own' ? 'dist-own' : 'dist', assetsInlineLimit: 0, chunkSizeWarningLimit: 2000, modulePreload: false },
  };
});
