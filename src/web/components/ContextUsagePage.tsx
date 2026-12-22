import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  AppWindow,
  Bot,
  ChevronDown,
  Clock,
  FolderGit2,
  Gauge,
  GitFork,
  Layers,
  LayoutGrid,
  MessageSquare,
  Minimize2,
  Search,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { ToolFilter } from '../../core/analytics';
import {
  DEFAULT_CONTEXT_SECTION_ORDER,
  buildChatContextItem,
  buildContextOverview,
  buildWorkspaceContextGroups,
  sortChatContextItems,
  sortWorkspaceContextGroups,
  type ChatContextItem,
  type CompactionEvent,
  type ContextChatSortField,
  type ContextHistoryPoint,
  type ContextWorkspaceSortField,
  type WorkspaceContextGroup,
} from '../../core/context';
import type {
  BurnrateSnapshot,
  ContextLayoutSettings,
  ContextSectionId,
  SessionSurface,
  ToolSource,
} from '../../core/types';

interface ContextUsagePageProps {
  snapshot: BurnrateSnapshot;
  toolFilter: ToolFilter;
  layout?: ContextLayoutSettings;
  onOpenSettings: () => void;
  onRestoreDefaultLayout: () => void;
}

const WORKSPACE_BAR_SCALE_TOKENS = 1_000_000;

const TOOL_DOT_VARS: Record<ToolSource, string> = {
  antigravity: 'var(--tool-antigravity)',
  claude: 'var(--tool-claude)',
  codex: 'var(--tool-codex)',
};

const WORKSPACE_SORT_OPTIONS: Array<{ value: ContextWorkspaceSortField; label: string }> = [
  { value: 'totalCurrentContextTokens', label: 'Context' },
  { value: 'maxFillPct', label: 'Fill %' },
  { value: 'totalCompactions', label: 'Compacts' },
  { value: 'lastActiveAt', label: 'Recent' },
];

const CHAT_SORT_OPTIONS: Array<{ value: ContextChatSortField; label: string }> = [
  { value: 'currentContextTokens', label: 'Occupied' },
  { value: 'fillPct', label: 'Fill %' },
  { value: 'lastActiveAt', label: 'Recent' },
  { value: 'compactionCount', label: 'Compacts' },
];

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return Math.round(n).toLocaleString();
}

function formatWindowCompact(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    const rounded = Math.round(m);
    if (Math.abs(m - rounded) < 0.06) return `${rounded}M`;
    return `${m.toFixed(1)}M`;
  }
  return `${Math.round(tokens / 1_000)}K`;
}

function formatRelativeTime(iso: string): string {
  if (!iso) return '—';
  const diffMs = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diffMs)) return iso.slice(0, 10);
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return iso.slice(0, 10);
}

function formatShortDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace('T', ' ');
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm} ${hh}:${min}`;
}

function formatFullDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 19).replace('T', ' ');
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  const sec = String(d.getSeconds()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} · ${hh}:${min}:${sec}`;
}

function formatAxisTick(iso: string, sameDay: boolean): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  if (sameDay) return `${hh}:${min}`;
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}`;
}

function getFillTone(fillPct: number): {
  barColor: string;
  textClass: string;
  badgeClass: string;
} {
  if (fillPct >= 80) {
    return {
      barColor: 'var(--accent-rose)',
      textClass: 'text-[var(--accent-rose)]',
      badgeClass:
        'bg-[var(--accent-rose-soft)] text-[var(--accent-rose)] border-[var(--accent-rose-border)]',
    };
  }
  if (fillPct >= 60) {
    return {
      barColor: 'var(--accent-amber)',
      textClass: 'text-[var(--accent-amber)]',
      badgeClass:
        'bg-[var(--accent-amber-soft)] text-[var(--accent-amber)] border-[var(--accent-amber-border)]',
    };
  }
  if (fillPct >= 40) {
    return {
      barColor: 'var(--tool-antigravity)',
      textClass: 'text-[var(--tool-antigravity)]',
      badgeClass:
        'bg-[var(--accent-sky-soft)] text-[var(--tool-antigravity)] border-[var(--accent-sky-border)]',
    };
  }
  return {
    barColor: 'var(--accent-teal)',
    textClass: 'text-[var(--accent-teal)]',
    badgeClass:
      'bg-[var(--accent-teal-soft)] text-[var(--accent-teal)] border-[var(--accent-teal-border)]',
  };
}

function getModelDotColor(normalizedModel: string, label: string, provider?: string): string {
  const probe = (normalizedModel || label).toLowerCase();
  if (probe.includes('orchestrator')) return 'var(--accent-teal)';
  if (provider === 'anthropic' || probe.startsWith('claude')) return 'var(--tool-claude)';
  if (provider === 'openai' || /^(?:gpt|codex|o[3-9](?:$|[^0-9]))/.test(probe)) return 'var(--tool-codex)';
  return 'var(--tool-antigravity)';
}

function getWorkspaceAntigravitySurfaces(
  chats: ReadonlyArray<{ source: ToolSource; surface?: SessionSurface }>
): Array<SessionSurface | undefined> {
  const found = new Set<SessionSurface>();
  let hasAntigravity = false;
  for (const c of chats) {
    if (c.source !== 'antigravity') continue;
    hasAntigravity = true;
    if (c.surface === 'cli' || c.surface === 'app') found.add(c.surface);
  }
  if (!hasAntigravity) return [];
  if (found.size === 0) return [undefined];
  const ordered: SessionSurface[] = [];
  if (found.has('app')) ordered.push('app');
  if (found.has('cli')) ordered.push('cli');
  return ordered;
}

function ToolBadge({
  source,
  surface,
  compact = false,
}: {
  source: ToolSource;
  surface?: SessionSurface;
  compact?: boolean;
}) {
  const pad = compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[10.5px]';
  if (source === 'antigravity') {
    if (surface === 'app') {
      return (
        <span
          className={`inline-flex items-center gap-1 ${pad} rounded-md font-mono font-medium bg-[var(--accent-teal-soft)] text-[var(--accent-teal)] border border-[var(--accent-teal-border)] whitespace-nowrap`}
        >
          <AppWindow className="w-3 h-3 shrink-0" aria-hidden="true" />
          Antigravity App
        </span>
      );
    }
    return (
      <span
        className={`inline-flex items-center gap-1 ${pad} rounded-md font-mono font-medium bg-[var(--accent-sky-soft)] text-[var(--tool-antigravity)] border border-[var(--accent-sky-border)] whitespace-nowrap`}
      >
        <Terminal className="w-3 h-3 shrink-0" aria-hidden="true" />
        {surface === 'cli' ? 'Antigravity CLI' : 'Antigravity'}
      </span>
    );
  }
  if (source === 'claude') {
    return (
      <span
        className={`inline-flex items-center gap-1 ${pad} rounded-md font-mono font-medium bg-[var(--accent-violet-soft)] text-[var(--tool-claude)] border border-[var(--accent-violet-border)] whitespace-nowrap`}
      >
        <Sparkles className="w-3 h-3 shrink-0" aria-hidden="true" />
        Claude Code
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-1 ${pad} rounded-md font-mono font-medium bg-[var(--accent-amber-soft)] text-[var(--tool-codex)] border border-[var(--accent-amber-border)] whitespace-nowrap`}
    >
      <Terminal className="w-3 h-3 shrink-0" aria-hidden="true" />
      Codex CLI
    </span>
  );
}

function ContextFillBar({
  currentTokens,
  cachedTokens,
  freshTokens,
  windowTokens,
  fillPct,
  heightClass = 'h-2',
}: {
  currentTokens: number;
  cachedTokens: number;
  freshTokens: number;
  windowTokens: number;
  fillPct: number;
  heightClass?: string;
}) {
  const tone = getFillTone(fillPct);
  const clampedFill = Math.min(100, Math.max(0, fillPct));
  const safeCached = Math.max(0, cachedTokens);
  const safeFresh = Math.max(0, freshTokens);
  const totalParts = safeCached + safeFresh;
  const cachedShare = totalParts > 0 ? safeCached / totalParts : 1;
  const freshShare = totalParts > 0 ? safeFresh / totalParts : 0;
  const rawCachedPct = clampedFill * cachedShare;
  const rawFreshPct = clampedFill * freshShare;
  const visibleFresh = currentTokens > 0 && safeFresh > 0 ? Math.max(rawFreshPct, 1.5) : 0;
  const visibleCached =
    currentTokens > 0 && safeCached > 0
      ? Math.max(Math.min(rawCachedPct, 100 - visibleFresh), safeFresh === 0 ? 2 : 1.5)
      : 0;

  return (
    <div
      className={`w-full ${heightClass} rounded-full bg-[var(--track-bg)] overflow-hidden flex ${
        visibleCached > 0 && visibleFresh > 0 ? 'gap-[1px]' : ''
      }`}
      title={`${formatTokens(currentTokens)} / ${formatWindowCompact(windowTokens)} (${fillPct.toFixed(1)}%) · Cached ${formatTokens(cachedTokens)} · Fresh ${formatTokens(freshTokens)}`}
    >
      {visibleCached > 0 && (
        <div
          className="h-full transition-[width] duration-300 ease-out"
          style={{
            width: `${Math.min(100, visibleCached)}%`,
            backgroundColor: tone.barColor,
          }}
        />
      )}
      {visibleFresh > 0 && (
        <div
          className="h-full transition-[width] duration-300 ease-out"
          style={{
            width: `${Math.min(Math.max(0, 100 - visibleCached), visibleFresh)}%`,
            backgroundColor: 'var(--accent-violet)',
          }}
        />
      )}
    </div>
  );
}

function ContextTrajectoryChart({
  chat,
  highlightedTurnIndex = null,
}: {
  chat: ChatContextItem;
  highlightedTurnIndex?: number | null;
}) {
  const tone = getFillTone(chat.fillPct);
  const chartGradientId = useId();
  const cachedGradientId = useId();

  const { chartData, compactedPoints, sameDay } = useMemo(() => {
    const pts = chat.contextHistory.map((p, idx) => ({
      ...p,
      plotIdx: idx,
    }));
    const comp = pts.filter((p) => p.compacted);
    const isSameDay =
      pts.length < 2 || pts[0].timestamp.slice(0, 10) === pts[pts.length - 1].timestamp.slice(0, 10);
    return { chartData: pts, compactedPoints: comp, sameDay: isSameDay };
  }, [chat.contextHistory]);

  if (chartData.length < 2) {
    return (
      <div className="glass-subcard rounded-xl px-4 py-8 text-center text-xs font-mono text-[var(--ink-tertiary)]">
        Single-turn chat ({formatTokens(chat.currentContextTokens)} occupied ·{' '}
        {formatShortDateTime(chat.lastActiveAt)}). Send another turn to see growth trajectory.
      </div>
    );
  }

  const showDateOnLine = compactedPoints.length <= 4;
  const labelStride = compactedPoints.length > 10 ? Math.ceil(compactedPoints.length / 8) : 1;

  return (
    <div className="h-[225px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={chartData} margin={{ top: 18, right: 14, left: -8, bottom: 2 }}>
          <defs>
            <linearGradient id={chartGradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor={tone.barColor} stopOpacity={0.3} />
              <stop offset="95%" stopColor={tone.barColor} stopOpacity={0.02} />
            </linearGradient>
            <linearGradient id={cachedGradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="var(--accent-teal)" stopOpacity={0.2} />
              <stop offset="95%" stopColor="var(--accent-teal)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
          <XAxis
            dataKey="plotIdx"
            tickFormatter={(idx) => {
              const pt = chartData[Number(idx)];
              return pt ? formatAxisTick(pt.timestamp, sameDay) : '';
            }}
            tick={{ fill: 'var(--ink-tertiary)', fontSize: 10, fontFamily: 'JetBrains Mono' }}
            axisLine={false}
            tickLine={false}
            minTickGap={34}
          />
          <YAxis
            tickFormatter={(v) => formatTokens(Number(v))}
            tick={{ fill: 'var(--ink-tertiary)', fontSize: 10, fontFamily: 'JetBrains Mono' }}
            axisLine={false}
            tickLine={false}
            width={56}
          />
          <Tooltip
            content={({ active, payload }) => {
              if (!active || !payload || payload.length === 0) return null;
              const point = payload[0]?.payload as
                | (ContextHistoryPoint & { plotIdx: number })
                | undefined;
              if (!point) return null;
              return (
                <div
                  className="rounded-xl border px-3 py-2.5 text-[11px] font-mono shadow-lg space-y-1 max-w-[260px]"
                  style={{
                    backgroundColor: 'var(--bg-tooltip)',
                    borderColor: point.compacted
                      ? 'var(--accent-amber-border)'
                      : 'var(--border-strong)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  <div className="flex items-center justify-between gap-3 text-[10px] text-[var(--ink-tertiary)]">
                    <span>{formatFullDateTime(point.timestamp)}</span>
                    <span>T{point.turnIndex}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[var(--ink-secondary)]">Occupied</span>
                    <span className="font-bold tabular">{formatTokens(point.contextTokens)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[var(--ink-secondary)]">Cached</span>
                    <span className="text-[var(--accent-teal)] tabular">
                      {formatTokens(point.cachedTokens)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[var(--ink-secondary)]">Fresh</span>
                    <span className="text-[var(--accent-violet)] tabular">
                      {formatTokens(point.freshTokens)}
                    </span>
                  </div>
                  {point.compacted && (
                    <div className="mt-1 pt-1.5 border-t border-[var(--border-hairline)] text-[var(--accent-amber)] font-semibold">
                      Compact #{point.compactionIndex}:{' '}
                      {formatTokens(point.compactionBeforeTokens || 0)} →{' '}
                      {formatTokens(point.contextTokens)} (−
                      {formatTokens(point.compactionFreedTokens || 0)})
                    </div>
                  )}
                </div>
              );
            }}
          />

          {chat.longContextThresholdTokens &&
            chat.peakContextTokens >= chat.longContextThresholdTokens * 0.7 && (
              <ReferenceLine
                y={chat.longContextThresholdTokens}
                stroke="var(--accent-amber)"
                strokeDasharray="4 4"
                strokeOpacity={0.55}
              />
            )}

          {compactedPoints.map((cp, idx) => {
            const isHighlighted = highlightedTurnIndex === cp.turnIndex;
            const shouldShowLabel =
              isHighlighted ||
              showDateOnLine ||
              idx === compactedPoints.length - 1 ||
              idx % labelStride === 0;
            const labelValue = isHighlighted
              ? `#${cp.compactionIndex} · ${formatShortDateTime(cp.timestamp)}`
              : showDateOnLine
                ? formatShortDateTime(cp.timestamp)
                : `#${cp.compactionIndex}`;
            return (
              <ReferenceLine
                key={`compact-line-${cp.turnIndex}`}
                x={cp.plotIdx}
                stroke={isHighlighted ? 'var(--accent-flame)' : 'var(--accent-amber)'}
                strokeDasharray={isHighlighted ? '0' : '3 3'}
                strokeWidth={isHighlighted ? 2 : 1.25}
                strokeOpacity={isHighlighted ? 0.95 : 0.72}
                label={
                  shouldShowLabel
                    ? {
                        value: labelValue,
                        position: 'insideTopRight',
                        fill: isHighlighted ? 'var(--accent-flame)' : 'var(--accent-amber)',
                        fontSize: 9.5,
                        fontFamily: 'JetBrains Mono',
                      }
                    : undefined
                }
              />
            );
          })}

          <Area
            type="monotone"
            dataKey="contextTokens"
            stroke={tone.barColor}
            strokeWidth={2}
            fill={`url(#${chartGradientId})`}
            isAnimationActive={false}
            dot={(dotProps) => {
              const { cx, cy, payload } = dotProps as {
                cx?: number;
                cy?: number;
                payload?: ContextHistoryPoint;
              };
              if (!payload?.compacted || typeof cx !== 'number' || typeof cy !== 'number') {
                return <g key={`empty-${payload?.turnIndex ?? cx}`} />;
              }
              const isHighlighted = highlightedTurnIndex === payload.turnIndex;
              return (
                <circle
                  key={`compact-dot-${payload.turnIndex}`}
                  cx={cx}
                  cy={cy}
                  r={isHighlighted ? 5.5 : 4}
                  fill={isHighlighted ? 'var(--accent-flame)' : 'var(--accent-amber)'}
                  stroke="var(--bg-canvas)"
                  strokeWidth={1.75}
                />
              );
            }}
          />
          <Area
            type="monotone"
            dataKey="cachedTokens"
            stroke="var(--accent-teal)"
            strokeWidth={1.25}
            strokeDasharray="3 3"
            fill={`url(#${cachedGradientId})`}
            isAnimationActive={false}
            dot={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function CompactionEventsList({
  events,
  showChatName = false,
  highlightedEventId = null,
  onSelectEvent,
}: {
  events: CompactionEvent[];
  showChatName?: boolean;
  highlightedEventId?: string | null;
  onSelectEvent?: (ev: CompactionEvent) => void;
}) {
  const [showAll, setShowAll] = useState(false);

  if (events.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-[var(--border-hairline)] px-3 py-2.5 text-[11px] font-mono text-[var(--ink-tertiary)] flex items-center gap-2">
        <Minimize2 className="w-3.5 h-3.5 opacity-60 shrink-0" aria-hidden="true" />
        <span>No context compactions occurred in this workspace yet.</span>
      </div>
    );
  }

  const ordered = [...events].reverse();
  const visible = showAll ? ordered : ordered.slice(0, 6);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-semibold text-[var(--ink-primary)] flex items-center gap-1.5">
          <Clock className="w-3.5 h-3.5 text-[var(--accent-amber)]" aria-hidden="true" />
          <span>Compaction History ({events.length})</span>
        </span>
        {events.length > 6 && (
          <button
            type="button"
            onClick={() => setShowAll((prev) => !prev)}
            className="text-[11px] font-mono text-[var(--accent-teal)] hover:underline underline-offset-2 cursor-pointer"
          >
            {showAll ? 'Show latest 6' : `Show all ${events.length} compactions`}
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-[210px] overflow-y-auto table-scroll pr-0.5">
        {visible.map((ev) => {
          const isHighlighted = highlightedEventId === ev.id;
          return (
            <button
              key={ev.id}
              type="button"
              onClick={() => onSelectEvent?.(ev)}
              className={`text-left rounded-lg border px-2.5 py-2 transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                isHighlighted
                  ? 'bg-[var(--accent-amber-soft)] border-[var(--accent-amber-border)]'
                  : 'glass-subcard hover:border-[var(--border-strong)]'
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 font-mono text-[11px]">
                  <span className="px-1.5 py-0.5 rounded bg-[var(--accent-amber-soft)] text-[var(--accent-amber)] border border-[var(--accent-amber-border)] text-[9.5px] font-semibold shrink-0">
                    #{ev.indexInChat}
                  </span>
                  <span className="font-semibold text-[var(--ink-primary)] tabular whitespace-nowrap">
                    {formatShortDateTime(ev.timestamp)}
                  </span>
                  <span className="text-[10px] text-[var(--ink-tertiary)] hidden sm:inline">
                    (T{ev.turnIndex})
                  </span>
                </div>
                {showChatName && (
                  <div
                    className="text-[10.5px] text-[var(--ink-secondary)] truncate mt-0.5"
                    title={ev.sessionTitle}
                  >
                    {ev.sessionTitle}
                  </div>
                )}
              </div>

              <div className="text-right font-mono tabular shrink-0">
                <div className="text-[11px] text-[var(--ink-primary)] font-semibold">
                  {formatTokens(ev.beforeTokens)} → {formatTokens(ev.afterTokens)}
                </div>
                <div className="text-[10px] text-[var(--accent-teal)]">
                  −{formatTokens(ev.freedTokens)} freed
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ContextUsagePage({
  snapshot,
  toolFilter,
  layout,
  onOpenSettings,
  onRestoreDefaultLayout,
}: ContextUsagePageProps) {
  const [wsSearch, setWsSearch] = useState('');
  const [wsSortBy, setWsSortBy] = useState<ContextWorkspaceSortField>('totalCurrentContextTokens');
  const [chatSearch, setChatSearch] = useState('');
  const [chatSortBy, setChatSortBy] = useState<ContextChatSortField>('currentContextTokens');
  const [selectedWorkspaceKey, setSelectedWorkspaceKey] = useState<string | null>(null);
  const [selectedChatKey, setSelectedChatKey] = useState<string | null>(null);
  const [highlightedCompaction, setHighlightedCompaction] = useState<CompactionEvent | null>(null);
  const [expandedChatDetails, setExpandedChatDetails] = useState<Set<string>>(new Set());

  const sectionOrder = useMemo<ContextSectionId[]>(() => {
    const raw = layout?.order;
    if (!raw || raw.length === 0) return DEFAULT_CONTEXT_SECTION_ORDER;
    const seen = new Set<ContextSectionId>();
    const out: ContextSectionId[] = [];
    for (const id of raw) {
      if (DEFAULT_CONTEXT_SECTION_ORDER.includes(id) && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    for (const id of DEFAULT_CONTEXT_SECTION_ORDER) {
      if (!seen.has(id)) out.push(id);
    }
    return out;
  }, [layout?.order]);

  const hiddenSections = useMemo(
    () => new Set<ContextSectionId>(layout?.hidden || []),
    [layout?.hidden]
  );

  const getSectionOrderIndex = (id: ContextSectionId): number => {
    const idx = sectionOrder.indexOf(id);
    return idx >= 0 ? idx : DEFAULT_CONTEXT_SECTION_ORDER.indexOf(id);
  };

  const showKpis = !hiddenSections.has('contextKpis');
  const showWorkspacesSidebar = !hiddenSections.has('workspacesList');
  const showChart = !hiddenSections.has('workspaceChart');
  const showChats = !hiddenSections.has('workspaceChats');
  const showDetailColumn = showChart || showChats;
  const showStudio = showWorkspacesSidebar || showDetailColumn;
  const visibleSectionCount = DEFAULT_CONTEXT_SECTION_ORDER.filter(
    (id) => !hiddenSections.has(id)
  ).length;

  const studioOrderIndex = Math.min(
    showWorkspacesSidebar ? getSectionOrderIndex('workspacesList') : 99,
    showChart ? getSectionOrderIndex('workspaceChart') : 99,
    showChats ? getSectionOrderIndex('workspaceChats') : 99
  );

  const sidebarAfterDetails =
    showWorkspacesSidebar &&
    showDetailColumn &&
    getSectionOrderIndex('workspacesList') >
      Math.max(
        showChart ? getSectionOrderIndex('workspaceChart') : -1,
        showChats ? getSectionOrderIndex('workspaceChats') : -1
      );

  const chartCardRef = useRef<HTMLDivElement | null>(null);
  const deferredWsSearch = useDeferredValue(wsSearch);
  const deferredChatSearch = useDeferredValue(chatSearch);

  const allChatItems = useMemo(() => {
    const items: ChatContextItem[] = [];
    for (const s of snapshot.sessions) {
      if (s.deleted) continue;
      items.push(buildChatContextItem(s, snapshot.pricing));
    }
    return items;
  }, [snapshot.sessions, snapshot.pricing]);

  const toolScopedChats = useMemo(
    () =>
      toolFilter === 'all'
        ? allChatItems
        : allChatItems.filter((item) => item.source === toolFilter),
    [allChatItems, toolFilter]
  );

  const allToolWorkspaces = useMemo(
    () => sortWorkspaceContextGroups(buildWorkspaceContextGroups(toolScopedChats), wsSortBy),
    [toolScopedChats, wsSortBy]
  );

  const overview = useMemo(
    () => buildContextOverview(toolScopedChats, allToolWorkspaces),
    [toolScopedChats, allToolWorkspaces]
  );

  const visibleWorkspaces = useMemo(() => {
    const q = deferredWsSearch.trim().toLowerCase();
    if (!q) return allToolWorkspaces;
    return allToolWorkspaces.filter(
      (ws) =>
        ws.workspaceName.toLowerCase().includes(q) ||
        ws.workspace.toLowerCase().includes(q) ||
        ws.chats.some((c) => c.sessionTitle.toLowerCase().includes(q))
    );
  }, [allToolWorkspaces, deferredWsSearch]);

  const activeWorkspace = useMemo<WorkspaceContextGroup | null>(() => {
    if (allToolWorkspaces.length === 0) return null;
    if (selectedWorkspaceKey) {
      const match = allToolWorkspaces.find((w) => w.workspaceKey === selectedWorkspaceKey);
      if (match) return match;
    }
    return visibleWorkspaces[0] || allToolWorkspaces[0];
  }, [allToolWorkspaces, visibleWorkspaces, selectedWorkspaceKey]);

  const activeChartChat = useMemo<ChatContextItem | null>(() => {
    if (!activeWorkspace || activeWorkspace.chats.length === 0) return null;
    if (selectedChatKey) {
      const match = activeWorkspace.chats.find(
        (c) => `${c.source}:${c.sessionId}` === selectedChatKey
      );
      if (match) return match;
    }
    const ranked = [...activeWorkspace.chats].sort(
      (a, b) =>
        b.compactionCount - a.compactionCount ||
        b.mainTurnsCount - a.mainTurnsCount ||
        b.currentContextTokens - a.currentContextTokens
    );
    return ranked[0] || activeWorkspace.chats[0];
  }, [activeWorkspace, selectedChatKey]);

  const workspaceChats = useMemo(() => {
    if (!activeWorkspace) return [];
    const q = deferredChatSearch.trim().toLowerCase();
    const filtered = q
      ? activeWorkspace.chats.filter((c) =>
          `${c.sessionTitle} ${c.activeModelLabel} ${c.activeModel} ${c.source}`
            .toLowerCase()
            .includes(q)
        )
      : activeWorkspace.chats;
    return sortChatContextItems(filtered, chatSortBy);
  }, [activeWorkspace, deferredChatSearch, chatSortBy]);

  useEffect(() => {
    setHighlightedCompaction(null);
  }, [activeWorkspace?.workspaceKey, activeChartChat?.sessionId]);

  useEffect(() => {
    setChatSearch('');
  }, [activeWorkspace?.workspaceKey]);

  const toggleChatDetail = (chatKey: string) => {
    setExpandedChatDetails((prev) => {
      const next = new Set(prev);
      if (next.has(chatKey)) next.delete(chatKey);
      else next.add(chatKey);
      return next;
    });
  };

  const selectChatForChart = (chat: ChatContextItem, scrollToChart = false) => {
    setSelectedChatKey(`${chat.source}:${chat.sessionId}`);
    setHighlightedCompaction(null);
    if (scrollToChart) {
      chartCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  const heaviestTone = getFillTone(overview.heaviestChat?.fillPct ?? 0);
  const avgFillTone = getFillTone(overview.avgFillPct);
  const heaviestWsSharePct =
    overview.heaviestWorkspace && overview.totalCurrentContextTokens > 0
      ? (overview.heaviestWorkspace.totalCurrentContextTokens /
          overview.totalCurrentContextTokens) *
        100
      : 0;

  return (
    <div className="flex flex-col gap-4 sm:gap-5">
      {showKpis && (
        <section
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-stretch animate-burn-fade-up"
          style={{ order: getSectionOrderIndex('contextKpis') }}
        >
          <div className="glass-panel glass-interactive rounded-2xl p-5 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-3">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-tertiary)] truncate">
                Context Occupied · Live
              </span>
              <div className="p-2 rounded-xl bg-[var(--accent-teal-soft)] border border-[var(--accent-teal-border)] text-[var(--accent-teal)] shrink-0">
                <Layers className="w-4 h-4" aria-hidden="true" />
              </div>
            </div>

            <div className="mb-4">
              <div className="flex flex-wrap items-baseline gap-2">
                <div className="text-3xl font-bold font-mono tabular tracking-tight text-[var(--ink-primary)]">
                  {formatTokens(overview.totalCurrentContextTokens)}
                </div>
                <span className="text-xs font-mono text-[var(--ink-tertiary)]">tokens</span>
              </div>
              {toolFilter === 'all' && (
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--ink-tertiary)]">
                  <span className="text-[var(--tool-antigravity)] font-mono tabular font-medium whitespace-nowrap">
                    AGY {formatTokens(overview.byTool.antigravity)}
                  </span>
                  <span className="text-[var(--tool-claude)] font-mono tabular font-medium whitespace-nowrap">
                    Claude {formatTokens(overview.byTool.claude)}
                  </span>
                  <span className="text-[var(--tool-codex)] font-mono tabular font-medium whitespace-nowrap">
                    Codex {formatTokens(overview.byTool.codex)}
                  </span>
                </div>
              )}
            </div>

            <div className="mt-auto space-y-1.5 pt-3 border-t border-[var(--border-hairline)] min-h-[64px] flex flex-col justify-center">
              <div className="flex items-center justify-between text-xs gap-2">
                <span className="text-[var(--ink-secondary)] truncate">Cached Prefix</span>
                <span className="font-mono tabular font-semibold text-[var(--accent-teal)] shrink-0">
                  {overview.overallCacheHitPct.toFixed(1)}%
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[var(--track-bg)] overflow-hidden flex">
                <div
                  className="h-full transition-all duration-500"
                  style={{
                    width: `${Math.min(100, Math.max(0, overview.overallCacheHitPct))}%`,
                    background:
                      'linear-gradient(90deg, var(--accent-teal) 0%, var(--tool-antigravity) 100%)',
                  }}
                />
                {overview.totalFreshContextTokens > 0 && (
                  <div
                    className="h-full"
                    style={{
                      width: `${Math.max(0, 100 - overview.overallCacheHitPct)}%`,
                      backgroundColor: 'var(--accent-violet)',
                    }}
                  />
                )}
              </div>
              <div className="flex items-center justify-between text-[10.5px] font-mono tabular text-[var(--ink-tertiary)]">
                <span>Cached {formatTokens(overview.totalCachedContextTokens)}</span>
                <span>Fresh {formatTokens(overview.totalFreshContextTokens)}</span>
              </div>
            </div>
          </div>

          <div className="glass-panel glass-interactive rounded-2xl p-5 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-3">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-tertiary)] truncate">
                Heaviest Chat Window
              </span>
              <div className={`p-2 rounded-xl border shrink-0 ${heaviestTone.badgeClass}`}>
                <Gauge className="w-4 h-4" aria-hidden="true" />
              </div>
            </div>

            <div className="mb-4">
              <div className="flex flex-wrap items-baseline gap-2">
                <div className="text-3xl font-bold font-mono tabular tracking-tight text-[var(--ink-primary)]">
                  {overview.heaviestChat
                    ? formatTokens(overview.heaviestChat.currentContextTokens)
                    : '0'}
                </div>
                {overview.heaviestChat && (
                  <span
                    className={`inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-mono tabular border font-semibold ${heaviestTone.badgeClass}`}
                  >
                    {overview.heaviestChat.fillPct.toFixed(1)}% /{' '}
                    {formatWindowCompact(overview.heaviestChat.contextWindowTokens)}
                  </span>
                )}
              </div>
              <div
                className="mt-1.5 text-xs text-[var(--ink-secondary)] truncate"
                title={
                  overview.heaviestChat
                    ? `${overview.heaviestChat.sessionTitle} · ${overview.heaviestChat.workspaceName}`
                    : undefined
                }
              >
                {overview.heaviestChat ? overview.heaviestChat.sessionTitle : 'No active chats'}
              </div>
            </div>

            <div className="mt-auto space-y-1.5 pt-3 border-t border-[var(--border-hairline)] min-h-[64px] flex flex-col justify-center">
              {overview.heaviestChat ? (
                <>
                  <div className="flex items-center justify-between text-xs gap-2">
                    <span className="text-[var(--ink-secondary)] truncate">
                      {overview.heaviestChat.workspaceName}
                    </span>
                    <span className="font-mono tabular text-[11px] text-[var(--ink-tertiary)] shrink-0">
                      {formatTokens(overview.heaviestChat.remainingContextTokens)} free
                    </span>
                  </div>
                  <ContextFillBar
                    currentTokens={overview.heaviestChat.currentContextTokens}
                    cachedTokens={overview.heaviestChat.cachedContextTokens}
                    freshTokens={overview.heaviestChat.freshContextTokens}
                    windowTokens={overview.heaviestChat.contextWindowTokens}
                    fillPct={overview.heaviestChat.fillPct}
                    heightClass="h-1.5"
                  />
                </>
              ) : (
                <div className="text-xs font-mono text-[var(--ink-tertiary)]">
                  Waiting for session turns
                </div>
              )}
            </div>
          </div>

          <div className="glass-panel glass-interactive rounded-2xl p-5 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-3">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-tertiary)] truncate">
                Compactions &amp; Fill
              </span>
              <div
                className={`p-2 rounded-xl border shrink-0 ${
                  overview.criticalChatsCount > 0
                    ? 'bg-[var(--accent-rose-soft)] border-[var(--accent-rose-border)] text-[var(--accent-rose)]'
                    : overview.totalCompactions > 0
                      ? 'bg-[var(--accent-amber-soft)] border-[var(--accent-amber-border)] text-[var(--accent-amber)]'
                      : 'bg-[var(--accent-sky-soft)] border-[var(--accent-sky-border)] text-[var(--tool-antigravity)]'
                }`}
              >
                {overview.criticalChatsCount > 0 ? (
                  <AlertTriangle className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Minimize2 className="w-4 h-4" aria-hidden="true" />
                )}
              </div>
            </div>

            <div className="mb-4">
              <div className="flex flex-wrap items-baseline gap-2">
                <div className="text-3xl font-bold font-mono tabular tracking-tight text-[var(--ink-primary)]">
                  {overview.totalCompactions}
                </div>
                <span className="text-xs font-mono text-[var(--ink-tertiary)]">compactions</span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-mono tabular">
                <span className={avgFillTone.textClass}>
                  {overview.avgFillPct.toFixed(1)}% avg fill
                </span>
                <span className="text-[var(--ink-tertiary)]">
                  · Avg {formatTokens(overview.avgChatContextTokens)}/chat
                </span>
              </div>
            </div>

            <div className="mt-auto space-y-1.5 pt-3 border-t border-[var(--border-hairline)] min-h-[64px] flex flex-col justify-center">
              <div className="flex items-center justify-between text-xs gap-2">
                <span className="text-[var(--ink-secondary)]">Chats ≥ 60% window</span>
                <span
                  className={`font-mono tabular font-semibold ${
                    overview.highFillChatsCount > 0
                      ? 'text-[var(--accent-amber)]'
                      : 'text-[var(--accent-teal)]'
                  }`}
                >
                  {overview.highFillChatsCount} / {overview.activeChatsCount}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs gap-2">
                <span className="text-[var(--ink-secondary)]">Long-context tier</span>
                <span className="font-mono tabular font-semibold text-[var(--accent-amber)]">
                  {overview.longContextChatsCount}
                </span>
              </div>
            </div>
          </div>

          <div className="glass-panel glass-interactive rounded-2xl p-5 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-3">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-tertiary)] truncate">
                Workspaces &amp; Chats
              </span>
              <div className="p-2 rounded-xl bg-[var(--accent-violet-soft)] border border-[var(--accent-violet-border)] text-[var(--tool-claude)] shrink-0">
                <FolderGit2 className="w-4 h-4" aria-hidden="true" />
              </div>
            </div>

            <div className="mb-4">
              <div className="flex flex-wrap items-baseline gap-2">
                <div className="text-3xl font-bold font-mono tabular tracking-tight text-[var(--ink-primary)]">
                  {overview.workspacesCount}
                </div>
                <span className="text-xs font-mono text-[var(--ink-tertiary)]">
                  workspaces · {overview.chatsCount} chats
                </span>
              </div>
              <div className="mt-1.5 text-xs font-mono tabular text-[var(--ink-tertiary)]">
                {overview.activeChatsCount} active context windows
              </div>
            </div>

            <div className="mt-auto space-y-1.5 pt-3 border-t border-[var(--border-hairline)] min-h-[64px] flex flex-col justify-center">
              {overview.heaviestWorkspace ? (
                <>
                  <div className="flex items-center justify-between text-xs gap-2">
                    <span
                      className="text-[var(--ink-secondary)] truncate"
                      title={overview.heaviestWorkspace.workspace}
                    >
                      Top: {overview.heaviestWorkspace.workspaceName}
                    </span>
                    <span className="font-mono tabular font-semibold text-[var(--tool-claude)] shrink-0">
                      {formatTokens(overview.heaviestWorkspace.totalCurrentContextTokens)}
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-[var(--track-bg)] overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-500"
                      style={{
                        width: `${Math.max(4, Math.min(100, heaviestWsSharePct))}%`,
                        background:
                          'linear-gradient(90deg, var(--tool-claude) 0%, var(--tool-antigravity) 100%)',
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[10.5px] font-mono tabular text-[var(--ink-tertiary)]">
                    <span>{heaviestWsSharePct.toFixed(1)}% of total</span>
                    <span>
                      {overview.heaviestWorkspace.chatCount}{' '}
                      {overview.heaviestWorkspace.chatCount === 1 ? 'chat' : 'chats'}
                    </span>
                  </div>
                </>
              ) : (
                <div className="text-xs font-mono text-[var(--ink-tertiary)]">
                  No workspaces detected
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {showStudio && (
        <section
          className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start animate-burn-fade-up"
          style={{ order: studioOrderIndex, animationDelay: '70ms' }}
        >
          {showWorkspacesSidebar && (
            <aside
              className={`${
                showDetailColumn
                  ? `lg:col-span-4 lg:sticky lg:top-20 ${sidebarAfterDetails ? 'lg:order-2' : 'lg:order-1'}`
                  : 'lg:col-span-12'
              } glass-panel rounded-2xl p-4 sm:p-5 flex flex-col gap-3`}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[var(--ink-primary)] flex items-center gap-2">
                  <FolderGit2 className="w-4 h-4 text-[var(--accent-teal)]" aria-hidden="true" />
                  <span>Workspaces</span>
                  <span className="px-1.5 py-0.5 rounded-md glass-control text-[10.5px] font-mono tabular text-[var(--ink-secondary)]">
                    {visibleWorkspaces.length}
                  </span>
                </h2>

                <select
                  aria-label="Sort workspaces"
                  value={wsSortBy}
                  onChange={(e) => setWsSortBy(e.target.value as ContextWorkspaceSortField)}
                  className="h-7 px-2 rounded-lg glass-control text-[11px] font-mono text-[var(--ink-secondary)] focus:outline-none focus:border-[var(--accent-teal)] cursor-pointer"
                >
                  {WORKSPACE_SORT_OPTIONS.map((opt) => (
                    <option
                      key={opt.value}
                      value={opt.value}
                      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--ink-primary)' }}
                    >
                      Sort: {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="relative">
                <Search
                  className="w-3.5 h-3.5 text-[var(--ink-tertiary)] absolute left-3 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={wsSearch}
                  onChange={(e) => setWsSearch(e.target.value)}
                  placeholder="Filter workspaces..."
                  className="glass-input w-full h-8 pl-8 pr-7 rounded-lg text-xs font-mono transition-colors"
                />
                {wsSearch && (
                  <button
                    type="button"
                    onClick={() => setWsSearch('')}
                    aria-label="Clear workspace search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              {visibleWorkspaces.length === 0 ? (
                <div className="py-10 text-center text-xs font-mono text-[var(--ink-tertiary)]">
                  No matching workspaces.
                </div>
              ) : (
                <div className="space-y-2 overflow-y-auto max-h-[300px] lg:max-h-[calc(100vh-15rem)] pr-1 table-scroll">
                  {visibleWorkspaces.map((ws) => {
                    const isSelected = activeWorkspace?.workspaceKey === ws.workspaceKey;
                    const fillOf1MPct =
                      (ws.totalCurrentContextTokens / WORKSPACE_BAR_SCALE_TOKENS) * 100;
                    const maxTone = getFillTone(ws.maxFillPct);

                    return (
                      <button
                        key={ws.workspaceKey}
                        type="button"
                        onClick={() => {
                          setSelectedWorkspaceKey(ws.workspaceKey);
                          setSelectedChatKey(null);
                        }}
                        className={`w-full text-left rounded-xl p-3 border transition-all cursor-pointer ${
                          isSelected
                            ? 'bg-[var(--accent-teal-soft)] border-[var(--accent-teal-border)] shadow-sm'
                            : 'glass-subcard hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <div className="flex items-center gap-1 shrink-0">
                              {ws.sources.map((src) => (
                                <span
                                  key={src}
                                  className="h-2 w-2 rounded-full"
                                  style={{ backgroundColor: TOOL_DOT_VARS[src] }}
                                  title={src}
                                />
                              ))}
                            </div>
                            <span
                              className="text-xs font-semibold text-[var(--ink-primary)] truncate"
                              title={ws.workspace}
                            >
                              {ws.workspaceName}
                            </span>
                          </div>

                          <span className="text-xs font-bold font-mono tabular text-[var(--ink-primary)] shrink-0">
                            {formatTokens(ws.totalCurrentContextTokens)}
                            <span className="font-normal text-[10px] text-[var(--ink-tertiary)]">
                              {' '}
                              / 1M
                            </span>
                          </span>
                        </div>

                        <div className="mb-2">
                          <ContextFillBar
                            currentTokens={ws.totalCurrentContextTokens}
                            cachedTokens={ws.totalCachedContextTokens}
                            freshTokens={ws.totalFreshContextTokens}
                            windowTokens={WORKSPACE_BAR_SCALE_TOKENS}
                            fillPct={fillOf1MPct}
                            heightClass="h-1.5"
                          />
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10.5px] font-mono tabular">
                          <span className="text-[var(--ink-tertiary)]">
                            {ws.chatCount} {ws.chatCount === 1 ? 'chat' : 'chats'} ·{' '}
                            <span className={maxTone.textClass}>{ws.maxFillPct.toFixed(0)}% max</span>
                          </span>

                          {ws.totalCompactions > 0 ? (
                            <span className="inline-flex items-center gap-1 text-[var(--accent-amber)] font-medium">
                              <Minimize2 className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                              <span>
                                {ws.totalCompactions}× · {formatShortDateTime(ws.lastCompactionAt)}
                              </span>
                            </span>
                          ) : (
                            <span className="text-[var(--ink-tertiary)]">0 compacts</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </aside>
          )}

          {showDetailColumn && (
            <div
              className={`${
                showWorkspacesSidebar
                  ? `lg:col-span-8 ${sidebarAfterDetails ? 'lg:order-1' : 'lg:order-2'}`
                  : 'lg:col-span-12'
              } flex flex-col gap-4 min-w-0`}
            >
              {!showWorkspacesSidebar && allToolWorkspaces.length > 0 && (
                <div
                  style={{ order: -1 }}
                  className="glass-panel rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5"
                >
                  <div className="flex items-center gap-2 text-xs font-semibold text-[var(--ink-primary)] shrink-0">
                    <FolderGit2 className="w-4 h-4 text-[var(--accent-teal)]" aria-hidden="true" />
                    <span>Workspace</span>
                  </div>
                  <div className="flex items-center gap-1.5 overflow-x-auto flex-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                    {allToolWorkspaces.map((ws) => {
                      const isSel = activeWorkspace?.workspaceKey === ws.workspaceKey;
                      return (
                        <button
                          key={ws.workspaceKey}
                          type="button"
                          onClick={() => {
                            setSelectedWorkspaceKey(ws.workspaceKey);
                            setSelectedChatKey(null);
                          }}
                          className={`px-2.5 py-1 rounded-lg border text-[11px] font-mono whitespace-nowrap inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 ${
                            isSel
                              ? 'bg-[var(--accent-teal-soft)] border-[var(--accent-teal-border)] text-[var(--accent-teal)] font-semibold'
                              : 'glass-control text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:border-[var(--border-strong)]'
                          }`}
                        >
                          <span>{ws.workspaceName}</span>
                          <span className="text-[10px] opacity-80 tabular">
                            {formatTokens(ws.totalCurrentContextTokens)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {activeWorkspace && activeChartChat ? (
                <>
                  {showChart && (
                    <div
                      ref={chartCardRef}
                      style={{ order: getSectionOrderIndex('workspaceChart') }}
                      className="glass-panel rounded-2xl p-4 sm:p-5 flex flex-col gap-3.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h2
                              className="text-base font-semibold text-[var(--ink-primary)] truncate"
                              title={activeWorkspace.workspace}
                            >
                              {activeWorkspace.workspaceName}
                            </h2>
                            <div className="flex flex-wrap items-center gap-1">
                              {(() => {
                                const agySurfaces = getWorkspaceAntigravitySurfaces(activeWorkspace.chats);
                                const badgeItems: Array<{
                                  key: string;
                                  source: ToolSource;
                                  surface?: SessionSurface;
                                }> = [];
                                for (const src of activeWorkspace.sources) {
                                  if (src === 'antigravity' && agySurfaces.length > 0) {
                                    for (const surf of agySurfaces) {
                                      badgeItems.push({
                                        key: surf ? `antigravity-${surf}` : 'antigravity',
                                        source: 'antigravity',
                                        surface: surf,
                                      });
                                    }
                                  } else {
                                    badgeItems.push({ key: src, source: src });
                                  }
                                }
                                return badgeItems.map((b) => (
                                  <ToolBadge key={b.key} source={b.source} surface={b.surface} compact />
                                ));
                              })()}
                            </div>
                            {activeWorkspace.totalCompactions > 0 && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-mono font-semibold bg-[var(--accent-amber-soft)] text-[var(--accent-amber)] border border-[var(--accent-amber-border)]">
                                <Minimize2 className="w-3 h-3" aria-hidden="true" />
                                {activeWorkspace.totalCompactions}{' '}
                                {activeWorkspace.totalCompactions === 1 ? 'compact' : 'compacts'}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-[var(--ink-tertiary)] font-mono mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular">
                            <span className="text-[var(--ink-secondary)] truncate max-w-[260px] sm:max-w-[360px]">
                              {activeChartChat.sessionTitle}
                            </span>
                            <span>·</span>
                            <span>
                              <strong className="text-[var(--ink-primary)]">
                                {formatTokens(activeChartChat.currentContextTokens)}
                              </strong>{' '}
                              / {formatWindowCompact(activeChartChat.contextWindowTokens)} (
                              {activeChartChat.fillPct.toFixed(1)}%)
                            </span>
                            <span>·</span>
                            <span>Peak {formatTokens(activeChartChat.peakContextTokens)}</span>
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-3 text-[10.5px] font-mono text-[var(--ink-tertiary)] shrink-0">
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{
                                backgroundColor: getFillTone(activeChartChat.fillPct).barColor,
                              }}
                            />
                            Context
                          </span>
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: 'var(--accent-teal)' }}
                            />
                            Cached
                          </span>
                          <span className="inline-flex items-center gap-1.5 text-[var(--accent-amber)]">
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: 'var(--accent-amber)' }}
                            />
                            Compact
                          </span>
                        </div>
                      </div>

                      <div className="glass-subcard rounded-xl p-3">
                        <ContextTrajectoryChart
                          chat={activeChartChat}
                          highlightedTurnIndex={
                            highlightedCompaction &&
                            highlightedCompaction.sessionId === activeChartChat.sessionId
                              ? highlightedCompaction.turnIndex
                              : null
                          }
                        />
                      </div>

                      <CompactionEventsList
                        events={activeWorkspace.compactionEvents}
                        showChatName={activeWorkspace.chats.length > 1}
                        highlightedEventId={highlightedCompaction?.id ?? null}
                        onSelectEvent={(ev) => {
                          const targetKey = `${ev.source}:${ev.sessionId}`;
                          if (`${activeChartChat.source}:${activeChartChat.sessionId}` !== targetKey) {
                            setSelectedChatKey(targetKey);
                          }
                          setHighlightedCompaction((prev) => (prev?.id === ev.id ? null : ev));
                        }}
                      />
                    </div>
                  )}

                  {showChats && (
                    <div
                      style={{ order: getSectionOrderIndex('workspaceChats') }}
                      className="glass-panel rounded-2xl p-4 sm:p-5 flex flex-col gap-3.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2.5 pb-3 border-b border-[var(--border-hairline)]">
                        <div className="min-w-0">
                          <h3 className="text-sm font-semibold text-[var(--ink-primary)] flex items-center gap-2">
                            <MessageSquare
                              className="w-4 h-4 text-[var(--accent-teal)] shrink-0"
                              aria-hidden="true"
                            />
                            <span className="truncate">
                              Chats in {activeWorkspace.workspaceName}
                            </span>
                            <span className="px-1.5 py-0.5 rounded-md glass-control text-[10.5px] font-mono tabular text-[var(--ink-secondary)] shrink-0">
                              {workspaceChats.length}
                            </span>
                          </h3>
                          <p className="text-xs text-[var(--ink-tertiary)] font-mono tabular mt-0.5">
                            Total {formatTokens(activeWorkspace.totalCurrentContextTokens)} occupied
                            · Avg {activeWorkspace.avgFillPct.toFixed(1)}% fill · Cache{' '}
                            {activeWorkspace.cacheHitPct.toFixed(0)}% · Click a chat to plot on
                            chart
                          </p>
                        </div>

                        {activeWorkspace.chats.length > 1 && (
                          <div className="flex flex-wrap items-center gap-2">
                            {activeWorkspace.chats.length > 3 && (
                              <div className="relative w-44">
                                <Search
                                  className="w-3.5 h-3.5 text-[var(--ink-tertiary)] absolute left-2.5 top-1/2 -translate-y-1/2"
                                  aria-hidden="true"
                                />
                                <input
                                  type="text"
                                  value={chatSearch}
                                  onChange={(e) => setChatSearch(e.target.value)}
                                  placeholder="Filter chats..."
                                  className="glass-input w-full h-7 pl-7 pr-6 rounded-lg text-[11px] font-mono"
                                />
                                {chatSearch && (
                                  <button
                                    type="button"
                                    onClick={() => setChatSearch('')}
                                    aria-label="Clear chat filter"
                                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
                                  >
                                    <X className="w-3 h-3" aria-hidden="true" />
                                  </button>
                                )}
                              </div>
                            )}

                            <div className="inline-flex items-center gap-0.5 rounded-lg glass-control p-0.5 text-[11px] font-mono">
                              {CHAT_SORT_OPTIONS.map((opt) => {
                                const active = chatSortBy === opt.value;
                                return (
                                  <button
                                    key={opt.value}
                                    type="button"
                                    onClick={() => setChatSortBy(opt.value)}
                                    className={`px-2 py-1 rounded-md whitespace-nowrap transition-colors cursor-pointer ${
                                      active
                                        ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] font-semibold border border-[var(--border-strong)] shadow-sm'
                                        : 'text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] border border-transparent'
                                    }`}
                                  >
                                    {opt.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>

                      {workspaceChats.length === 0 ? (
                        <div className="py-8 text-center text-xs font-mono text-[var(--ink-tertiary)]">
                          No chats match your filter in this workspace.
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          {workspaceChats.map((chat) => {
                            const chatKey = `${chat.source}:${chat.sessionId}`;
                            const isOnChart =
                              `${activeChartChat.source}:${activeChartChat.sessionId}` === chatKey;
                            const isDetailOpen = expandedChatDetails.has(chatKey);
                            const tone = getFillTone(chat.fillPct);
                            const modelDot = getModelDotColor(
                              chat.normalizedModel,
                              chat.activeModelLabel
                            );
                            const hasExtraDetails =
                              chat.compactionEvents.length > 0 || chat.subagents.length > 0;

                            return (
                              <div
                                key={chatKey}
                                onClick={() => selectChatForChart(chat)}
                                className={`rounded-xl border p-3.5 transition-all cursor-pointer ${
                                  isOnChart
                                    ? 'bg-[var(--bg-surface)] border-[var(--accent-teal-border)] shadow-sm'
                                    : 'glass-subcard hover:border-[var(--border-strong)]'
                                }`}
                              >
                                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span
                                        className="text-sm font-semibold text-[var(--ink-primary)] truncate max-w-[340px] sm:max-w-[440px]"
                                        title={chat.sessionTitle}
                                      >
                                        {chat.sessionTitle}
                                      </span>

                                      {isOnChart && activeWorkspace.chats.length > 1 && (
                                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9.5px] font-mono font-semibold bg-[var(--accent-teal-soft)] text-[var(--accent-teal)] border border-[var(--accent-teal-border)]">
                                          <Activity className="w-2.5 h-2.5" aria-hidden="true" />
                                          On chart
                                        </span>
                                      )}

                                      {activeWorkspace.sources.length > 1 && (
                                        <ToolBadge source={chat.source} surface={chat.surface} compact />
                                      )}

                                      {chat.forkedFromId && (
                                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[9.5px] font-mono bg-[var(--accent-violet-soft)] text-[var(--tool-claude)] border border-[var(--accent-violet-border)]">
                                          <GitFork className="w-2.5 h-2.5" aria-hidden="true" />
                                          Fork
                                        </span>
                                      )}

                                      {chat.inLongContextTier && (
                                        <span className="px-1.5 py-0.5 rounded text-[9.5px] font-mono bg-[var(--accent-amber-soft)] text-[var(--accent-amber)] border border-[var(--accent-amber-border)]">
                                          &gt;
                                          {formatWindowCompact(
                                            chat.longContextThresholdTokens || 200_000
                                          )}{' '}
                                          tier
                                        </span>
                                      )}

                                      {chat.compactionCount > 0 && (
                                        <span
                                          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[9.5px] font-mono bg-[var(--accent-amber-soft)] text-[var(--accent-amber)] border border-[var(--accent-amber-border)]"
                                          title={`Last compaction: ${formatFullDateTime(chat.lastCompactionAt)}`}
                                        >
                                          <Minimize2 className="w-2.5 h-2.5" aria-hidden="true" />
                                          {chat.compactionCount}× ·{' '}
                                          {formatShortDateTime(chat.lastCompactionAt)}
                                        </span>
                                      )}
                                    </div>

                                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-mono text-[var(--ink-tertiary)] tabular">
                                      <span className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]">
                                        <span
                                          className="h-2 w-2 rounded-full shrink-0"
                                          style={{ backgroundColor: modelDot }}
                                        />
                                        {chat.activeModelLabel}
                                      </span>
                                      <span>·</span>
                                      <span>
                                        {chat.mainTurnsCount}{' '}
                                        {chat.mainTurnsCount === 1 ? 'turn' : 'turns'}
                                      </span>
                                      <span>·</span>
                                      <span>{formatRelativeTime(chat.lastActiveAt)}</span>
                                    </div>
                                  </div>

                                  <div className="flex sm:flex-col items-baseline sm:items-end justify-between gap-1.5 font-mono tabular shrink-0">
                                    <div className="flex items-baseline gap-1.5">
                                      <span className="text-base font-bold text-[var(--ink-primary)]">
                                        {formatTokens(chat.currentContextTokens)}
                                      </span>
                                      <span className="text-xs text-[var(--ink-tertiary)]">
                                        / {formatWindowCompact(chat.contextWindowTokens)}
                                      </span>
                                      <span
                                        className={`px-1.5 py-0.5 rounded text-[10.5px] border font-semibold ${tone.badgeClass}`}
                                      >
                                        {chat.fillPct.toFixed(1)}%
                                      </span>
                                    </div>
                                    <span className="text-[10.5px] text-[var(--ink-tertiary)]">
                                      {formatTokens(chat.remainingContextTokens)} free
                                    </span>
                                  </div>
                                </div>

                                <div className="mt-2.5">
                                  <ContextFillBar
                                    currentTokens={chat.currentContextTokens}
                                    cachedTokens={chat.cachedContextTokens}
                                    freshTokens={chat.freshContextTokens}
                                    windowTokens={chat.contextWindowTokens}
                                    fillPct={chat.fillPct}
                                    heightClass="h-2"
                                  />
                                </div>

                                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular text-[var(--ink-tertiary)]">
                                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                    <span className="inline-flex items-center gap-1 text-[var(--ink-secondary)]">
                                      <span
                                        className="h-1.5 w-1.5 rounded-full"
                                        style={{ backgroundColor: 'var(--accent-teal)' }}
                                      />
                                      Cached {formatTokens(chat.cachedContextTokens)} (
                                      {chat.cacheHitPct.toFixed(0)}%)
                                    </span>
                                    <span className="inline-flex items-center gap-1 text-[var(--ink-secondary)]">
                                      <span
                                        className="h-1.5 w-1.5 rounded-full"
                                        style={{ backgroundColor: 'var(--accent-violet)' }}
                                      />
                                      Fresh {formatTokens(chat.freshContextTokens)}
                                    </span>
                                    <span>Out {formatTokens(chat.lastOutputTokens)}</span>
                                    <span>Peak {formatTokens(chat.peakContextTokens)}</span>
                                  </div>

                                  {hasExtraDetails && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        toggleChatDetail(chatKey);
                                      }}
                                      aria-expanded={isDetailOpen}
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md glass-control hover:border-[var(--border-strong)] text-[10.5px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer shrink-0"
                                    >
                                      {chat.subagents.length > 0 && (
                                        <Bot
                                          className="w-3 h-3 text-[var(--tool-claude)]"
                                          aria-hidden="true"
                                        />
                                      )}
                                      <span>
                                        {[
                                          chat.compactionEvents.length > 0
                                            ? `${chat.compactionEvents.length} compacts`
                                            : null,
                                          chat.subagents.length > 0
                                            ? `${chat.subagents.length} sub`
                                            : null,
                                        ]
                                          .filter(Boolean)
                                          .join(' · ')}
                                      </span>
                                      <ChevronDown
                                        className={`w-3 h-3 transition-transform duration-200 ${
                                          isDetailOpen ? 'rotate-180 text-[var(--accent-teal)]' : ''
                                        }`}
                                        aria-hidden="true"
                                      />
                                    </button>
                                  )}
                                </div>

                                {isDetailOpen && hasExtraDetails && (
                                  <div
                                    onClick={(e) => e.stopPropagation()}
                                    className="mt-3 pt-3 border-t border-[var(--border-hairline)] space-y-3 animate-burn-expand"
                                  >
                                    {chat.compactionEvents.length > 0 && (
                                      <CompactionEventsList
                                        events={chat.compactionEvents}
                                        highlightedEventId={highlightedCompaction?.id ?? null}
                                        onSelectEvent={(ev) => {
                                          selectChatForChart(chat, true);
                                          setHighlightedCompaction(ev);
                                        }}
                                      />
                                    )}

                                    {chat.subagents.length > 0 && (
                                      <div className="space-y-1.5">
                                        <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[var(--ink-primary)]">
                                          <span className="flex items-center gap-1.5">
                                            <Bot
                                              className="w-3.5 h-3.5 text-[var(--tool-claude)]"
                                              aria-hidden="true"
                                            />
                                            Subagent Context Windows ({chat.subagents.length})
                                          </span>
                                          <span className="text-[10px] font-mono text-[var(--ink-tertiary)]">
                                            Isolated from parent chat
                                          </span>
                                        </div>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                          {chat.subagents.map((sub) => (
                                            <div
                                              key={sub.subagentId}
                                              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-2 flex items-center justify-between gap-3"
                                            >
                                              <div className="min-w-0">
                                                <div className="text-xs font-medium text-[var(--ink-primary)] truncate">
                                                  {sub.subagentTitle || sub.subagentName}
                                                </div>
                                                <div className="text-[10px] font-mono text-[var(--ink-tertiary)] truncate">
                                                  {sub.modelLabel} · {sub.turns}{' '}
                                                  {sub.turns === 1 ? 'turn' : 'turns'} · Peak{' '}
                                                  {formatTokens(sub.peakContextTokens)}
                                                </div>
                                              </div>
                                              <div className="text-right font-mono tabular shrink-0">
                                                <div className="text-xs font-semibold text-[var(--ink-primary)]">
                                                  {formatTokens(sub.currentContextTokens)}
                                                </div>
                                                <div className="text-[10px] text-[var(--ink-tertiary)]">
                                                  {sub.fillPct.toFixed(1)}% /{' '}
                                                  {formatWindowCompact(sub.contextWindowTokens)}
                                                </div>
                                              </div>
                                            </div>
                                          ))}
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <div className="glass-panel rounded-2xl p-12 text-center text-xs font-mono text-[var(--ink-tertiary)]">
                  No workspaces or chats available for the selected tool filter.
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {visibleSectionCount === 0 ? (
        <div
          style={{ order: 99 }}
          className="glass-panel rounded-2xl p-10 text-center space-y-3 animate-burn-fade-up"
        >
          <LayoutGrid className="w-8 h-8 text-[var(--ink-tertiary)] mx-auto" aria-hidden="true" />
          <div className="text-sm font-semibold text-[var(--ink-primary)]">
            All Context sections are hidden
          </div>
          <p className="text-xs text-[var(--ink-secondary)] max-w-md mx-auto">
            Re-enable one or more sections in Settings or restore the default Context layout.
          </p>
          <div className="flex items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={onRestoreDefaultLayout}
              className="btn-primary-brand h-8 px-3.5 rounded-lg font-semibold text-xs font-mono transition-colors cursor-pointer"
            >
              Restore Default Layout
            </button>
            <button
              type="button"
              onClick={onOpenSettings}
              className="h-8 px-3 rounded-lg glass-control hover:border-[var(--border-strong)] text-xs font-mono text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              Open Settings
            </button>
          </div>
        </div>
      ) : hiddenSections.size > 0 ? (
        <div style={{ order: 99 }} className="flex justify-center pt-1">
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg glass-control hover:border-[var(--border-strong)] text-[11px] font-mono text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            <LayoutGrid className="w-3.5 h-3.5 text-[var(--tool-antigravity)]" aria-hidden="true" />
            <span>
              {hiddenSections.size} {hiddenSections.size === 1 ? 'section' : 'sections'} hidden ·
              Customize layout
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
