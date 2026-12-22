// Import of the earlier Python version's ~/.coding/config.json, and settings sanitizing.
// Run: node scripts/build-test.mjs && node --import ./test/setup.mjs --test test/legacy.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Modules read CODING_HOME when they load: point it at a fresh directory first.
const home = mkdtempSync(join(tmpdir(), 'coding-legacy-'));
process.env.CODING_HOME = home;
const { importLegacy, migrateLegacyConfig } = await import('../build-test/config/legacy.js');
// takeMigrationNotice comes from config.js: test modules are bundled one by one, each with its own copy of legacy.ts.
const { loadConfig, defaultConfig, deepMerge, takeMigrationNotice } = await import('../build-test/config/config.js');
const { resolveModel, effortChoices } = await import('../build-test/config/models.js');

// Same shape as the old tool's file; every value is made up.
const legacy = {
  default: 'deepseek-v4.1-flash-1214-preview',
  compact: 'auto',
  permissions: 'auto',
  computer: 'cua',
  skydive_shortcut: [],
  proxy: '',
  providers: {
    openai: { api: 'responses', base_url: 'https://api.openai.com/v1', model: 'gpt-6.3-astra', key: '$OPENAI_API_KEY', context: 1050000, output: 8192, max_input: 922000, stream: true, reasoning: 'medium' },
    claude: { api: 'anthropic', base_url: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5-5', key: '$ANTHROPIC_API_KEY', context: 1000000, output: 8192, max_input: null, stream: true, reasoning: null },
    'deepseek-v4.1-flash-1214-preview': { api: 'chat', base_url: 'https://gateway.example/v1', model: 'deepseek/deepseek-v4.1-flash-1214-preview', key: '$GATEWAY_API_KEY', context: 1000000, output: 8192, stream: true, reasoning: null },
    'deepseek-v4-pro-preview': { api: 'responses', base_url: 'https://gateway.example/v1', model: 'deepseek/deepseek-v4-pro-preview', key: '$GATEWAY_API_KEY', context: 1000000, output: 8192, stream: true, reasoning: null },
    'kimi-k3-preview': { api: 'responses', base_url: 'https://gateway.example/v1', model: 'moonshotai/kimi-k3-preview', key: '$GATEWAY_API_KEY', context: 128000, output: 8192, stream: true, reasoning: null },
    'qwen4-35b-preview': { api: 'responses', base_url: 'https://gateway.example/v1', model: 'qwen/qwen4-35b-preview', key: '$GATEWAY_API_KEY', context: 1000000, output: 8192, stream: true, reasoning: null },
  },
  groups: {},
  mcp: {},
  instructions: '',
  gateway_key: 'test-gateway-key',
  elevenlabs_key: 'test-voice-key',
  voice: true,
};

describe('legacy import', () => {
  const r = importLegacy(legacy, {});
  test('providers: one per format, URL and key; first-party APIs linked to the catalog', () => {
    assert.deepEqual(Object.keys(r.settings.providers).sort(), ['anthropic', 'gateway', 'gateway-chat', 'openai']);
    assert.deepEqual(r.settings.providers.gateway, { format: 'responses', name: 'Gateway', baseUrl: 'https://gateway.example/v1', apiKey: 'test-gateway-key' });
    assert.equal(r.settings.providers['gateway-chat'].name, 'Gateway');
    assert.equal(r.settings.providers.openai.name, 'OpenAI');
    assert.equal(r.settings.providers['gateway-chat'].format, 'chat');
    assert.equal(r.settings.providers.openai.apiKey, '$OPENAI_API_KEY');
    assert.equal(r.settings.providers.openai.catalog, 'openai');
    assert.equal(r.settings.providers.anthropic.catalog, 'anthropic');
  });
  test('one group per provider, default group first, gateway models keep their old limits', () => {
    assert.deepEqual(Object.keys(r.settings.groups), ['Gateway', 'OpenAI', 'Anthropic']);
    const gw = r.settings.groups.Gateway;
    assert.equal(gw.provider, 'gateway');
    assert.deepEqual(Object.keys(gw.models), ['deepseek-v4.1-flash-1214-preview', 'deepseek-v4-pro-preview', 'kimi-k3-preview', 'qwen4-35b-preview']);
    assert.deepEqual(gw.models['deepseek-v4.1-flash-1214-preview'], {
      id: 'deepseek/deepseek-v4.1-flash-1214-preview', provider: 'gateway-chat', context: 1000000, maxOutput: 8192, reasoning: 'none',
    });
    assert.deepEqual(r.settings.groups.OpenAI.models['gpt-6.3-astra'], { context: 922000 });
    assert.deepEqual(r.settings.groups.Anthropic.models['claude-sonnet-5-5'], {});
    assert.equal(r.settings.model, 'Gateway/deepseek-v4.1-flash-1214-preview');
  });
  test('voice key, missing env vars and computer use are reported', () => {
    assert.deepEqual(r.settings.voice, { enabled: true, provider: 'elevenlabs', apiKey: 'test-voice-key' });
    assert.equal(r.settings.mode, undefined);
    assert.equal(r.settings.compact, undefined);
    assert.match(r.summary[0], /6 models in 3 groups \(Gateway, OpenAI, Anthropic\)/);
    assert.match(r.summary[1], /OPENAI_API_KEY, ANTHROPIC_API_KEY/);
    assert.match(r.summary[2], /\/computer/);
  });
  test('a key found in the environment stays a reference', () => {
    const r2 = importLegacy(legacy, { GATEWAY_API_KEY: 'x' });
    assert.equal(r2.settings.providers.gateway.apiKey, '$GATEWAY_API_KEY');
  });
  test('imported models resolve with the old request parameters', () => {
    const cfg = deepMerge(defaultConfig(), r.settings);
    const m = resolveModel(cfg, r.settings.model);
    assert.equal(m.format, 'chat');
    assert.equal(m.provider.baseUrl, 'https://gateway.example/v1');
    assert.equal(m.id, 'deepseek/deepseek-v4.1-flash-1214-preview');
    assert.equal(m.context, 1000000);
    assert.equal(m.maxOutput, 8192);
    assert.deepEqual(effortChoices(m), []);
  });
  test('files that are not the old format are not imported', () => {
    assert.equal(importLegacy({ providers: { x: { format: 'chat' } }, groups: {} }, {}), null);
  });
});

describe('migration on disk', () => {
  test('settings.json is created and config.json is left byte for byte', () => {
    const legacyFile = join(home, 'config.json');
    const text = JSON.stringify(legacy, null, 2);
    writeFileSync(legacyFile, text);
    const loaded = loadConfig(home);
    assert.equal(readFileSync(legacyFile, 'utf8'), text);
    const settingsFile = join(home, 'settings.json');
    assert.ok(existsSync(settingsFile));
    // Windows has no Unix permission bits (files report 0o666).
    if (process.platform !== 'win32') assert.equal(statSync(settingsFile).mode & 0o777, 0o600);
    assert.equal(loaded.config.model, 'Gateway/deepseek-v4.1-flash-1214-preview');
    assert.equal(loaded.config.compact.mode, 'summarize');
    assert.deepEqual(loaded.config.permissions, { allow: [], deny: [] });
    assert.deepEqual(loaded.warnings, []);
    const notice = takeMigrationNotice();
    assert.equal(notice.length, 3);
    assert.deepEqual(takeMigrationNotice(), []);
    migrateLegacyConfig();
    assert.equal(readFileSync(legacyFile, 'utf8'), text);
  });
  test('values of the wrong type fall back to defaults with a warning', () => {
    const dir = mkdtempSync(join(tmpdir(), 'coding-proj-'));
    mkdirSync(join(dir, '.coding'));
    writeFileSync(join(dir, '.coding', 'settings.json'), JSON.stringify({ permissions: 'auto', compact: { threshold: 'high' }, mode: 'turbo' }));
    const loaded = loadConfig(dir);
    assert.deepEqual(loaded.config.permissions, { allow: [], deny: [] });
    assert.equal(loaded.config.compact.threshold, 90);
    assert.equal(loaded.config.mode, 'auto');
    assert.equal(loaded.warnings.length, 3);
  });
});
