import type { LongContextTier, ModelRate } from './types.js';

const round4 = (n: number): number => Number(n.toFixed(4));

const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const EXCLUDED_MODEL_MODES = new Set([
  'embedding',
  'image_generation',
  'audio_transcription',
  'audio_speech',
  'rerank',
  'moderation',
  'video_generation',
  'realtime',
  'ocr',
  'search',
  'completion',
]);

const EXCLUDED_MODEL_SEGMENT_RE =
  /(?:^|[-_:/])(?:embed|embedding|whisper|tts|audio|speech|transcribe|realtime|live|image|imagen|veo|sora|lyria|genie|dall-e|moderation|shield|guard|rerank|robotics|computer-use|deep-research|search-preview|nano-banana|gemma|babbage|davinci|curie|ada|batch|free|nitro|floor|online|exacto|extended)(?:$|[-_:/])/i;

const REGIONAL_OR_RESELLER_PREFIX_RE =
  /^(?:(?:us|eu|au|jp|ap|in|ca|uk|me|sa|af|us-gov)\.|azure\/|azure_ai\/|bedrock\/|sagemaker\/|github_copilot\/|openrouter\/|groq\/|together_ai\/|perplexity\/|fireworks_ai\/|deepinfra\/|replicate\/|huggingface\/|databricks\/|snowflake\/|cloudflare\/|mistral\/|cohere\/|xai\/|deepseek\/|ft:)/i;

const PROVIDER_PREFIX_RE =
  /^(?:~|models\/|publishers\/google\/models\/|gmi\/google\/|vertex_ai\/|vertex\/|gemini\/|google\/|anthropic\/|openai\/|(?:global\.)?(?:anthropic|openai|google)\.)/i;

const TRAILING_EFFORT_RE =
  /(?:[-_\s]+|\()(?:max|xhigh|high|medium|low|minimal)\)?$/i;

const TRAILING_DATE_RE =
  /(?:-\d{8}|-\d{4}-\d{2}-\d{2}|-v\d+(?::\d+)?|-\d{3})$/i;

const TRAILING_CHANNEL_RE =
  /(?:-(?:preview|latest|exp|eap|beta|alpha|chat-latest|thinking)|:(?:thinking|exacto|extended|nitro|floor|online|free|batch)|\[\d+m\])$/i;

const DISALLOWED_PREFIX_REMAINDER_RE =
  /(?:^|-)(?:\d+|pro|mini|nano|lite|flash|ultra|codex|plus|turbo|fast|small|large)(?:$|-)/i;

export function canonicalizeModelId(raw: string): string {
  let s = raw.trim().toLowerCase();
  if (!s) return '';
  for (let i = 0; i < 4; i++) {
    const next = s.replace(PROVIDER_PREFIX_RE, '');
    if (next === s) break;
    s = next;
  }
  s = s.replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  return s;
}

export function stripModelQualifiers(canonical: string): string {
  let s = canonical;
  for (let i = 0; i < 5; i++) {
    let next = s.replace(TRAILING_CHANNEL_RE, '');
    next = next.replace(TRAILING_DATE_RE, '');
    if (!/codex-max$/i.test(next)) {
      next = next.replace(TRAILING_EFFORT_RE, '');
    }
    next = next.replace(/-+$/g, '');
    if (next === s) break;
    s = next;
  }
  return s;
}

function normalizeModelKeyStyle(provider: string, strippedId: string): string {
  if (provider === 'anthropic') {
    return strippedId.replace(/(\d)\.(\d)/g, '$1-$2');
  }
  return strippedId;
}

export function inferProviderFamily(
  id: string,
  declaredProvider?: string
): 'google' | 'anthropic' | 'openai' | null {
  const decl = (declaredProvider || '').trim().toLowerCase();
  if (decl === 'google' || decl === 'gemini' || decl === 'vertex_ai' || decl === 'vertex_ai-language-models') {
    return 'google';
  }
  if (decl === 'anthropic') return 'anthropic';
  if (decl === 'openai') return 'openai';

  const s = id.toLowerCase();
  if (s.includes('orchestrator') || s.startsWith('gemini')) return 'google';
  if (s.startsWith('claude')) return 'anthropic';
  if (/^(?:gpt|o[3-9](?:-|$)|codex)/.test(s)) return 'openai';
  return null;
}

export function generateDisplayLabel(canonicalKey: string, providerDisplayName?: string): string {
  if (providerDisplayName && providerDisplayName.trim()) {
    const cleaned = providerDisplayName
      .trim()
      .replace(/^(?:Google|Anthropic|OpenAI)\s*:\s*/i, '')
      .replace(/\s*\((?:free|batch|extended|beta|preview)\)\s*$/i, '')
      .trim();
    if (cleaned.length > 0 && cleaned.length <= 80) {
      return cleaned;
    }
  }

  if (/^o[3-9](?:-|$)/i.test(canonicalKey)) {
    return canonicalKey.toLowerCase();
  }

  const normalized = canonicalKey.replace(/^(claude-[a-z]+-\d+)-(\d+)$/i, '$1.$2');
  const tokens = normalized.split('-').filter(Boolean);
  const out: string[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const lower = tok.toLowerCase();
    if (lower === 'gpt') {
      const next = tokens[i + 1];
      if (next && /^\d+(?:\.\d+)?$/.test(next)) {
        out.push(`GPT-${next}`);
        i += 1;
      } else {
        out.push('GPT');
      }
      continue;
    }
    if (lower === 'oss') {
      out.push('OSS');
      continue;
    }
    if (/^\d+(?:\.\d+)?b$/i.test(lower)) {
      out.push(lower.toUpperCase());
      continue;
    }
    if (/^\d+(?:\.\d+)?$/.test(tok)) {
      out.push(tok);
      continue;
    }
    out.push(lower.charAt(0).toUpperCase() + lower.slice(1));
  }

  return out.join(' ') || canonicalKey;
}

export function extractLiteLlmLongContextTier(
  entry: Record<string, any>,
  provider: string,
  baseInputPer1M: number,
  baseCacheReadPer1M: number
): LongContextTier | undefined {
  let bestThreshold = 0;
  let bestInput = 0;
  let bestOutput = 0;
  let bestCacheRead: number | undefined;
  let bestCacheWrite: number | undefined;

  for (const [field, rawVal] of Object.entries(entry)) {
    const match = field.match(/^input_cost_per_token_above_(\d+)k_tokens$/);
    if (!match || typeof rawVal !== 'number' || rawVal <= 0) continue;
    const kNum = Number.parseInt(match[1], 10);
    if (!Number.isFinite(kNum) || kNum <= 0) continue;

    const outRaw = entry[`output_cost_per_token_above_${kNum}k_tokens`];
    if (typeof outRaw !== 'number' || outRaw <= 0) continue;

    const thresholdTokens = kNum * 1_000;
    if (bestThreshold === 0 || thresholdTokens < bestThreshold) {
      bestThreshold = thresholdTokens;
      bestInput = round4(rawVal * 1_000_000);
      bestOutput = round4(outRaw * 1_000_000);
      const cacheReadRaw = entry[`cache_read_input_token_cost_above_${kNum}k_tokens`];
      const cacheWriteRaw = entry[`cache_creation_input_token_cost_above_${kNum}k_tokens`];
      bestCacheRead =
        typeof cacheReadRaw === 'number' && cacheReadRaw >= 0
          ? round4(cacheReadRaw * 1_000_000)
          : undefined;
      bestCacheWrite =
        typeof cacheWriteRaw === 'number' && cacheWriteRaw > 0
          ? round4(cacheWriteRaw * 1_000_000)
          : undefined;
    }
  }

  if (bestThreshold <= 0 || bestInput <= 0 || bestOutput <= 0) return undefined;

  const cacheReadRatio = baseInputPer1M > 0 ? baseCacheReadPer1M / baseInputPer1M : 0.1;
  const cacheRead =
    bestCacheRead !== undefined ? bestCacheRead : round4(bestInput * cacheReadRatio);
  const cacheWrite =
    provider === 'anthropic'
      ? bestCacheWrite ?? round4(bestInput * 1.25)
      : bestInput;

  return {
    thresholdTokens: bestThreshold,
    input: bestInput,
    output: bestOutput,
    cacheRead,
    cacheWrite,
  };
}

function defaultCacheReadPer1M(provider: string, inputPer1M: number): number {
  if (inputPer1M <= 0) return 0;
  if (provider === 'anthropic') return round4(inputPer1M * 0.1);
  if (provider === 'google') return round4(inputPer1M * 0.05);
  return round4(inputPer1M * 0.1);
}

function defaultCacheWritePer1M(provider: string, inputPer1M: number): number {
  if (inputPer1M <= 0) return 0;
  if (provider === 'anthropic') return round4(inputPer1M * 1.25);
  return inputPer1M;
}

function sanitizeContextWindow(val: unknown): number | undefined {
  if (typeof val !== 'number' || !Number.isFinite(val)) return undefined;
  const rounded = Math.round(val);
  if (rounded < 4_096 || rounded > 100_000_000) return undefined;
  return rounded;
}

function scoreLiteLlmEntryPriority(rawKey: string, provider: string, canonicalKey: string): number {
  if (REGIONAL_OR_RESELLER_PREFIX_RE.test(rawKey)) return 0;
  const lower = rawKey.toLowerCase();
  if (lower.includes('batch') || lower.includes(':')) return 0;
  const isDated = TRAILING_DATE_RE.test(lower);
  const isChannel = TRAILING_CHANNEL_RE.test(lower);

  if (lower === canonicalKey) return isDated || isChannel ? 2 : 5;
  if (
    (provider === 'google' && lower.startsWith('gemini/')) ||
    (provider === 'anthropic' && lower.startsWith('anthropic/')) ||
    (provider === 'openai' && lower.startsWith('openai/'))
  ) {
    return isDated || isChannel ? 2 : 4;
  }
  if (
    (provider === 'google' && lower.startsWith('vertex_ai/')) ||
    (provider === 'anthropic' && (lower.startsWith('anthropic.') || lower.startsWith('global.anthropic.'))) ||
    (provider === 'openai' && (lower.startsWith('openai.') || lower.startsWith('global.openai.')))
  ) {
    return isDated || isChannel ? 1 : 3;
  }
  return 0;
}

function isSupportedEcosystemKey(canonicalKey: string, provider: 'google' | 'anthropic' | 'openai'): boolean {
  if (!canonicalKey || canonicalKey.length > 72 || RESERVED_KEYS.has(canonicalKey)) return false;
  if (EXCLUDED_MODEL_SEGMENT_RE.test(canonicalKey)) return false;
  if (provider === 'google') {
    return /^gemini-[a-z0-9][a-z0-9.-]*$/.test(canonicalKey);
  }
  if (provider === 'anthropic') {
    return /^claude-[a-z0-9][a-z0-9.-]*$/.test(canonicalKey);
  }
  return /^(?:gpt-(?:[4-9]|oss)|o[3-9](?:-|$)|codex)/.test(canonicalKey);
}

export function discoverLiteLlmModels(
  litellm: Record<string, any>
): Record<string, ModelRate> {
  const bestByKey = new Map<string, { priority: number; rate: ModelRate; aliases: Set<string> }>();

  for (const [rawKey, entry] of Object.entries(litellm)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (
      typeof entry.input_cost_per_token !== 'number' ||
      !Number.isFinite(entry.input_cost_per_token) ||
      entry.input_cost_per_token < 0 ||
      typeof entry.output_cost_per_token !== 'number' ||
      !Number.isFinite(entry.output_cost_per_token) ||
      entry.output_cost_per_token < 0
    ) {
      continue;
    }

    const mode = typeof entry.mode === 'string' ? entry.mode.toLowerCase() : '';
    if (mode && EXCLUDED_MODEL_MODES.has(mode)) continue;

    const canonicalRaw = canonicalizeModelId(rawKey);
    if (!canonicalRaw || EXCLUDED_MODEL_SEGMENT_RE.test(canonicalRaw)) continue;

    const provider = inferProviderFamily(
      canonicalRaw,
      typeof entry.litellm_provider === 'string' ? entry.litellm_provider : undefined
    );
    if (!provider) continue;

    const stripped = stripModelQualifiers(canonicalRaw);
    const key = normalizeModelKeyStyle(provider, stripped);
    if (!isSupportedEcosystemKey(key, provider)) continue;

    const priority = scoreLiteLlmEntryPriority(rawKey, provider, key);
    if (priority <= 0) continue;

    const inputPer1M = round4(entry.input_cost_per_token * 1_000_000);
    const outputPer1M = round4(entry.output_cost_per_token * 1_000_000);
    const cacheReadPer1M =
      typeof entry.cache_read_input_token_cost === 'number' &&
      Number.isFinite(entry.cache_read_input_token_cost) &&
      entry.cache_read_input_token_cost >= 0
        ? round4(entry.cache_read_input_token_cost * 1_000_000)
        : defaultCacheReadPer1M(provider, inputPer1M);
    const cacheWritePer1M =
      typeof entry.cache_creation_input_token_cost === 'number' &&
      Number.isFinite(entry.cache_creation_input_token_cost) &&
      entry.cache_creation_input_token_cost > 0
        ? round4(entry.cache_creation_input_token_cost * 1_000_000)
        : defaultCacheWritePer1M(provider, inputPer1M);

    const longContext = extractLiteLlmLongContextTier(entry, provider, inputPer1M, cacheReadPer1M);
    const contextWindow = sanitizeContextWindow(entry.max_input_tokens ?? entry.max_tokens);

    const rate: ModelRate = {
      label: generateDisplayLabel(key),
      provider,
      input: inputPer1M,
      output: outputPer1M,
      cacheRead: cacheReadPer1M,
      cacheWrite: cacheWritePer1M,
      ...(longContext ? { longContext } : {}),
      ...(contextWindow ? { contextWindow } : {}),
    };

    const existing = bestByKey.get(key);
    const aliasSet = existing ? existing.aliases : new Set<string>();
    if (stripped !== key) aliasSet.add(stripped);
    if (canonicalRaw !== key && canonicalRaw.length <= 72 && !TRAILING_DATE_RE.test(canonicalRaw)) {
      aliasSet.add(canonicalRaw);
    }

    if (!existing || priority > existing.priority) {
      bestByKey.set(key, { priority, rate, aliases: aliasSet });
    } else if (existing && !existing.rate.contextWindow && contextWindow) {
      existing.rate.contextWindow = contextWindow;
    }
  }

  const discovered: Record<string, ModelRate> = {};
  for (const [key, { rate, aliases }] of bestByKey.entries()) {
    const cleanAliases = Array.from(aliases).filter((a) => a !== key && !RESERVED_KEYS.has(a)).slice(0, 12);
    discovered[key] = cleanAliases.length > 0 ? { ...rate, aliases: cleanAliases } : rate;
  }

  mergeGeminiGenerationAliases(discovered);
  return discovered;
}

function mergeGeminiGenerationAliases(models: Record<string, ModelRate>): void {
  for (const key of Object.keys(models)) {
    const m = key.match(/^gemini-(\d+)-([a-z][a-z0-9-]*)$/);
    if (!m) continue;
    const shortKey = `gemini-${m[2]}`;
    const shortRate = models[shortKey];
    const genRate = models[key];
    if (shortRate && genRate) {
      if (Math.abs(shortRate.input - genRate.input) < 1e-6 && Math.abs(shortRate.output - genRate.output) < 1e-6) {
        const mergedAliases = new Set([...(shortRate.aliases || []), ...(genRate.aliases || []), key]);
        mergedAliases.delete(shortKey);
        shortRate.aliases = Array.from(mergedAliases).slice(0, 12);
        delete models[key];
      }
    }
  }
}

function parsePositiveNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return raw;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

function extractOpenRouterLongContextTier(
  pricing: Record<string, any>,
  provider: string,
  baseInputPer1M: number,
  baseCacheReadPer1M: number
): LongContextTier | undefined {
  const overrides = Array.isArray(pricing.overrides) ? pricing.overrides : [];
  let best: LongContextTier | undefined;

  for (const ov of overrides) {
    if (!ov || typeof ov !== 'object') continue;
    const threshold = parsePositiveNumber(ov.min_prompt_tokens);
    const inTok = parsePositiveNumber(ov.prompt);
    const outTok = parsePositiveNumber(ov.completion);
    if (!threshold || threshold <= 0 || inTok === null || inTok <= 0 || outTok === null || outTok <= 0) {
      continue;
    }
    const input = round4(inTok * 1_000_000);
    const output = round4(outTok * 1_000_000);
    const crTok = parsePositiveNumber(ov.input_cache_read);
    const cwTok = parsePositiveNumber(ov.input_cache_write);
    const cacheReadRatio = baseInputPer1M > 0 ? baseCacheReadPer1M / baseInputPer1M : 0.1;
    const cacheRead = crTok !== null ? round4(crTok * 1_000_000) : round4(input * cacheReadRatio);
    const cacheWrite =
      provider === 'anthropic'
        ? cwTok !== null && cwTok > 0
          ? round4(cwTok * 1_000_000)
          : round4(input * 1.25)
        : cwTok !== null && cwTok > 0
          ? round4(cwTok * 1_000_000)
          : input;

    if (!best || threshold < best.thresholdTokens) {
      best = {
        thresholdTokens: Math.round(threshold),
        input,
        output,
        cacheRead,
        cacheWrite,
      };
    }
  }

  return best;
}

export function discoverOpenRouterModels(payload: unknown): Record<string, ModelRate> {
  const discovered: Record<string, ModelRate> = {};
  if (!payload || typeof payload !== 'object') return discovered;
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return discovered;

  for (const item of data) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, any>;
    const rawId = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!rawId || rawId.startsWith('~') || rawId.includes(':')) continue;

    let provider: 'google' | 'anthropic' | 'openai' | null = null;
    if (rawId.startsWith('google/')) provider = 'google';
    else if (rawId.startsWith('anthropic/')) provider = 'anthropic';
    else if (rawId.startsWith('openai/')) provider = 'openai';
    else continue;

    const canonicalRaw = canonicalizeModelId(rawId);
    if (!canonicalRaw || EXCLUDED_MODEL_SEGMENT_RE.test(canonicalRaw)) continue;

    const stripped = stripModelQualifiers(canonicalRaw);
    const key = normalizeModelKeyStyle(provider, stripped);
    if (!isSupportedEcosystemKey(key, provider)) continue;

    const pricing = rec.pricing && typeof rec.pricing === 'object' ? rec.pricing : null;
    if (!pricing) continue;
    const inTok = parsePositiveNumber(pricing.prompt);
    const outTok = parsePositiveNumber(pricing.completion);
    if (inTok === null || outTok === null) continue;

    const inputPer1M = round4(inTok * 1_000_000);
    const outputPer1M = round4(outTok * 1_000_000);
    const crTok = parsePositiveNumber(pricing.input_cache_read);
    const cwTok = parsePositiveNumber(pricing.input_cache_write);
    const cacheReadPer1M =
      crTok !== null ? round4(crTok * 1_000_000) : defaultCacheReadPer1M(provider, inputPer1M);
    const cacheWritePer1M =
      cwTok !== null && cwTok > 0
        ? round4(cwTok * 1_000_000)
        : defaultCacheWritePer1M(provider, inputPer1M);

    const longContext = extractOpenRouterLongContextTier(pricing, provider, inputPer1M, cacheReadPer1M);
    const contextWindow = sanitizeContextWindow(rec.context_length);
    const label = generateDisplayLabel(key, typeof rec.name === 'string' ? rec.name : undefined);
    const aliases = stripped !== key ? [stripped] : undefined;

    if (!discovered[key] || canonicalRaw === stripped) {
      discovered[key] = {
        label,
        provider,
        input: inputPer1M,
        output: outputPer1M,
        cacheRead: cacheReadPer1M,
        cacheWrite: cacheWritePer1M,
        ...(longContext ? { longContext } : {}),
        ...(contextWindow ? { contextWindow } : {}),
        ...(aliases ? { aliases } : {}),
      };
    }
  }

  return discovered;
}

export function reconcileDynamicPromo(
  previous: ModelRate | undefined,
  incoming: ModelRate,
  effectiveFromIso: string
): ModelRate {
  const mergedBase: ModelRate = {
    ...(previous ?? {}),
    ...incoming,
    label: previous?.label || incoming.label,
    ...(incoming.contextWindow || previous?.contextWindow
      ? { contextWindow: incoming.contextWindow ?? previous?.contextWindow }
      : {}),
    ...(previous?.composite && !incoming.composite ? { composite: previous.composite } : {}),
  };

  if (incoming.aliases || previous?.aliases) {
    const mergedAliases = new Set([...(previous?.aliases || []), ...(incoming.aliases || [])]);
    if (mergedAliases.size > 0) {
      mergedBase.aliases = Array.from(mergedAliases).slice(0, 16);
    }
  }

  if (incoming.input === 0 && incoming.output === 0) {
    return {
      ...mergedBase,
      isPromo: true,
      promoStart: previous?.promoStart || effectiveFromIso,
      promoNote: previous?.promoNote || 'Free Launch / Preview Tier',
    };
  }

  if (previous?.isPromo && typeof previous.standardInput === 'number' && previous.standardInput > 0) {
    if (incoming.input >= previous.standardInput * 0.95) {
      const {
        promoStart: _ps,
        promoEnd: _pe,
        promoNote: _pn,
        standardInput: _si,
        standardOutput: _so,
        standardCacheRead: _scr,
        standardCacheWrite: _scw,
        standardLongContext: _slc,
        ...clean
      } = mergedBase;
      return { ...clean, isPromo: false };
    }

    return {
      ...mergedBase,
      isPromo: true,
      ...(previous.promoStart ? { promoStart: previous.promoStart } : {}),
      ...(previous.promoEnd ? { promoEnd: previous.promoEnd } : {}),
      ...(previous.promoNote ? { promoNote: previous.promoNote } : {}),
      standardInput: previous.standardInput,
      ...(typeof previous.standardOutput === 'number' ? { standardOutput: previous.standardOutput } : {}),
      ...(typeof previous.standardCacheRead === 'number'
        ? { standardCacheRead: previous.standardCacheRead }
        : {}),
      ...(typeof previous.standardCacheWrite === 'number'
        ? { standardCacheWrite: previous.standardCacheWrite }
        : {}),
      ...(previous.standardLongContext ? { standardLongContext: previous.standardLongContext } : {}),
    };
  }

  if (
    previous &&
    !previous.isPromo &&
    previous.input > 0 &&
    previous.output > 0 &&
    incoming.input > 0 &&
    incoming.output > 0 &&
    incoming.input <= previous.input * 0.75 &&
    incoming.output <= previous.output * 0.75
  ) {
    const discountPct = Math.round((1 - incoming.input / previous.input) * 100);
    return {
      ...mergedBase,
      isPromo: true,
      promoStart: effectiveFromIso,
      promoNote: `Detected Provider Promo (-${discountPct}%)`,
      standardInput: previous.input,
      standardOutput: previous.output,
      standardCacheRead: previous.cacheRead,
      standardCacheWrite: previous.cacheWrite,
      ...(previous.longContext ? { standardLongContext: previous.longContext } : {}),
    };
  }

  if (previous?.isPromo && previous.input === 0 && previous.output === 0 && incoming.input > 0) {
    const {
      promoStart: _ps,
      promoEnd: _pe,
      promoNote: _pn,
      ...clean
    } = mergedBase;
    return { ...clean, isPromo: false };
  }

  return mergedBase;
}

export function deriveCompositeModelRates(models: Record<string, ModelRate>): void {
  for (const [key, rate] of Object.entries(models)) {
    const spec = rate.composite;
    if (!spec) continue;
    const planner = models[spec.plannerKey];
    const executor = models[spec.executorKey];
    if (!planner || !executor) continue;

    const blend = (a: number, b: number) => round4(a * spec.plannerShare + b * spec.executorShare);
    const input = blend(planner.input, executor.input);
    const output = blend(planner.output, executor.output);
    const cacheRead = blend(planner.cacheRead, executor.cacheRead);
    const cacheWrite = blend(planner.cacheWrite, executor.cacheWrite);
    const hasPromo = Boolean(planner.isPromo || executor.isPromo);

    if (!hasPromo) {
      const {
        promoStart: _ps,
        promoEnd: _pe,
        promoNote: _pn,
        standardInput: _si,
        standardOutput: _so,
        standardCacheRead: _scr,
        standardCacheWrite: _scw,
        standardLongContext: _slc,
        ...clean
      } = rate;
      models[key] = { ...clean, input, output, cacheRead, cacheWrite, isPromo: false };
      continue;
    }

    models[key] = {
      ...rate,
      input,
      output,
      cacheRead,
      cacheWrite,
      isPromo: true,
      promoStart: planner.promoStart || executor.promoStart || rate.promoStart,
      promoEnd: planner.promoEnd || executor.promoEnd || rate.promoEnd,
      promoNote: rate.promoNote || planner.promoNote || executor.promoNote,
      standardInput: blend(planner.standardInput ?? planner.input, executor.standardInput ?? executor.input),
      standardOutput: blend(planner.standardOutput ?? planner.output, executor.standardOutput ?? executor.output),
      standardCacheRead: blend(
        planner.standardCacheRead ?? planner.cacheRead,
        executor.standardCacheRead ?? executor.cacheRead
      ),
      standardCacheWrite: blend(
        planner.standardCacheWrite ?? planner.cacheWrite,
        executor.standardCacheWrite ?? executor.cacheWrite
      ),
    };
  }
}

function buildLookupCandidates(rawCleaned: string): string[] {
  const candidates: string[] = [];
  const add = (val: string) => {
    if (val && !candidates.includes(val)) candidates.push(val);
  };

  add(rawCleaned);
  const canonical = canonicalizeModelId(rawCleaned);
  add(canonical);

  const stripped = stripModelQualifiers(canonical);
  add(stripped);

  const dotToDash = stripped.replace(/(\d)\.(\d)/g, '$1-$2');
  const dashToDot = stripped.replace(/(\d)-(\d)/g, '$1.$2');
  add(dotToDash);
  add(dashToDot);

  const orchMatch = rawCleaned.match(/orchestrator[^a-z0-9]+([a-z0-9][a-z0-9.-]*)/i);
  if (orchMatch) {
    add(`orchestrator-${orchMatch[1].replace(/[()]+/g, '')}`);
  }

  const geminiGenMatch = stripped.match(/^gemini-\d+-([a-z][a-z0-9-]*)$/);
  if (geminiGenMatch) {
    add(`gemini-${geminiGenMatch[1]}`);
  } else {
    const geminiShortMatch = stripped.match(/^gemini-([a-z][a-z0-9-]*)$/);
    if (geminiShortMatch && !/^(?:pro|flash|flash-lite|ultra)$/.test(geminiShortMatch[1])) {
      add(`gemini-4-${geminiShortMatch[1]}`);
    }
  }

  return candidates;
}

export function matchCatalogModelKey(
  rawCleaned: string,
  models: Record<string, ModelRate>
): string | null {
  const candidates = buildLookupCandidates(rawCleaned);
  if (candidates.length === 0) return null;

  for (const cand of candidates) {
    if (models[cand]) return cand;
  }

  const normalizedKeyMap = new Map<string, string>();
  const aliasMap = new Map<string, string>();
  const labelMap = new Map<string, string>();

  for (const [key, rate] of Object.entries(models)) {
    const normKey = key.replace(/(\d)\.(\d)/g, '$1-$2');
    if (!normalizedKeyMap.has(normKey)) normalizedKeyMap.set(normKey, key);
    if (rate.label) {
      const normLabel = stripModelQualifiers(canonicalizeModelId(rate.label)).replace(/(\d)\.(\d)/g, '$1-$2');
      if (normLabel && !labelMap.has(normLabel)) labelMap.set(normLabel, key);
    }
    if (Array.isArray(rate.aliases)) {
      for (const alias of rate.aliases) {
        const cleanAlias = canonicalizeModelId(alias);
        if (!cleanAlias) continue;
        if (!aliasMap.has(cleanAlias)) aliasMap.set(cleanAlias, key);
        const normAlias = cleanAlias.replace(/(\d)\.(\d)/g, '$1-$2');
        if (!aliasMap.has(normAlias)) aliasMap.set(normAlias, key);
      }
    }
  }

  for (const cand of candidates) {
    const byAlias = aliasMap.get(cand);
    if (byAlias) return byAlias;
    const normCand = cand.replace(/(\d)\.(\d)/g, '$1-$2');
    const byNorm = normalizedKeyMap.get(normCand);
    if (byNorm) return byNorm;
    const byLabel = labelMap.get(normCand);
    if (byLabel) return byLabel;
  }

  const prefixCandidates: string[] = [];
  const addPrefixCandidate = (val: string) => {
    if (val && !prefixCandidates.includes(val)) prefixCandidates.push(val);
  };
  addPrefixCandidate(stripModelQualifiers(canonicalizeModelId(rawCleaned)));
  for (const cand of candidates) addPrefixCandidate(cand);

  let bestKey: string | null = null;
  let bestLen = 0;

  for (const cand of prefixCandidates) {
    const candProvider = inferProviderFamily(cand);
    if (!candProvider) continue;
    const normalizedCand = cand.replace(/(\d)\.(\d)/g, '$1-$2');
    for (const [key, rate] of Object.entries(models)) {
      if (rate.provider !== candProvider) continue;
      const normKey = key.replace(/(\d)\.(\d)/g, '$1-$2');
      const tokenCount = normKey.split('-').length;
      if (tokenCount < 2) continue;
      if (normalizedCand === normKey && normKey.length > bestLen) {
        bestKey = key;
        bestLen = normKey.length;
      } else if (normalizedCand.startsWith(`${normKey}-`) && normKey.length > bestLen) {
        const remainder = normalizedCand.slice(normKey.length + 1);
        if (remainder && !DISALLOWED_PREFIX_REMAINDER_RE.test(remainder)) {
          bestKey = key;
          bestLen = normKey.length;
        }
      }
    }
  }

  return bestKey;
}
