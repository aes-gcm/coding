// Model discovery (provider listings, routes of a gateway), model titles, prices, key references, logo.
// Run: node scripts/build-test.mjs && node --import ./test/setup.mjs --test test/models.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { modelInfoFromListing, expandRoutes, modelsOf, modelConfigFrom, prettyModelName } = await import('../build-test/config/discovery.js');
const { resolveModel, modelTitle, providerLabel, formatPrice, computeCost, hasPrice } = await import('../build-test/config/models.js');
const { defaultConfig, deepMerge, resolveSecret, isSecretRef, maskSecret } = await import('../build-test/config/config.js');
const { renderLogo, ICON } = await import('../build-test/tui/logo.js');
const { AnthropicProvider } = await import('../build-test/providers/anthropic.js');

const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

// Shapes as gateways return them; ids and numbers are made up.
const familyRow = {
  id: 'vendor/fast-model-preview', object: 'model', owned_by: 'gw', reasoning_supported: true,
  supported_reasoning_efforts: ['low', 'high', 'max'], context_length: 1000000, architecture: { input_modalities: ['text'] },
};
const options = {
  object: 'list', currency: 'USD',
  data: [
    {
      model_id: 'vendor/fast-model-preview', display_name: 'vendor fast model preview',
      options: [
        { id: 'vendor/fast-model-preview-route-a', label: 'Route-A', pricing_mode: 'tokens', input_price_per_m: 0.5, output_price_per_m: 1.412, cache_read_price_per_m: 0.04, cache_write_price_per_m: 0.46 },
        { id: 'vendor/fast-model-preview-route-b', label: 'Route-B', pricing_mode: 'per_request', request_price: 0.0024, badges: [{ text: 'Provider system prompt' }] },
        { id: 'vendor/fast-model-preview-route-c', label: 'Route-C', pricing_mode: 'dynamic' },
      ],
    },
  ],
};

describe('discovery', () => {
  test('listing metadata: context, efforts, text-only input, reasoning', () => {
    const info = modelInfoFromListing(familyRow);
    assert.deepEqual(info, { id: familyRow.id, context: 1000000, efforts: ['low', 'high', 'max'], reasoning: true, vision: false });
    // JSON-encoded arrays (seen on some gateways) parse the same.
    assert.deepEqual(modelInfoFromListing({ id: 'x', supported_reasoning_efforts: '["low","high"]' }).efforts, ['low', 'high']);
    // Anthropic-style listing: only a display name.
    assert.equal(modelInfoFromListing({ id: 'm-1', display_name: 'Model One', type: 'model' }).name, 'Model One');
  });
  test('OpenRouter-style prices are per token and become per million', () => {
    const info = modelInfoFromListing({ id: 'a/b', context_length: 200000, pricing: { prompt: '0.0000003', completion: '0.0000012', request: '0' }, supported_parameters: ['tools', 'reasoning'], architecture: { input_modalities: ['text', 'image'] } });
    assert.deepEqual(info.price, { input: 0.3, output: 1.2 });
    assert.equal(info.reasoning, true);
    assert.equal(info.vision, true);
  });
  test('routes are asked for only when the listing looks like a gateway with routes; without an answer the families stay', async () => {
    let asked = 0;
    const routes = async () => (asked++, options);
    assert.deepEqual((await modelsOf([{ id: 'a' }, { id: 'b', context_length: 5 }], routes)).map((m) => m.id), ['a', 'b']);
    assert.equal(asked, 0);
    assert.equal((await modelsOf([familyRow], routes)).length, 3);
    assert.deepEqual((await modelsOf([familyRow], async () => { throw new Error('404'); })).map((m) => m.id), [familyRow.id]);
  });
  test('the routes of a gateway become separate models with their own prices', () => {
    const out = expandRoutes([modelInfoFromListing(familyRow), { id: 'other/no-routes' }], options);
    assert.deepEqual(out.map((m) => m.id), ['vendor/fast-model-preview-route-a', 'vendor/fast-model-preview-route-b', 'vendor/fast-model-preview-route-c', 'other/no-routes']);
    const [a, b, c] = out;
    assert.equal(a.name, 'Vendor Fast Model Preview (Route-A)');
    assert.deepEqual(a.price, { input: 0.5, output: 1.412, cacheRead: 0.04, cacheWrite: 0.46 });
    assert.equal(a.context, 1000000, 'family metadata carries over');
    assert.deepEqual(b.price, { request: 0.0024 });
    assert.equal(b.note, 'Provider system prompt');
    assert.equal(c.price, undefined);
    assert.equal(c.note, 'dynamic price');
  });
  test('model settings from discovery', () => {
    const [a] = expandRoutes([modelInfoFromListing(familyRow)], options);
    assert.deepEqual(modelConfigFrom(a, { format: 'chat' }), {
      name: 'Vendor Fast Model Preview (Route-A)', context: 1000000, price: { input: 0.5, output: 1.412, cacheRead: 0.04, cacheWrite: 0.46 },
      vision: false, reasoning: 'openai', efforts: ['low', 'high', 'max'],
    });
    const ds = modelConfigFrom({ id: 'deepseek/deepseek-v9-preview', reasoning: true }, { format: 'chat' });
    assert.equal(ds.interleaved, 'reasoning_content', 'DeepSeek on chat gets its reasoning back with tool calls');
    assert.equal(modelConfigFrom({ id: 'qwen/q', reasoning: false }, { format: 'chat' }).reasoning, 'none');
    assert.equal(modelConfigFrom({ id: 'x', efforts: ['low'] }, { format: 'anthropic' }).reasoning, undefined, 'Anthropic format keeps its own thinking parameters');
  });
  test('names and hosts', () => {
    assert.equal(prettyModelName('deepseek v4.1 flash 1214 preview'), 'DeepSeek V4.1 Flash 1214 Preview');
    assert.equal(prettyModelName('qwen/qwen4-35b-preview'), 'Qwen4 35B Preview');
    assert.equal(prettyModelName('kimi k3 preview'), 'Kimi K3 Preview');
    assert.equal(prettyModelName('Kimi K3.1 Pro'), 'Kimi K3.1 Pro');
  });
});

describe('models', () => {
  const cfg = deepMerge(defaultConfig(), {
    providers: {
      gw: { format: 'chat', name: 'Gateway', baseUrl: 'https://gw.example/v1' },
      other: { format: 'anthropic', baseUrl: 'https://other.example' },
    },
    groups: {
      Gateway: { provider: 'gw', models: { fast: { name: 'Fast', price: { input: 1, output: 2, request: 0.01 } } } },
      Picks: { provider: 'other', models: { smart: { name: 'Smart' } } },
    },
  });
  test('title: group and model, plus the provider when the group is named otherwise', () => {
    const fast = resolveModel(cfg, 'Gateway/fast');
    assert.equal(providerLabel(fast), 'Gateway');
    assert.equal(modelTitle(fast), 'Gateway › Fast');
    const smart = resolveModel(cfg, 'Picks/smart');
    assert.equal(providerLabel(smart), 'other');
    assert.equal(modelTitle(smart), 'Picks › Smart via other');
  });
  test('per-request prices are charged on every call', () => {
    const fast = resolveModel(cfg, 'Gateway/fast');
    assert.ok(hasPrice(fast));
    const cost = computeCost({ input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }, fast);
    assert.equal(+cost.toFixed(6), 1.01);
    assert.equal(formatPrice({ request: 0.0024 }), '$0.0024/request');
    assert.equal(formatPrice({ input: 0.5, output: 1.412 }), '$0.5/$1.41');
    assert.ok(hasPrice({ price: { request: 0.002 } }));
  });
});

describe('key references', () => {
  test('file: keys are read on use, trimmed, and shown as references', () => {
    const dir = mkdtempSync(join(tmpdir(), 'coding-key-'));
    const f = join(dir, 'api-key');
    writeFileSync(f, '  sk-test-123\n');
    assert.equal(resolveSecret(`file:${f}`), 'sk-test-123');
    assert.equal(resolveSecret(`file:${join(dir, 'missing')}`), undefined);
    assert.ok(isSecretRef(`file:${f}`) && isSecretRef('$X') && isSecretRef('env:X'));
    assert.ok(!isSecretRef('sk-literal'));
    assert.equal(maskSecret('file:~/.config/x/api-key'), 'file:~/.config/x/api-key');
    assert.equal(maskSecret('sk-abcdefghijklmnop'), 'sk-a…mnop');
  });
});

describe('logo', () => {
  const info = { version: '1.0.0', model: 'Gateway › Fast', effort: 'high', mode: 'auto mode', cwd: '~/proj' };
  test('the CRT mark with name, model and folder beside it', () => {
    const lines = renderLogo(info, 80).map(strip);
    assert.equal(lines[1], `  ${ICON[0]}   coding v1.0.0`);
    assert.equal(lines[2], `  ${ICON[1]}   Gateway › Fast · high`);
    assert.equal(lines[3], `  ${ICON[2]}   ~/proj`);
    assert.equal(lines[4], `  ${ICON[3]}`);
  });
  test('narrow terminals get the text alone, never wider than the screen', () => {
    for (const w of [20, 30, 36]) {
      const lines = renderLogo(info, w).map(strip);
      for (const l of lines) assert.ok(l.length <= w, `${w}: ${JSON.stringify(l)}`);
      assert.ok(!lines.some((l) => l.includes('█')));
    }
  });
});

describe('thinking budget (Anthropic format, third-party models)', () => {
  const cfg = deepMerge(defaultConfig(), {
    providers: { ls: { format: 'anthropic', name: 'LS', baseUrl: 'https://ls.example', auth: 'bearer' } },
    groups: { LS: { provider: 'ls', models: { ds: { id: 'ds-1', reasoning: 'anthropic-budget' } } } },
  });
  const m = resolveModel(cfg, 'LS/ds');
  const body = (effort) => new AnthropicProvider(m, 'k', fetch).buildBody({ system: 's', messages: [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }], tools: [], effort });
  test('every level thinks, the top ones as much as the output limit allows', () => {
    assert.equal(m.maxOutput, 32000);
    assert.deepEqual(body('high').thinking, { type: 'enabled', budget_tokens: 16384 });
    for (const e of ['xhigh', 'max']) {
      const b = body(e);
      assert.equal(b.max_tokens, 32000);
      assert.deepEqual(b.thinking, { type: 'enabled', budget_tokens: 32000 - 4096 }, e);
    }
  });
});
