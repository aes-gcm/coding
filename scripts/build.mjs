// Bundles src/main.ts into a single ESM file: dist/coding.js
import { build, context } from 'esbuild';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const watch = process.argv.includes('--watch');

const options = {
  entryPoints: ['src/main.ts'],
  outfile: 'dist/coding.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: 'linked',
  legalComments: 'none',
  logLevel: 'warning',
  define: { __CODING_VERSION__: JSON.stringify(pkg.version) },
  // Some CommonJS deps call require() on Node builtins; give the ESM bundle a real require.
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
};

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
  console.log('watching…');
} else {
  const t = Date.now();
  await build(options);
  console.log(`built dist/coding.js in ${Date.now() - t}ms`);
}
