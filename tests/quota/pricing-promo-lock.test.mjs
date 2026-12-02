import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const tmpPricingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burnrate-pricing-test-'));
const prevPricingLedgerPath = process.env.BURNRATE_PRICING_LEDGER_PATH;
process.env.BURNRATE_PRICING_LEDGER_PATH = path.join(tmpPricingDir, 'pricing-ledger.json');

after(() => {
  if (prevPricingLedgerPath === undefined) delete process.env.BURNRATE_PRICING_LEDGER_PATH;
  else process.env.BURNRATE_PRICING_LEDGER_PATH = prevPricingLedgerPath;
  fs.rmSync(tmpPricingDir, { recursive: true, force: true });
});

const pricingMod = await import(
  pathToFileURL(path.resolve(process.cwd(), 'dist', 'core', 'pricing.js')).href
);
const ledgerMod = await import(
  pathToFileURL(path.resolve(process.cwd(), 'dist', 'core', 'session-ledger.js')).href
);

const { calculateTurnCost, loadPricing } = pricingMod;
const { reconcileSessionLedger } = ledgerMod;

test('promotional rates expire strictly after promoEnd without changing pre-expiry turns', () => {
  const pricing = loadPricing(true);

  const novTs = '2026-11-30T23:59:59.999Z';
  const decTs = '2026-12-01T00:00:00.000Z';

  // 1. Gemini 4 Argon & Carbon: Promo $2/$10/$0.10 through Nov 30 -> Standard $4/$20/$0.20 from Dec 1
  for (const model of ['gemini-4-argon', 'gemini-4-carbon']) {
    const novCalc = calculateTurnCost(
      {
        rawModel: model,
        source: 'antigravity',
        timestamp: novTs,
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        cacheReadTokens: 1_000_000,
        cacheWriteTokens: 0,
      },
      pricing
    );
    assert.equal(novCalc.rate.isPromo, true);
    assert.equal(novCalc.rate.input, 2.0);
    assert.equal(novCalc.rate.output, 10.0);
    assert.equal(novCalc.rate.cacheRead, 0.1);
    assert.ok(Math.abs(novCalc.costUSD - 12.1) < 1e-9);

    const decCalc = calculateTurnCost(
      {
        rawModel: model,
        source: 'antigravity',
        timestamp: decTs,
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        cacheReadTokens: 1_000_000,
        cacheWriteTokens: 0,
      },
      pricing
    );
    assert.equal(decCalc.rate.isPromo, false);
    assert.equal(decCalc.rate.input, 4.0);
    assert.equal(decCalc.rate.output, 20.0);
    assert.equal(decCalc.rate.cacheRead, 0.2);
    assert.ok(Math.abs(decCalc.costUSD - 24.2) < 1e-9);
  }

  // 2. Orchestrator (Carbon): blended Planner + Hydrogen follows Nov promo vs Dec standard
  const orchNov = calculateTurnCost(
    {
      rawModel: 'orchestrator-carbon',
      source: 'antigravity',
      timestamp: novTs,
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
    pricing
  );
  assert.equal(orchNov.rate.isPromo, true);
  assert.ok(Math.abs(orchNov.costUSD - 1.65) < 1e-9);

  const orchDec = calculateTurnCost(
    {
      rawModel: 'orchestrator-carbon',
      source: 'antigravity',
      timestamp: decTs,
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
    pricing
  );
  assert.equal(orchDec.rate.isPromo, false);
  assert.ok(Math.abs(orchDec.costUSD - 2.25) < 1e-9);

  // 3. GPT-5.6 Sol: Intro $4/$20/$0.40 (>272k: $8/$30/$0.80) in Nov -> OpenAI standard $5/$30/$0.50 (>272k: $10/$45/$1) in Dec
  const solNov = calculateTurnCost(
    {
      rawModel: 'gpt-5.6-sol',
      source: 'codex',
      timestamp: novTs,
      inputTokens: 100_000,
      outputTokens: 10_000,
      cacheReadTokens: 100_000,
      cacheWriteTokens: 0,
    },
    pricing
  );
  assert.equal(solNov.rate.isPromo, true);
  assert.ok(Math.abs(solNov.costUSD - (0.4 + 0.2 + 0.04)) < 1e-9);

  const solDec = calculateTurnCost(
    {
      rawModel: 'gpt-5.6-sol',
      source: 'codex',
      timestamp: decTs,
      inputTokens: 100_000,
      outputTokens: 10_000,
      cacheReadTokens: 100_000,
      cacheWriteTokens: 0,
    },
    pricing
  );
  assert.equal(solDec.rate.isPromo, false);
  assert.ok(Math.abs(solDec.costUSD - (0.5 + 0.3 + 0.05)) < 1e-9);

  const solDecLong = calculateTurnCost(
    {
      rawModel: 'gpt-5.6-sol',
      source: 'codex',
      timestamp: decTs,
      inputTokens: 200_000,
      outputTokens: 10_000,
      cacheReadTokens: 100_000,
      cacheWriteTokens: 0,
    },
    pricing
  );
  assert.ok(Math.abs(solDecLong.costUSD - (2.0 + 0.45 + 0.1)) < 1e-9);
});

test('Gemini 3.8 Flash & 2.5 Pro stay promotional through Dec 31 and switch to standard on Jan 1, 2027', () => {
  const pricing = loadPricing(true);

  const decEndTs = '2026-12-31T23:59:59.999Z';
  const janStartTs = '2027-01-01T00:00:00.000Z';

  const flashDec = calculateTurnCost(
    {
      rawModel: 'gemini-3.8-flash',
      source: 'antigravity',
      timestamp: decEndTs,
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
      cacheWriteTokens: 0,
    },
    pricing
  );
  assert.equal(flashDec.rate.isPromo, true);
  assert.ok(Math.abs(flashDec.costUSD - (0.75 + 3.75 + 0.075)) < 1e-9);

  const flashJan = calculateTurnCost(
    {
      rawModel: 'gemini-3.8-flash',
      source: 'antigravity',
      timestamp: janStartTs,
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
      cacheWriteTokens: 0,
    },
    pricing
  );
  assert.equal(flashJan.rate.isPromo, false);
  assert.ok(Math.abs(flashJan.costUSD - (1.5 + 7.5 + 0.15)) < 1e-9);

  const proDec = calculateTurnCost(
    {
      rawModel: 'gemini-2.5-pro',
      source: 'antigravity',
      timestamp: decEndTs,
      inputTokens: 100_000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
    pricing
  );
  assert.equal(proDec.rate.isPromo, true);
  assert.ok(Math.abs(proDec.costUSD - 0.125) < 1e-9);

  const proJan = calculateTurnCost(
    {
      rawModel: 'gemini-2.5-pro',
      source: 'antigravity',
      timestamp: janStartTs,
      inputTokens: 100_000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
    pricing
  );
  assert.equal(proJan.rate.isPromo, false);
  assert.ok(Math.abs(proJan.costUSD - 0.25) < 1e-9);
});

test('reconcileSessionLedger locks historical recorded turn costs against drift', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burnrate-cost-lock-'));
  const prevLedgerPath = process.env.BURNRATE_SESSION_LEDGER_PATH;
  process.env.BURNRATE_SESSION_LEDGER_PATH = path.join(tmpDir, 'ledger.json');

  try {
    const originalNovTurn = {
      timestamp: '2026-11-28T10:00:00.000Z',
      model: 'gemini-4-carbon',
      normalizedModel: 'gemini-4-carbon',
      modelLabel: 'Gemini 4 Carbon',
      inputTokens: 500_000,
      outputTokens: 50_000,
      cacheReadTokens: 1_000_000,
      cacheWriteTokens: 0,
      totalTokens: 1_550_000,
      costUSD: 1.6,
      cacheSavingsUSD: 1.9,
      estimated: false,
    };

    const initialSession = {
      sessionId: 'sess-lock-1',
      sessionTitle: 'Lock Test',
      source: 'antigravity',
      workspace: '/repo/lock',
      workspaceName: 'lock',
      filePath: '/tmp/lock.jsonl',
      startedAt: originalNovTurn.timestamp,
      lastActiveAt: originalNovTurn.timestamp,
      primaryModel: 'gemini-4-carbon',
      primaryModelLabel: 'Gemini 4 Carbon',
      turns: 1,
      inputTokens: 500_000,
      outputTokens: 50_000,
      cacheReadTokens: 1_000_000,
      cacheWriteTokens: 0,
      totalTokens: 1_550_000,
      costUSD: 1.6,
      cacheSavingsUSD: 1.9,
      estimatedTurns: 0,
      turnHistory: [originalNovTurn],
    };

    reconcileSessionLedger({
      liveSessions: [initialSession],
      orphanedDeletedSessions: [],
      geminiDirExists: true,
      claudeDirExists: true,
      codexDirExists: true,
    });

    // Simulate a future rescan where the Nov turn got recalculated with higher rate + a Dec turn appended
    const driftedNovTurn = {
      ...originalNovTurn,
      costUSD: 3.2,
      cacheSavingsUSD: 3.8,
    };
    const decTurn = {
      timestamp: '2026-12-01T10:00:00.000Z',
      model: 'gemini-4-carbon',
      normalizedModel: 'gemini-4-carbon',
      modelLabel: 'Gemini 4 Carbon',
      inputTokens: 100_000,
      outputTokens: 10_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 110_000,
      costUSD: 0.6,
      cacheSavingsUSD: 0,
      estimated: false,
    };

    const updatedRescan = {
      ...initialSession,
      lastActiveAt: decTurn.timestamp,
      turns: 2,
      inputTokens: 600_000,
      outputTokens: 60_000,
      totalTokens: 1_660_000,
      costUSD: 3.8,
      cacheSavingsUSD: 3.8,
      turnHistory: [driftedNovTurn, decTurn],
    };

    const reconciled = reconcileSessionLedger({
      liveSessions: [updatedRescan],
      orphanedDeletedSessions: [],
      geminiDirExists: true,
      claudeDirExists: true,
      codexDirExists: true,
    });

    assert.equal(reconciled.activeSessions.length, 1);
    const saved = reconciled.activeSessions[0];
    assert.equal(saved.turnHistory[0].costUSD, 1.6);
    assert.equal(saved.turnHistory[1].costUSD, 0.6);
    assert.ok(Math.abs(saved.costUSD - 2.2) < 1e-9);
  } finally {
    if (prevLedgerPath === undefined) delete process.env.BURNRATE_SESSION_LEDGER_PATH;
    else process.env.BURNRATE_SESSION_LEDGER_PATH = prevLedgerPath;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
