import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  CompositeModelSpec,
  LongContextTier,
  ModelRate,
  PricingConfig,
  RateSnapshot,
  ToolSource,
} from './types.js';
import {
  canonicalizeModelId,
  deriveCompositeModelRates,
  discoverLiteLlmModels,
  discoverOpenRouterModels,
  inferProviderFamily,
  matchCatalogModelKey,
  reconcileDynamicPromo,
  stripModelQualifiers,
} from './model-registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const LITELLM_PRICING_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const LITELLM_COMMIT_URL =
  'https://api.github.com/repos/BerriAI/litellm/commits?path=model_prices_and_context_window.json&per_page=1';
const REPO_PRICING_URL =
  'https://raw.githubusercontent.com/Cise07/ai-burnrate-tool/main/config/pricing.json';
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';

export const PRICING_SYNC_TTL_MS = 30 * 60 * 1000;
const PRICING_SYNC_LOCK_STALE_MS = 60 * 1000;
const UNKNOWN_MODEL_SYNC_COOLDOWN_MS = 5 * 60 * 1000;

let cachedPricing: PricingConfig | null = null;
const unresolvedRawModels = new Set<string>();
let lastUnknownModelSyncMs = 0;

function recordUnresolvedModel(rawModel: string): void {
  const trimmed = rawModel.trim().toLowerCase();
  if (!trimmed || trimmed.length > 96 || unresolvedRawModels.size >= 32) return;
  unresolvedRawModels.add(trimmed);
}

export function hasUnresolvedModels(): boolean {
  return unresolvedRawModels.size > 0;
}

export function clearUnresolvedModels(): void {
  unresolvedRawModels.clear();
}

export async function syncPricingIfUnknownModelsDetected(): Promise<{
  updated: boolean;
  effectiveFrom?: string;
  notModified?: boolean;
}> {
  if (unresolvedRawModels.size === 0) return { updated: false };
  if (
    process.env.BURNRATE_DISABLE_PRICING_SYNC === '1' ||
    process.env.BURNRATE_DISABLE_PRICING_SYNC === 'true'
  ) {
    return { updated: false };
  }
  const now = Date.now();
  if (now - lastUnknownModelSyncMs < UNKNOWN_MODEL_SYNC_COOLDOWN_MS) {
    return { updated: false };
  }
  lastUnknownModelSyncMs = now;
  const res = await syncOfficialPricing({ force: true });
  unresolvedRawModels.clear();
  return res;
}

export function getPackageRoot(): string {
  let current = __dirname;
  for (let i = 0; i < 4; i++) {
    if (
      fs.existsSync(path.join(current, 'config', 'pricing.json')) ||
      fs.existsSync(path.join(current, 'package.json'))
    ) {
      return current;
    }
    current = path.dirname(current);
  }
  return process.cwd();
}

export function getUserLedgerPath(): string {
  if (process.env.BURNRATE_PRICING_LEDGER_PATH) {
    return path.resolve(process.env.BURNRATE_PRICING_LEDGER_PATH);
  }
  return path.join(os.homedir(), '.burnrate', 'pricing-ledger.json');
}

export function getPricingSyncLockPath(): string {
  return path.join(os.homedir(), '.burnrate', '.pricing-sync.lock');
}

export function releasePricingSyncLock(): void {
  try {
    const lockPath = getPricingSyncLockPath();
    if (fs.existsSync(lockPath)) {
      fs.unlinkSync(lockPath);
    }
  } catch {
    // ignore
  }
}

export function tryClaimBackgroundPricingSync(ttlMs = PRICING_SYNC_TTL_MS): boolean {
  if (process.env.BURNRATE_DISABLE_PRICING_SYNC === '1' || process.env.BURNRATE_DISABLE_PRICING_SYNC === 'true') {
    return false;
  }
  const now = Date.now();
  try {
    const ledgerPath = getUserLedgerPath();
    if (fs.existsSync(ledgerPath)) {
      const parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf-8')) as Partial<PricingConfig>;
      if (parsed.lastSyncCheckedAt) {
        const lastMs = new Date(parsed.lastSyncCheckedAt).getTime();
        if (!Number.isNaN(lastMs) && now - lastMs < ttlMs) {
          return false;
        }
      }
    }
  } catch {
    // proceed to lock check
  }

  const lockPath = getPricingSyncLockPath();
  try {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });
  } catch {
    return false;
  }

  const acquire = (): boolean => {
    let fd: number | null = null;
    try {
      fd = fs.openSync(lockPath, 'wx', 0o600);
      fs.writeSync(fd, `${process.pid}\n${new Date(now).toISOString()}\n`);
      return true;
    } catch {
      return false;
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
    }
  };

  if (acquire()) return true;

  try {
    const st = fs.statSync(lockPath);
    if (now - st.mtimeMs >= PRICING_SYNC_LOCK_STALE_MS) {
      fs.unlinkSync(lockPath);
      return acquire();
    }
  } catch {
    // released concurrently
  }
  return false;
}

function loadBundledPricing(): PricingConfig {
  const root = getPackageRoot();
  const configPath = path.join(root, 'config', 'pricing.json');
  const fallbackPath = path.join(root, 'pricing.json');
  const pricingPath = fs.existsSync(configPath) ? configPath : fallbackPath;
  const raw = fs.readFileSync(pricingPath, 'utf-8');
  return JSON.parse(raw) as PricingConfig;
}

function ensureHistoryInitialized(config: PricingConfig): PricingConfig {
  if (!Array.isArray(config.history) || config.history.length === 0) {
    config.history = [
      {
        effectiveFrom: '1970-01-01T00:00:00.000Z',
        source: 'baseline',
        models: structuredClone(config.models),
      },
    ];
  }
  config.history.sort((a, b) => (a.effectiveFrom > b.effectiveFrom ? 1 : -1));
  return config;
}

export function saveUserLedger(config: PricingConfig): void {
  try {
    const ledgerPath = getUserLedgerPath();
    fs.mkdirSync(path.dirname(ledgerPath), { recursive: true, mode: 0o700 });
    const serialized = JSON.stringify(config, null, 2);
    const tmpPath = `${ledgerPath}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmpPath, serialized, { encoding: 'utf-8', mode: 0o600 });
      fs.renameSync(tmpPath, ledgerPath);
    } catch {
      fs.writeFileSync(ledgerPath, serialized, { encoding: 'utf-8', mode: 0o600 });
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore read-only fs
  }
}

export function loadPricing(forceReload = false): PricingConfig {
  if (cachedPricing && !forceReload) return cachedPricing;

  const bundled = ensureHistoryInitialized(loadBundledPricing());
  const ledgerPath = getUserLedgerPath();

  if (fs.existsSync(ledgerPath)) {
    try {
      const ledger = ensureHistoryInitialized(
        JSON.parse(fs.readFileSync(ledgerPath, 'utf-8')) as PricingConfig
      );

      const applySeedMetadataMigration = (target: ModelRate, source: ModelRate): boolean => {
        let changed = false;
        if (source.longContext && !target.longContext) {
          target.longContext = structuredClone(source.longContext);
          changed = true;
        }
        if (source.contextWindow && !target.contextWindow) {
          target.contextWindow = source.contextWindow;
          changed = true;
        }
        if (source.aliases && (!target.aliases || target.aliases.length === 0)) {
          target.aliases = [...source.aliases];
          changed = true;
        }
        if (source.composite && !target.composite) {
          target.composite = structuredClone(source.composite);
          changed = true;
        }
        if (
          source.isPromo &&
          source.promoEnd &&
          typeof source.standardInput === 'number' &&
          !target.isPromo &&
          !target.promoEnd &&
          target.standardInput === undefined &&
          Math.abs(target.input - source.input) < 1e-6
        ) {
          target.isPromo = true;
          if (source.promoStart) target.promoStart = source.promoStart;
          target.promoEnd = source.promoEnd;
          if (source.promoNote) target.promoNote = source.promoNote;
          target.standardInput = source.standardInput;
          if (typeof source.standardOutput === 'number') target.standardOutput = source.standardOutput;
          if (typeof source.standardCacheRead === 'number') target.standardCacheRead = source.standardCacheRead;
          if (typeof source.standardCacheWrite === 'number') target.standardCacheWrite = source.standardCacheWrite;
          if (source.standardLongContext) {
            target.standardLongContext = structuredClone(source.standardLongContext);
          }
          changed = true;
        }
        return changed;
      };

      let migrated = false;
      for (const [k, v] of Object.entries(bundled.models)) {
        if (!ledger.models[k]) {
          ledger.models[k] = structuredClone(v);
          migrated = true;
        } else if (applySeedMetadataMigration(ledger.models[k], v)) {
          migrated = true;
        }
        if (ledger.history) {
          for (const snap of ledger.history) {
            if (!snap.models[k]) {
              snap.models[k] = structuredClone(v);
              migrated = true;
            } else if (applySeedMetadataMigration(snap.models[k], v)) {
              migrated = true;
            }
          }
        }
      }
      if (bundled.defaults) {
        ledger.defaults = { ...bundled.defaults, ...(ledger.defaults || {}) };
      }
      if (migrated) {
        saveUserLedger(ledger);
      }
      cachedPricing = ledger;
      return cachedPricing;
    } catch {
      // fallback to bundled seed
    }
  }

  cachedPricing = bundled;
  saveUserLedger(cachedPricing);
  return cachedPricing;
}

const RESERVED_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_REPO_PRICING_BYTES = 1 * 1024 * 1024;
const MAX_LITELLM_PRICING_BYTES = 12 * 1024 * 1024;
const MAX_OPENROUTER_MODELS_BYTES = 6 * 1024 * 1024;
const MAX_COMMIT_META_BYTES = 512 * 1024;

function isValidModelRate(rate: unknown): rate is ModelRate {
  if (!rate || typeof rate !== 'object' || Array.isArray(rate)) return false;
  const r = rate as Record<string, unknown>;
  return (
    typeof r.label === 'string' &&
    r.label.length > 0 &&
    typeof r.input === 'number' &&
    Number.isFinite(r.input) &&
    r.input >= 0 &&
    typeof r.output === 'number' &&
    Number.isFinite(r.output) &&
    r.output >= 0 &&
    typeof r.cacheRead === 'number' &&
    Number.isFinite(r.cacheRead) &&
    r.cacheRead >= 0 &&
    typeof r.cacheWrite === 'number' &&
    Number.isFinite(r.cacheWrite) &&
    r.cacheWrite >= 0
  );
}

function sanitizeLongContextTier(raw: unknown): LongContextTier | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const t = raw as Record<string, unknown>;
  if (
    typeof t.thresholdTokens === 'number' &&
    Number.isFinite(t.thresholdTokens) &&
    t.thresholdTokens > 0 &&
    typeof t.input === 'number' &&
    Number.isFinite(t.input) &&
    t.input >= 0 &&
    typeof t.output === 'number' &&
    Number.isFinite(t.output) &&
    t.output >= 0 &&
    typeof t.cacheRead === 'number' &&
    Number.isFinite(t.cacheRead) &&
    t.cacheRead >= 0 &&
    typeof t.cacheWrite === 'number' &&
    Number.isFinite(t.cacheWrite) &&
    t.cacheWrite >= 0
  ) {
    return {
      thresholdTokens: t.thresholdTokens,
      input: t.input,
      output: t.output,
      cacheRead: t.cacheRead,
      cacheWrite: t.cacheWrite,
    };
  }
  return undefined;
}

function sanitizeCompositeSpec(raw: unknown): CompositeModelSpec | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const c = raw as Record<string, unknown>;
  if (
    typeof c.plannerKey === 'string' &&
    c.plannerKey.trim().length > 0 &&
    !RESERVED_OBJECT_KEYS.has(c.plannerKey.trim()) &&
    typeof c.executorKey === 'string' &&
    c.executorKey.trim().length > 0 &&
    !RESERVED_OBJECT_KEYS.has(c.executorKey.trim()) &&
    typeof c.plannerShare === 'number' &&
    Number.isFinite(c.plannerShare) &&
    c.plannerShare >= 0 &&
    c.plannerShare <= 1 &&
    typeof c.executorShare === 'number' &&
    Number.isFinite(c.executorShare) &&
    c.executorShare >= 0 &&
    c.executorShare <= 1
  ) {
    return {
      plannerKey: c.plannerKey.trim().slice(0, 80),
      executorKey: c.executorKey.trim().slice(0, 80),
      plannerShare: c.plannerShare,
      executorShare: c.executorShare,
    };
  }
  return undefined;
}

function pickCleanModelRate(raw: unknown): ModelRate | null {
  if (!isValidModelRate(raw)) return null;
  const r = raw as ModelRate & Record<string, unknown>;
  const clean: ModelRate = {
    label: r.label.slice(0, 120),
    provider: typeof r.provider === 'string' && r.provider.trim() ? r.provider.trim().slice(0, 40) : 'unknown',
    input: r.input,
    output: r.output,
    cacheRead: r.cacheRead,
    cacheWrite: r.cacheWrite,
  };
  const longContext = sanitizeLongContextTier(r.longContext);
  if (longContext) clean.longContext = longContext;
  if (typeof r.isPromo === 'boolean') clean.isPromo = r.isPromo;
  if (typeof r.promoStart === 'string') clean.promoStart = r.promoStart;
  if (typeof r.promoEnd === 'string') clean.promoEnd = r.promoEnd;
  if (typeof r.promoNote === 'string') clean.promoNote = r.promoNote.slice(0, 200);
  if (typeof r.standardInput === 'number' && Number.isFinite(r.standardInput) && r.standardInput >= 0) {
    clean.standardInput = r.standardInput;
  }
  if (typeof r.standardOutput === 'number' && Number.isFinite(r.standardOutput) && r.standardOutput >= 0) {
    clean.standardOutput = r.standardOutput;
  }
  if (typeof r.standardCacheRead === 'number' && Number.isFinite(r.standardCacheRead) && r.standardCacheRead >= 0) {
    clean.standardCacheRead = r.standardCacheRead;
  }
  if (typeof r.standardCacheWrite === 'number' && Number.isFinite(r.standardCacheWrite) && r.standardCacheWrite >= 0) {
    clean.standardCacheWrite = r.standardCacheWrite;
  }
  const standardLongContext = sanitizeLongContextTier(r.standardLongContext);
  if (standardLongContext) clean.standardLongContext = standardLongContext;
  if (
    typeof r.contextWindow === 'number' &&
    Number.isFinite(r.contextWindow) &&
    r.contextWindow >= 4_096 &&
    r.contextWindow <= 100_000_000
  ) {
    clean.contextWindow = Math.round(r.contextWindow);
  }
  if (Array.isArray(r.aliases)) {
    const cleanAliases: string[] = [];
    const seenAliases = new Set<string>();
    for (const item of r.aliases) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim().toLowerCase();
      if (
        trimmed.length > 0 &&
        trimmed.length <= 80 &&
        !RESERVED_OBJECT_KEYS.has(trimmed) &&
        !seenAliases.has(trimmed)
      ) {
        seenAliases.add(trimmed);
        cleanAliases.push(trimmed);
        if (cleanAliases.length >= 16) break;
      }
    }
    if (cleanAliases.length > 0) clean.aliases = cleanAliases;
  }
  const composite = sanitizeCompositeSpec(r.composite);
  if (composite) clean.composite = composite;
  return clean;
}

async function readResponseJsonBounded<T>(res: Response, maxBytes: number): Promise<T> {
  const contentLengthHeader = res.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`Remote JSON response exceeds ${maxBytes} bytes limit`);
    }
  }
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf-8') > maxBytes) {
      throw new Error(`Remote JSON response exceeds ${maxBytes} bytes limit`);
    }
    return JSON.parse(text) as T;
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`Remote JSON response exceeds ${maxBytes} bytes limit`);
      }
      chunks.push(Buffer.from(value));
    }
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf-8')) as T;
}

export function sanitizeModelsRecord(raw: unknown): Record<string, ModelRate> {
  const result: Record<string, ModelRate> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const trimmedKey = k.trim();
    if (trimmedKey.length > 0 && !RESERVED_OBJECT_KEYS.has(trimmedKey)) {
      const cleanRate = pickCleanModelRate(v);
      if (cleanRate) {
        result[trimmedKey] = cleanRate;
      }
    }
  }
  return result;
}

function sanitizeHistorySnapshots(raw: unknown): RateSnapshot[] {
  if (!Array.isArray(raw)) return [];
  const snapshots: RateSnapshot[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.effectiveFrom !== 'string' || Number.isNaN(new Date(rec.effectiveFrom).getTime())) {
      continue;
    }
    const models = sanitizeModelsRecord(rec.models);
    if (Object.keys(models).length === 0) continue;
    snapshots.push({
      effectiveFrom: rec.effectiveFrom,
      ...(typeof rec.source === 'string' ? { source: rec.source } : {}),
      models,
    });
  }
  snapshots.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  return snapshots;
}

export function importPricingLedger(
  incoming: unknown,
  mode: 'merge' | 'replace' = 'merge'
): { snapshotsAdded: number; modelsMerged: number } {
  if (!incoming || typeof incoming !== 'object') {
    return { snapshotsAdded: 0, modelsMerged: 0 };
  }
  const inc = incoming as Partial<PricingConfig>;
  const incomingModels = sanitizeModelsRecord(inc.models);
  const incomingHistory = sanitizeHistorySnapshots(inc.history);
  if (Object.keys(incomingModels).length === 0 && incomingHistory.length === 0) {
    return { snapshotsAdded: 0, modelsMerged: 0 };
  }

  const bundled = ensureHistoryInitialized(loadBundledPricing());
  const current = loadPricing(true);

  if (mode === 'replace') {
    const nextModels = { ...structuredClone(bundled.models), ...incomingModels };
    const nextHistory =
      incomingHistory.length > 0
        ? incomingHistory
        : [
            {
              effectiveFrom: '1970-01-01T00:00:00.000Z',
              source: 'backup',
              models: structuredClone(nextModels),
            },
          ];
    const nextConfig: PricingConfig = {
      ...structuredClone(bundled),
      updatedAt: typeof inc.updatedAt === 'string' && inc.updatedAt ? inc.updatedAt : new Date().toISOString(),
      ...(typeof inc.lastSyncCheckedAt === 'string' ? { lastSyncCheckedAt: inc.lastSyncCheckedAt } : {}),
      ...(typeof inc.litellmEtag === 'string' ? { litellmEtag: inc.litellmEtag } : {}),
      ...(typeof inc.repoPricingEtag === 'string' ? { repoPricingEtag: inc.repoPricingEtag } : {}),
      ...(typeof inc.openRouterEtag === 'string' ? { openRouterEtag: inc.openRouterEtag } : {}),
      models: nextModels,
      history: nextHistory,
    };
    cachedPricing = nextConfig;
    saveUserLedger(nextConfig);
    return {
      snapshotsAdded: nextHistory.length,
      modelsMerged: Object.keys(incomingModels).length,
    };
  }

  const nextHistory = [...(current.history || [])];
  const existingKeys = new Set(nextHistory.map((h) => h.effectiveFrom));
  let snapshotsAdded = 0;
  for (const snap of incomingHistory) {
    if (!existingKeys.has(snap.effectiveFrom)) {
      existingKeys.add(snap.effectiveFrom);
      nextHistory.push(snap);
      snapshotsAdded++;
    }
  }
  nextHistory.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));

  const nextModels = structuredClone(current.models);
  const incomingIsNewer =
    typeof inc.updatedAt === 'string' &&
    (!current.updatedAt || inc.updatedAt > current.updatedAt);
  let modelsMerged = 0;
  for (const [key, rate] of Object.entries(incomingModels)) {
    if (!nextModels[key] || incomingIsNewer) {
      nextModels[key] = rate;
      modelsMerged++;
    }
  }

  const mergedConfig: PricingConfig = {
    ...current,
    updatedAt: incomingIsNewer && inc.updatedAt ? inc.updatedAt : current.updatedAt,
    models: nextModels,
    history: nextHistory,
  };
  cachedPricing = mergedConfig;
  saveUserLedger(mergedConfig);
  return { snapshotsAdded, modelsMerged };
}

function longContextTiersDiffer(a?: LongContextTier, b?: LongContextTier): boolean {
  if (!a && !b) return false;
  if (!a || !b) return true;
  return (
    a.thresholdTokens !== b.thresholdTokens ||
    Math.abs(a.input - b.input) > 1e-6 ||
    Math.abs(a.output - b.output) > 1e-6 ||
    Math.abs(a.cacheRead - b.cacheRead) > 1e-6 ||
    Math.abs(a.cacheWrite - b.cacheWrite) > 1e-6
  );
}

function ratesDiffer(a: Record<string, ModelRate>, b: Record<string, ModelRate>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const ma = a[k];
    const mb = b[k];
    if (!ma || !mb) return true;
    if (
      Math.abs(ma.input - mb.input) > 1e-6 ||
      Math.abs(ma.output - mb.output) > 1e-6 ||
      Math.abs(ma.cacheRead - mb.cacheRead) > 1e-6 ||
      Math.abs(ma.cacheWrite - mb.cacheWrite) > 1e-6 ||
      Boolean(ma.isPromo) !== Boolean(mb.isPromo) ||
      (ma.promoEnd || '') !== (mb.promoEnd || '') ||
      longContextTiersDiffer(ma.longContext, mb.longContext) ||
      longContextTiersDiffer(ma.standardLongContext, mb.standardLongContext)
    ) {
      return true;
    }
  }
  return false;
}

async function fetchLiteLlmLastCommitIso(): Promise<string | null> {
  try {
    const res = await fetch(LITELLM_COMMIT_URL, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'ai-burnrate-tool',
      },
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return null;
    const commits = await readResponseJsonBounded<
      Array<{
        commit?: { committer?: { date?: string }; author?: { date?: string } };
      }>
    >(res, MAX_COMMIT_META_BYTES);
    const rawDate = commits?.[0]?.commit?.committer?.date || commits?.[0]?.commit?.author?.date;
    if (!rawDate) return null;
    const parsed = new Date(rawDate);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  } catch {
    return null;
  }
}

export function mergeDiscoveredCatalog(
  baseModels: Record<string, ModelRate>,
  sources: {
    litellm?: Record<string, any> | null;
    openRouter?: unknown;
    repoKeysHandled?: ReadonlySet<string>;
  },
  effectiveFromIso: string
): { models: Record<string, ModelRate>; discoveredCount: number; updatedAny: boolean } {
  const result: Record<string, ModelRate> = structuredClone(baseModels);
  const repoHandled = sources.repoKeysHandled ?? new Set<string>();
  const litellmTouched = new Set<string>();
  let discoveredCount = 0;
  let updatedAny = false;

  const applyRegistryMap = (
    registryModels: Record<string, ModelRate>,
    sourceName: 'litellm' | 'openrouter'
  ) => {
    for (const [key, rawRate] of Object.entries(registryModels)) {
      if (RESERVED_OBJECT_KEYS.has(key)) continue;
      const cleanIncoming = pickCleanModelRate(rawRate);
      if (!cleanIncoming) continue;
      const prev = result[key];

      if (!prev) {
        result[key] = reconcileDynamicPromo(undefined, cleanIncoming, effectiveFromIso);
        discoveredCount += 1;
        updatedAny = true;
        if (sourceName === 'litellm') litellmTouched.add(key);
        continue;
      }

      if (sourceName === 'litellm' || (!litellmTouched.has(key) && !repoHandled.has(key))) {
        result[key] = reconcileDynamicPromo(prev, cleanIncoming, effectiveFromIso);
        updatedAny = true;
        if (sourceName === 'litellm') litellmTouched.add(key);
      } else {
        let enriched = false;
        if (cleanIncoming.contextWindow && !prev.contextWindow) {
          prev.contextWindow = cleanIncoming.contextWindow;
          enriched = true;
        }
        if (cleanIncoming.longContext && !prev.longContext) {
          prev.longContext = cleanIncoming.longContext;
          enriched = true;
        }
        if (cleanIncoming.aliases && cleanIncoming.aliases.length > 0) {
          const merged = new Set([...(prev.aliases || []), ...cleanIncoming.aliases]);
          if (merged.size > (prev.aliases?.length ?? 0)) {
            prev.aliases = Array.from(merged).slice(0, 16);
            enriched = true;
          }
        }
        if (enriched) updatedAny = true;
      }
    }

    for (const [existingKey, existingRate] of Object.entries(result)) {
      if (
        existingRate.composite ||
        registryModels[existingKey] ||
        (sourceName === 'openrouter' && litellmTouched.has(existingKey))
      ) {
        continue;
      }
      if (!Array.isArray(existingRate.aliases) || existingRate.aliases.length === 0) continue;
      for (const alias of existingRate.aliases) {
        const aliasHit = registryModels[alias];
        if (!aliasHit) continue;
        const cleanAliasHit = pickCleanModelRate(aliasHit);
        if (!cleanAliasHit) continue;
        result[existingKey] = reconcileDynamicPromo(
          existingRate,
          { ...cleanAliasHit, label: existingRate.label },
          effectiveFromIso
        );
        if (sourceName === 'litellm') litellmTouched.add(existingKey);
        updatedAny = true;
        break;
      }
    }
  };

  if (sources.litellm && typeof sources.litellm === 'object') {
    applyRegistryMap(discoverLiteLlmModels(sources.litellm), 'litellm');
  }

  if (sources.openRouter) {
    applyRegistryMap(discoverOpenRouterModels(sources.openRouter), 'openrouter');
  }

  deriveCompositeModelRates(result);
  return { models: result, discoveredCount, updatedAny };
}

export async function syncOfficialPricing(options: { force?: boolean } = {}): Promise<{
  updated: boolean;
  effectiveFrom?: string;
  notModified?: boolean;
}> {
  const force = Boolean(options.force);
  const current = loadPricing(true);
  const previousSyncCheckedAt = current.lastSyncCheckedAt || '';
  const latestSnapshot: RateSnapshot =
    current.history && current.history.length > 0
      ? current.history[current.history.length - 1]
      : { effectiveFrom: '1970-01-01T00:00:00.000Z', models: current.models };

  let candidateModels: Record<string, ModelRate> = structuredClone(latestSnapshot.models);
  const syncStartIso = new Date().toISOString();

  let remoteUpdatedAt: string | null = null;
  let repoApplied = false;
  let litellmApplied = false;
  let openRouterApplied = false;
  let nextRepoEtag = current.repoPricingEtag;
  let nextLitellmEtag = current.litellmEtag;
  let nextOpenRouterEtag = current.openRouterEtag;
  let repoCallSucceeded = false;
  let litellmCallSucceeded = false;
  let openRouterCallSucceeded = false;
  let repoNotModified = false;
  let litellmNotModified = false;
  let openRouterNotModified = false;
  const repoKeysHandled = new Set<string>();
  let litellmPayload: Record<string, any> | null = null;
  let openRouterPayload: unknown = null;

  try {
    try {
      const headers: Record<string, string> = {};
      if (!force && current.repoPricingEtag) {
        headers['If-None-Match'] = current.repoPricingEtag;
      }
      const res = await fetch(REPO_PRICING_URL, { headers, signal: AbortSignal.timeout(3000) });
      if (res.status === 304) {
        repoCallSucceeded = true;
        repoNotModified = true;
      } else if (res.ok) {
        repoCallSucceeded = true;
        const etag = res.headers.get('etag');
        if (etag) nextRepoEtag = etag;
        const remoteConfig = await readResponseJsonBounded<Partial<PricingConfig>>(res, MAX_REPO_PRICING_BYTES);
        if (remoteConfig.updatedAt && typeof remoteConfig.updatedAt === 'string') {
          remoteUpdatedAt = remoteConfig.updatedAt;
        }
        if (
          remoteConfig.models &&
          typeof remoteConfig.models === 'object' &&
          !Array.isArray(remoteConfig.models) &&
          (force || !current.updatedAt || (remoteConfig.updatedAt && remoteConfig.updatedAt >= current.updatedAt))
        ) {
          for (const [k, rate] of Object.entries(remoteConfig.models)) {
            if (!k || RESERVED_OBJECT_KEYS.has(k)) continue;
            if (rate && typeof rate === 'object' && !Array.isArray(rate)) {
              const merged = pickCleanModelRate({
                ...(candidateModels[k] ?? {}),
                ...rate,
              });
              if (merged) {
                candidateModels[k] = merged;
                repoKeysHandled.add(k);
                repoApplied = true;
              }
            }
          }
        }
      }
    } catch {
      // Offline or repo unreachable
    }

    try {
      const headers: Record<string, string> = {};
      if (!force && current.litellmEtag) {
        headers['If-None-Match'] = current.litellmEtag;
      }
      const res = await fetch(LITELLM_PRICING_URL, { headers, signal: AbortSignal.timeout(8000) });
      if (res.status === 304) {
        litellmCallSucceeded = true;
        litellmNotModified = true;
      } else if (res.ok) {
        litellmCallSucceeded = true;
        const etag = res.headers.get('etag');
        if (etag) nextLitellmEtag = etag;
        litellmPayload = await readResponseJsonBounded<Record<string, any>>(res, MAX_LITELLM_PRICING_BYTES);
      }
    } catch {
      // Offline or LiteLLM unreachable
    }

    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (!force && current.openRouterEtag) {
        headers['If-None-Match'] = current.openRouterEtag;
      }
      const res = await fetch(OPENROUTER_MODELS_URL, { headers, signal: AbortSignal.timeout(6000) });
      if (res.status === 304) {
        openRouterCallSucceeded = true;
        openRouterNotModified = true;
      } else if (res.ok) {
        openRouterCallSucceeded = true;
        const etag = res.headers.get('etag');
        if (etag) nextOpenRouterEtag = etag;
        openRouterPayload = await readResponseJsonBounded<unknown>(res, MAX_OPENROUTER_MODELS_BYTES);
      }
    } catch {
      // Offline or OpenRouter unreachable
    }

    if (litellmPayload || openRouterPayload) {
      const mergedDiscovery = mergeDiscoveredCatalog(
        candidateModels,
        {
          litellm: litellmPayload,
          openRouter: openRouterPayload,
          repoKeysHandled,
        },
        syncStartIso
      );
      candidateModels = mergedDiscovery.models;
      if (litellmPayload && mergedDiscovery.updatedAny) litellmApplied = true;
      if (openRouterPayload && mergedDiscovery.updatedAny) openRouterApplied = true;
    } else if (repoApplied) {
      deriveCompositeModelRates(candidateModels);
    }

    const nowIso = new Date().toISOString();
    if (ratesDiffer(latestSnapshot.models, candidateModels)) {
      const nowMs = Date.parse(nowIso);
      let minPromoExpiryIso: string | null = null;
      for (const [k, prevRate] of Object.entries(latestSnapshot.models)) {
        if (prevRate.isPromo && prevRate.promoEnd && !candidateModels[k]?.isPromo) {
          const endMs = Date.parse(prevRate.promoEnd);
          if (!Number.isNaN(endMs) && endMs <= nowMs) {
            const postExpiryIso = new Date(endMs + 1).toISOString();
            if (!minPromoExpiryIso || postExpiryIso > minPromoExpiryIso) {
              minPromoExpiryIso = postExpiryIso;
            }
          }
        }
      }

      const remoteIso = remoteUpdatedAt ? `${remoteUpdatedAt}T00:00:00.000Z` : null;
      let effectiveFrom = nowIso;
      if (repoApplied && !litellmApplied && remoteIso && remoteIso > latestSnapshot.effectiveFrom) {
        effectiveFrom = remoteIso;
      } else if (litellmApplied) {
        const commitIso = await fetchLiteLlmLastCommitIso();
        const lowerBound =
          previousSyncCheckedAt && previousSyncCheckedAt > latestSnapshot.effectiveFrom
            ? previousSyncCheckedAt
            : latestSnapshot.effectiveFrom;
        if (commitIso && commitIso > lowerBound && commitIso <= nowIso) {
          effectiveFrom = commitIso;
        }
      }
      if (minPromoExpiryIso && effectiveFrom < minPromoExpiryIso) {
        effectiveFrom = minPromoExpiryIso;
      }

      current.history = current.history || [];
      current.history.push({
        effectiveFrom,
        source: 'official-sync',
        models: candidateModels,
      });
      current.history.sort((a, b) => (a.effectiveFrom > b.effectiveFrom ? 1 : -1));
      current.models = structuredClone(candidateModels);
      current.updatedAt =
        remoteUpdatedAt && repoApplied && !litellmApplied ? remoteUpdatedAt : effectiveFrom.slice(0, 10);
      if (litellmCallSucceeded || openRouterCallSucceeded) {
        current.lastSyncCheckedAt = nowIso;
      }
      if (nextLitellmEtag) current.litellmEtag = nextLitellmEtag;
      if (nextRepoEtag) current.repoPricingEtag = nextRepoEtag;
      if (nextOpenRouterEtag) current.openRouterEtag = nextOpenRouterEtag;
      cachedPricing = current;
      saveUserLedger(current);
      clearUnresolvedModels();
      return { updated: true, effectiveFrom };
    }

    if (repoCallSucceeded || litellmCallSucceeded || openRouterCallSucceeded) {
      if (litellmCallSucceeded || openRouterCallSucceeded) {
        current.lastSyncCheckedAt = nowIso;
      }
      if (nextLitellmEtag) current.litellmEtag = nextLitellmEtag;
      if (nextRepoEtag) current.repoPricingEtag = nextRepoEtag;
      if (nextOpenRouterEtag) current.openRouterEtag = nextOpenRouterEtag;
      if (openRouterApplied || litellmApplied || repoApplied) {
        current.models = structuredClone(candidateModels);
        if (current.history && current.history.length > 0) {
          current.history[current.history.length - 1].models = structuredClone(candidateModels);
        }
      }
      cachedPricing = current;
      saveUserLedger(current);
      clearUnresolvedModels();
    }

    return {
      updated: false,
      notModified: repoNotModified && litellmNotModified && (openRouterNotModified || !openRouterCallSucceeded),
    };
  } finally {
    releasePricingSyncLock();
  }
}

export interface OrchestratorDescriptor {
  key: string;
  label: string;
  plannerFamily: string;
  plannerModelKey: string;
}

export function inferOrchestratorFromPlannerModel(
  rawOrNormalizedModel: string | undefined | null,
  pricing: PricingConfig = loadPricing()
): OrchestratorDescriptor | null {
  if (!rawOrNormalizedModel) return null;
  const s = rawOrNormalizedModel.trim().toLowerCase();
  if (!s) return null;

  const stripped = stripModelQualifiers(canonicalizeModelId(s));
  const compositeEntries = Object.entries(pricing.models).filter(
    ([key, rate]) => key.startsWith('orchestrator-') && Boolean(rate.composite?.plannerKey)
  );

  for (const [orchKey, orchRate] of compositeEntries) {
    const plannerKey = orchRate.composite!.plannerKey;
    const family = orchKey.slice('orchestrator-'.length);
    if (
      s === orchKey ||
      stripped === orchKey ||
      stripped === plannerKey ||
      (family && s.includes(family))
    ) {
      return {
        key: orchKey,
        label: orchRate.label,
        plannerFamily: family,
        plannerModelKey: plannerKey,
      };
    }
  }

  const dynamicOrchMatch = rawOrNormalizedModel.trim().match(/orchestrator\s*\(([^)]+)\)/i);
  if (dynamicOrchMatch) {
    const rawName = dynamicOrchMatch[1].trim();
    const family = canonicalizeModelId(rawName);
    if (family) {
      const matchedPlanner = matchCatalogModelKey(`gemini-${family}`, pricing.models);
      return {
        key: `orchestrator-${family}`,
        label: `Orchestrator (${rawName})`,
        plannerFamily: family,
        plannerModelKey: matchedPlanner || `gemini-${family}`,
      };
    }
  }

  if (s.includes('orchestrator') && compositeEntries.length > 0) {
    const [orchKey, orchRate] = compositeEntries[0];
    return {
      key: orchKey,
      label: orchRate.label,
      plannerFamily: orchKey.slice('orchestrator-'.length),
      plannerModelKey: orchRate.composite!.plannerKey,
    };
  }

  return null;
}

export function parseOrchestratorSettingModel(
  rawSettingModel: string | undefined | null,
  pricing: PricingConfig = loadPricing()
): OrchestratorDescriptor | null {
  if (!rawSettingModel || !rawSettingModel.toLowerCase().includes('orchestrator')) {
    return null;
  }
  return inferOrchestratorFromPlannerModel(rawSettingModel, pricing);
}

export function getOrchestratorExecutorKeys(pricing: PricingConfig = loadPricing()): Set<string> {
  const keys = new Set<string>();
  for (const rate of Object.values(pricing.models)) {
    if (rate.composite?.executorKey) {
      keys.add(rate.composite.executorKey);
    }
  }
  return keys;
}

const SOURCE_TO_PROVIDER: Record<ToolSource, string> = {
  antigravity: 'google',
  claude: 'anthropic',
  codex: 'openai',
};

export function getDefaultModelForSource(source: ToolSource, pricing: PricingConfig): string {
  const fromConfig = pricing.defaults?.[source];
  if (fromConfig && pricing.models[fromConfig]) return fromConfig;
  const expectedProvider = SOURCE_TO_PROVIDER[source];
  for (const [key, rate] of Object.entries(pricing.models)) {
    if (rate.provider === expectedProvider && !rate.composite) {
      return key;
    }
  }
  const firstKey = Object.keys(pricing.models)[0];
  return firstKey || fromConfig || '';
}

export function resolveModelKey(
  rawModel: string | undefined | null,
  source: ToolSource,
  pricing: PricingConfig
): string {
  const defaultKey = getDefaultModelForSource(source, pricing);
  if (!rawModel) return defaultKey;

  const cleaned = rawModel
    .trim()
    .toLowerCase()
    .replace(/^(?:(?:global|us|eu|in|us-gov)\.)?openai[/.]/, '');
  if (
    !cleaned ||
    cleaned === 'auto' ||
    cleaned === 'default' ||
    cleaned === 'inherit' ||
    cleaned === 'none'
  ) {
    return defaultKey;
  }

  if (pricing.models[cleaned]) {
    return cleaned;
  }

  const catalogMatch = matchCatalogModelKey(cleaned, pricing.models);
  if (catalogMatch) {
    return catalogMatch;
  }

  recordUnresolvedModel(rawModel);

  const inferredProvider = inferProviderFamily(canonicalizeModelId(cleaned));
  if (inferredProvider) {
    if (pricing.models[defaultKey]?.provider === inferredProvider) {
      return defaultKey;
    }
    const matchedSource = (Object.entries(SOURCE_TO_PROVIDER) as Array<[ToolSource, string]>).find(
      ([, prov]) => prov === inferredProvider
    )?.[0];
    if (matchedSource) {
      const sourceDefault = pricing.defaults?.[matchedSource];
      if (sourceDefault && pricing.models[sourceDefault]) {
        return sourceDefault;
      }
    }
    for (const [key, rate] of Object.entries(pricing.models)) {
      if (rate.provider === inferredProvider && !rate.composite) {
        return key;
      }
    }
  }

  return defaultKey;
}

export function isPromoActive(
  rate: ModelRate | undefined,
  targetTimestamp?: string | number | Date
): boolean {
  if (!rate || !rate.isPromo) return false;
  const ts = targetTimestamp ? new Date(targetTimestamp).getTime() : Date.now();
  if (Number.isNaN(ts)) return false;
  const startMs = rate.promoStart ? new Date(rate.promoStart).getTime() : null;
  const endMs = rate.promoEnd ? new Date(rate.promoEnd).getTime() : null;

  if (startMs !== null && !Number.isNaN(startMs) && ts < startMs) return false;
  if (endMs !== null && !Number.isNaN(endMs) && ts > endMs) return false;
  return true;
}

export function getHistoricalRate(
  normalizedModel: string,
  source: ToolSource,
  turnTimestamp: string | undefined,
  pricing: PricingConfig
): ModelRate {
  const fallbackKey = getDefaultModelForSource(source, pricing);
  const history = pricing.history;

  let baseRate: ModelRate =
    pricing.models[normalizedModel] ?? pricing.models[fallbackKey];

  if (history && history.length > 0 && turnTimestamp) {
    const turnMs = Date.parse(turnTimestamp);
    let activeSnapshot = history[0];
    for (const snap of history) {
      const snapMs = Date.parse(snap.effectiveFrom);
      const isBeforeOrAt =
        !Number.isNaN(turnMs) && !Number.isNaN(snapMs)
          ? snapMs <= turnMs
          : snap.effectiveFrom <= turnTimestamp;
      if (isBeforeOrAt) {
        activeSnapshot = snap;
      } else {
        break;
      }
    }
    let historicalRate = activeSnapshot.models[normalizedModel];
    if (!historicalRate && pricing.models[normalizedModel]) {
      const earliestForModel = history.find((snap) => Boolean(snap.models[normalizedModel]));
      historicalRate = earliestForModel?.models[normalizedModel] ?? pricing.models[normalizedModel];
    }
    if (!historicalRate) {
      historicalRate = activeSnapshot.models[fallbackKey];
    }
    if (historicalRate) {
      baseRate = historicalRate;
    }
  }

  const promoApplies = Boolean(turnTimestamp) && isPromoActive(baseRate, turnTimestamp);
  if (baseRate.isPromo && !promoApplies) {
    return {
      ...baseRate,
      isPromo: false,
      input: baseRate.standardInput ?? baseRate.input,
      output: baseRate.standardOutput ?? baseRate.output,
      cacheRead:
        baseRate.standardCacheRead ??
        (baseRate.standardInput
          ? baseRate.standardInput * (baseRate.provider === 'anthropic' ? 0.1 : 0.05)
          : baseRate.cacheRead),
      cacheWrite: baseRate.standardCacheWrite ?? baseRate.standardInput ?? baseRate.cacheWrite,
      ...(baseRate.standardLongContext ? { longContext: baseRate.standardLongContext } : {}),
    };
  }

  return baseRate;
}

export interface CostCalculation {
  normalizedModel: string;
  modelLabel: string;
  rate: ModelRate;
  costUSD: number;
  cacheSavingsUSD: number;
}

export function calculateTurnCost(
  params: {
    rawModel?: string | null;
    source: ToolSource;
    timestamp?: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
  },
  pricing: PricingConfig = loadPricing()
): CostCalculation {
  const normalizedModel = resolveModelKey(params.rawModel, params.source, pricing);
  const rate = getHistoricalRate(normalizedModel, params.source, params.timestamp, pricing);

  const nonCachedInput = Math.max(0, params.inputTokens);
  const cacheRead = Math.max(0, params.cacheReadTokens);
  const cacheWrite = Math.max(0, params.cacheWriteTokens);
  const output = Math.max(0, params.outputTokens);

  const contextTokens = nonCachedInput + cacheRead + cacheWrite;
  const activeTier =
    rate.longContext &&
    rate.longContext.thresholdTokens > 0 &&
    contextTokens > rate.longContext.thresholdTokens
      ? rate.longContext
      : null;

  const inputRate = activeTier ? activeTier.input : rate.input;
  const outputRate = activeTier ? activeTier.output : rate.output;
  const cacheReadRate = activeTier
    ? activeTier.cacheRead
    : typeof rate.cacheRead === 'number'
      ? rate.cacheRead
      : rate.input * (rate.provider === 'anthropic' ? 0.1 : 0.25);
  const cacheWriteRate = activeTier
    ? activeTier.cacheWrite
    : typeof rate.cacheWrite === 'number'
      ? rate.cacheWrite
      : rate.input * (rate.provider === 'anthropic' ? 1.25 : 1.0);

  const inputCost = (nonCachedInput / 1_000_000) * inputRate;
  const cacheReadCost = (cacheRead / 1_000_000) * cacheReadRate;
  const cacheWriteCost = (cacheWrite / 1_000_000) * cacheWriteRate;
  const outputCost = (output / 1_000_000) * outputRate;

  const costUSD = inputCost + cacheReadCost + cacheWriteCost + outputCost;
  const cacheSavingsUSD = Math.max(0, (cacheRead / 1_000_000) * (inputRate - cacheReadRate));

  return {
    normalizedModel,
    modelLabel:
      params.rawModel && params.rawModel !== 'auto' && params.rawModel !== 'default'
        ? formatDisplayModel(params.rawModel, rate.label)
        : rate.label,
    rate,
    costUSD,
    cacheSavingsUSD,
  };
}

const EFFORT_LABELS: Record<string, string> = {
  max: 'Max',
  xhigh: 'XHigh',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  minimal: 'Minimal',
};

function formatDisplayModel(raw: string, fallbackLabel: string): string {
  const trimmed = raw
    .trim()
    .replace(/^(?:(?:global|us|eu|in|us-gov)\.)?openai[/.]/i, '');
  if (trimmed.length > 42) return fallbackLabel;
  if (trimmed.startsWith('Gemini ') || trimmed.startsWith('Orchestrator (')) return trimmed;

  if (/codex[-_\s]?max$/i.test(trimmed)) return fallbackLabel;

  const effortMatch = trimmed.match(/(?:[-_\s]+|\()(max|xhigh|high|medium|low|minimal)\)?$/i);
  if (effortMatch) {
    const effort = EFFORT_LABELS[effortMatch[1].toLowerCase()];
    if (effort && !/\((?:max|xhigh|high|medium|low|minimal)\)$/i.test(fallbackLabel)) {
      return `${fallbackLabel} (${effort})`;
    }
  }
  return fallbackLabel;
}
