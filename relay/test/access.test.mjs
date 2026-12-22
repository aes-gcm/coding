// The list of addresses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'));
const out = await require('esbuild').build({ entryPoints: [fileURLToPath(new URL('../src/access.ts', import.meta.url))], bundle: true, format: 'esm', write: false });
const { ipAllowed, parseIp } = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

test('addresses and ranges', () => {
  const yes = [['1.2.3.4', '1.2.3.4'], ['1.2.3.4', '9.9.9.9 1.2.3.4'], ['1.2.3.200', '1.2.3.0/24'], ['1.2.3.4', '1.2.3.4/32'], ['8.8.8.8', '0.0.0.0/0'], ['::ffff:1.2.3.4', '1.2.3.4'],
    ['2001:db8::1', '2001:DB8:0:0:0:0:0:1'], ['2001:db8:5:ffff::1', '2001:db8:5::/48'], ['1.2.3.4', '*'], ['::1', '::/0'], ['1.2.3.4', 'bad, 1.2.3.4;']];
  const no = [['1.2.3.4', ''], ['1.2.3.4', undefined], ['1.2.3.4', '1.2.3.5'], ['1.2.4.1', '1.2.3.0/24'], ['1.2.3.4', '1.2.3.0/33'], ['1.2.3.4', '1.2.3.4/x'], ['1.2.3.4', '1.2.3.4/'], [null, '1.2.3.4'],
    ['2001:db8:6::1', '2001:db8:5::/48'], ['2001:db8::1', '0.0.0.0/0'], ['1.2.3.4', '1.2.3'], ['1.2.3.4.5', '1.2.3.4'], ['1.2.3.4 ', '1.2.3.4']];
  for (const [ip, list] of yes) assert.equal(ipAllowed(ip, list), true, `${ip} in ${list}`);
  for (const [ip, list] of no) assert.equal(ipAllowed(ip, list), false, `${ip} not in ${list}`);
});

test('what is not an address', () => {
  for (const s of ['', '1.2.3.256', '1.2.3', ':::', '1::2::3', '1:2:3:4:5:6:7', '1:2:3:4:5:6:7:8:9', '12345::', 'g::', '1:2:3:4:5:6:7:8::']) assert.equal(parseIp(s), null, s);
  assert.deepEqual([...parseIp('::')], Array(16).fill(0));
});
