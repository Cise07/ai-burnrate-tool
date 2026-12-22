import { getTurnDisplayModel, normalizeWorkspaceKey } from './analytics.js';
import type { ContextSectionId, PricingConfig, SessionStats, SessionSurface, ToolSource, UsageTurn } from './types.js';

export const DEFAULT_CONTEXT_SECTION_ORDER: ContextSectionId[] = [
  'contextKpis',
  'workspacesList',
  'workspaceChart',
  'workspaceChats',
];

export type ContextWorkspaceSortField =
  | 'totalCurrentContextTokens'
  | 'maxFillPct'
  | 'totalCompactions'
  | 'lastActiveAt';

export type ContextChatSortField =
  | 'currentContextTokens'
  | 'fillPct'
  | 'lastActiveAt'
  | 'compactionCount';

export interface CompactionEvent {
  id: string;
  indexInChat: number;
  sessionId: string;
  sessionTitle: string;
  source: ToolSource;
  turnIndex: number;
  timestamp: string;
  beforeTokens: number;
  afterTokens: number;
  freedTokens: number;
}

export interface ContextHistoryPoint {
  turnIndex: number;
  timestamp: string;
  contextTokens: number;
  cachedTokens: number;
  freshTokens: number;
  compacted: boolean;
  compactionIndex?: number;
  compactionBeforeTokens?: number;
  compactionFreedTokens?: number;
}

export interface SubagentContextItem {
  subagentId: string;
  subagentName: string;
  subagentTitle?: string;
  modelLabel: string;
  turns: number;
  currentContextTokens: number;
  peakContextTokens: number;
  contextWindowTokens: number;
  fillPct: number;
}

export interface ChatContextItem {
  sessionId: string;
  sessionTitle: string;
  source: ToolSource;
  surface?: SessionSurface;
  workspace: string;
  workspaceKey: string;
  workspaceName: string;
  activeModel: string;
  normalizedModel: string;
  activeModelLabel: string;
  currentContextTokens: number;
  cachedContextTokens: number;
  freshContextTokens: number;
  lastOutputTokens: number;
  cacheHitPct: number;
  peakContextTokens: number;
  contextWindowTokens: number;
  remainingContextTokens: number;
  fillPct: number;
  compactionCount: number;
  compactionEvents: CompactionEvent[];
  lastCompactionAt: string | null;
  mainTurnsCount: number;
  longContextThresholdTokens: number | null;
  inLongContextTier: boolean;
  lastActiveAt: string;
  forkedFromId?: string;
  subagents: SubagentContextItem[];
  contextHistory: ContextHistoryPoint[];
}

export interface WorkspaceContextGroup {
  workspaceKey: string;
  workspace: string;
  workspaceName: string;
  sources: ToolSource[];
  chats: ChatContextItem[];
  chatCount: number;
  totalCurrentContextTokens: number;
  totalCachedContextTokens: number;
  totalFreshContextTokens: number;
  cacheHitPct: number;
  maxFillPct: number;
  avgFillPct: number;
  totalCompactions: number;
  compactionEvents: CompactionEvent[];
  lastCompactionAt: string | null;
  lastActiveAt: string;
}

export interface ContextOverviewSummary {
  totalCurrentContextTokens: number;
  totalCachedContextTokens: number;
  totalFreshContextTokens: number;
  overallCacheHitPct: number;
  avgChatContextTokens: number;
  avgFillPct: number;
  heaviestChat: ChatContextItem | null;
  heaviestWorkspace: WorkspaceContextGroup | null;
  highFillChatsCount: number;
  criticalChatsCount: number;
  longContextChatsCount: number;
  totalCompactions: number;
  workspacesCount: number;
  chatsCount: number;
  activeChatsCount: number;
  byTool: Record<ToolSource, number>;
}

export function getTurnContextTokens(turn: UsageTurn): number {
  return (
    Math.max(0, turn.inputTokens || 0) +
    Math.max(0, turn.cacheReadTokens || 0) +
    Math.max(0, turn.cacheWriteTokens || 0)
  );
}

export function getModelContextWindow(
  normalizedModel: string,
  rawModel: string,
  observedPeakTokens = 0,
  pricing?: PricingConfig
): number {
  const norm = (normalizedModel || '').toLowerCase();
  const raw = (rawModel || '').toLowerCase();
  const rate = pricing?.models?.[normalizedModel];

  let baseWindow = 200_000;
  const configuredWindow = rate?.contextWindow;

  if (typeof configuredWindow === 'number' && Number.isFinite(configuredWindow) && configuredWindow >= 4_096) {
    baseWindow = configuredWindow;
  } else if (/(?:\[1m\]|\b1m\b|-1m\b)/i.test(raw) || /(?:\[1m\]|-1m\b)/i.test(norm)) {
    baseWindow = 1_000_000;
  } else if (rate?.provider === 'google' || norm.includes('gemini') || norm.includes('orchestrator')) {
    baseWindow = 1_000_000;
  } else if (rate?.provider === 'anthropic' || norm.startsWith('claude')) {
    baseWindow = observedPeakTokens > 200_000 ? 1_000_000 : 200_000;
  } else if (rate?.provider === 'openai' || norm.startsWith('gpt')) {
    baseWindow = observedPeakTokens > 400_000 ? 1_000_000 : 400_000;
  }

  if (observedPeakTokens > baseWindow) {
    if (observedPeakTokens <= 400_000) return 400_000;
    if (observedPeakTokens <= 1_000_000) return 1_000_000;
    if (observedPeakTokens <= 2_000_000) return 2_000_000;
    return Math.ceil(observedPeakTokens / 1_000_000) * 1_000_000;
  }

  return baseWindow;
}

function resolveLongContextThreshold(
  normalizedModel: string,
  pricing?: PricingConfig
): number | null {
  if (!pricing?.models || !normalizedModel) return null;
  const threshold = pricing.models[normalizedModel]?.longContext?.thresholdTokens;
  return typeof threshold === 'number' && threshold > 0 ? threshold : null;
}

function downsampleContextHistory(
  points: ContextHistoryPoint[],
  maxPoints = 48
): ContextHistoryPoint[] {
  if (points.length <= maxPoints) return points;
  const cap = Math.max(3, maxPoints);

  const core = new Set<number>([0, points.length - 1]);
  let peakIdx = 0;
  const compactionIndices: number[] = [];
  for (let i = 0; i < points.length; i++) {
    if (points[i].contextTokens > points[peakIdx].contextTokens) {
      peakIdx = i;
    }
    if (points[i].compacted) {
      compactionIndices.push(i);
    }
  }
  core.add(peakIdx);

  const pinned = new Set<number>(core);
  const availableForCompactions = Math.max(0, cap - core.size);
  if (compactionIndices.length > 0 && availableForCompactions > 0) {
    const selectedCompactions =
      compactionIndices.length * 2 <= availableForCompactions
        ? compactionIndices
        : compactionIndices.length <= availableForCompactions
          ? compactionIndices
          : compactionIndices.slice(-availableForCompactions);

    const includePreTurn = selectedCompactions.length * 2 <= availableForCompactions;
    for (const idx of selectedCompactions) {
      if (pinned.size < cap) pinned.add(idx);
      if (includePreTurn && idx > 0 && pinned.size < cap) {
        pinned.add(idx - 1);
      }
    }
  }

  if (pinned.size >= cap) {
    return Array.from(pinned)
      .sort((a, b) => a - b)
      .slice(0, cap)
      .map((idx) => points[idx]);
  }

  const remaining = cap - pinned.size;
  const stride = (points.length - 1) / Math.max(1, remaining + 1);
  for (let k = 1; k <= remaining; k++) {
    pinned.add(Math.min(points.length - 1, Math.round(k * stride)));
  }

  return Array.from(pinned)
    .sort((a, b) => a - b)
    .map((idx) => points[idx]);
}

function sortTurnsChronologicallyIfNeeded(turns: UsageTurn[]): UsageTurn[] {
  if (turns.length <= 1) return turns;
  let prevMs = toTimestampMs(turns[0].timestamp);
  for (let i = 1; i < turns.length; i++) {
    const curMs = toTimestampMs(turns[i].timestamp);
    if (curMs < prevMs) {
      return turns
        .map((turn, index) => ({ turn, index, ms: toTimestampMs(turn.timestamp) }))
        .sort((a, b) => a.ms - b.ms || a.index - b.index)
        .map((item) => item.turn);
    }
    prevMs = curMs;
  }
  return turns;
}

function buildSubagentContextItems(
  turns: UsageTurn[],
  pricing?: PricingConfig
): SubagentContextItem[] {
  const bySubagent = new Map<string, UsageTurn[]>();
  for (const t of turns) {
    if (!t.subagentId) continue;
    const list = bySubagent.get(t.subagentId);
    if (list) list.push(t);
    else bySubagent.set(t.subagentId, [t]);
  }

  const items: SubagentContextItem[] = [];
  for (const [subagentId, rawSubTurns] of bySubagent.entries()) {
    const subTurns = sortTurnsChronologicallyIfNeeded(rawSubTurns);
    let peak = 0;
    let lastTurn = subTurns[0];
    let subagentName = '';
    let subagentTitle: string | undefined;

    for (const t of subTurns) {
      const ctx = getTurnContextTokens(t);
      if (ctx > peak) peak = ctx;
      lastTurn = t;
      if (!subagentName && t.subagentName) subagentName = t.subagentName;
      if (!subagentTitle && t.subagentTitle) subagentTitle = t.subagentTitle;
    }

    const currentContextTokens = getTurnContextTokens(lastTurn);
    const contextWindowTokens = getModelContextWindow(
      lastTurn.normalizedModel,
      lastTurn.model,
      peak,
      pricing
    );
    const fillPct = contextWindowTokens > 0 ? (currentContextTokens / contextWindowTokens) * 100 : 0;

    items.push({
      subagentId,
      subagentName: subagentName || subagentId,
      subagentTitle,
      modelLabel: getTurnDisplayModel(lastTurn),
      turns: subTurns.length,
      currentContextTokens,
      peakContextTokens: peak,
      contextWindowTokens,
      fillPct,
    });
  }

  items.sort(
    (a, b) =>
      b.currentContextTokens - a.currentContextTokens ||
      b.peakContextTokens - a.peakContextTokens
  );
  return items;
}

export function buildChatContextItem(
  session: SessionStats,
  pricing?: PricingConfig
): ChatContextItem {
  const mainTurns = session.turnHistory.filter((t) => !t.subagentId);
  const subagents = buildSubagentContextItems(session.turnHistory, pricing);
  const primarySubagentId = mainTurns.length === 0 ? subagents[0]?.subagentId : undefined;
  const rawEffectiveTurns =
    mainTurns.length > 0
      ? mainTurns
      : primarySubagentId
        ? session.turnHistory.filter((t) => t.subagentId === primarySubagentId)
        : [];
  const effectiveTurns = sortTurnsChronologicallyIfNeeded(rawEffectiveTurns);

  const rawHistory: ContextHistoryPoint[] = [];
  const compactionEvents: CompactionEvent[] = [];
  const workspaceKey = normalizeWorkspaceKey(session.workspace);
  const workspaceName = session.workspaceName || 'Global / CLI';
  const sessionTitle = session.sessionTitle || session.sessionId;
  let peakContextTokens = 0;
  let compactionCount = 0;
  let prevAnchorCtx = 0;

  for (let i = 0; i < effectiveTurns.length; i++) {
    const t = effectiveTurns[i];
    const cachedTokens = Math.max(0, t.cacheReadTokens || 0);
    const freshTokens = Math.max(0, t.inputTokens || 0) + Math.max(0, t.cacheWriteTokens || 0);
    const contextTokens = cachedTokens + freshTokens;

    if (contextTokens > peakContextTokens) peakContextTokens = contextTokens;

    let compacted = false;
    let compactionIndex: number | undefined;
    let compactionBeforeTokens: number | undefined;
    let compactionFreedTokens: number | undefined;

    if (
      prevAnchorCtx >= 40_000 &&
      contextTokens >= 5_000 &&
      contextTokens < prevAnchorCtx * 0.72 &&
      prevAnchorCtx - contextTokens >= 20_000
    ) {
      const nextTurn = effectiveTurns[i + 1];
      const nextCtx = nextTurn ? getTurnContextTokens(nextTurn) : null;
      if (nextCtx === null || nextCtx < prevAnchorCtx * 0.85) {
        compacted = true;
        compactionCount += 1;
        compactionIndex = compactionCount;
        compactionBeforeTokens = prevAnchorCtx;
        compactionFreedTokens = Math.max(0, prevAnchorCtx - contextTokens);
        compactionEvents.push({
          id: `${session.source}:${session.sessionId}:c${compactionCount}:t${i + 1}`,
          indexInChat: compactionCount,
          sessionId: session.sessionId,
          sessionTitle,
          source: session.source,
          turnIndex: i + 1,
          timestamp: t.timestamp,
          beforeTokens: prevAnchorCtx,
          afterTokens: contextTokens,
          freedTokens: compactionFreedTokens,
        });
      }
    }

    if (contextTokens >= 5_000) {
      prevAnchorCtx = contextTokens;
    }

    rawHistory.push({
      turnIndex: i + 1,
      timestamp: t.timestamp,
      contextTokens,
      cachedTokens,
      freshTokens,
      compacted,
      ...(compacted
        ? { compactionIndex, compactionBeforeTokens, compactionFreedTokens }
        : {}),
    });
  }

  const lastTurn = effectiveTurns.length > 0 ? effectiveTurns[effectiveTurns.length - 1] : null;
  const currentContextTokens = lastTurn ? getTurnContextTokens(lastTurn) : 0;
  const cachedContextTokens = lastTurn ? Math.max(0, lastTurn.cacheReadTokens || 0) : 0;
  const freshContextTokens = lastTurn
    ? Math.max(0, lastTurn.inputTokens || 0) + Math.max(0, lastTurn.cacheWriteTokens || 0)
    : 0;
  const lastOutputTokens = lastTurn ? Math.max(0, lastTurn.outputTokens || 0) : 0;
  const cacheHitPct =
    currentContextTokens > 0 ? (cachedContextTokens / currentContextTokens) * 100 : 0;

  const activeModel = lastTurn ? lastTurn.model : session.primaryModel;
  const normalizedModel = lastTurn ? lastTurn.normalizedModel : session.primaryModel;
  const activeModelLabel = lastTurn ? getTurnDisplayModel(lastTurn) : session.primaryModelLabel;

  const contextWindowTokens = getModelContextWindow(
    normalizedModel,
    activeModel,
    Math.max(peakContextTokens, currentContextTokens),
    pricing
  );
  const remainingContextTokens = Math.max(0, contextWindowTokens - currentContextTokens);
  const fillPct = contextWindowTokens > 0 ? (currentContextTokens / contextWindowTokens) * 100 : 0;

  const longContextThresholdTokens = resolveLongContextThreshold(normalizedModel, pricing);
  const inLongContextTier = Boolean(
    longContextThresholdTokens && currentContextTokens > longContextThresholdTokens
  );

  const lastCompactionAt =
    compactionEvents.length > 0 ? compactionEvents[compactionEvents.length - 1].timestamp : null;

  const resolvedSurface: SessionSurface | undefined =
    session.surface ??
    (session.source === 'antigravity' && session.filePath
      ? /(?:^|\/)antigravity-cli(?:\/|$)/i.test(session.filePath.replace(/\\/g, '/'))
        ? 'cli'
        : /(?:^|\/)antigravity(?:\/|$)/i.test(session.filePath.replace(/\\/g, '/'))
          ? 'app'
          : undefined
      : undefined);

  return {
    sessionId: session.sessionId,
    sessionTitle,
    source: session.source,
    ...(resolvedSurface ? { surface: resolvedSurface } : {}),
    workspace: session.workspace || 'Global / CLI',
    workspaceKey,
    workspaceName,
    activeModel,
    normalizedModel,
    activeModelLabel,
    currentContextTokens,
    cachedContextTokens,
    freshContextTokens,
    lastOutputTokens,
    cacheHitPct,
    peakContextTokens,
    contextWindowTokens,
    remainingContextTokens,
    fillPct,
    compactionCount,
    compactionEvents,
    lastCompactionAt,
    mainTurnsCount: effectiveTurns.length,
    longContextThresholdTokens,
    inLongContextTier,
    lastActiveAt: session.lastActiveAt,
    forkedFromId: session.forkedFromId,
    subagents,
    contextHistory: downsampleContextHistory(rawHistory),
  };
}

export function buildWorkspaceContextGroups(chats: ChatContextItem[]): WorkspaceContextGroup[] {
  const byWorkspace = new Map<string, ChatContextItem[]>();
  for (const chat of chats) {
    const list = byWorkspace.get(chat.workspaceKey);
    if (list) list.push(chat);
    else byWorkspace.set(chat.workspaceKey, [chat]);
  }

  const groups: WorkspaceContextGroup[] = [];
  for (const [workspaceKey, wsChats] of byWorkspace.entries()) {
    const sortedChats = [...wsChats].sort(
      (a, b) =>
        b.currentContextTokens - a.currentContextTokens ||
        b.fillPct - a.fillPct ||
        toTimestampMs(b.lastActiveAt) - toTimestampMs(a.lastActiveAt)
    );

    const sourceSet = new Set<ToolSource>();
    let totalCurrentContextTokens = 0;
    let totalCachedContextTokens = 0;
    let totalFreshContextTokens = 0;
    let maxFillPct = 0;
    let fillSum = 0;
    let activeChatCount = 0;
    let totalCompactions = 0;
    const workspaceCompactions: CompactionEvent[] = [];
    let lastActiveAt = '';
    let lastActiveMs = 0;

    for (const c of sortedChats) {
      sourceSet.add(c.source);
      totalCurrentContextTokens += c.currentContextTokens;
      totalCachedContextTokens += c.cachedContextTokens;
      totalFreshContextTokens += c.freshContextTokens;
      totalCompactions += c.compactionCount;
      for (const ev of c.compactionEvents) {
        workspaceCompactions.push(ev);
      }
      if (c.currentContextTokens > 0) {
        activeChatCount += 1;
        fillSum += c.fillPct;
      }
      if (c.fillPct > maxFillPct) maxFillPct = c.fillPct;
      const chatActiveMs = toTimestampMs(c.lastActiveAt);
      if (c.lastActiveAt && (chatActiveMs > lastActiveMs || !lastActiveAt)) {
        lastActiveMs = chatActiveMs;
        lastActiveAt = c.lastActiveAt;
      }
    }

    const first = sortedChats[0];
    const sources: ToolSource[] = (['antigravity', 'claude', 'codex'] as const).filter((src) =>
      sourceSet.has(src)
    );
    const cacheHitPct =
      totalCurrentContextTokens > 0
        ? (totalCachedContextTokens / totalCurrentContextTokens) * 100
        : 0;

    workspaceCompactions.sort(
      (a, b) => toTimestampMs(a.timestamp) - toTimestampMs(b.timestamp) || a.turnIndex - b.turnIndex
    );

    groups.push({
      workspaceKey,
      workspace: first.workspace,
      workspaceName: first.workspaceName,
      sources,
      chats: sortedChats,
      chatCount: sortedChats.length,
      totalCurrentContextTokens,
      totalCachedContextTokens,
      totalFreshContextTokens,
      cacheHitPct,
      maxFillPct,
      avgFillPct: activeChatCount > 0 ? fillSum / activeChatCount : 0,
      totalCompactions,
      compactionEvents: workspaceCompactions,
      lastCompactionAt:
        workspaceCompactions.length > 0
          ? workspaceCompactions[workspaceCompactions.length - 1].timestamp
          : null,
      lastActiveAt,
    });
  }

  return groups;
}

export function buildContextOverview(
  chats: ChatContextItem[],
  workspaces: WorkspaceContextGroup[]
): ContextOverviewSummary {
  let totalCurrentContextTokens = 0;
  let totalCachedContextTokens = 0;
  let totalFreshContextTokens = 0;
  let fillSum = 0;
  let activeChatsCount = 0;
  let highFillChatsCount = 0;
  let criticalChatsCount = 0;
  let longContextChatsCount = 0;
  let totalCompactions = 0;
  let heaviestChat: ChatContextItem | null = null;

  const byTool: Record<ToolSource, number> = {
    antigravity: 0,
    claude: 0,
    codex: 0,
  };

  for (const c of chats) {
    totalCurrentContextTokens += c.currentContextTokens;
    totalCachedContextTokens += c.cachedContextTokens;
    totalFreshContextTokens += c.freshContextTokens;
    totalCompactions += c.compactionCount;
    byTool[c.source] += c.currentContextTokens;

    if (c.currentContextTokens > 0) {
      activeChatsCount += 1;
      fillSum += c.fillPct;
    }
    if (c.fillPct >= 60) highFillChatsCount += 1;
    if (c.fillPct >= 80) criticalChatsCount += 1;
    if (c.inLongContextTier) longContextChatsCount += 1;

    if (
      !heaviestChat ||
      c.currentContextTokens > heaviestChat.currentContextTokens ||
      (c.currentContextTokens === heaviestChat.currentContextTokens && c.fillPct > heaviestChat.fillPct)
    ) {
      heaviestChat = c;
    }
  }

  let heaviestWorkspace: WorkspaceContextGroup | null = null;
  for (const ws of workspaces) {
    if (
      !heaviestWorkspace ||
      ws.totalCurrentContextTokens > heaviestWorkspace.totalCurrentContextTokens
    ) {
      heaviestWorkspace = ws;
    }
  }

  return {
    totalCurrentContextTokens,
    totalCachedContextTokens,
    totalFreshContextTokens,
    overallCacheHitPct:
      totalCurrentContextTokens > 0
        ? (totalCachedContextTokens / totalCurrentContextTokens) * 100
        : 0,
    avgChatContextTokens:
      activeChatsCount > 0 ? Math.round(totalCurrentContextTokens / activeChatsCount) : 0,
    avgFillPct: activeChatsCount > 0 ? fillSum / activeChatsCount : 0,
    heaviestChat,
    heaviestWorkspace,
    highFillChatsCount,
    criticalChatsCount,
    longContextChatsCount,
    totalCompactions,
    workspacesCount: workspaces.length,
    chatsCount: chats.length,
    activeChatsCount,
    byTool,
  };
}

function toTimestampMs(iso: string): number {
  if (!iso) return 0;
  const ms = new Date(iso).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

export function sortWorkspaceContextGroups(
  groups: WorkspaceContextGroup[],
  field: ContextWorkspaceSortField
): WorkspaceContextGroup[] {
  return [...groups].sort((a, b) => {
    let cmp = 0;
    switch (field) {
      case 'lastActiveAt':
        cmp = toTimestampMs(b.lastActiveAt) - toTimestampMs(a.lastActiveAt);
        break;
      case 'totalCurrentContextTokens':
        cmp = b.totalCurrentContextTokens - a.totalCurrentContextTokens;
        break;
      case 'maxFillPct':
        cmp = b.maxFillPct - a.maxFillPct;
        break;
      case 'totalCompactions':
        cmp = b.totalCompactions - a.totalCompactions;
        break;
    }
    return cmp !== 0 ? cmp : b.totalCurrentContextTokens - a.totalCurrentContextTokens;
  });
}

export function sortChatContextItems(
  chats: ChatContextItem[],
  field: ContextChatSortField
): ChatContextItem[] {
  return [...chats].sort((a, b) => {
    let cmp = 0;
    switch (field) {
      case 'lastActiveAt':
        cmp = toTimestampMs(b.lastActiveAt) - toTimestampMs(a.lastActiveAt);
        break;
      case 'currentContextTokens':
        cmp = b.currentContextTokens - a.currentContextTokens;
        break;
      case 'fillPct':
        cmp = b.fillPct - a.fillPct;
        break;
      case 'compactionCount':
        cmp = b.compactionCount - a.compactionCount;
        break;
    }
    return (
      cmp !== 0
        ? cmp
        : b.currentContextTokens - a.currentContextTokens ||
          toTimestampMs(b.lastActiveAt) - toTimestampMs(a.lastActiveAt)
    );
  });
}
