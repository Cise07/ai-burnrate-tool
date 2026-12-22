import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildChatContextItem } from '../../dist/core/context.js';
import { scanAllLogs } from '../../dist/core/parser.js';
import { reconcileSessionLedger } from '../../dist/core/session-ledger.js';

function withIsolatedEnv(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burnrate-subagents-test-'));
  const envKeys = [
    'BURNRATE_GEMINI_DIR',
    'BURNRATE_CLAUDE_DIR',
    'BURNRATE_CODEX_DIR',
    'BURNRATE_SESSION_LEDGER_PATH',
  ];
  const saved = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
  process.env.BURNRATE_GEMINI_DIR = path.join(tmpDir, '.gemini');
  process.env.BURNRATE_CLAUDE_DIR = path.join(tmpDir, '.claude');
  process.env.BURNRATE_CODEX_DIR = path.join(tmpDir, '.codex');
  process.env.BURNRATE_SESSION_LEDGER_PATH = path.join(tmpDir, 'sessions-ledger.json');
  try {
    return fn(tmpDir);
  } finally {
    for (const k of envKeys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('Antigravity .system_generated/subagents/*.json links subagents and role titles without summary DB', () => {
  withIsolatedEnv((tmpDir) => {
    const parentId = '11111111-1111-1111-1111-111111111111';
    const childId = '22222222-2222-2222-2222-222222222222';
    const agRoot = path.join(tmpDir, '.gemini', 'antigravity-cli');
    const parentLogs = path.join(agRoot, 'brain', parentId, '.system_generated', 'logs');
    const parentSubDir = path.join(agRoot, 'brain', parentId, '.system_generated', 'subagents');
    const childLogs = path.join(agRoot, 'brain', childId, '.system_generated', 'logs');
    const convDir = path.join(agRoot, 'conversations');

    fs.mkdirSync(parentLogs, { recursive: true });
    fs.mkdirSync(parentSubDir, { recursive: true });
    fs.mkdirSync(childLogs, { recursive: true });
    fs.mkdirSync(convDir, { recursive: true });

    fs.writeFileSync(path.join(convDir, `${parentId}.db`), '');
    fs.writeFileSync(path.join(convDir, `${childId}.db`), '');

    fs.writeFileSync(
      path.join(parentSubDir, `${childId}.json`),
      JSON.stringify({
        conversationId: childId,
        subagentDescriptor: {
          typeName: 'image-generator',
          role: 'Logo Image Generator',
        },
        state: 'SUBAGENT_STATE_ALIVE',
        workspaceUris: ['file:///C:/Users/Test/demo-app'],
      })
    );

    fs.writeFileSync(
      path.join(parentLogs, 'transcript.jsonl'),
      `${JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-19T10:00:00Z',
        model: 'gemini-4-neon-xhigh',
        input_tokens: 1200,
        cache_read_tokens: 4000,
        output_tokens: 300,
      })}\n`
    );

    fs.writeFileSync(
      path.join(childLogs, 'transcript.jsonl'),
      `${JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-11-21T18:13:01Z',
        model: 'gemini-4-hydrogen-tiered-high',
        input_tokens: 800,
        cache_read_tokens: 2000,
        output_tokens: 150,
      })}\n`
    );

    const snap = scanAllLogs(true);
    const parent = snap.sessions.find((s) => s.sessionId === parentId);
    assert.ok(parent, 'parent session should exist');
    assert.equal(
      snap.sessions.some((s) => s.sessionId === childId),
      false,
      'child subagent should be merged into parent'
    );

    const subTurn = parent.turnHistory.find((t) => t.subagentId === childId);
    assert.ok(subTurn, 'subagent turn should be attached to parent');
    assert.equal(subTurn.subagentName, 'image-generator');
    assert.equal(subTurn.subagentTitle, 'Logo Image Generator');
    assert.equal(subTurn.normalizedModel, 'gemini-4-hydrogen');
  });
});

test('reconcileSessionLedger preserves disappeared non-btw subagent turns on active parent', () => {
  withIsolatedEnv(() => {
    const mainTurn = {
      timestamp: '2026-12-19T12:00:00Z',
      model: 'gemini-4-neon-xhigh',
      normalizedModel: 'gemini-4-neon',
      modelLabel: 'Gemini 4 Neon (XHigh)',
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadTokens: 5000,
      cacheWriteTokens: 0,
      totalTokens: 6200,
      costUSD: 0.01,
      cacheSavingsUSD: 0.02,
      estimated: false,
    };
    const subTurn = {
      ...mainTurn,
      timestamp: '2026-11-21T18:13:01Z',
      subagentId: 'sub-999',
      subagentName: 'image-generator',
      subagentTitle: 'Logo Image Generator',
    };

    const baseSession = {
      sessionId: 'parent-1',
      sessionTitle: 'Demo Chat',
      source: 'antigravity',
      workspace: 'demo',
      workspaceName: 'demo',
      filePath: 'demo.jsonl',
      startedAt: '2026-11-21T18:13:01Z',
      lastActiveAt: '2026-12-19T12:00:00Z',
      primaryModel: 'gemini-4-neon',
      primaryModelLabel: 'Gemini 4 Neon (XHigh)',
      turns: 2,
      inputTokens: 2000,
      outputTokens: 400,
      cacheReadTokens: 10000,
      cacheWriteTokens: 0,
      totalTokens: 12400,
      costUSD: 0.02,
      cacheSavingsUSD: 0.04,
      estimatedTurns: 0,
      turnHistory: [subTurn, mainTurn],
    };

    reconcileSessionLedger({
      liveSessions: [baseSession],
      orphanedDeletedSessions: [],
      geminiDirExists: true,
      claudeDirExists: false,
      codexDirExists: false,
    });

    const liveWithoutSubagentFile = {
      ...baseSession,
      turns: 1,
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadTokens: 5000,
      totalTokens: 6200,
      costUSD: 0.01,
      cacheSavingsUSD: 0.02,
      turnHistory: [mainTurn],
    };

    const res = reconcileSessionLedger({
      liveSessions: [liveWithoutSubagentFile],
      orphanedDeletedSessions: [],
      geminiDirExists: true,
      claudeDirExists: false,
      codexDirExists: false,
    });

    const parent = res.activeSessions.find((s) => s.sessionId === 'parent-1');
    assert.ok(parent);
    assert.equal(parent.turnHistory.length, 2);
    assert.equal(parent.turnHistory[0].subagentId, 'sub-999');
    assert.equal(parent.turnHistory[0].subagentTitle, 'Logo Image Generator');
  });
});

test('scanAllLogs and buildChatContextItem distinguish Antigravity CLI vs App surfaces', () => {
  withIsolatedEnv((tmpDir) => {
    const cliId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const appId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    const cliRoot = path.join(tmpDir, '.gemini', 'antigravity-cli');
    const appRoot = path.join(tmpDir, '.gemini', 'antigravity');

    fs.mkdirSync(path.join(cliRoot, 'brain', cliId, '.system_generated', 'logs'), { recursive: true });
    fs.mkdirSync(path.join(cliRoot, 'conversations'), { recursive: true });
    fs.mkdirSync(path.join(appRoot, 'brain', appId, '.system_generated', 'logs'), { recursive: true });
    fs.mkdirSync(path.join(appRoot, 'conversations'), { recursive: true });

    fs.writeFileSync(path.join(cliRoot, 'conversations', `${cliId}.db`), '');
    fs.writeFileSync(path.join(appRoot, 'conversations', `${appId}.db`), '');

    const turnLine = `${JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-22T20:00:00Z',
      model: 'gemini-4-neon-xhigh',
      input_tokens: 1000,
      cache_read_tokens: 3000,
      output_tokens: 200,
    })}\n`;

    fs.writeFileSync(path.join(cliRoot, 'brain', cliId, '.system_generated', 'logs', 'transcript.jsonl'), turnLine);
    fs.writeFileSync(path.join(appRoot, 'brain', appId, '.system_generated', 'logs', 'transcript.jsonl'), turnLine);

    const snap = scanAllLogs(true);
    const cliSess = snap.sessions.find((s) => s.sessionId === cliId);
    const appSess = snap.sessions.find((s) => s.sessionId === appId);
    assert.equal(cliSess?.surface, 'cli');
    assert.equal(appSess?.surface, 'app');

    const cliCtx = buildChatContextItem(cliSess, snap.pricing);
    const appCtx = buildChatContextItem(appSess, snap.pricing);
    assert.equal(cliCtx.surface, 'cli');
    assert.equal(appCtx.surface, 'app');
  });
});
