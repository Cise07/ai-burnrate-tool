import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const contextMod = await import(
  pathToFileURL(path.resolve(process.cwd(), 'dist', 'core', 'context.js')).href
);
const pricingMod = await import(
  pathToFileURL(path.resolve(process.cwd(), 'dist', 'core', 'pricing.js')).href
);

const {
  buildChatContextItem,
  buildContextOverview,
  buildWorkspaceContextGroups,
  getModelContextWindow,
  sortChatContextItems,
  sortWorkspaceContextGroups,
} = contextMod;
const { loadPricing } = pricingMod;

function makeTurn(overrides) {
  const inputTokens = overrides.inputTokens ?? 5_000;
  const cacheReadTokens = overrides.cacheReadTokens ?? 45_000;
  const cacheWriteTokens = overrides.cacheWriteTokens ?? 0;
  const outputTokens = overrides.outputTokens ?? 1_000;
  return {
    timestamp: overrides.timestamp ?? '2026-12-19T10:00:00.000Z',
    model: overrides.model ?? 'gemini-helium-medium',
    normalizedModel: overrides.normalizedModel ?? 'gemini-helium',
    modelLabel: overrides.modelLabel ?? 'Gemini Helium (Medium)',
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens,
    costUSD: 0.05,
    cacheSavingsUSD: 0.02,
    estimated: false,
    ...(overrides.subagentId ? { subagentId: overrides.subagentId } : {}),
    ...(overrides.subagentName ? { subagentName: overrides.subagentName } : {}),
  };
}

function makeSession(overrides) {
  const turnHistory = overrides.turnHistory ?? [];
  return {
    sessionId: overrides.sessionId ?? 'sess-1',
    sessionTitle: overrides.sessionTitle ?? 'Test Chat',
    source: overrides.source ?? 'antigravity',
    workspace: overrides.workspace ?? '/projects/demo',
    workspaceName: overrides.workspaceName ?? 'demo',
    filePath: '/tmp/sess-1.jsonl',
    startedAt: turnHistory[0]?.timestamp ?? '2026-12-19T10:00:00.000Z',
    lastActiveAt: overrides.lastActiveAt ?? turnHistory[turnHistory.length - 1]?.timestamp ?? '2026-12-19T10:00:00.000Z',
    primaryModel: overrides.primaryModel ?? 'gemini-helium',
    primaryModelLabel: overrides.primaryModelLabel ?? 'Gemini Helium',
    turns: turnHistory.length,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    costUSD: 0,
    cacheSavingsUSD: 0,
    estimatedTurns: 0,
    turnHistory,
  };
}

test('getModelContextWindow uses pricing catalog contextWindow for discovered and bundled models', () => {
  const pricing = loadPricing(true);
  assert.equal(getModelContextWindow('gemini-helium', 'gemini-helium-medium', 120_000, pricing), 1_048_576);
  assert.equal(
    getModelContextWindow('gpt-6.3-astra', 'gpt-6.3-astra', 300_000, pricing),
    pricing.models['gpt-6.3-astra'].contextWindow
  );

  const customPricing = {
    ...pricing,
    models: {
      ...pricing.models,
      'gemini-krypton': {
        label: 'Gemini Krypton',
        provider: 'google',
        input: 2.0,
        output: 10.0,
        cacheRead: 0.1,
        cacheWrite: 2.0,
        contextWindow: 2_097_152,
      },
    },
  };
  assert.equal(getModelContextWindow('gemini-krypton', 'gemini-krypton-high', 500_000, customPricing), 2_097_152);
  assert.equal(getModelContextWindow('unknown-model', 'unknown-model', 2_400_000, customPricing), 3_000_000);
});

test('buildChatContextItem detects compactions chronologically and ignores tiny aborted turns', () => {
  const turns = [
    makeTurn({ timestamp: '2026-12-19T10:05:00.000Z', cacheReadTokens: 480_000, inputTokens: 20_000 }),
    makeTurn({ timestamp: '2026-12-19T10:00:00.000Z', cacheReadTokens: 80_000, inputTokens: 10_000 }),
    makeTurn({ timestamp: '2026-12-19T10:10:00.000Z', cacheReadTokens: 70_000, inputTokens: 10_000 }),
    makeTurn({ timestamp: '2026-12-19T10:12:00.000Z', cacheReadTokens: 120_000, inputTokens: 10_000 }),
    makeTurn({ timestamp: '2026-12-19T10:15:00.000Z', cacheReadTokens: 0, inputTokens: 400 }),
  ];

  const item = buildChatContextItem(makeSession({ turnHistory: turns }), loadPricing(true));
  assert.equal(item.compactionCount, 1);
  assert.equal(item.compactionEvents[0].beforeTokens, 500_000);
  assert.equal(item.compactionEvents[0].afterTokens, 80_000);
  assert.equal(item.compactionEvents[0].freedTokens, 420_000);
  assert.equal(item.peakContextTokens, 500_000);
});

test('buildChatContextItem isolates subagent-only sessions without cross-subagent fake compactions', () => {
  const turns = [
    makeTurn({ timestamp: '2026-12-19T10:00:00.000Z', cacheReadTokens: 180_000, inputTokens: 20_000, subagentId: 'sub-a', subagentName: 'Planner' }),
    makeTurn({ timestamp: '2026-12-19T10:01:00.000Z', cacheReadTokens: 25_000, inputTokens: 5_000, subagentId: 'sub-b', subagentName: 'Helper' }),
    makeTurn({ timestamp: '2026-12-19T10:02:00.000Z', cacheReadTokens: 220_000, inputTokens: 20_000, subagentId: 'sub-a', subagentName: 'Planner' }),
    makeTurn({ timestamp: '2026-12-19T10:03:00.000Z', cacheReadTokens: 35_000, inputTokens: 5_000, subagentId: 'sub-b', subagentName: 'Helper' }),
  ];

  const item = buildChatContextItem(makeSession({ turnHistory: turns }), loadPricing(true));
  assert.equal(item.subagents.length, 2);
  assert.equal(item.mainTurnsCount, 2);
  assert.equal(item.compactionCount, 0);
  assert.equal(item.currentContextTokens, 240_000);
});

test('downsampleContextHistory enforces maxPoints cap even with dozens of compactions', () => {
  const turns = [];
  const baseMs = Date.parse('2026-12-19T00:00:00.000Z');
  for (let i = 0; i < 180; i++) {
    const phase = i % 3;
    const ctx = phase === 0 ? 320_000 + (i % 9) * 10_000 : phase === 1 ? 60_000 : 140_000;
    turns.push(
      makeTurn({
        timestamp: new Date(baseMs + i * 60_000).toISOString(),
        cacheReadTokens: ctx - 10_000,
        inputTokens: 10_000,
      })
    );
  }

  const item = buildChatContextItem(makeSession({ turnHistory: turns }), loadPricing(true));
  assert.ok(item.compactionCount >= 55);
  assert.ok(item.contextHistory.length <= 48);
  assert.equal(item.contextHistory[0].turnIndex, 1);
  assert.equal(item.contextHistory[item.contextHistory.length - 1].turnIndex, 180);
});

test('buildWorkspaceContextGroups compares timestamps by epoch ms across timezone offsets', () => {
  const pricing = loadPricing(true);
  const olderUtcButHigherString = makeSession({
    sessionId: 'sess-older',
    workspace: '/projects/tz-test',
    workspaceName: 'tz-test',
    lastActiveAt: '2026-12-19T11:30:00.000+02:00',
    turnHistory: [
      makeTurn({
        timestamp: '2026-12-19T11:30:00.000+02:00',
        cacheReadTokens: 600_000,
        inputTokens: 40_000,
      }),
    ],
  });
  const newerUtc = makeSession({
    sessionId: 'sess-newer',
    workspace: '/projects/tz-test',
    workspaceName: 'tz-test',
    lastActiveAt: '2026-12-19T10:15:00.000Z',
    turnHistory: [
      makeTurn({
        timestamp: '2026-12-19T10:15:00.000Z',
        cacheReadTokens: 600_000,
        inputTokens: 40_000,
      }),
    ],
  });

  const chats = [
    buildChatContextItem(olderUtcButHigherString, pricing),
    buildChatContextItem(newerUtc, pricing),
  ];
  const groups = buildWorkspaceContextGroups(chats);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].lastActiveAt, '2026-12-19T10:15:00.000Z');
  assert.equal(groups[0].chats[0].sessionId, 'sess-newer');

  const sortedChats = sortChatContextItems(chats, 'lastActiveAt');
  assert.equal(sortedChats[0].sessionId, 'sess-newer');

  const sortedGroups = sortWorkspaceContextGroups(groups, 'lastActiveAt');
  assert.equal(sortedGroups[0].workspaceName, 'tz-test');

  const overview = buildContextOverview(chats, groups);
  assert.equal(overview.highFillChatsCount, 2);
  assert.equal(overview.criticalChatsCount, 0);
  assert.equal(overview.activeChatsCount, 2);
});
