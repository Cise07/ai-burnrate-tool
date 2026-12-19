import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burnrate-dynamic-models-'));
const geminiDir = path.join(tmpDir, 'gemini');
const claudeDir = path.join(tmpDir, 'claude');
const codexDir = path.join(tmpDir, 'codex');
fs.mkdirSync(path.join(geminiDir, 'antigravity-cli', 'brain', 'conv-krypton', '.system_generated', 'logs'), {
  recursive: true,
});
fs.mkdirSync(path.join(claudeDir, 'projects', 'demo-proj'), { recursive: true });
fs.mkdirSync(path.join(codexDir, 'sessions', '2026', '12', '19'), { recursive: true });

const prevEnv = {
  BURNRATE_PRICING_LEDGER_PATH: process.env.BURNRATE_PRICING_LEDGER_PATH,
  BURNRATE_SESSION_LEDGER_PATH: process.env.BURNRATE_SESSION_LEDGER_PATH,
  BURNRATE_GEMINI_DIR: process.env.BURNRATE_GEMINI_DIR,
  BURNRATE_CLAUDE_DIR: process.env.BURNRATE_CLAUDE_DIR,
  BURNRATE_CODEX_DIR: process.env.BURNRATE_CODEX_DIR,
  BURNRATE_DISABLE_PRICING_SYNC: process.env.BURNRATE_DISABLE_PRICING_SYNC,
};
process.env.BURNRATE_PRICING_LEDGER_PATH = path.join(tmpDir, 'pricing-ledger.json');
process.env.BURNRATE_SESSION_LEDGER_PATH = path.join(tmpDir, 'sessions-ledger.json');
process.env.BURNRATE_GEMINI_DIR = geminiDir;
process.env.BURNRATE_CLAUDE_DIR = claudeDir;
process.env.BURNRATE_CODEX_DIR = codexDir;
process.env.BURNRATE_DISABLE_PRICING_SYNC = '1';

after(() => {
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const pricingMod = await import(
  pathToFileURL(path.resolve(process.cwd(), 'dist', 'core', 'pricing.js')).href
);
const registryMod = await import(
  pathToFileURL(path.resolve(process.cwd(), 'dist', 'core', 'model-registry.js')).href
);
const parserMod = await import(
  pathToFileURL(path.resolve(process.cwd(), 'dist', 'core', 'parser.js')).href
);
const contextMod = await import(
  pathToFileURL(path.resolve(process.cwd(), 'dist', 'core', 'context.js')).href
);
const analyticsMod = await import(
  pathToFileURL(path.resolve(process.cwd(), 'dist', 'core', 'analytics.js')).href
);

const {
  calculateTurnCost,
  clearUnresolvedModels,
  getHistoricalRate,
  hasUnresolvedModels,
  isPromoActive,
  loadPricing,
  mergeDiscoveredCatalog,
  resolveModelKey,
  saveUserLedger,
} = pricingMod;

const {
  discoverLiteLlmModels,
  discoverOpenRouterModels,
  matchCatalogModelKey,
  reconcileDynamicPromo,
} = registryMod;

const { scanAllLogs } = parserMod;
const { buildChatContextItem } = contextMod;
const { filterSessions } = analyticsMod;

test('Gemini Helium resolves across all Antigravity/API naming variants with official rates', () => {
  const pricing = loadPricing(true);

  for (const raw of [
    'gemini-helium',
    'gemini-helium-medium',
    'gemini-helium-xhigh',
    'Gemini Helium (Medium)',
    'gemini-4-helium',
    'gemini-4-helium-high',
    'models/gemini-helium',
  ]) {
    const calc = calculateTurnCost(
      {
        rawModel: raw,
        source: 'antigravity',
        timestamp: '2026-12-19T18:00:00.000Z',
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        cacheReadTokens: 1_000_000,
        cacheWriteTokens: 0,
      },
      pricing
    );
    assert.equal(calc.normalizedModel, 'gemini-helium', `Failed for ${raw}`);
    assert.equal(calc.rate.input, 1.5);
    assert.equal(calc.rate.output, 7.5);
    assert.equal(calc.rate.cacheRead, 0.075);
    assert.equal(calc.rate.contextWindow, 1_048_576);
    assert.ok(Math.abs(calc.costUSD - 9.075) < 1e-9);
  }

  const medCalc = calculateTurnCost(
    {
      rawModel: 'gemini-helium-medium',
      source: 'antigravity',
      timestamp: '2026-12-19T18:00:00.000Z',
      inputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
    pricing
  );
  assert.equal(medCalc.modelLabel, 'Gemini Helium (Medium)');
});

test('Auto-discovery ingests unseen future models from LiteLLM and OpenRouter while filtering noise', () => {
  const litellmMock = {
    'gemini/gemini-krypton': {
      input_cost_per_token: 0.0000022,
      output_cost_per_token: 0.000011,
      cache_read_input_token_cost: 0.00000011,
      input_cost_per_token_above_200k_tokens: 0.0000044,
      output_cost_per_token_above_200k_tokens: 0.000022,
      max_input_tokens: 2_097_152,
      mode: 'chat',
    },
    'us.anthropic.claude-opus-6': {
      input_cost_per_token: 0.000099,
      output_cost_per_token: 0.000199,
      mode: 'chat',
    },
    'gemini/gemini-krypton-live': {
      input_cost_per_token: 0.000001,
      output_cost_per_token: 0.000005,
      mode: 'realtime',
    },
    'openai/text-embedding-4': {
      input_cost_per_token: 0.0000001,
      output_cost_per_token: 0,
      mode: 'embedding',
    },
  };

  const openRouterMock = {
    data: [
      {
        id: 'openai/gpt-7-nova',
        name: 'OpenAI: GPT-7 Nova',
        context_length: 1_500_000,
        pricing: {
          prompt: '0.000006',
          completion: '0.00003',
          input_cache_read: '0.0000003',
          overrides: [
            {
              min_prompt_tokens: 272_000,
              prompt: '0.000012',
              completion: '0.000045',
              input_cache_read: '0.0000006',
            },
          ],
        },
      },
      {
        id: 'openai/gpt-7-nova:batch',
        name: 'OpenAI: GPT-7 Nova (batch)',
        context_length: 1_500_000,
        pricing: { prompt: '0.000003', completion: '0.000015' },
      },
      {
        id: 'anthropic/claude-sonnet-6',
        name: 'Anthropic: Claude Sonnet 6',
        context_length: 1_000_000,
        pricing: {
          prompt: '0.0000025',
          completion: '0.0000125',
          input_cache_read: '0.00000025',
          input_cache_write: '0.000003125',
        },
      },
    ],
  };

  const ll = discoverLiteLlmModels(litellmMock);
  assert.ok(ll['gemini-krypton']);
  assert.equal(ll['gemini-krypton'].input, 2.2);
  assert.equal(ll['gemini-krypton'].output, 11);
  assert.equal(ll['gemini-krypton'].cacheRead, 0.11);
  assert.equal(ll['gemini-krypton'].contextWindow, 2_097_152);
  assert.equal(ll['gemini-krypton'].longContext?.thresholdTokens, 200_000);
  assert.equal(ll['gemini-krypton'].longContext?.input, 4.4);
  assert.equal(ll['claude-opus-6'], undefined);
  assert.equal(ll['gemini-krypton-live'], undefined);
  assert.equal(ll['text-embedding-4'], undefined);

  const or = discoverOpenRouterModels(openRouterMock);
  assert.ok(or['gpt-7-nova']);
  assert.equal(or['gpt-7-nova'].label, 'GPT-7 Nova');
  assert.equal(or['gpt-7-nova'].longContext?.thresholdTokens, 272_000);
  assert.equal(or['gpt-7-nova'].longContext?.input, 12);
  assert.ok(or['claude-sonnet-6']);
  assert.equal(or['claude-sonnet-6'].cacheWrite, 3.125);

  const base = loadPricing(true);
  const merged = mergeDiscoveredCatalog(
    base.models,
    { litellm: litellmMock, openRouter: openRouterMock },
    '2026-12-20T00:00:00.000Z'
  );
  assert.equal(merged.discoveredCount, 3);

  const nextPricing = { ...base, models: merged.models };
  assert.equal(resolveModelKey('gemini-krypton-xhigh', 'antigravity', nextPricing), 'gemini-krypton');
  assert.equal(resolveModelKey('gpt-7-nova-high', 'codex', nextPricing), 'gpt-7-nova');
  assert.equal(resolveModelKey('claude-sonnet-6-20270115', 'claude', nextPricing), 'claude-sonnet-6');
});

test('reconcileDynamicPromo automatically tracks free launch promos, mid-lifecycle price cuts, and promo expiry', () => {
  const freeLaunch = reconcileDynamicPromo(
    undefined,
    {
      label: 'Gemini Xenon',
      provider: 'google',
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
    '2026-12-20T00:00:00.000Z'
  );
  assert.equal(freeLaunch.isPromo, true);

  const paidStandard = reconcileDynamicPromo(
    freeLaunch,
    {
      label: 'Gemini Xenon',
      provider: 'google',
      input: 4.0,
      output: 20.0,
      cacheRead: 0.2,
      cacheWrite: 4.0,
    },
    '2027-01-15T00:00:00.000Z'
  );
  assert.equal(paidStandard.isPromo, false);
  assert.equal(paidStandard.input, 4.0);

  const discounted = reconcileDynamicPromo(
    paidStandard,
    {
      label: 'Gemini Xenon',
      provider: 'google',
      input: 2.0,
      output: 10.0,
      cacheRead: 0.1,
      cacheWrite: 2.0,
    },
    '2027-02-01T00:00:00.000Z'
  );
  assert.equal(discounted.isPromo, true);
  assert.equal(discounted.standardInput, 4.0);
  assert.equal(discounted.standardOutput, 20.0);
  assert.match(discounted.promoNote || '', /-50%/);

  const restored = reconcileDynamicPromo(
    discounted,
    {
      label: 'Gemini Xenon',
      provider: 'google',
      input: 4.0,
      output: 20.0,
      cacheRead: 0.2,
      cacheWrite: 4.0,
    },
    '2027-03-01T00:00:00.000Z'
  );
  assert.equal(restored.isPromo, false);
  assert.equal(restored.standardInput, undefined);
});

test('matchCatalogModelKey resolves aliases from data without tier confusion and flags unknown models for sync', () => {
  const pricing = loadPricing(true);

  assert.equal(matchCatalogModelKey('gpt-5.1-codex-mini', pricing.models), 'gpt-5-mini');
  assert.equal(resolveModelKey('gpt-5.1-codex-mini', 'codex', pricing), 'gpt-5-mini');
  assert.equal(resolveModelKey('claude-opus-4-6', 'claude', pricing), 'claude-opus-4-5');
  assert.equal(resolveModelKey('gemini-4-hydrogen-tiered-high', 'antigravity', pricing), 'gemini-4-hydrogen');
  assert.equal(matchCatalogModelKey('gpt-5.2-mini-unlisted', pricing.models), null);

  clearUnresolvedModels();
  assert.equal(hasUnresolvedModels(), false);
  resolveModelKey('gemini-radon-high', 'antigravity', pricing);
  assert.equal(hasUnresolvedModels(), true);
  clearUnresolvedModels();
});

test('E2E: unseen models across Antigravity, Claude and Codex upgrade seamlessly from fallback after auto-discovery', () => {
  const agyTranscript = path.join(
    geminiDir,
    'antigravity-cli',
    'brain',
    'conv-krypton',
    '.system_generated',
    'logs',
    'transcript.jsonl'
  );
  fs.writeFileSync(
    agyTranscript,
    [
      JSON.stringify({
        step_index: 1,
        source: 'user',
        type: 'USER_INPUT',
        created_at: '2026-12-19T18:00:00.000Z',
        content: 'Test brand-new Krypton model',
      }),
      JSON.stringify({
        step_index: 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-19T18:00:05.000Z',
        model: 'gemini-krypton-xhigh',
        input_tokens: 100_000,
        output_tokens: 10_000,
        cache_read_tokens: 150_000,
        cache_creation_tokens: 0,
      }),
    ].join('\n') + '\n',
    'utf8'
  );

  const claudeTranscript = path.join(claudeDir, 'projects', 'demo-proj', 'claude-s6.jsonl');
  fs.writeFileSync(
    claudeTranscript,
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-12-19T18:01:00.000Z',
      cwd: '/workspace/demo-proj',
      sessionId: 'claude-s6',
      message: {
        id: 'msg-s6-1',
        role: 'assistant',
        model: 'claude-sonnet-6-20261219',
        usage: {
          input_tokens: 50_000,
          output_tokens: 5_000,
          cache_read_input_tokens: 200_000,
          cache_creation_input_tokens: 10_000,
        },
      },
    }) + '\n',
    'utf8'
  );

  const codexTranscript = path.join(codexDir, 'sessions', '2026', '12', '19', 'rollout-gpt7.jsonl');
  fs.writeFileSync(
    codexTranscript,
    [
      JSON.stringify({
        timestamp: '2026-12-19T18:02:00.000Z',
        type: 'session_meta',
        payload: { id: 'codex-gpt7', cwd: '/workspace/demo-proj' },
      }),
      JSON.stringify({
        timestamp: '2026-12-19T18:02:02.000Z',
        type: 'turn_context',
        payload: { model: 'gpt-7-nova', cwd: '/workspace/demo-proj' },
      }),
      JSON.stringify({
        timestamp: '2026-12-19T18:02:10.000Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            last_token_usage: {
              input_tokens: 300_000,
              cached_input_tokens: 200_000,
              output_tokens: 10_000,
            },
          },
        },
      }),
    ].join('\n') + '\n',
    'utf8'
  );

  clearUnresolvedModels();
  const beforeSnap = scanAllLogs(true);
  assert.equal(hasUnresolvedModels(), true);
  assert.equal(beforeSnap.sessions.length, 3);

  const currentPricing = loadPricing(true);
  const discoveredAtIso = '2026-12-19T18:05:00.000Z';
  const merged = mergeDiscoveredCatalog(
    currentPricing.models,
    {
      litellm: {
        'gemini/gemini-krypton': {
          input_cost_per_token: 0.0000022,
          output_cost_per_token: 0.000011,
          cache_read_input_token_cost: 0.00000011,
          input_cost_per_token_above_200k_tokens: 0.0000044,
          output_cost_per_token_above_200k_tokens: 0.000022,
          max_input_tokens: 2_097_152,
          mode: 'chat',
        },
      },
      openRouter: {
        data: [
          {
            id: 'anthropic/claude-sonnet-6',
            name: 'Anthropic: Claude Sonnet 6',
            context_length: 1_000_000,
            pricing: {
              prompt: '0.0000025',
              completion: '0.0000125',
              input_cache_read: '0.00000025',
              input_cache_write: '0.000003125',
            },
          },
          {
            id: 'openai/gpt-7-nova',
            name: 'OpenAI: GPT-7 Nova',
            context_length: 1_500_000,
            pricing: {
              prompt: '0.000006',
              completion: '0.00003',
              input_cache_read: '0.0000003',
              overrides: [
                {
                  min_prompt_tokens: 272_000,
                  prompt: '0.000012',
                  completion: '0.000045',
                  input_cache_read: '0.0000006',
                },
              ],
            },
          },
        ],
      },
    },
    discoveredAtIso
  );

  currentPricing.history = [
    ...(currentPricing.history || []),
    { effectiveFrom: discoveredAtIso, source: 'official-sync', models: merged.models },
  ];
  currentPricing.models = structuredClone(merged.models);
  saveUserLedger(currentPricing);
  loadPricing(true);

  const preSyncRate = getHistoricalRate(
    'gemini-krypton',
    'antigravity',
    '2026-12-19T18:00:05.000Z',
    currentPricing
  );
  assert.equal(preSyncRate.input, 2.2);
  assert.equal(preSyncRate.longContext?.input, 4.4);

  const afterSnap = scanAllLogs(true);
  const agySess = afterSnap.sessions.find((s) => s.source === 'antigravity');
  const claudeSess = afterSnap.sessions.find((s) => s.source === 'claude');
  const codexSess = afterSnap.sessions.find((s) => s.source === 'codex');

  assert.ok(agySess && claudeSess && codexSess);
  assert.equal(agySess.primaryModel, 'gemini-krypton');
  assert.equal(agySess.primaryModelLabel, 'Gemini Krypton (XHigh)');
  const expectedAgyCost = (100_000 * 4.4 + 10_000 * 22 + 150_000 * 0.22) / 1_000_000;
  assert.ok(Math.abs(agySess.costUSD - expectedAgyCost) < 1e-6);

  assert.equal(claudeSess.primaryModel, 'claude-sonnet-6');
  assert.equal(claudeSess.primaryModelLabel, 'Claude Sonnet 6');
  const expectedClaudeCost =
    (50_000 * 2.5 + 5_000 * 12.5 + 200_000 * 0.25 + 10_000 * 3.125) / 1_000_000;
  assert.ok(Math.abs(claudeSess.costUSD - expectedClaudeCost) < 1e-6);

  assert.equal(codexSess.primaryModel, 'gpt-7-nova');
  assert.equal(codexSess.primaryModelLabel, 'GPT-7 Nova');
  const expectedCodexCost = (100_000 * 12 + 200_000 * 0.6 + 10_000 * 45) / 1_000_000;
  assert.ok(Math.abs(codexSess.costUSD - expectedCodexCost) < 1e-6);

  const agyCtx = buildChatContextItem(agySess, afterSnap.pricing);
  assert.equal(agyCtx.contextWindowTokens, 2_097_152);
  assert.equal(agyCtx.inLongContextTier, true);

  const codexCtx = buildChatContextItem(codexSess, afterSnap.pricing);
  assert.equal(codexCtx.contextWindowTokens, 1_500_000);
  assert.equal(codexCtx.inLongContextTier, true);

  const filtered = filterSessions(afterSnap.sessions, 'all', 'all');
  assert.equal(filtered.length, 3);
  assert.equal('autoDiscovered' in afterSnap.pricing.models['gemini-helium'], false);
  assert.equal('autoDiscovered' in afterSnap.pricing.models['gemini-krypton'], false);
});

test('E2E: auto-discovered model dynamic promo applies only during promo window and preserves historical turns after expiry', () => {
  const base = loadPricing(true);
  const tLaunch = '2027-01-01T00:00:00.000Z';
  const tPromo = '2027-02-01T00:00:00.000Z';
  const tEnded = '2027-03-01T00:00:00.000Z';

  const snap1 = mergeDiscoveredCatalog(
    base.models,
    {
      litellm: {
        'gemini/gemini-radon': {
          input_cost_per_token: 0.000004,
          output_cost_per_token: 0.00002,
          cache_read_input_token_cost: 0.0000002,
          max_input_tokens: 1_048_576,
          mode: 'chat',
        },
      },
    },
    tLaunch
  ).models;

  const snap2 = mergeDiscoveredCatalog(
    snap1,
    {
      litellm: {
        'gemini/gemini-radon': {
          input_cost_per_token: 0.000002,
          output_cost_per_token: 0.00001,
          cache_read_input_token_cost: 0.0000001,
          max_input_tokens: 1_048_576,
          mode: 'chat',
        },
      },
    },
    tPromo
  ).models;
  assert.equal(snap2['gemini-radon'].isPromo, true);
  assert.equal(snap2['gemini-radon'].standardInput, 4);

  const snap3 = mergeDiscoveredCatalog(
    snap2,
    {
      litellm: {
        'gemini/gemini-radon': {
          input_cost_per_token: 0.000004,
          output_cost_per_token: 0.00002,
          cache_read_input_token_cost: 0.0000002,
          max_input_tokens: 1_048_576,
          mode: 'chat',
        },
      },
    },
    tEnded
  ).models;
  assert.equal(snap3['gemini-radon'].isPromo, false);

  const pricing = {
    ...base,
    models: snap3,
    history: [
      { effectiveFrom: '1970-01-01T00:00:00.000Z', source: 'baseline', models: base.models },
      { effectiveFrom: tLaunch, source: 'official-sync', models: snap1 },
      { effectiveFrom: tPromo, source: 'official-sync', models: snap2 },
      { effectiveFrom: tEnded, source: 'official-sync', models: snap3 },
    ],
  };

  const duringPromo = calculateTurnCost(
    {
      rawModel: 'gemini-radon-high',
      source: 'antigravity',
      timestamp: '2027-02-15T12:00:00.000Z',
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
    pricing
  );
  assert.equal(isPromoActive(duringPromo.rate, '2027-02-15T12:00:00.000Z'), true);
  assert.equal(duringPromo.costUSD, 2);

  const afterPromo = calculateTurnCost(
    {
      rawModel: 'gemini-radon-high',
      source: 'antigravity',
      timestamp: '2027-03-10T12:00:00.000Z',
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
    pricing
  );
  assert.equal(afterPromo.rate.isPromo, false);
  assert.equal(afterPromo.costUSD, 4);
});
