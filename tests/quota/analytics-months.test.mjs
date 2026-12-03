import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const analyticsMod = await import(
  pathToFileURL(path.resolve(process.cwd(), 'dist', 'core', 'analytics.js')).href
);
const parserMod = await import(
  pathToFileURL(path.resolve(process.cwd(), 'dist', 'core', 'parser.js')).href
);

const {
  buildWorkspaceGroups,
  computeMonthlyHistorySummaries,
  filterSessions,
  getMonthWindowBounds,
  getPreviousWindowBounds,
  isValidMonthKey,
  shiftMonthKey,
} = analyticsMod;

function makeTurn(isoTimestamp, costUSD, totalTokens) {
  return {
    timestamp: isoTimestamp,
    model: 'gemini-4-carbon',
    normalizedModel: 'gemini-4-carbon',
    modelLabel: 'Gemini 4 Carbon',
    inputTokens: Math.floor(totalTokens * 0.6),
    outputTokens: Math.floor(totalTokens * 0.1),
    cacheReadTokens: Math.floor(totalTokens * 0.3),
    cacheWriteTokens: 0,
    totalTokens,
    costUSD,
    cacheSavingsUSD: costUSD * 0.5,
    estimated: false,
  };
}

function makeSession(id, turns) {
  const totalTokens = turns.reduce((acc, t) => acc + t.totalTokens, 0);
  const costUSD = turns.reduce((acc, t) => acc + t.costUSD, 0);
  return {
    sessionId: id,
    sessionTitle: `Chat ${id}`,
    source: 'antigravity',
    workspace: '/repo/burnrate',
    workspaceName: 'burnrate',
    filePath: `/tmp/${id}.jsonl`,
    startedAt: turns[0].timestamp,
    lastActiveAt: turns[turns.length - 1].timestamp,
    primaryModel: 'gemini-4-carbon',
    primaryModelLabel: 'Gemini 4 Carbon',
    turns: turns.length,
    inputTokens: turns.reduce((a, t) => a + t.inputTokens, 0),
    outputTokens: turns.reduce((a, t) => a + t.outputTokens, 0),
    cacheReadTokens: turns.reduce((a, t) => a + t.cacheReadTokens, 0),
    cacheWriteTokens: 0,
    totalTokens,
    costUSD,
    cacheSavingsUSD: costUSD * 0.5,
    estimatedTurns: 0,
    turnHistory: turns,
  };
}

test('calendar month key validation, shifting & bounds handle year boundaries', () => {
  assert.equal(isValidMonthKey('2026-01'), true);
  assert.equal(isValidMonthKey('2026-12'), true);
  assert.equal(isValidMonthKey('2026-00'), false);
  assert.equal(isValidMonthKey('2026-13'), false);
  assert.equal(isValidMonthKey('26-11'), false);

  assert.equal(shiftMonthKey('2026-01', -1), '2025-12');
  assert.equal(shiftMonthKey('2025-12', 1), '2026-01');

  const jan = getMonthWindowBounds('2026-01');
  assert.equal(jan.year, 2026);
  assert.equal(jan.month, 1);
  assert.equal(jan.daysInMonth, 31);
  assert.equal(jan.prevMonthKey, '2025-12');
  assert.ok(jan.endMs > jan.startMs);

  const feb = getMonthWindowBounds('2026-02');
  assert.equal(feb.daysInMonth, 28);
});

test('filterSessions isolates monthly spend & tokens while preserving cumulative all mode', () => {
  const octTurn1 = makeTurn(new Date(2026, 9, 5, 12, 0, 0).toISOString(), 12.5, 10000);
  const octTurn2 = makeTurn(new Date(2026, 9, 28, 18, 30, 0).toISOString(), 7.5, 6000);
  const novTurn1 = makeTurn(new Date(2026, 10, 3, 9, 0, 0).toISOString(), 25.0, 22000);
  const novTurn2 = makeTurn(new Date(2026, 10, 20, 15, 0, 0).toISOString(), 15.0, 14000);

  const sessions = [makeSession('multi-month', [octTurn1, octTurn2, novTurn1, novTurn2])];

  const octFiltered = filterSessions(sessions, { timeRange: 'month', monthKey: '2026-10' });
  assert.equal(octFiltered.length, 1);
  assert.equal(octFiltered[0].turns, 2);
  assert.equal(octFiltered[0].costUSD, 20);
  assert.equal(octFiltered[0].totalTokens, 16000);

  const novFiltered = filterSessions(sessions, { timeRange: 'month', monthKey: '2026-11' });
  assert.equal(novFiltered.length, 1);
  assert.equal(novFiltered[0].turns, 2);
  assert.equal(novFiltered[0].costUSD, 40);
  assert.equal(novFiltered[0].totalTokens, 36000);

  const allFiltered = filterSessions(sessions, { timeRange: 'all' });
  assert.equal(allFiltered.length, 1);
  assert.equal(allFiltered[0].turns, 4);
  assert.equal(allFiltered[0].costUSD, 60);
  assert.equal(allFiltered[0].totalTokens, 52000);

  const nowNov = new Date(2026, 10, 28, 12, 0, 0).getTime();
  const prevBounds = getPreviousWindowBounds('month', nowNov, '2026-11');
  assert.ok(prevBounds);
  assert.equal(prevBounds.startMs, getMonthWindowBounds('2026-10').startMs);
  assert.equal(prevBounds.endMs, getMonthWindowBounds('2026-10').endMs);

  const summaries = computeMonthlyHistorySummaries(sessions, nowNov);
  assert.equal(summaries[0].monthKey, '2026-11');
  assert.equal(summaries[0].costUSD, 40);
  assert.equal(summaries[0].tokens, 36000);
  assert.equal(summaries[1].monthKey, '2026-10');
  assert.equal(summaries[1].costUSD, 20);
  assert.equal(summaries[1].tokens, 16000);
});

test('filterSessions with preserveInactive keeps all tool-matched projects with period-scoped usage', () => {
  const octTurn = makeTurn(new Date(2026, 9, 10, 12, 0, 0).toISOString(), 10, 8000);
  const decTurn = makeTurn(new Date(2026, 11, 1, 10, 0, 0).toISOString(), 18, 15000);

  const inactiveAgy = {
    ...makeSession('inactive-agy', [octTurn]),
    workspace: '/repo/old-project',
    workspaceName: 'old-project',
    source: 'antigravity',
  };
  const activeAgy = {
    ...makeSession('active-agy', [octTurn, decTurn]),
    workspace: '/repo/current-project',
    workspaceName: 'current-project',
    source: 'antigravity',
  };
  const otherTool = {
    ...makeSession('other-claude', [octTurn]),
    workspace: '/repo/claude-project',
    workspaceName: 'claude-project',
    source: 'claude',
  };

  const sessions = [inactiveAgy, activeAgy, otherTool];
  const filteredAllTools = filterSessions(sessions, {
    toolFilter: 'all',
    timeRange: 'month',
    monthKey: '2026-12',
    preserveInactive: true,
  });

  const groupsAll = buildWorkspaceGroups(filteredAllTools);
  assert.equal(groupsAll.length, 3);

  const oldGroup = groupsAll.find((g) => g.workspaceName === 'old-project');
  assert.ok(oldGroup);
  assert.equal(oldGroup.turns, 0);
  assert.equal(oldGroup.totalTokens, 0);
  assert.equal(oldGroup.costUSD, 0);
  assert.equal(oldGroup.primaryModelLabel, 'Gemini 4 Carbon');
  assert.equal(oldGroup.lastActiveAt, octTurn.timestamp);

  const currentGroup = groupsAll.find((g) => g.workspaceName === 'current-project');
  assert.ok(currentGroup);
  assert.equal(currentGroup.turns, 1);
  assert.equal(currentGroup.totalTokens, 15000);
  assert.equal(currentGroup.costUSD, 18);

  const filteredClaudeOnly = filterSessions(sessions, {
    toolFilter: 'claude',
    timeRange: 'month',
    monthKey: '2026-12',
    preserveInactive: true,
  });
  const groupsClaude = buildWorkspaceGroups(filteredClaudeOnly);
  assert.equal(groupsClaude.length, 1);
  assert.equal(groupsClaude[0].workspaceName, 'claude-project');
  assert.equal(groupsClaude[0].turns, 0);
});

test('empty 0-turn created chats appear in Live Sessions & Workspaces without inflating KPI session counts', () => {
  const emptyCreatedChat = {
    sessionId: 'empty-chat-001',
    sessionTitle: 'empty-chat-001',
    source: 'antigravity',
    workspace: '/repo/empty-project',
    workspaceName: 'empty-project',
    filePath: '~/.gemini/antigravity-cli/conversations/empty-chat-001.db',
    startedAt: '2026-12-01T10:00:00.000Z',
    lastActiveAt: '2026-12-01T10:00:00.000Z',
    primaryModel: 'none',
    primaryModelLabel: '—',
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    costUSD: 0,
    cacheSavingsUSD: 0,
    estimatedTurns: 0,
    turnHistory: [],
  };
  const activeTurn = makeTurn('2026-12-01T12:00:00.000Z', 10, 8000);
  const activeChat = {
    ...makeSession('active-chat-001', [activeTurn]),
    workspace: '/repo/mixed-project',
    workspaceName: 'mixed-project',
    source: 'antigravity',
  };
  const emptyInMixed = {
    ...emptyCreatedChat,
    sessionId: 'empty-chat-002',
    sessionTitle: 'empty-chat-002',
    workspace: '/repo/mixed-project',
    workspaceName: 'mixed-project',
    startedAt: '2026-12-01T16:00:00.000Z',
    lastActiveAt: '2026-12-01T16:00:00.000Z',
  };

  const allSessions = [emptyCreatedChat, activeChat, emptyInMixed];

  // KPI filter (preserveInactive: false) ignores 0-turn empty chats
  const kpiSessions = filterSessions(allSessions, {
    toolFilter: 'all',
    timeRange: 'month',
    monthKey: '2026-12',
  });
  assert.equal(kpiSessions.length, 1);
  assert.equal(kpiSessions[0].sessionId, 'active-chat-001');

  // Table filter (preserveInactive: true) keeps both empty-only workspace and empty chat inside mixed workspace
  const tableSessions = filterSessions(allSessions, {
    toolFilter: 'all',
    timeRange: 'month',
    monthKey: '2026-12',
    preserveInactive: true,
  });
  assert.equal(tableSessions.length, 3);

  const groups = buildWorkspaceGroups(tableSessions);
  assert.equal(groups.length, 2);

  const emptyWs = groups.find((g) => g.workspaceName === 'empty-project');
  assert.ok(emptyWs);
  assert.equal(emptyWs.chats.length, 1);
  assert.equal(emptyWs.turns, 0);
  assert.equal(emptyWs.primaryModelLabel, '—');
  assert.deepEqual(emptyWs.distinctModels, []);

  const mixedWs = groups.find((g) => g.workspaceName === 'mixed-project');
  assert.ok(mixedWs);
  assert.equal(mixedWs.chats.length, 2);
  assert.equal(mixedWs.turns, 1);
  assert.equal(mixedWs.primaryModelLabel, 'Gemini 4 Carbon');
  assert.deepEqual(mixedWs.distinctModels, ['Gemini 4 Carbon']);
});

test('scanAllLogs ignores untouched CLI startup stubs, keeps 0-turn forks, and separates standalone Carbon from Orchestrator', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'burnrate-orch-empty-'));
  const prevGemini = process.env.BURNRATE_GEMINI_DIR;
  const prevClaude = process.env.BURNRATE_CLAUDE_DIR;
  const prevCodex = process.env.BURNRATE_CODEX_DIR;
  const prevLedger = process.env.BURNRATE_SESSION_LEDGER_PATH;
  const prevPricing = process.env.BURNRATE_PRICING_LEDGER_PATH;
  const prevSettings = process.env.BURNRATE_SETTINGS_PATH;

  try {
    const geminiDir = path.join(tmpRoot, '.gemini');
    const claudeDir = path.join(tmpRoot, '.claude');
    const codexDir = path.join(tmpRoot, '.codex');
    process.env.BURNRATE_GEMINI_DIR = geminiDir;
    process.env.BURNRATE_CLAUDE_DIR = claudeDir;
    process.env.BURNRATE_CODEX_DIR = codexDir;
    process.env.BURNRATE_SESSION_LEDGER_PATH = path.join(tmpRoot, 'sessions-ledger.json');
    process.env.BURNRATE_PRICING_LEDGER_PATH = path.join(tmpRoot, 'pricing-ledger.json');
    process.env.BURNRATE_SETTINGS_PATH = path.join(tmpRoot, 'settings.json');

    // 1. Antigravity settings.json currently set to standalone Gemini 4 Carbon (High)
    const agyCliDir = path.join(geminiDir, 'antigravity-cli');
    const convDir = path.join(agyCliDir, 'conversations');
    fs.mkdirSync(convDir, { recursive: true });
    fs.writeFileSync(
      path.join(agyCliDir, 'settings.json'),
      JSON.stringify({ model: 'Gemini 4 Carbon (High)' }),
      'utf8'
    );

    // 2a. Untouched Antigravity CLI startup stub (0 steps, no title, no fork) -> MUST BE IGNORED
    const stubAgyId = '00000000-0000-0000-0000-000000000000';
    fs.writeFileSync(
      path.join(convDir, `${stubAgyId}.pb`),
      Buffer.from('\x0a\x1ffile:///C:/repo/stub-agy-ws\x12\x00', 'utf8')
    );

    // 2b. Empty Antigravity Fork (.pb with forked_from marker and NO transcript.jsonl) -> MUST BE INCLUDED
    const emptyAgyForkId = '11111111-2222-3333-4444-555555555555';
    const mixedId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    fs.writeFileSync(
      path.join(convDir, `${emptyAgyForkId}.pb`),
      Buffer.from(`file:///C:/repo/mixed-ws\x00forked_from:${mixedId}`, 'utf8')
    );

    // 3. Mixed Antigravity session: Segment 1 = Orchestrator (Carbon + Hydrogen), Segment 2 = Standalone Carbon (even calling exit_plan_mode without Hydrogen!)
    fs.writeFileSync(path.join(convDir, `${mixedId}.pb`), Buffer.from('active', 'utf8'));
    const mixedLogDir = path.join(agyCliDir, 'brain', mixedId, '.system_generated', 'logs');
    fs.mkdirSync(mixedLogDir, { recursive: true });
    const mixedLines = [
      JSON.stringify({
        type: 'USER_INPUT',
        created_at: '2026-12-01T11:00:00Z',
        content: '<USER_REQUEST>Plan and implement feature A</USER_REQUEST>\nCommand Working Directory: C:\\repo\\mixed-ws',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-01T11:00:10Z',
        model: 'gemini-4-carbon-high',
        input_tokens: 2000,
        output_tokens: 400,
        tool_calls: [{ name: 'exit_plan_mode', args: {} }],
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-01T11:00:30Z',
        model: 'gemini-4-hydrogen-high',
        input_tokens: 3000,
        output_tokens: 600,
        tool_calls: [{ name: 'edit_file', args: { Path: 'C:\\repo\\mixed-ws\\index.ts' } }],
      }),
      // Segment 2: User switched to standalone Gemini 4 Carbon (no Model Selection line emitted by CLI!)
      JSON.stringify({
        type: 'USER_INPUT',
        created_at: '2026-12-01T16:00:00Z',
        content: '<USER_REQUEST>Now edit directly with standalone Carbon</USER_REQUEST>',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-01T16:00:15Z',
        model: 'gemini-4-carbon-high',
        input_tokens: 2500,
        output_tokens: 500,
        tool_calls: [{ name: 'exit_plan_mode', args: {} }],
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-01T16:00:45Z',
        model: 'gemini-4-carbon-high',
        input_tokens: 2800,
        output_tokens: 700,
        tool_calls: [{ name: 'edit_file', args: { Path: 'C:\\repo\\mixed-ws\\app.ts' } }],
      }),
    ];
    fs.writeFileSync(path.join(mixedLogDir, 'transcript.jsonl'), mixedLines.join('\n') + '\n', 'utf8');

    // 4a. Untouched Claude CLI startup stub -> MUST BE IGNORED
    const claudeProjDir = path.join(claudeDir, 'projects', 'C--repo-empty-claude');
    fs.mkdirSync(claudeProjDir, { recursive: true });
    fs.writeFileSync(
      path.join(claudeProjDir, '22222222-3333-4444-5555-666666666666.jsonl'),
      JSON.stringify({
        type: 'mode',
        mode: 'normal',
        sessionId: '22222222-3333-4444-5555-666666666666',
        cwd: 'C:\\repo\\empty-claude',
      }) + '\n',
      'utf8'
    );

    // 4b. Empty Claude Fork (inherits parent sessionId lines with 0 own turns) -> MUST BE INCLUDED with turns: 0
    const claudeForkId = '77777777-8888-9999-aaaa-bbbbbbbbbbbb';
    const claudeParentId = 'cccccccc-dddd-eeee-ffff-000000000001';
    fs.writeFileSync(
      path.join(claudeProjDir, `${claudeForkId}.jsonl`),
      [
        JSON.stringify({
          type: 'assistant',
          sessionId: claudeParentId,
          cwd: 'C:\\repo\\empty-claude',
          timestamp: '2026-12-01T10:00:00Z',
          message: { id: 'msg_parent_1', role: 'assistant', model: 'claude-sonnet-4', usage: { input_tokens: 500, output_tokens: 100 } },
        }),
        JSON.stringify({
          type: 'mode',
          mode: 'normal',
          sessionId: claudeForkId,
          cwd: 'C:\\repo\\empty-claude',
        }),
      ].join('\n') + '\n',
      'utf8'
    );

    const snap = parserMod.scanAllLogs(true);
    assert.equal(
      snap.sessions.find((s) => s.sessionId === stubAgyId),
      undefined,
      'untouched Antigravity CLI startup stub should be ignored'
    );
    assert.equal(
      snap.sessions.find((s) => s.sessionId === '22222222-3333-4444-5555-666666666666'),
      undefined,
      'untouched Claude CLI startup stub should be ignored'
    );

    const emptyAgyFork = snap.sessions.find((s) => s.sessionId === emptyAgyForkId);
    assert.ok(emptyAgyFork, '0-turn Antigravity fork should be discovered');
    assert.equal(emptyAgyFork.turns, 0);
    assert.equal(emptyAgyFork.forkedFromId, mixedId);
    assert.equal(emptyAgyFork.primaryModel, 'none');

    const emptyClaudeFork = snap.sessions.find((s) => s.sessionId === claudeForkId);
    assert.ok(emptyClaudeFork, '0-turn Claude fork should be discovered without double-counting parent turns');
    assert.equal(emptyClaudeFork.turns, 0);
    assert.equal(emptyClaudeFork.costUSD, 0);
    assert.equal(emptyClaudeFork.forkedFromId, claudeParentId);

    const mixed = snap.sessions.find((s) => s.sessionId === mixedId);
    assert.ok(mixed);
    assert.equal(mixed.turns, 4);

    // Segment 1 (2 turns) -> Orchestrator (Carbon) [1 planner + 1 executor]
    assert.equal(mixed.turnHistory[0].orchestratorModel, 'orchestrator-carbon');
    assert.equal(mixed.turnHistory[0].orchestratorRole, 'planner');
    assert.equal(mixed.turnHistory[1].orchestratorModel, 'orchestrator-carbon');
    assert.equal(mixed.turnHistory[1].orchestratorRole, 'executor');

    // Segment 2 (2 turns) -> Standalone Gemini 4 Carbon (no orchestratorModel!)
    assert.equal(mixed.turnHistory[2].orchestratorModel, undefined);
    assert.equal(mixed.turnHistory[2].normalizedModel, 'gemini-4-carbon');
    assert.equal(mixed.turnHistory[3].orchestratorModel, undefined);
    assert.equal(mixed.turnHistory[3].normalizedModel, 'gemini-4-carbon');
  } finally {
    if (prevGemini === undefined) delete process.env.BURNRATE_GEMINI_DIR;
    else process.env.BURNRATE_GEMINI_DIR = prevGemini;
    if (prevClaude === undefined) delete process.env.BURNRATE_CLAUDE_DIR;
    else process.env.BURNRATE_CLAUDE_DIR = prevClaude;
    if (prevCodex === undefined) delete process.env.BURNRATE_CODEX_DIR;
    else process.env.BURNRATE_CODEX_DIR = prevCodex;
    if (prevLedger === undefined) delete process.env.BURNRATE_SESSION_LEDGER_PATH;
    else process.env.BURNRATE_SESSION_LEDGER_PATH = prevLedger;
    if (prevPricing === undefined) delete process.env.BURNRATE_PRICING_LEDGER_PATH;
    else process.env.BURNRATE_PRICING_LEDGER_PATH = prevPricing;
    if (prevSettings === undefined) delete process.env.BURNRATE_SETTINGS_PATH;
    else process.env.BURNRATE_SETTINGS_PATH = prevSettings;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Antigravity streaming chunk reader & incremental tail resume match cold parse bit-for-bit', async () => {
  const parserMod = await import('../../dist/core/parser.js');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'burnrate-stream-inc-'));
  // Place fixture under a /tmp/ segment to catch Linux os.tmpdir() regressions even on Windows
  const agyCliDir = path.join(tmpRoot, 'tmp', 'gemini', 'antigravity-cli');
  const convId = '12345678-aaaa-bbbb-cccc-123456789abc';
  const logsDir = path.join(agyCliDir, 'brain', convId, '.system_generated', 'logs');
  const transcriptPath = path.join(logsDir, 'transcript.jsonl');

  try {
    fs.mkdirSync(logsDir, { recursive: true });
    // Include a >70KB GENERIC blob with multi-byte UTF-8 emojis spanning 64KB chunk boundaries
    const bigGenericPayload = '🚀✨⚙️ '.repeat(12000);
    const initialLines = [
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-01T10:00:00Z',
        content: '<USER_REQUEST>First prompt with UTF-8 café 🚀</USER_REQUEST>\nCommand Working Directory: C:\\repo\\stream-test',
      }),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-01T10:00:05Z',
        model: 'gemini-4-carbon-high',
        input_tokens: 1000,
        output_tokens: 200,
      }),
      JSON.stringify({
        step_index: 2,
        source: 'MODEL',
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-12-01T10:00:06Z',
        content: bigGenericPayload,
      }),
      JSON.stringify({
        step_index: 3,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-01T10:05:00Z',
        content: '<USER_REQUEST>Second prompt starting planner</USER_REQUEST>',
      }),
      JSON.stringify({
        step_index: 4,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-01T10:05:10Z',
        model: 'gemini-4-carbon-high',
        input_tokens: 1500,
        output_tokens: 300,
        tool_calls: [{ name: 'exit_plan_mode', args: {} }],
      }),
    ];

    fs.writeFileSync(transcriptPath, initialLines.join('\n') + '\n', 'utf8');
    const s1 = parserMod.parseSingleFile(transcriptPath, 'antigravity');
    assert.ok(s1);
    assert.equal(s1.turns, 2);
    assert.equal(s1.turnHistory[1].orchestratorModel, undefined);

    // Append Hydrogen executor handoff in segment 2 + a new standalone segment 3
    const appendedLines = [
      JSON.stringify({
        step_index: 5,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-01T10:05:25Z',
        model: 'gemini-4-hydrogen-high',
        input_tokens: 2000,
        output_tokens: 400,
      }),
      JSON.stringify({
        step_index: 6,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-01T10:10:00Z',
        content: '<USER_REQUEST>Third standalone prompt</USER_REQUEST>',
      }),
      JSON.stringify({
        step_index: 7,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-01T10:10:10Z',
        model: 'gemini-4-carbon-high',
        input_tokens: 1200,
        output_tokens: 250,
      }),
    ];
    fs.appendFileSync(transcriptPath, appendedLines.join('\n') + '\n', 'utf8');
    const st1 = fs.statSync(transcriptPath);
    fs.utimesSync(transcriptPath, new Date(st1.atimeMs), new Date(st1.mtimeMs + 2000));

    const resumed = parserMod.parseSingleFile(transcriptPath, 'antigravity');
    assert.ok(resumed);
    assert.equal(resumed.turns, 4);
    assert.equal(resumed.turnHistory[0].orchestratorModel, undefined);
    assert.equal(resumed.turnHistory[1].orchestratorModel, 'orchestrator-carbon');
    assert.equal(resumed.turnHistory[1].orchestratorRole, 'planner');
    assert.equal(resumed.turnHistory[2].orchestratorModel, 'orchestrator-carbon');
    assert.equal(resumed.turnHistory[2].orchestratorRole, 'executor');
    assert.equal(resumed.turnHistory[3].orchestratorModel, undefined);

    // Compare bit-for-bit against a fresh cold parse of the exact same file
    const coldCopy = path.join(logsDir, 'cold.jsonl');
    fs.copyFileSync(transcriptPath, coldCopy);
    const cold = parserMod.parseSingleFile(coldCopy, 'antigravity');
    assert.deepEqual(
      { ...resumed, filePath: 'X' },
      { ...cold, filePath: 'X' },
      'incremental resume must match cold parse bit-for-bit'
    );

    // Rewrite in-place with shifted prefix and larger size -> must detect prefix mismatch and recover via full parse
    const rewritten = [
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-01T11:00:00Z',
        content: '<USER_REQUEST>Rewritten transcript with extra padding ' + 'x'.repeat(200000) + '</USER_REQUEST>\nCommand Working Directory: C:\\repo\\rewritten',
      }),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-01T11:00:10Z',
        model: 'gemini-4-neon-xhigh',
        input_tokens: 900,
        output_tokens: 150,
      }),
    ];
    fs.writeFileSync(transcriptPath, rewritten.join('\n') + '\n', 'utf8');
    const st2 = fs.statSync(transcriptPath);
    fs.utimesSync(transcriptPath, new Date(st2.atimeMs), new Date(st2.mtimeMs + 4000));

    const recovered = parserMod.parseSingleFile(transcriptPath, 'antigravity');
    assert.ok(recovered);
    assert.equal(recovered.turns, 1);
    assert.equal(recovered.turnHistory[0].normalizedModel, 'gemini-4-neon');

    // Verify Temp file reads never hijack workspace, and authoritative DB workspace takes precedence
    const wsTranscript = path.join(logsDir, 'ws-check.jsonl');
    fs.writeFileSync(
      wsTranscript,
      [
        JSON.stringify({
          type: 'USER_INPUT',
          created_at: '2026-12-03T10:00:00Z',
          content: '<USER_REQUEST>Build KinoCut</USER_REQUEST>',
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-03T10:00:05Z',
          model: 'gemini-4-carbon-high',
          input_tokens: 500,
          output_tokens: 100,
          tool_calls: [{ name: 'read_file', args: { Path: 'C:\\Users\\Utente\\AppData\\Local\\Temp\\mwg-guide.md' } }],
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-03T10:00:10Z',
          model: 'gemini-4-carbon-high',
          input_tokens: 600,
          output_tokens: 120,
          tool_calls: [{ name: 'write_file', args: { Path: 'C:\\Users\\Utente\\Desktop\\Progetti\\KinoCut\\package.json' } }],
        }),
      ].join('\n') + '\n',
      'utf8'
    );
    const wsFromTools = parserMod.parseSingleFile(wsTranscript, 'antigravity', undefined, new Map(), new Map());
    assert.ok(wsFromTools);
    assert.equal(wsFromTools.workspaceName, 'Progetti/KinoCut');

    const dbWsMap = new Map([[convId, 'C:\\Users\\Utente\\Desktop\\Progetti\\AuthoritativeWs']]);
    const wsFromDb = parserMod.parseSingleFile(wsTranscript, 'antigravity', undefined, new Map(), dbWsMap);
    assert.ok(wsFromDb);
    assert.equal(wsFromDb.workspaceName, 'Progetti/AuthoritativeWs');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
