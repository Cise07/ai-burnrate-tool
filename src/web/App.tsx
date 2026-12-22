import React, { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AppWindow,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Bot,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cpu,
  Database,
  DollarSign,
  Download,
  FolderGit2,
  GitFork,
  Layers,
  LayoutGrid,
  MessageSquare,
  Moon,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  EUR_RATE,
  accumulateOrchestratorRole,
  buildWorkspaceGroups,
  computeDailyHeatmap,
  computeMonthlyHistorySummaries,
  computeMonthlyProjection,
  computeTopWorkspaces,
  convertMoney,
  createEmptyOrchestratorBreakdown,
  filterSessions,
  filterSessionsInWindow,
  formatDisplayCurrencyAmount,
  formatMoney,
  formatMonthLabel,
  getCurrentMonthKey,
  getMonthWindowBounds,
  getPreviousWindowBounds,
  getSessionModelBreakdown,
  getSessionSubagentBreakdown,
  getTaxLabel,
  getTotalSubscriptionDisplayAmount,
  getTurnDisplayModel,
  getTurnDisplayModelKey,
  isValidMonthKey,
  normalizeWorkspaceKey,
  shiftMonthKey,
  sortWorkspaceGroups,
  toLocalDayKey,
  workspacesToCsv,
  workspacesToJson,
  type Currency,
  type OrchestratorBreakdown,
  type SessionModelItem,
  type SessionSubagentItem,
  type SortDirection,
  type TimeRange,
  type ToolFilter,
  type WorkspaceSortField,
} from '../core/analytics';
import type {
  BurnrateSnapshot,
  DashboardSectionId,
  ModelRate,
  SessionStats,
  SessionSurface,
  ToolSource,
  UserSettings,
} from '../core/types';
import { DEFAULT_CONTEXT_SECTION_ORDER } from '../core/context';
import { AmbientBackdrop } from './components/AmbientBackdrop';
import { ContextUsagePage } from './components/ContextUsagePage';
import { DeletedChatsModal } from './components/DeletedChatsModal';
import { HeatmapAndWorkspaces } from './components/HeatmapAndWorkspaces';
import { QuotaEstimateSection } from './components/QuotaEstimateSection';
import { SettingsModal } from './components/SettingsModal';

type DashboardPage = 'overview' | 'context';

function readInitialDashboardPage(): DashboardPage {
  try {
    const hash = window.location.hash.replace(/^#/, '').toLowerCase();
    if (hash === 'context') return 'context';
  } catch {
  }
  return 'overview';
}

const DEFAULT_SECTION_ORDER: DashboardSectionId[] = [
  'kpis',
  'charts',
  'modelUsage',
  'heatmapWorkspaces',
  'sessions',
];

const FALLBACK_SETTINGS: UserSettings = {
  subscriptions: { antigravity: 19.99, claude: 20, codex: 0 },
  includeDeletedInTotals: true,
  layout: {
    order: DEFAULT_SECTION_ORDER,
    hidden: [],
  },
  contextLayout: {
    order: DEFAULT_CONTEXT_SECTION_ORDER,
    hidden: [],
  },
  trackingStartAt: {
    antigravity: null,
    claude: null,
    codex: null,
  },
};

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

function formatRateMoney(usdAmount: number, currency: Currency): string {
  const val = convertMoney(usdAmount, currency);
  const sym = currency === 'EUR' ? '€' : '$';
  if (val === 0) return `${sym}0.00`;
  if (val < 1) {
    return `${sym}${val.toFixed(4).replace(/(\.\d{2}\d*?)0+$/, '$1')}`;
  }
  return `${sym}${val.toFixed(2)}`;
}

function DeltaPill({
  deltaPct,
  label,
  higherIsBetter = false,
}: {
  deltaPct: number | null;
  label?: string;
  higherIsBetter?: boolean;
}) {
  if (deltaPct === null || !Number.isFinite(deltaPct)) return null;
  const rounded = Math.round(deltaPct * 10) / 10;
  if (Math.abs(rounded) < 0.1) {
    return (
      <span
        className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-mono tabular glass-control text-[var(--ink-tertiary)]"
        title={label ? `Flat vs ${label}` : undefined}
      >
        0% {label ? `vs ${label}` : ''}
      </span>
    );
  }
  const isUp = rounded > 0;
  const isPositiveTone = higherIsBetter ? isUp : !isUp;
  const toneClass = isPositiveTone
    ? 'bg-[var(--accent-teal-soft)] text-[var(--accent-teal)] border-[var(--accent-teal-border)]'
    : 'bg-[var(--accent-amber-soft)] text-[var(--accent-amber)] border-[var(--accent-amber-border)]';
  const sign = isUp ? '+' : '';
  const displayPct = Math.abs(rounded) >= 999 ? `${sign}999%+` : `${sign}${rounded.toFixed(1)}%`;

  return (
    <span
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-mono tabular border whitespace-nowrap ${toneClass}`}
      title={label ? `Change vs ${label}` : undefined}
    >
      <span>{displayPct}</span>
      {label ? <span className="opacity-75">vs {label}</span> : null}
    </span>
  );
}

function findModelRate(
  normalizedModel: string | undefined,
  modelLabel: string,
  pricing: BurnrateSnapshot['pricing'] | undefined
): ModelRate | undefined {
  if (!pricing?.models) return undefined;
  return (
    (normalizedModel ? pricing.models[normalizedModel] : undefined) ||
    Object.values(pricing.models).find((r) => r.label === modelLabel)
  );
}

function resolveDisplayRateAt(
  normalizedModel: string | undefined,
  modelLabel: string,
  pricing: BurnrateSnapshot['pricing'] | undefined,
  refIso: string
): ModelRate | undefined {
  if (!pricing) return undefined;
  const history = pricing.history;
  if (history && history.length > 0 && refIso) {
    const refMs = Date.parse(refIso);
    let activeSnapshot = history[0];
    for (const snap of history) {
      const snapMs = Date.parse(snap.effectiveFrom);
      const isBeforeOrAt =
        !Number.isNaN(refMs) && !Number.isNaN(snapMs)
          ? snapMs <= refMs
          : snap.effectiveFrom <= refIso;
      if (isBeforeOrAt) {
        activeSnapshot = snap;
      } else {
        break;
      }
    }
    const snapModels = activeSnapshot.models;
    let fromSnap =
      (normalizedModel ? snapModels?.[normalizedModel] : undefined) ||
      Object.values(snapModels || {}).find(
        (r) => r.label === modelLabel || r.label.toLowerCase() === modelLabel.toLowerCase()
      );
    if (!fromSnap && normalizedModel) {
      const earliestForModel = history.find((snap) => Boolean(snap.models?.[normalizedModel]));
      fromSnap = earliestForModel?.models?.[normalizedModel];
    }
    if (fromSnap) return fromSnap;
  }
  return findModelRate(normalizedModel, modelLabel, pricing);
}

function getOrchestratorPhysicalFallbackKeys(
  normalizedModel: string | undefined,
  pricing?: BurnrateSnapshot['pricing']
): {
  plannerKey: string;
  plannerFallbackName: string;
  executorKey: string;
  executorFallbackName: string;
} {
  const rate = normalizedModel ? pricing?.models?.[normalizedModel] : undefined;
  const spec = rate?.composite;
  if (spec) {
    return {
      plannerKey: spec.plannerKey,
      plannerFallbackName: pricing?.models?.[spec.plannerKey]?.label || spec.plannerKey,
      executorKey: spec.executorKey,
      executorFallbackName: pricing?.models?.[spec.executorKey]?.label || spec.executorKey,
    };
  }
  const fallbackComposite = Object.values(pricing?.models || {}).find((m) => m.composite)?.composite;
  const plannerKey = fallbackComposite?.plannerKey || '';
  const executorKey = fallbackComposite?.executorKey || '';
  return {
    plannerKey,
    plannerFallbackName: (plannerKey && pricing?.models?.[plannerKey]?.label) || 'Planner',
    executorKey,
    executorFallbackName: (executorKey && pricing?.models?.[executorKey]?.label) || 'Executor',
  };
}

function parseModelDisplayParts(
  label: string,
  normalizedModel?: string,
  provider?: string
): { baseName: string; effort: string | null; dotColor: string } {
  const isOrchestrator = label.startsWith('Orchestrator (');
  const effortMatch = !isOrchestrator
    ? label.match(/^(.*?)\s+\((Max|XHigh|High|Medium|Low|Minimal)\)$/i)
    : null;
  const baseName = effortMatch ? effortMatch[1].trim() : label;
  const effort = effortMatch ? effortMatch[2] : null;
  const probe = (normalizedModel || label).toLowerCase();
  const dotColor = probe.includes('orchestrator')
    ? 'var(--accent-teal)'
    : provider === 'anthropic' || probe.startsWith('claude')
      ? 'var(--tool-claude)'
      : provider === 'openai' || /^(?:gpt|codex|o[3-9](?:$|[^0-9]))/.test(probe)
        ? 'var(--tool-codex)'
        : 'var(--tool-antigravity)';
  return { baseName, effort, dotColor };
}

interface GroupedChatModel {
  groupKey: string;
  baseName: string;
  normalizedModel: string;
  modelLabel: string;
  dotColor: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  costUSD: number;
  cacheSavingsUSD: number;
  variants: Array<{ item: SessionModelItem; effort: string | null }>;
  orchestratorRoles?: OrchestratorBreakdown;
}

function groupChatModelsForDisplay(chatModels: SessionModelItem[]): GroupedChatModel[] {
  const groups = new Map<string, GroupedChatModel>();
  for (const m of chatModels) {
    const parts = parseModelDisplayParts(m.modelLabel, m.normalizedModel);
    const groupKey = m.orchestratorRoles ? m.modelLabel : parts.baseName;
    let entry = groups.get(groupKey);
    if (!entry) {
      entry = {
        groupKey,
        baseName: m.orchestratorRoles ? m.modelLabel : parts.baseName,
        normalizedModel: m.normalizedModel,
        modelLabel: m.modelLabel,
        dotColor: parts.dotColor,
        turns: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        costUSD: 0,
        cacheSavingsUSD: 0,
        variants: [],
        orchestratorRoles: m.orchestratorRoles,
      };
      groups.set(groupKey, entry);
    }
    entry.turns += m.turns;
    entry.inputTokens += m.inputTokens;
    entry.outputTokens += m.outputTokens;
    entry.cacheReadTokens += m.cacheReadTokens;
    entry.totalTokens += m.totalTokens;
    entry.costUSD += m.costUSD;
    entry.cacheSavingsUSD += m.cacheSavingsUSD;
    entry.variants.push({ item: m, effort: parts.effort });
  }

  return Array.from(groups.values())
    .map((g) => {
      g.variants.sort((a, b) => b.item.costUSD - a.item.costUSD || b.item.totalTokens - a.item.totalTokens);
      if (g.variants.length > 0) {
        g.normalizedModel = g.variants[0].item.normalizedModel;
        g.modelLabel = g.variants[0].item.modelLabel;
      }
      return g;
    })
    .sort((a, b) => b.costUSD - a.costUSD || b.totalTokens - a.totalTokens);
}

function CostShareBarCell({
  sharePct,
  barColor,
  muted = false,
}: {
  sharePct: number;
  barColor: string;
  muted?: boolean;
}) {
  const clamped = Math.min(100, Math.max(0, sharePct));
  return (
    <div className="inline-flex items-center justify-end gap-1.5">
      <div className="w-12 h-1.5 rounded-full bg-[var(--track-bg)] overflow-hidden shrink-0">
        <div
          className={`h-full rounded-full ${muted ? 'opacity-75' : ''}`}
          style={{
            width: `${clamped > 0 ? Math.max(4, clamped) : 0}%`,
            backgroundColor: barColor,
          }}
        />
      </div>
      <span className="w-10 text-right tabular-nums text-[var(--ink-tertiary)]">
        {sharePct.toFixed(1)}%
      </span>
    </div>
  );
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
          <AppWindow className="w-3 h-3 shrink-0" />
          Antigravity App
        </span>
      );
    }
    return (
      <span
        className={`inline-flex items-center gap-1 ${pad} rounded-md font-mono font-medium bg-[var(--accent-sky-soft)] text-[var(--tool-antigravity)] border border-[var(--accent-sky-border)] whitespace-nowrap`}
      >
        <Terminal className="w-3 h-3 shrink-0" />
        {surface === 'cli' ? 'Antigravity CLI' : 'Antigravity'}
      </span>
    );
  }
  if (source === 'claude') {
    return (
      <span
        className={`inline-flex items-center gap-1 ${pad} rounded-md font-mono font-medium bg-[var(--accent-violet-soft)] text-[var(--tool-claude)] border border-[var(--accent-violet-border)] whitespace-nowrap`}
      >
        <Sparkles className="w-3 h-3 shrink-0" />
        Claude Code
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-1 ${pad} rounded-md font-mono font-medium bg-[var(--accent-amber-soft)] text-[var(--tool-codex)] border border-[var(--accent-amber-border)] whitespace-nowrap`}
    >
      <Terminal className="w-3 h-3 shrink-0" />
      Codex CLI
    </span>
  );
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

function formatPreciseDateTime(iso: string | undefined): { date: string; time: string } {
  if (!iso) return { date: '—', time: '—' };
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return { date: iso.slice(0, 10), time: '' };
    const date = d.toLocaleDateString('it-IT', { year: 'numeric', month: '2-digit', day: '2-digit' });
    const time = d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    return { date, time };
  } catch {
    return { date: iso.slice(0, 10), time: iso.slice(11, 19) };
  }
}

function toLocalDateTimeInput(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function getQuickRestoreLocalInput(preset: 'today' | '7d' | '30d' | 'month'): string {
  const now = new Date();
  if (preset === 'today') {
    return toLocalDateTimeInput(new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0));
  }
  if (preset === '7d') {
    return toLocalDateTimeInput(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7, 0, 0, 0, 0));
  }
  if (preset === '30d') {
    return toLocalDateTimeInput(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30, 0, 0, 0, 0));
  }
  return toLocalDateTimeInput(new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0));
}

function isPromoActive(rate: ModelRate | undefined, targetDate?: string | number): boolean {
  if (!rate || !rate.isPromo) return false;
  const now = targetDate ? new Date(targetDate).getTime() : Date.now();
  if (Number.isNaN(now)) return false;
  const start = rate.promoStart ? new Date(rate.promoStart).getTime() : null;
  const end = rate.promoEnd ? new Date(rate.promoEnd).getTime() : null;
  if (start !== null && !Number.isNaN(start) && now < start) return false;
  if (end !== null && !Number.isNaN(end) && now > end) return false;
  return true;
}

const MODEL_COLORS = ['#0d9488', '#0284c7', '#7c3aed', '#ea580c', '#d97706', '#2563eb'];

const SORT_OPTIONS: Array<{ value: WorkspaceSortField; label: string }> = [
  { value: 'lastActiveAt', label: 'Last Modified' },
  { value: 'startedAt', label: 'Created' },
  { value: 'totalTokens', label: 'Total Tokens' },
  { value: 'costUSD', label: 'API Cost' },
  { value: 'turns', label: 'Turns' },
  { value: 'ioTokens', label: 'Input / Output' },
  { value: 'cacheReadTokens', label: 'Cache Read' },
  { value: 'cacheSavingsUSD', label: 'Cache Saved' },
  { value: 'chats', label: 'Chats' },
  { value: 'workspaceName', label: 'Workspace' },
  { value: 'primaryModelLabel', label: 'Model' },
  { value: 'tool', label: 'Tool' },
];

const TEXT_SORT_FIELDS: ReadonlySet<WorkspaceSortField> = new Set([
  'workspaceName',
  'primaryModelLabel',
  'tool',
]);

interface FilterDropdownOption<T extends string> {
  value: T;
  label: string;
}

function FilterDropdown<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  title,
  prefixLabel,
  attachedLeft = false,
  maxWidthClass = 'max-w-[180px]',
  menuAlign = 'right',
}: {
  value: T;
  options: Array<FilterDropdownOption<T>>;
  onChange: (next: T) => void;
  ariaLabel: string;
  title: string;
  prefixLabel?: string;
  attachedLeft?: boolean;
  maxWidthClass?: string;
  menuAlign?: 'left' | 'right';
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const selectedLabel = options.find((opt) => opt.value === value)?.label ?? value;

  return (
    <div ref={containerRef} className={`relative ${attachedLeft ? 'h-full' : 'shrink-0'}`}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={title}
        className={
          attachedLeft
            ? `h-full px-2.5 flex items-center gap-1.5 text-xs font-mono text-[var(--ink-primary)] hover:bg-[var(--table-hover)] rounded-l-lg transition-colors cursor-pointer select-none ${maxWidthClass}`
            : `h-8 px-2.5 rounded-lg glass-control ${
                open ? 'border-[var(--accent-teal)]' : 'hover:border-[var(--border-strong)]'
              } flex items-center gap-1.5 text-xs font-mono text-[var(--ink-primary)] transition-colors cursor-pointer select-none ${maxWidthClass}`
        }
      >
        <span className="truncate">
          {prefixLabel ? <span className="text-[var(--ink-tertiary)]">{prefixLabel} </span> : null}
          <span>{selectedLabel}</span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180 text-[var(--accent-teal)]' : 'text-[var(--ink-tertiary)]'
          }`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className={`absolute top-full ${
            menuAlign === 'left' ? 'left-0' : 'right-0'
          } mt-1.5 z-40 min-w-[205px] max-h-72 overflow-y-auto rounded-xl glass-popover p-1 space-y-0.5 animate-burn-expand`}
        >
          {options.map((opt) => {
            const isSelected = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`w-full px-2.5 py-1.5 rounded-lg text-left text-xs font-mono flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-[var(--accent-teal-soft)] text-[var(--accent-teal)] border border-[var(--accent-teal-border)] font-medium'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--table-hover)] hover:text-[var(--ink-primary)] border border-transparent'
                }`}
              >
                <span className="truncate">{opt.label}</span>
                {isSelected && <Check className="w-3.5 h-3.5 text-[var(--accent-teal)] shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function parseCurrency(raw?: string | null): Currency | undefined {
  const upper = raw?.toUpperCase();
  return upper === 'EUR' || upper === 'USD' ? upper : undefined;
}

function parseToolFilter(raw?: string | null): ToolFilter | undefined {
  const lower = raw?.toLowerCase();
  return lower === 'all' || lower === 'antigravity' || lower === 'claude' || lower === 'codex'
    ? lower
    : undefined;
}

const DASHBOARD_TIME_RANGES = ['month', '24h', '7d', 'all'] as const;
const TIME_RANGE_STORAGE_KEY = 'burnrate_time_range_v2';

function parseTimeRange(raw?: string | null): TimeRange | undefined {
  const lower = raw?.trim().toLowerCase();
  return lower === 'month' || lower === '24h' || lower === '7d' || lower === '30d' || lower === 'all'
    ? lower
    : undefined;
}

function clearUrlOverrideParam(key: 'currency' | 'tool' | 'range' | 'month') {
  if (typeof window === 'undefined' || !window.location.search) return;
  const params = new URLSearchParams(window.location.search);
  if (!params.has(key)) return;
  params.delete(key);
  const qs = params.toString();
  const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
  window.history.replaceState(null, '', nextUrl);
}

function readUrlLaunchOverrides(): {
  currency?: Currency;
  toolFilter?: ToolFilter;
  timeRange?: TimeRange;
  monthKey?: string;
} {
  if (typeof window === 'undefined') return {};
  const params = new URLSearchParams(window.location.search);
  const rawRange = params.get('range')?.trim();
  const rawMonth = params.get('month')?.trim();
  const rangeIsMonth = Boolean(rawRange && isValidMonthKey(rawRange));
  const monthKey =
    rawMonth && isValidMonthKey(rawMonth)
      ? rawMonth
      : rangeIsMonth
        ? rawRange
        : undefined;
  return {
    currency: parseCurrency(params.get('currency')),
    toolFilter: parseToolFilter(params.get('tool')),
    timeRange: rangeIsMonth ? 'month' : parseTimeRange(rawRange),
    monthKey,
  };
}

export default function App() {
  const urlOverrides = useMemo(() => readUrlLaunchOverrides(), []);
  const userTouchedCurrencyRef = useRef<boolean>(false);
  const userTouchedToolRef = useRef<boolean>(false);
  const userTouchedRangeRef = useRef<boolean>(false);

  const [snapshot, setSnapshot] = useState<BurnrateSnapshot | null>(null);
  const [sseConnected, setSseConnected] = useState<boolean>(false);
  const [lastSyncTime, setLastSyncTime] = useState<string>('');
  const [lastChangedFile, setLastChangedFile] = useState<string | null>(null);
  const [isRescanning, setIsRescanning] = useState<boolean>(false);

  const [toolFilter, setToolFilter] = useState<ToolFilter>(
    () => urlOverrides.toolFilter || parseToolFilter(localStorage.getItem('burnrate_tool_filter')) || 'all'
  );
  const [timeRange, setTimeRange] = useState<TimeRange>(
    () => urlOverrides.timeRange || parseTimeRange(localStorage.getItem(TIME_RANGE_STORAGE_KEY)) || 'month'
  );
  const [selectedMonth, setSelectedMonth] = useState<string>(
    () => urlOverrides.monthKey || getCurrentMonthKey()
  );
  const [dailyChartMetric, setDailyChartMetric] = useState<'cost' | 'tokens'>('cost');
  const [isMonthMenuOpen, setIsMonthMenuOpen] = useState<boolean>(false);
  const monthMenuRef = useRef<HTMLDivElement | null>(null);
  const [currency, setCurrency] = useState<Currency>(
    () => urlOverrides.currency || parseCurrency(localStorage.getItem('burnrate_currency')) || 'USD'
  );
  const [searchQuery, setSearchQuery] = useState<string>('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [tableModelFilter, setTableModelFilter] = useState<string>('all');

  useEffect(() => {
    if (!isMonthMenuOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (monthMenuRef.current && !monthMenuRef.current.contains(e.target as Node)) {
        setIsMonthMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsMonthMenuOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isMonthMenuOpen]);

  useEffect(() => {
    const syncColorScheme = (e: StorageEvent) => {
      if (e.key !== 'color-scheme') return;
      const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
      if (!meta) return;
      meta.content = e.newValue === 'light' || e.newValue === 'dark' ? e.newValue : 'light dark';
    };
    window.addEventListener('storage', syncColorScheme);
    return () => window.removeEventListener('storage', syncColorScheme);
  }, []);

  const toggleColorScheme = () => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (!meta) return;
    let stored: string | null = null;
    try {
      stored = localStorage.getItem('color-scheme');
    } catch {
      stored = null;
    }
    const systemScheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    const renderedScheme = stored === 'light' || stored === 'dark' ? stored : systemScheme;
    const targetScheme = renderedScheme === 'dark' ? 'light' : 'dark';
    const nextValue = targetScheme === systemScheme ? 'light dark' : targetScheme;
    meta.content = nextValue;
    try {
      if (nextValue === 'light dark') {
        localStorage.removeItem('color-scheme');
      } else {
        localStorage.setItem('color-scheme', nextValue);
      }
    } catch {
      // ignore storage quota/privacy restrictions
    }
  };
  const [activePage, setActivePage] = useState<DashboardPage>(readInitialDashboardPage);
  const [hasSwitchedPage, setHasSwitchedPage] = useState<boolean>(false);
  const activePageRef = useRef<DashboardPage>(activePage);
  activePageRef.current = activePage;
  const [sortBy, setSortBy] = useState<WorkspaceSortField>('lastActiveAt');

  const transitionToPage = (nextPage: DashboardPage) => {
    const prevPage = activePageRef.current;
    if (nextPage === prevPage) return;
    setHasSwitchedPage(true);
    setActivePage(nextPage);
    try {
      window.scrollTo({ top: 0, behavior: 'auto' });
    } catch {
    }
  };

  useEffect(() => {
    const syncPageFromUrl = () => {
      transitionToPage(readInitialDashboardPage());
    };
    window.addEventListener('hashchange', syncPageFromUrl);
    window.addEventListener('popstate', syncPageFromUrl);
    return () => {
      window.removeEventListener('hashchange', syncPageFromUrl);
      window.removeEventListener('popstate', syncPageFromUrl);
    };
  }, []);

  const navigateToPage = (nextPage: DashboardPage, e?: React.MouseEvent<HTMLAnchorElement>) => {
    if (e) e.preventDefault();
    if (nextPage === activePageRef.current) return;
    try {
      const targetHash = nextPage === 'context' ? '#context' : '';
      if (window.location.hash !== targetHash) {
        const nextUrl = `${window.location.pathname}${window.location.search}${targetHash}`;
        window.history.pushState(null, '', nextUrl);
      }
    } catch {
    }
    transitionToPage(nextPage);
  };
  const [sortDir, setSortDir] = useState<SortDirection>('desc');
  const [expandedWorkspaces, setExpandedWorkspaces] = useState<Set<string>>(new Set());
  const [expandedChats, setExpandedChats] = useState<Set<string>>(new Set());
  const [expandedBtwRows, setExpandedBtwRows] = useState<Set<string>>(new Set());
  const [toggledChatModelGroups, setToggledChatModelGroups] = useState<Set<string>>(new Set());
  const [isModelUsageExpanded, setIsModelUsageExpanded] = useState<boolean>(() => {
    return localStorage.getItem('burnrate_models_expanded') === 'true';
  });
  const [isDeletedModalOpen, setIsDeletedModalOpen] = useState<boolean>(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);
  const [isBannerRestoreOpen, setIsBannerRestoreOpen] = useState<boolean>(false);
  const [bannerRestoreDate, setBannerRestoreDate] = useState<string>('');
  const [bannerRestoreTarget, setBannerRestoreTarget] = useState<'all' | ToolSource>('all');
  const [dismissingLegacyKeys, setDismissingLegacyKeys] = useState<Set<string>>(new Set());
  const [isClearingLegacyBulk, setIsClearingLegacyBulk] = useState<boolean>(false);
  const [isRestoringLegacy, setIsRestoringLegacy] = useState<boolean>(false);
  const [hideLegacyDeleted, setHideLegacyDeleted] = useState<boolean>(() => {
    try {
      return localStorage.getItem('burnrate_hide_legacy_deleted') === 'true';
    } catch {
      return false;
    }
  });

  const toggleHideLegacyDeleted = () => {
    setHideLegacyDeleted((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('burnrate_hide_legacy_deleted', String(next));
      } catch {
        // ignore storage quota/privacy restrictions
      }
      return next;
    });
  };

  const handleSortField = (field: WorkspaceSortField) => {
    if (sortBy === field) {
      setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(field);
      setSortDir(TEXT_SORT_FIELDS.has(field) ? 'asc' : 'desc');
    }
  };

  const resetTableFilters = () => {
    setTableModelFilter('all');
    setSearchQuery('');
  };

  const toggleModelUsageExpanded = () => {
    setIsModelUsageExpanded((prev) => {
      const next = !prev;
      localStorage.setItem('burnrate_models_expanded', String(next));
      return next;
    });
  };

  const toggleSetKey = (
    setter: React.Dispatch<React.SetStateAction<Set<string>>>,
    key: string
  ) => {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const toggleCurrency = (next: Currency) => {
    userTouchedCurrencyRef.current = true;
    setCurrency(next);
    localStorage.setItem('burnrate_currency', next);
    clearUrlOverrideParam('currency');
  };
  const selectToolFilter = (next: ToolFilter) => {
    userTouchedToolRef.current = true;
    setToolFilter(next);
    localStorage.setItem('burnrate_tool_filter', next);
    clearUrlOverrideParam('tool');
  };
  const selectTimeRange = (next: TimeRange) => {
    userTouchedRangeRef.current = true;
    if (next === 'month' && timeRange === 'month') {
      setSelectedMonth(getCurrentMonthKey());
    }
    setTimeRange(next);
    localStorage.setItem(TIME_RANGE_STORAGE_KEY, next);
    setIsMonthMenuOpen(false);
    clearUrlOverrideParam('range');
    clearUrlOverrideParam('month');
  };
  const selectMonthKey = (nextMonth: string) => {
    if (!isValidMonthKey(nextMonth)) return;
    userTouchedRangeRef.current = true;
    setSelectedMonth(nextMonth);
    setTimeRange('month');
    localStorage.setItem(TIME_RANGE_STORAGE_KEY, 'month');
    setIsMonthMenuOpen(false);
    clearUrlOverrideParam('range');
    clearUrlOverrideParam('month');
  };
  const userSettings: UserSettings = useMemo(() => {
    const raw = snapshot?.settings;
    if (!raw) return FALLBACK_SETTINGS;
    return {
      ...FALLBACK_SETTINGS,
      ...raw,
      subscriptions: {
        ...FALLBACK_SETTINGS.subscriptions,
        ...(raw.subscriptions || {}),
      },
      layout: raw.layout || FALLBACK_SETTINGS.layout,
      trackingStartAt: {
        ...FALLBACK_SETTINGS.trackingStartAt,
        ...(raw.trackingStartAt || {}),
      },
    };
  }, [snapshot?.settings]);
  const currencySymbol = currency === 'EUR' ? '€' : '$';
  const rateMultiplier = currency === 'EUR' ? EUR_RATE : 1;
  const taxLabel = getTaxLabel(currency);

  const sectionOrder = userSettings.layout?.order?.length
    ? userSettings.layout.order
    : DEFAULT_SECTION_ORDER;
  const hiddenSections = useMemo(
    () => new Set<DashboardSectionId>(userSettings.layout?.hidden || []),
    [userSettings.layout?.hidden]
  );
  const getSectionOrderIndex = (id: DashboardSectionId): number => {
    const idx = sectionOrder.indexOf(id);
    return idx >= 0 ? idx : DEFAULT_SECTION_ORDER.indexOf(id);
  };
  const visibleSectionCount = DEFAULT_SECTION_ORDER.filter((id) => !hiddenSections.has(id)).length;

  const dashHeaderInnerRef = useRef<HTMLDivElement | null>(null);
  const toolGroupRef = useRef<HTMLDivElement | null>(null);
  const toolBtnRefs = useRef<Record<ToolFilter, HTMLButtonElement | null>>({
    all: null,
    antigravity: null,
    claude: null,
    codex: null,
  });
  const [toolPill, setToolPill] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  const hasSnapshot = Boolean(snapshot);
  useLayoutEffect(() => {
    if (!hasSnapshot) return;
    const ua = navigator.userAgent;
    const isIOS =
      /iP(?:hone|ad|od)/i.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let scaleRaf = 0;
    const applyScrollScale = () => {
      scaleRaf = 0;
      const innerEl = dashHeaderInnerRef.current;
      if (!innerEl) return;
      if (isIOS || reducedMotion.matches) {
        innerEl.style.transform = '';
        return;
      }
      const p = Math.min(1, Math.max(0, window.scrollY / 100));
      if (p <= 0) {
        innerEl.style.transform = '';
      } else {
        const ty = (-3 * p).toFixed(2);
        const sc = (1 - 0.012 * p).toFixed(4);
        innerEl.style.transform = `translateY(${ty}px) scale(${sc})`;
      }
    };
    const onScroll = () => {
      if (!scaleRaf) scaleRaf = requestAnimationFrame(applyScrollScale);
    };
    applyScrollScale();
    window.addEventListener('scroll', onScroll, { passive: true });
    reducedMotion.addEventListener?.('change', applyScrollScale);
    return () => {
      cancelAnimationFrame(scaleRaf);
      window.removeEventListener('scroll', onScroll);
      reducedMotion.removeEventListener?.('change', applyScrollScale);
      if (dashHeaderInnerRef.current) dashHeaderInnerRef.current.style.transform = '';
    };
  }, [hasSnapshot]);

  useLayoutEffect(() => {
    const innerEl = dashHeaderInnerRef.current;
    if (!innerEl) return;

    let rafId = 0;
    let lastClientWidth = -1;
    let lastViewportWidth = -1;

    const measureHeaderLayout = (force = false) => {
      const curWidth = innerEl.clientWidth;
      const curViewport = window.innerWidth;
      if (curWidth <= 0) return;
      const isCurrentlyWide = innerEl.classList.contains('is-wide');
      const crossedResponsiveFontStep =
        lastViewportWidth >= 0 &&
        ((lastViewportWidth >= 1280) !== (curViewport >= 1280) ||
          (lastViewportWidth >= 1536) !== (curViewport >= 1536));

      if (!force && !isCurrentlyWide && curWidth <= lastClientWidth && !crossedResponsiveFontStep) {
        lastClientWidth = curWidth;
        lastViewportWidth = curViewport;
        return;
      }

      innerEl.classList.add('is-measuring');
      innerEl.classList.add('is-wide');
      const innerRect = innerEl.getBoundingClientRect();
      const padRight = parseFloat(getComputedStyle(innerEl).paddingRight) || 0;
      const actionsEl = innerEl.querySelector('.dash-header-actions');
      const actionsRight = actionsEl ? actionsEl.getBoundingClientRect().right : innerRect.right - padRight;
      const fits =
        innerEl.scrollWidth <= innerEl.clientWidth &&
        actionsRight <= innerRect.right - padRight + 1;

      innerEl.classList.toggle('is-wide', fits);
      lastClientWidth = innerEl.clientWidth;
      lastViewportWidth = curViewport;

      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        innerEl.classList.remove('is-measuring');
      });
    };

    measureHeaderLayout(true);

    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => measureHeaderLayout(false))
        : null;
    if (ro) ro.observe(innerEl);
    const onResize = () => measureHeaderLayout(false);
    window.addEventListener('resize', onResize);
    document.fonts?.ready.then(() => measureHeaderLayout(true)).catch(() => {});

    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', onResize);
      innerEl.classList.remove('is-measuring');
    };
  }, [hasSnapshot, activePage]);

  useLayoutEffect(() => {
    let rafId = 0;
    const updatePill = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const btn = toolBtnRefs.current[toolFilter];
        if (!btn) return;
        const nextLeft = btn.offsetLeft;
        const nextWidth = btn.offsetWidth;
        setToolPill((prev) =>
          prev.ready && prev.left === nextLeft && prev.width === nextWidth
            ? prev
            : { left: nextLeft, width: nextWidth, ready: true }
        );
      });
    };
    updatePill();

    const groupEl = toolGroupRef.current;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updatePill) : null;
    if (ro && groupEl) {
      ro.observe(groupEl);
      for (const el of Object.values(toolBtnRefs.current)) {
        if (el) ro.observe(el);
      }
    }
    window.addEventListener('resize', updatePill);
    document.fonts?.ready.then(updatePill).catch(() => {});

    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', updatePill);
    };
  }, [toolFilter, snapshot !== null]);

  useEffect(() => {
    fetch('/api/defaults')
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          defaults: {
            currency?: Currency;
            toolFilter?: ToolFilter;
            timeRange?: TimeRange;
            monthKey?: string;
          } | null
        ) => {
          if (!defaults) return;
          const defaultsSig = JSON.stringify(defaults);
          if (sessionStorage.getItem('burnrate_applied_defaults') === defaultsSig) return;
          sessionStorage.setItem('burnrate_applied_defaults', defaultsSig);

          if (!urlOverrides.currency && !userTouchedCurrencyRef.current && defaults.currency) {
            setCurrency(defaults.currency);
            localStorage.setItem('burnrate_currency', defaults.currency);
          }
          if (!urlOverrides.toolFilter && !userTouchedToolRef.current && defaults.toolFilter) {
            setToolFilter(defaults.toolFilter);
            localStorage.setItem('burnrate_tool_filter', defaults.toolFilter);
          }
          if (!urlOverrides.timeRange && !userTouchedRangeRef.current && defaults.timeRange) {
            setTimeRange(defaults.timeRange);
            localStorage.setItem(TIME_RANGE_STORAGE_KEY, defaults.timeRange);
          }
          if (
            !urlOverrides.monthKey &&
            !userTouchedRangeRef.current &&
            defaults.monthKey &&
            isValidMonthKey(defaults.monthKey)
          ) {
            setSelectedMonth(defaults.monthKey);
          }
        }
      )
      .catch(() => {});

    fetch('/api/stats')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: BurnrateSnapshot | null) => {
        if (!data) return;
        setSnapshot(data);
        setLastSyncTime(new Date().toLocaleTimeString());
      })
      .catch(() => {});

    const es = new EventSource('/api/events?skipInit=1');

    es.onopen = () => {
      setSseConnected(true);
    };

    const handlePayload = (event: MessageEvent) => {
      try {
        const parsed = JSON.parse(event.data);
        if (parsed.snapshot) {
          setSnapshot(parsed.snapshot);
          setLastSyncTime(new Date().toLocaleTimeString());
          if (parsed.changedPath) {
            setLastChangedFile(parsed.changedPath);
          }
        }
      } catch {
        // ignore malformed event
      }
    };

    es.addEventListener('init', handlePayload);
    es.addEventListener('update', handlePayload);

    es.onerror = () => {
      setSseConnected(false);
    };

      return () => {
      es.close();
    };
  }, []);

  const triggerManualRescan = async () => {
    setIsRescanning(true);
    try {
      const res = await fetch('/api/rescan', {
        method: 'POST',
        headers: { 'X-Burnrate-Client': '1' },
      });
      const data = await res.json();
      setSnapshot(data);
      setLastSyncTime(new Date().toLocaleTimeString());
    } finally {
      setTimeout(() => setIsRescanning(false), 300);
    }
  };

  const saveSettings = async (next: UserSettings) => {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Burnrate-Client': '1' },
      body: JSON.stringify(next),
    });
    if (res.ok) {
      const data = (await res.json()) as { snapshot?: BurnrateSnapshot };
      if (data.snapshot) {
        setSnapshot(data.snapshot);
        setLastSyncTime(new Date().toLocaleTimeString());
      }
    }
  };

  const toggleIncludeDeletedInTotals = () => {
    void saveSettings({
      ...userSettings,
      includeDeletedInTotals: !userSettings.includeDeletedInTotals,
    });
  };

  const restoreDismissedLegacy = async () => {
    setIsRestoringLegacy(true);
    try {
      const res = await fetch('/api/deleted-legacy/restore', {
        method: 'POST',
        headers: { 'X-Burnrate-Client': '1' },
      });
      if (res.ok) {
        const data = (await res.json()) as { snapshot?: BurnrateSnapshot };
        if (data.snapshot) {
          setSnapshot(data.snapshot);
          setLastSyncTime(new Date().toLocaleTimeString());
        }
      }
    } catch {
      // ignore network failure
    } finally {
      setIsRestoringLegacy(false);
    }
  };

  const analytics = useMemo(() => {
    if (!snapshot) return null;

    const nowMs = Date.now();
    const currentMonthKey = getCurrentMonthKey(nowMs);
    const effectiveMonthKey = isValidMonthKey(selectedMonth) ? selectedMonth : currentMonthKey;
    const includeDeleted = userSettings.includeDeletedInTotals;
    const trackingStartAt = userSettings.trackingStartAt;
    const activeFilteredSessions: SessionStats[] = filterSessions(snapshot.sessions, {
      toolFilter,
      timeRange,
      monthKey: effectiveMonthKey,
      now: nowMs,
      trackingStartAt,
    });
    const deletedFilteredSessions: SessionStats[] = filterSessions(snapshot.deletedSessions || [], {
      toolFilter,
      timeRange,
      monthKey: effectiveMonthKey,
      now: nowMs,
      trackingStartAt,
    }).sort((a, b) => {
      const aKey = a.deletedAt || a.lastActiveAt || '';
      const bKey = b.deletedAt || b.lastActiveAt || '';
      return bKey > aKey ? 1 : -1;
    });
    const trackedDeletedSessions = deletedFilteredSessions.filter((s) => !s.untrackedHistory);
    const legacyDeletedCount = deletedFilteredSessions.length - trackedDeletedSessions.length;
    const allFilteredSessions: SessionStats[] = includeDeleted
      ? [...activeFilteredSessions, ...trackedDeletedSessions]
      : [...activeFilteredSessions];

    const allDeletedSessions: SessionStats[] = filterSessions(snapshot.deletedSessions || [], {
      toolFilter,
      timeRange: 'all',
      trackingStartAt,
    }).sort(
      (a, b) => {
        const aKey = a.deletedAt || a.lastActiveAt || '';
        const bKey = b.deletedAt || b.lastActiveAt || '';
        return bKey > aKey ? 1 : -1;
      }
    );
    const allTrackedDeletedSessions = allDeletedSessions.filter((s) => !s.untrackedHistory);
    const allLegacyDeletedCount = allDeletedSessions.length - allTrackedDeletedSessions.length;
    let allDeletedCostUSD = 0;
    let allDeletedTokens = 0;
    let allDeletedCacheSavingsUSD = 0;
    for (const d of allTrackedDeletedSessions) {
      allDeletedCostUSD += d.costUSD;
      allDeletedTokens += d.totalTokens;
      allDeletedCacheSavingsUSD += d.cacheSavingsUSD;
    }

    let totalCostUSD = 0;
    let totalCacheSavingsUSD = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalCacheReadTokens = 0;
    let totalCacheWriteTokens = 0;
    let totalTokens = 0;
    let totalTurns = 0;

    let deletedCostUSD = 0;
    let deletedTokens = 0;
    let deletedCacheSavingsUSD = 0;
    for (const d of trackedDeletedSessions) {
      deletedCostUSD += d.costUSD;
      deletedTokens += d.totalTokens;
      deletedCacheSavingsUSD += d.cacheSavingsUSD;
    }

    let antigravityCost = 0;
    let claudeCost = 0;
    let codexCost = 0;

    const dailyMap = new Map<
      string,
      {
        date: string;
        antigravityUSD: number;
        claudeUSD: number;
        codexUSD: number;
        totalUSD: number;
        antigravityTokens: number;
        claudeTokens: number;
        codexTokens: number;
        tokens: number;
      }
    >();
    const monthBounds = timeRange === 'month' ? getMonthWindowBounds(effectiveMonthKey) : null;
    const periodRefIso = new Date(
      monthBounds ? Math.min(nowMs, monthBounds.endMs - 1) : nowMs
    ).toISOString();
    if (monthBounds && allFilteredSessions.length > 0) {
      const maxDay =
        effectiveMonthKey === currentMonthKey
          ? Math.min(monthBounds.daysInMonth, new Date(nowMs).getDate())
          : monthBounds.daysInMonth;
      for (let day = 1; day <= maxDay; day++) {
        const seedDayKey = `${effectiveMonthKey}-${String(day).padStart(2, '0')}`;
        dailyMap.set(seedDayKey, {
          date: seedDayKey,
          antigravityUSD: 0,
          claudeUSD: 0,
          codexUSD: 0,
          totalUSD: 0,
          antigravityTokens: 0,
          claudeTokens: 0,
          codexTokens: 0,
          tokens: 0,
        });
      }
    }
    const modelMap = new Map<
      string,
      {
        model: string;
        normalizedModel?: string;
        costUSD: number;
        tokens: number;
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens: number;
        turns: number;
        longContextTurns: number;
        source: ToolSource;
        rate?: ModelRate;
        orchestratorRoles?: OrchestratorBreakdown;
        plannerRate?: ModelRate;
        executorRate?: ModelRate;
      }
    >();
    const activeModelCostMap = new Map<string, number>();
    const workspaceSet = new Set<string>();

    for (const session of activeFilteredSessions) {
      workspaceSet.add(normalizeWorkspaceKey(session.workspace));
      for (const t of session.turnHistory) {
        const displayModel = getTurnDisplayModel(t);
        activeModelCostMap.set(displayModel, (activeModelCostMap.get(displayModel) || 0) + t.costUSD);
      }
    }

    for (const session of allFilteredSessions) {
      totalCostUSD += session.costUSD;
      totalCacheSavingsUSD += session.cacheSavingsUSD;
      totalInputTokens += session.inputTokens;
      totalOutputTokens += session.outputTokens;
      totalCacheReadTokens += session.cacheReadTokens;
      totalCacheWriteTokens += session.cacheWriteTokens;
      totalTokens += session.totalTokens;
      totalTurns += session.turns;

      if (session.source === 'antigravity') antigravityCost += session.costUSD;
      else if (session.source === 'claude') claudeCost += session.costUSD;
      else codexCost += session.costUSD;

      for (const t of session.turnHistory) {
        const dayKey = toLocalDayKey(t.timestamp || session.lastActiveAt);
        const dayEntry = dailyMap.get(dayKey) || {
          date: dayKey,
          antigravityUSD: 0,
          claudeUSD: 0,
          codexUSD: 0,
          totalUSD: 0,
          antigravityTokens: 0,
          claudeTokens: 0,
          codexTokens: 0,
          tokens: 0,
        };
        if (session.source === 'antigravity') {
          dayEntry.antigravityUSD += t.costUSD;
          dayEntry.antigravityTokens += t.totalTokens;
        } else if (session.source === 'claude') {
          dayEntry.claudeUSD += t.costUSD;
          dayEntry.claudeTokens += t.totalTokens;
        } else {
          dayEntry.codexUSD += t.costUSD;
          dayEntry.codexTokens += t.totalTokens;
        }
        dayEntry.totalUSD += t.costUSD;
        dayEntry.tokens += t.totalTokens;
        dailyMap.set(dayKey, dayEntry);

        const displayModel = getTurnDisplayModel(t);
        const displayModelKey = getTurnDisplayModelKey(t);
        const physicalRate = resolveDisplayRateAt(
          t.normalizedModel,
          t.modelLabel || t.model,
          snapshot.pricing,
          periodRefIso
        );

        let modEntry = modelMap.get(displayModel);
        if (!modEntry) {
          const matchedRate =
            resolveDisplayRateAt(displayModelKey, displayModel, snapshot.pricing, periodRefIso) ||
            physicalRate;
          modEntry = {
            model: displayModel,
            normalizedModel: displayModelKey,
            costUSD: 0,
            tokens: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            turns: 0,
            longContextTurns: 0,
            source: session.source,
            rate: matchedRate,
          };
          modelMap.set(displayModel, modEntry);
        }
        modEntry.costUSD += t.costUSD;
        modEntry.tokens += t.totalTokens;
        modEntry.inputTokens += t.inputTokens;
        modEntry.outputTokens += t.outputTokens;
        modEntry.cacheReadTokens += t.cacheReadTokens;
        modEntry.turns += 1;
        if (!modEntry.rate && displayModelKey && snapshot.pricing?.models?.[displayModelKey]) {
          modEntry.rate = snapshot.pricing.models[displayModelKey];
        }
        if (t.orchestratorRole === 'planner' || t.orchestratorRole === 'executor') {
          if (!modEntry.orchestratorRoles) {
            modEntry.orchestratorRoles = createEmptyOrchestratorBreakdown();
          }
          accumulateOrchestratorRole(modEntry.orchestratorRoles, t);
          if (t.orchestratorRole === 'planner' && physicalRate && !modEntry.plannerRate) {
            modEntry.plannerRate = physicalRate;
          } else if (t.orchestratorRole === 'executor' && physicalRate && !modEntry.executorRate) {
            modEntry.executorRate = physicalRate;
          }
        }
        const lcThreshold = (physicalRate || modEntry.rate)?.longContext?.thresholdTokens;
        if (
          lcThreshold &&
          lcThreshold > 0 &&
          t.inputTokens + t.cacheReadTokens + t.cacheWriteTokens > lcThreshold
        ) {
          modEntry.longContextTurns += 1;
        }
      }
    }

    const timelineData = Array.from(dailyMap.values())
      .sort((a, b) => (a.date > b.date ? 1 : -1))
      .map((d) => ({
        ...d,
        antigravityUSD: Number(d.antigravityUSD.toFixed(3)),
        claudeUSD: Number(d.claudeUSD.toFixed(3)),
        codexUSD: Number(d.codexUSD.toFixed(3)),
        totalUSD: Number(d.totalUSD.toFixed(3)),
      }));
    const activeDaysInPeriod = timelineData.filter((d) => d.totalUSD > 0 || d.tokens > 0).length;

    const modelData = Array.from(modelMap.values())
      .sort((a, b) => b.costUSD - a.costUSD)
      .map((m) => ({
        ...m,
        costUSD: Number(m.costUSD.toFixed(2)),
      }));

    const availableModels = Array.from(activeModelCostMap.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([model]) => model);

    const promptPool = totalInputTokens + totalCacheReadTokens;
    const cacheHitRate = promptPool > 0 ? (totalCacheReadTokens / promptPool) * 100 : 0;

    const prevBounds = getPreviousWindowBounds(timeRange, nowMs, effectiveMonthKey);
    let deltas: {
      label: string;
      costPct: number | null;
      tokensPct: number | null;
      savingsPct: number | null;
      turnsPct: number | null;
    } | null = null;

    const fullTrackedPool: SessionStats[] = includeDeleted
      ? [...snapshot.sessions, ...(snapshot.deletedSessions || []).filter((s) => !s.untrackedHistory)]
      : [...snapshot.sessions];

    if (prevBounds) {
      const prevSessions = filterSessionsInWindow(fullTrackedPool, {
        toolFilter,
        startMs: prevBounds.startMs,
        endMs: prevBounds.endMs,
        trackingStartAt,
      });
      const prevCost = prevSessions.reduce((a, s) => a + s.costUSD, 0);
      const prevTokens = prevSessions.reduce((a, s) => a + s.totalTokens, 0);
      const prevSavings = prevSessions.reduce((a, s) => a + s.cacheSavingsUSD, 0);
      const prevTurns = prevSessions.reduce((a, s) => a + s.turns, 0);
      const pct = (cur: number, prev: number): number | null => {
        if (prev <= 0) return null;
        return ((cur - prev) / prev) * 100;
      };
      deltas = {
        label: prevBounds.label,
        costPct: pct(totalCostUSD, prevCost),
        tokensPct: pct(totalTokens, prevTokens),
        savingsPct: pct(totalCacheSavingsUSD, prevSavings),
        turnsPct: pct(totalTurns, prevTurns),
      };
    }

    const toolScopedAllTime = filterSessions(fullTrackedPool, {
      toolFilter,
      timeRange: 'all',
      trackingStartAt,
    });
    const tableAllTimeModelCostMap = new Map<string, number>();
    const allTimeSubagentsByChatKey = new Map<string, SessionSubagentItem[]>();
    for (const session of filterSessions(snapshot.sessions, {
      toolFilter,
      timeRange: 'all',
      trackingStartAt,
    })) {
      const subBreakdown = getSessionSubagentBreakdown(session.turnHistory);
      if (subBreakdown.subagents.length > 0) {
        allTimeSubagentsByChatKey.set(
          `${session.source}:${session.sessionId}`,
          subBreakdown.subagents
        );
      }
      for (const t of session.turnHistory) {
        const displayModel = getTurnDisplayModel(t);
        tableAllTimeModelCostMap.set(
          displayModel,
          (tableAllTimeModelCostMap.get(displayModel) || 0) + t.costUSD
        );
      }
    }
    const tableAvailableModels = Array.from(tableAllTimeModelCostMap.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([model]) => model);
    const monthlyHistory = computeMonthlyHistorySummaries(toolScopedAllTime, nowMs);
    const projection = computeMonthlyProjection(toolScopedAllTime, nowMs);
    const heatmapDays = computeDailyHeatmap(toolScopedAllTime, 13, nowMs);
    const topWorkspaces = computeTopWorkspaces(allFilteredSessions, 7);

    const subs = userSettings.subscriptions;
    const referenceSubUSD =
      toolFilter === 'all'
        ? subs.antigravity + subs.claude + subs.codex
        : subs[toolFilter];

    return {
      currentMonthKey,
      effectiveMonthKey,
      periodRefIso,
      monthlyHistory,
      activeDaysInPeriod,
      totalCostUSD,
      totalCacheSavingsUSD,
      totalInputTokens,
      totalOutputTokens,
      totalCacheReadTokens,
      totalCacheWriteTokens,
      totalTokens,
      totalTurns,
      antigravityCost,
      claudeCost,
      codexCost,
      cacheHitRate,
      referenceSubUSD,
      deltas,
      projection,
      heatmapDays,
      topWorkspaces,
      workspacesCount: workspaceSet.size,
      timelineData,
      modelData,
      availableModels,
      tableAvailableModels,
      allTimeSubagentsByChatKey,
      filteredSessions: activeFilteredSessions,
      totalSessionsCount: activeFilteredSessions.length,
      deletedSessions: deletedFilteredSessions,
      trackedDeletedSessions,
      deletedSessionsCount: deletedFilteredSessions.length,
      trackedDeletedCount: trackedDeletedSessions.length,
      legacyDeletedCount,
      deletedCostUSD,
      deletedTokens,
      deletedCacheSavingsUSD,
      allDeletedSessions,
      allTrackedDeletedSessions,
      allDeletedSessionsCount: allDeletedSessions.length,
      allTrackedDeletedCount: allTrackedDeletedSessions.length,
      allLegacyDeletedCount,
      allDeletedCostUSD,
      allDeletedTokens,
      allDeletedCacheSavingsUSD,
      totalAllSessionsCount: allFilteredSessions.length,
    };
  }, [snapshot, toolFilter, timeRange, selectedMonth, userSettings]);

  const activeModelFilter =
    analytics && analytics.tableAvailableModels.includes(tableModelFilter)
      ? tableModelFilter
      : 'all';

  const tableData = useMemo(() => {
    if (!snapshot || !analytics) {
      return { workspaces: [], activeWorkspacesCount: 0, chatsCount: 0 };
    }
    const tableSessions = filterSessions(snapshot.sessions, {
      toolFilter,
      timeRange,
      monthKey: analytics.effectiveMonthKey,
      now: snapshot.serverNowMs ?? Date.now(),
      trackingStartAt: userSettings.trackingStartAt,
      searchQuery: deferredSearchQuery,
      modelFilter: activeModelFilter,
      preserveInactive: true,
    });
    const grouped = buildWorkspaceGroups(tableSessions);
    const activeWorkspacesCount = grouped.filter((ws) => ws.turns > 0).length;
    return {
      workspaces: sortWorkspaceGroups(grouped, sortBy, sortDir),
      activeWorkspacesCount,
      chatsCount: tableSessions.length,
    };
  }, [
    snapshot,
    analytics,
    toolFilter,
    timeRange,
    userSettings.trackingStartAt,
    deferredSearchQuery,
    activeModelFilter,
    sortBy,
    sortDir,
  ]);

  const dismissLegacyChats = async (chats: SessionStats[], isBulk = false) => {
    const legacyOnly = chats.filter((chat) => Boolean(chat.untrackedHistory));
    if (legacyOnly.length === 0) return;

    const keys = legacyOnly.map((chat) => `${chat.source}:${chat.sessionId}`);
    if (isBulk) {
      setIsClearingLegacyBulk(true);
    }
    setDismissingLegacyKeys((prev) => {
      const next = new Set(prev);
      for (const k of keys) next.add(k);
      return next;
    });

    try {
      const res = await fetch('/api/deleted-legacy/dismiss', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Burnrate-Client': '1' },
        body: JSON.stringify({
          items: legacyOnly.map((chat) => ({
            source: chat.source,
            sessionId: chat.sessionId,
          })),
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { snapshot?: BurnrateSnapshot };
        if (data.snapshot) {
          setSnapshot(data.snapshot);
          setLastSyncTime(new Date().toLocaleTimeString());
        }
      }
    } catch {
      // ignore network failure
    } finally {
      if (isBulk) setIsClearingLegacyBulk(false);
      setDismissingLegacyKeys((prev) => {
        const next = new Set(prev);
        for (const k of keys) next.delete(k);
        return next;
      });
    }
  };

  if (!snapshot || !analytics) {
    return (
      <div className="relative isolate min-h-screen text-[var(--ink-primary)] flex items-center justify-center p-4">
        <AmbientBackdrop />
        <div className="glass-panel rounded-2xl px-6 py-5 flex flex-col items-center gap-3">
          <div className="h-7 w-7 rounded-full border-2 border-[var(--accent-teal)] border-t-transparent animate-spin" />
          <p className="text-xs sm:text-sm text-[var(--ink-secondary)] font-mono">
            Scanning ~/.gemini, ~/.claude &amp; ~/.codex logs...
          </p>
        </div>
      </div>
    );
  }

  const displayedSpend = convertMoney(analytics.totalCostUSD, currency);
  const displayedSub = getTotalSubscriptionDisplayAmount(userSettings.subscriptions, toolFilter, currency);
  const subPercentage =
    displayedSub > 0 ? Math.min(100, (displayedSpend / displayedSub) * 100) : 0;
  const subMultiplier =
    displayedSub > 0 ? (displayedSpend / displayedSub).toFixed(1) : '0.0';

  const hasTableFilters = activeModelFilter !== 'all' || searchQuery.trim().length > 0;

  const activeTrackingCutoffs = (
    [
      { key: 'antigravity', label: 'Antigravity' },
      { key: 'claude', label: 'Claude Code' },
      { key: 'codex', label: 'Codex CLI' },
    ] as Array<{ key: ToolSource; label: string }>
  )
    .filter((item) => (toolFilter === 'all' || toolFilter === item.key) && Boolean(userSettings.trackingStartAt[item.key]))
    .map((item) => {
      const iso = userSettings.trackingStartAt[item.key]!;
      const formatted = formatPreciseDateTime(iso);
      return {
        ...item,
        iso,
        display: `${formatted.date} ${formatted.time.slice(0, 5)}`.trim(),
      };
    });

  const restoreVisibleTrackingCutoffs = () => {
    const nextTracking = { ...userSettings.trackingStartAt };
    for (const item of activeTrackingCutoffs) {
      nextTracking[item.key] = null;
    }
    setIsBannerRestoreOpen(false);
    void saveSettings({
      ...userSettings,
      trackingStartAt: nextTracking,
    });
  };

  const openBannerRestoreFromDate = () => {
    const firstCutoff = activeTrackingCutoffs[0]?.iso;
    setBannerRestoreTarget('all');
    setBannerRestoreDate(
      firstCutoff ? toLocalDateTimeInput(firstCutoff) : getQuickRestoreLocalInput('today')
    );
    setIsBannerRestoreOpen(true);
  };

  const effectiveBannerRestoreTarget: 'all' | ToolSource =
    bannerRestoreTarget !== 'all' &&
    activeTrackingCutoffs.some((c) => c.key === bannerRestoreTarget)
      ? bannerRestoreTarget
      : 'all';

  const applyBannerRestoreFromDate = () => {
    const parsed = new Date(bannerRestoreDate);
    if (!bannerRestoreDate || Number.isNaN(parsed.getTime())) return;
    const nextIso = parsed.toISOString();
    const nextTracking = { ...userSettings.trackingStartAt };
    const targets =
      effectiveBannerRestoreTarget === 'all'
        ? activeTrackingCutoffs.map((c) => c.key)
        : [effectiveBannerRestoreTarget];
    for (const key of targets) {
      nextTracking[key] = nextIso;
    }
    setIsBannerRestoreOpen(false);
    void saveSettings({
      ...userSettings,
      trackingStartAt: nextTracking,
    });
  };

  const periodBadgeLabel =
    timeRange === 'month'
      ? formatMonthLabel(analytics.effectiveMonthKey, 'short')
      : timeRange === 'all'
        ? 'All Time'
        : timeRange.toUpperCase();
  const isCurrentSelectedMonth =
    timeRange === 'month' && analytics.effectiveMonthKey === analytics.currentMonthKey;
  const prevMonthKey = shiftMonthKey(analytics.effectiveMonthKey, -1);
  const nextMonthKey = shiftMonthKey(analytics.effectiveMonthKey, 1);
  const canStepNextMonth = analytics.effectiveMonthKey < analytics.currentMonthKey;
  const activeRangePillIdx = Math.max(
    0,
    DASHBOARD_TIME_RANGES.indexOf(timeRange === '30d' ? 'month' : timeRange)
  );

  const formatShortDayTick = (dayStr: string): string => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dayStr)) return dayStr;
    const [y, m, d] = dayStr.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  };

  const exportReport = (format: 'csv' | 'json') => {
    const dateStamp = new Date().toISOString().slice(0, 10);
    const rangeSlug = timeRange === 'month' ? analytics.effectiveMonthKey : timeRange;
    const filename = `burnrate-${toolFilter}-${rangeSlug}-${dateStamp}.${format}`;
    const exportDeleted = userSettings.includeDeletedInTotals
      ? analytics.allTrackedDeletedSessions
      : [];
    const content =
      format === 'csv'
        ? workspacesToCsv(tableData.workspaces, currency, exportDeleted)
        : workspacesToJson(
            tableData.workspaces,
            currency,
            {
              toolFilter,
              timeRange,
              monthKey: analytics.effectiveMonthKey,
              modelFilter: activeModelFilter,
              searchQuery,
              sortBy,
              sortDir,
            },
            exportDeleted
          );
    const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const sortedModels = [...analytics.modelData].sort((a, b) => b.tokens - a.tokens);
  const canCollapseModels = sortedModels.length > 2;
  const topModels = canCollapseModels ? sortedModels.slice(0, 2) : sortedModels;
  const extraModels = canCollapseModels ? sortedModels.slice(2) : [];

  const renderModelCard = (m: (typeof analytics.modelData)[number], idx: number) => {
    const sharePct = analytics.totalTokens > 0 ? (m.tokens / analytics.totalTokens) * 100 : 0;
    const barColor = MODEL_COLORS[idx % MODEL_COLORS.length];
    const promoActive = Boolean(m.rate && isPromoActive(m.rate, analytics.periodRefIso));
    const curInput = m.rate ? (promoActive ? m.rate.input : (m.rate.standardInput ?? m.rate.input)) : 0;
    const curCache = m.rate
      ? promoActive
        ? m.rate.cacheRead
        : (m.rate.standardCacheRead ?? m.rate.cacheRead)
      : 0;
    const curOutput = m.rate ? (promoActive ? m.rate.output : (m.rate.standardOutput ?? m.rate.output)) : 0;

    return (
      <div
        key={m.model}
        className="glass-subcard glass-interactive rounded-xl p-4 flex flex-col justify-between gap-3"
      >
        <div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--ink-primary)] truncate" title={m.model}>
              {m.model}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              {promoActive && (
                <span
                  className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-[var(--accent-amber-soft)] text-[var(--accent-amber)] border border-[var(--accent-amber-border)] flex items-center gap-1"
                  title={m.rate?.promoNote || 'Active promotional rate'}
                >
                  <Sparkles className="w-2.5 h-2.5" />
                  PROMO
                </span>
              )}
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                  m.source === 'antigravity'
                    ? 'bg-[var(--accent-sky-soft)] text-[var(--tool-antigravity)] border-[var(--accent-sky-border)]'
                    : m.source === 'claude'
                      ? 'bg-[var(--accent-violet-soft)] text-[var(--tool-claude)] border-[var(--accent-violet-border)]'
                      : 'bg-[var(--accent-amber-soft)] text-[var(--tool-codex)] border-[var(--accent-amber-border)]'
                }`}
              >
                {m.source === 'antigravity'
                  ? 'AGY'
                  : m.source === 'claude'
                    ? 'Claude'
                    : 'Codex'}
              </span>
            </div>
          </div>

          <div className="mt-2 flex items-baseline justify-between">
            <div>
              <span className="text-2xl font-bold font-mono tabular text-[var(--ink-primary)]">
                {formatTokens(m.tokens)}
              </span>
              <span className="text-[11px] text-[var(--ink-tertiary)] font-mono ml-1">tokens</span>
            </div>
            <span className="text-xs font-mono tabular text-[var(--ink-tertiary)]">{sharePct.toFixed(1)}%</span>
          </div>

          <div className="mt-1.5 flex items-center justify-between text-xs font-mono tabular">
            <span className="text-[var(--ink-tertiary)]">Total Spend:</span>
            <span className="font-semibold text-[var(--accent-teal)]">
              {formatMoney(m.costUSD, currency)}
            </span>
          </div>

          <div className="mt-2 h-1.5 w-full rounded-full bg-[var(--track-bg)] overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{
                width: `${Math.max(4, sharePct)}%`,
                backgroundColor: barColor,
              }}
            />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 pt-2.5 border-t border-[var(--border-hairline)] text-[11px] font-mono tabular">
          <div>
            <span className="text-[var(--ink-tertiary)] block">Input</span>
            <span className="text-[var(--ink-primary)] font-medium">{formatTokens(m.inputTokens)}</span>
          </div>
          <div>
            <span className="text-[var(--ink-tertiary)] block">Cached</span>
            <span className="text-[var(--tool-antigravity)] font-medium">{formatTokens(m.cacheReadTokens)}</span>
          </div>
          <div>
            <span className="text-[var(--ink-tertiary)] block">Output</span>
            <span className="text-[var(--accent-amber)] font-medium">{formatTokens(m.outputTokens)}</span>
          </div>
        </div>

        {m.orchestratorRoles && (() => {
          const p = m.orchestratorRoles.planner;
          const e = m.orchestratorRoles.executor;
          const fb = getOrchestratorPhysicalFallbackKeys(m.normalizedModel, snapshot?.pricing);
          const pModels = p.models.length > 0 ? p.models.join(', ') : fb.plannerFallbackName;
          const eModels = e.models.length > 0 ? e.models.join(', ') : fb.executorFallbackName;
          return (
            <div className="pt-2.5 border-t border-[var(--border-hairline)] flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-[11px] font-mono text-[var(--ink-tertiary)]">
                <span>Planner / Executor</span>
                <span>{m.turns} turns</span>
              </div>
              <div
                className="glass-control px-2.5 py-1.5 rounded-lg text-[10.5px] font-mono tabular flex items-center justify-between gap-2"
                title={`Planner (${pModels}) · Input: ${formatTokens(p.inputTokens)} · Cached: ${formatTokens(p.cacheReadTokens)} · Output: ${formatTokens(p.outputTokens)} · Saved: ${formatMoney(p.cacheSavingsUSD, currency)}`}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[var(--tool-antigravity)] font-semibold shrink-0">Planner</span>
                  <span className="text-[var(--ink-tertiary)] truncate">{pModels}</span>
                </div>
                <span className="shrink-0 text-[var(--ink-primary)] whitespace-nowrap">
                  {p.turns}t · {formatTokens(p.totalTokens)} ·{' '}
                  <span className="text-[var(--accent-teal)] font-semibold">
                    {formatMoney(p.costUSD, currency)}
                  </span>
                </span>
              </div>
              <div
                className="glass-control px-2.5 py-1.5 rounded-lg text-[10.5px] font-mono tabular flex items-center justify-between gap-2"
                title={`Executor (${eModels}) · Input: ${formatTokens(e.inputTokens)} · Cached: ${formatTokens(e.cacheReadTokens)} · Output: ${formatTokens(e.outputTokens)} · Saved: ${formatMoney(e.cacheSavingsUSD, currency)}`}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[var(--accent-amber)] font-semibold shrink-0">Executor</span>
                  <span className="text-[var(--ink-tertiary)] truncate">{eModels}</span>
                </div>
                <span className="shrink-0 text-[var(--ink-primary)] whitespace-nowrap">
                  {e.turns}t · {formatTokens(e.totalTokens)} ·{' '}
                  <span className="text-[var(--accent-teal)] font-semibold">
                    {formatMoney(e.costUSD, currency)}
                  </span>
                </span>
              </div>
            </div>
          );
        })()}

        {m.rate && (
          <div className="pt-2.5 border-t border-[var(--border-hairline)] flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[11px] font-mono">
              <span className="text-[var(--ink-tertiary)]">
                {m.orchestratorRoles ? 'Per-Turn Rates (1M tok):' : 'Rate per 1M tok:'}
              </span>
              {promoActive && (
                <span className="text-[10px] font-semibold text-[var(--accent-amber)] flex items-center gap-1">
                  <Sparkles className="w-2.5 h-2.5" />
                  Promo Active
                </span>
              )}
            </div>

            {m.orchestratorRoles ? (() => {
              const fb = getOrchestratorPhysicalFallbackKeys(m.normalizedModel, snapshot?.pricing);
              const pRate =
                m.plannerRate ||
                resolveDisplayRateAt(fb.plannerKey, fb.plannerFallbackName, snapshot?.pricing, analytics.periodRefIso);
              const eRate =
                m.executorRate ||
                resolveDisplayRateAt(fb.executorKey, fb.executorFallbackName, snapshot?.pricing, analytics.periodRefIso);
              const renderRoleRateRow = (
                roleName: string,
                roleColorClass: string,
                rateObj: ModelRate | undefined
              ) => {
                if (!rateObj) return null;
                const rolePromo = isPromoActive(rateObj, analytics.periodRefIso);
                const rIn = rolePromo ? rateObj.input : (rateObj.standardInput ?? rateObj.input);
                const rCache = rolePromo ? rateObj.cacheRead : (rateObj.standardCacheRead ?? rateObj.cacheRead);
                const rOut = rolePromo ? rateObj.output : (rateObj.standardOutput ?? rateObj.output);
                return (
                  <div className="glass-control px-2.5 py-1.5 rounded-lg text-[10px] font-mono tabular flex items-center justify-between gap-2">
                    <span className={`font-semibold shrink-0 ${roleColorClass}`}>{roleName}</span>
                    <span className="truncate">
                      {rolePromo && rateObj.standardInput && (
                        <span className="line-through text-[var(--ink-tertiary)] opacity-70 mr-1 text-[9px]">
                          {formatRateMoney(rateObj.standardInput, currency)}
                        </span>
                      )}
                      <span className="text-[var(--ink-primary)] font-semibold">
                        {formatRateMoney(rIn, currency)}
                      </span>
                      <span className="text-[var(--ink-tertiary)] mx-1">/</span>
                      <span className="text-[var(--tool-antigravity)] font-semibold">
                        {formatRateMoney(rCache, currency)}
                      </span>
                      <span className="text-[var(--ink-tertiary)] mx-1">/</span>
                      {rolePromo && rateObj.standardOutput && (
                        <span className="line-through text-[var(--ink-tertiary)] opacity-70 mr-1 text-[9px]">
                          {formatRateMoney(rateObj.standardOutput, currency)}
                        </span>
                      )}
                      <span className="text-[var(--accent-amber)] font-semibold">
                        {formatRateMoney(rOut, currency)}
                      </span>
                    </span>
                  </div>
                );
              };
              return (
                <div className="flex flex-col gap-1">
                  {renderRoleRateRow('Planner', 'text-[var(--tool-antigravity)]', pRate)}
                  {renderRoleRateRow('Executor', 'text-[var(--accent-amber)]', eRate)}
                </div>
              );
            })() : (
              <div className="grid grid-cols-3 gap-1.5 glass-control p-2 rounded-lg text-[10px] font-mono tabular">
                <div>
                  <span className="text-[var(--ink-tertiary)] block text-[9px] uppercase tracking-wider">Input</span>
                  <div className="flex items-baseline gap-1">
                    {promoActive && m.rate.standardInput && (
                      <span className="line-through text-[var(--ink-tertiary)] opacity-70 text-[9px]">
                        {formatRateMoney(m.rate.standardInput, currency)}
                      </span>
                    )}
                    <span className="text-[var(--ink-primary)] font-semibold">
                      {formatRateMoney(curInput, currency)}
                    </span>
                  </div>
                </div>

                <div>
                  <span className="text-[var(--ink-tertiary)] block text-[9px] uppercase tracking-wider">Cached</span>
                  <span className="text-[var(--tool-antigravity)] font-semibold">
                    {formatRateMoney(curCache, currency)}
                  </span>
                </div>

                <div>
                  <span className="text-[var(--ink-tertiary)] block text-[9px] uppercase tracking-wider">Output</span>
                  <div className="flex items-baseline gap-1">
                    {promoActive && m.rate.standardOutput && (
                      <span className="line-through text-[var(--ink-tertiary)] opacity-70 text-[9px]">
                        {formatRateMoney(m.rate.standardOutput, currency)}
                      </span>
                    )}
                    <span className="text-[var(--accent-amber)] font-semibold">
                      {formatRateMoney(curOutput, currency)}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {m.rate.longContext && (
              <div
                className="text-[10px] text-[var(--ink-secondary)] font-mono tabular flex items-center justify-between gap-1.5 glass-control px-2 py-1 rounded-md"
                title={`Requests exceeding ${(m.rate.longContext.thresholdTokens / 1000).toFixed(0)}k context tokens are billed at the long-context tier${m.longContextTurns > 0 ? ` (${m.longContextTurns} of ${m.turns} turns in this view)` : ''}`}
              >
                <span className="inline-flex items-center gap-1 shrink-0">
                  <span className="text-[var(--accent-sky)] font-semibold">
                    &gt;{(m.rate.longContext.thresholdTokens / 1000).toFixed(0)}k ctx:
                  </span>
                  {m.longContextTurns > 0 && (
                    <span className="px-1 py-0 rounded bg-[var(--accent-sky-soft)] border border-[var(--accent-sky-border)] text-[var(--accent-sky)] text-[9px] font-semibold">
                      {m.longContextTurns}t
                    </span>
                  )}
                </span>
                <span className="truncate">
                  <span className="text-[var(--ink-primary)]">{formatRateMoney(m.rate.longContext.input, currency)}</span>
                  <span className="text-[var(--ink-tertiary)] mx-1">/</span>
                  <span className="text-[var(--tool-antigravity)]">{formatRateMoney(m.rate.longContext.cacheRead, currency)}</span>
                  <span className="text-[var(--ink-tertiary)] mx-1">/</span>
                  <span className="text-[var(--accent-amber)]">{formatRateMoney(m.rate.longContext.output, currency)}</span>
                </span>
              </div>
            )}

            {promoActive && m.rate.promoNote && (
              <div className="text-[10px] text-[var(--accent-amber)] font-mono flex items-center gap-1">
                <span>●</span>
                <span className="truncate" title={m.rate.promoNote}>
                  {m.rate.promoNote}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const modelUsageHeaderContent = (
    <>
      <div className="flex items-start gap-2.5">
        {canCollapseModels && (
          <span className="mt-0.5 p-1 rounded group-hover:bg-[var(--table-hover)] text-[var(--ink-tertiary)] group-hover:text-[var(--ink-primary)] transition shrink-0">
            <ChevronRight
              className={`w-3.5 h-3.5 transition-transform duration-200 motion-reduce:transition-none ${
                isModelUsageExpanded ? 'rotate-90 text-[var(--accent-teal)]' : ''
              }`}
            />
          </span>
        )}
        <div>
          <h2 className="text-sm font-semibold text-[var(--ink-primary)] flex items-center gap-2">
            <Cpu className="w-4 h-4 text-[var(--accent-teal)]" />
            Total Token Usage by Model
          </h2>
          <p className="text-xs text-[var(--ink-tertiary)] mt-0.5">
            Complete token consumption breakdown (Input, Cache Read &amp; Output) per AI model
          </p>
        </div>
      </div>
      <div className={`text-xs font-mono tabular text-[var(--ink-tertiary)] ${canCollapseModels ? 'pl-7 sm:pl-0' : ''}`}>
        Total: <span className="text-[var(--ink-primary)] font-semibold">{formatTokens(analytics.totalTokens)}</span> tokens
      </div>
    </>
  );

  const renderSortTh = (
    label: string,
    field: WorkspaceSortField,
    align: 'left' | 'right' = 'right',
    className = 'py-2.5 px-2 xl:px-2.5'
  ) => {
    const isActive = sortBy === field;
    return (
      <th className={`${className} ${align === 'right' ? 'text-right' : 'text-left'}`}>
        <button
          type="button"
          onClick={() => handleSortField(field)}
          title={`Sort by ${label} (${isActive ? (sortDir === 'desc' ? 'descending' : 'ascending') : 'click to sort'})`}
          className={`inline-flex items-center gap-1 uppercase font-mono transition-colors cursor-pointer select-none hover:text-[var(--ink-primary)] ${
            align === 'right' ? 'justify-end ml-auto' : ''
          } ${isActive ? 'text-[var(--accent-teal)] font-semibold' : 'text-[var(--ink-tertiary)]'}`}
        >
          <span>{label}</span>
          {isActive ? (
            sortDir === 'asc' ? (
              <ArrowUp className="w-3 h-3 shrink-0" />
            ) : (
              <ArrowDown className="w-3 h-3 shrink-0" />
            )
          ) : (
            <ArrowUpDown className="w-3 h-3 opacity-45 shrink-0" />
          )}
        </button>
      </th>
    );
  };

  return (
    <div className="relative isolate min-h-screen text-[var(--ink-primary)] flex flex-col overflow-x-clip">
      <div className="scroll-progress-bar" aria-hidden="true" />
      <AmbientBackdrop />

      <header className="dash-header animate-burn-header">
        <div
          ref={dashHeaderInnerRef}
          className="dash-header-inner max-w-7xl xl:max-w-[1440px] 2xl:max-w-[1600px] mx-auto px-3 sm:px-4 2xl:px-5 py-2 flex flex-wrap items-center gap-x-2 xl:gap-x-3 gap-y-2"
        >
          <div className="order-1 flex items-center gap-2 sm:gap-2.5 min-w-0 shrink-0 group">
            <img
              src="/logo.svg"
              alt="ai-burnrate-tool"
              className="h-8 w-8 rounded-lg border border-[var(--border-hairline)] shadow-sm shrink-0 transition-transform duration-200 group-hover:scale-105"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 sm:gap-2">
                <span className="font-bold tracking-tight text-[var(--ink-primary)] text-sm sm:text-[15px] whitespace-nowrap">
                  ai-burnrate-tool
                </span>
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-mono font-semibold bg-[var(--accent-teal-soft)] text-[var(--accent-teal)] border border-[var(--accent-teal-border)] shrink-0">
                  <span className="relative flex h-2 w-2">
                    <span
                      className="animate-ping absolute inline-flex h-full w-full rounded-full opacity-75"
                      style={{ backgroundColor: sseConnected ? 'var(--accent-teal)' : 'var(--accent-amber)' }}
                    />
                    <span
                      className="relative inline-flex rounded-full h-2 w-2"
                      style={{ backgroundColor: sseConnected ? 'var(--accent-teal)' : 'var(--accent-amber)' }}
                    />
                  </span>
                  {sseConnected ? 'LIVE' : 'SYNC'}
                </span>
              </div>
              <p
                className="text-[11px] text-[var(--ink-tertiary)] font-mono hidden 2xl:block max-w-[300px] truncate"
                title={`Watching ${snapshot.watchedPaths.join(' & ')}`}
              >
                Watching {snapshot.watchedPaths.join(' & ')} {lastSyncTime && `• Synced ${lastSyncTime}`}
              </p>
            </div>
          </div>

          <nav
            aria-label="Primary"
            className="order-3 sm:order-2 w-full sm:w-auto relative inline-grid grid-cols-2 rounded-lg glass-control p-1 text-[11px] xl:text-xs font-mono shrink-0 select-none"
          >
            <span
              aria-hidden="true"
              className={`pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-8px)/2)] rounded-md bg-[var(--accent-teal-soft)] border border-[var(--accent-teal-border)] transition-transform duration-200 ease-out motion-reduce:transition-none ${
                activePage === 'context' ? 'translate-x-full' : 'translate-x-0'
              }`}
            />
            <a
              href="#overview"
              aria-current={activePage === 'overview' ? 'page' : undefined}
              onClick={(e) => navigateToPage('overview', e)}
              className={`dash-nav-link relative z-10 px-2 xl:px-2.5 py-1 rounded-md whitespace-nowrap inline-flex items-center justify-center gap-1.5 transition-colors duration-200 ${
                activePage === 'overview'
                  ? 'text-[var(--accent-teal)] font-semibold'
                  : 'text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] font-medium'
              }`}
            >
              <Activity className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Overview</span>
            </a>
            <a
              href="#context"
              aria-current={activePage === 'context' ? 'page' : undefined}
              onClick={(e) => navigateToPage('context', e)}
              className={`dash-nav-link relative z-10 px-2 xl:px-2.5 py-1 rounded-md whitespace-nowrap inline-flex items-center justify-center gap-1.5 transition-colors duration-200 ${
                activePage === 'context'
                  ? 'text-[var(--accent-teal)] font-semibold'
                  : 'text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] font-medium'
              }`}
            >
              <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Context</span>
            </a>
          </nav>

          <div className="dash-header-filters order-4 w-full pt-1.5 border-t border-[var(--border-hairline)] flex flex-wrap items-center gap-1.5 sm:gap-2 shrink-0">
            <div
              ref={toolGroupRef}
              className="relative inline-flex items-center gap-0.5 rounded-lg glass-control p-1 text-[11px] xl:text-xs shrink-0 select-none max-w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {toolPill.ready && (
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute top-1 bottom-1 left-0 rounded-md border transition-[transform,width,background-color,border-color] duration-200 ease-out motion-reduce:transition-none ${
                    toolFilter === 'antigravity'
                      ? 'bg-[var(--accent-sky-soft)] border-[var(--accent-sky-border)]'
                      : toolFilter === 'claude'
                        ? 'bg-[var(--accent-violet-soft)] border-[var(--accent-violet-border)]'
                        : toolFilter === 'codex'
                          ? 'bg-[var(--accent-amber-soft)] border-[var(--accent-amber-border)]'
                          : 'bg-[var(--bg-surface)] border-[var(--border-strong)] shadow-sm'
                  }`}
                  style={{
                    width: `${toolPill.width}px`,
                    transform: `translateX(${toolPill.left}px)`,
                  }}
                />
              )}
              <button
                ref={(el) => {
                  toolBtnRefs.current.all = el;
                }}
                type="button"
                onClick={() => selectToolFilter('all')}
                className={`relative z-10 px-1.5 min-[360px]:px-2 2xl:px-2.5 py-1 rounded-md font-medium whitespace-nowrap border border-transparent transition-colors duration-200 cursor-pointer ${
                  toolFilter === 'all'
                    ? 'text-[var(--ink-primary)] font-semibold'
                    : 'text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                All
              </button>
              <button
                ref={(el) => {
                  toolBtnRefs.current.antigravity = el;
                }}
                type="button"
                onClick={() => selectToolFilter('antigravity')}
                className={`relative z-10 px-1.5 min-[360px]:px-2 2xl:px-2.5 py-1 rounded-md font-medium whitespace-nowrap border border-transparent transition-colors duration-200 flex items-center gap-1.5 cursor-pointer ${
                  toolFilter === 'antigravity'
                    ? 'text-[var(--tool-antigravity)] font-semibold'
                    : 'text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ backgroundColor: 'var(--tool-antigravity)' }} />
                <span>Antigravity</span>
              </button>
              <button
                ref={(el) => {
                  toolBtnRefs.current.claude = el;
                }}
                type="button"
                onClick={() => selectToolFilter('claude')}
                className={`relative z-10 px-1.5 min-[360px]:px-2 2xl:px-2.5 py-1 rounded-md font-medium whitespace-nowrap border border-transparent transition-colors duration-200 flex items-center gap-1.5 cursor-pointer ${
                  toolFilter === 'claude'
                    ? 'text-[var(--tool-claude)] font-semibold'
                    : 'text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ backgroundColor: 'var(--tool-claude)' }} />
                <span>Claude</span>
              </button>
              <button
                ref={(el) => {
                  toolBtnRefs.current.codex = el;
                }}
                type="button"
                onClick={() => selectToolFilter('codex')}
                className={`relative z-10 px-1.5 min-[360px]:px-2 2xl:px-2.5 py-1 rounded-md font-medium whitespace-nowrap border border-transparent transition-colors duration-200 flex items-center gap-1.5 cursor-pointer ${
                  toolFilter === 'codex'
                    ? 'text-[var(--tool-codex)] font-semibold'
                    : 'text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ backgroundColor: 'var(--tool-codex)' }} />
                <span>Codex</span>
              </button>
            </div>

            {activePage === 'overview' && (
              <>
                <div className="relative inline-grid grid-cols-4 rounded-lg glass-control p-1 text-[11px] xl:text-xs font-mono shrink-0 select-none">
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-8px)/4)] rounded-md bg-[var(--accent-teal-soft)] border border-[var(--accent-teal-border)] transition-transform duration-200 ease-out motion-reduce:transition-none"
                    style={{
                      transform: `translateX(${activeRangePillIdx * 100}%)`,
                    }}
                  />
                  {DASHBOARD_TIME_RANGES.map((range) => {
                    const isSelected = range === 'month' ? timeRange === 'month' || timeRange === '30d' : timeRange === range;
                    return (
                      <button
                        type="button"
                        key={range}
                        onClick={() => selectTimeRange(range)}
                        className={`relative z-10 px-1.5 xl:px-2 py-1 rounded-md uppercase font-medium whitespace-nowrap text-center transition-colors duration-200 cursor-pointer ${
                          isSelected
                            ? 'text-[var(--accent-teal)] font-semibold'
                            : 'text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        {range === 'month' ? 'Month' : range}
                      </button>
                    );
                  })}
                </div>

                <div className="relative inline-grid grid-cols-2 rounded-lg glass-control p-1 text-[11px] xl:text-xs font-mono shrink-0 select-none">
                  <span
                    aria-hidden="true"
                    className={`pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-8px)/2)] rounded-md bg-[var(--accent-teal-soft)] border border-[var(--accent-teal-border)] transition-transform duration-200 ease-out motion-reduce:transition-none ${
                      currency === 'EUR' ? 'translate-x-full' : 'translate-x-0'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => toggleCurrency('USD')}
                    className={`relative z-10 px-1.5 sm:px-2 py-1 min-w-[46px] xl:min-w-[50px] text-center rounded-md font-medium whitespace-nowrap transition-colors duration-200 cursor-pointer ${
                      currency === 'USD'
                        ? 'text-[var(--accent-teal)] font-semibold'
                        : 'text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    $ USD
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleCurrency('EUR')}
                    className={`relative z-10 px-1.5 sm:px-2 py-1 min-w-[46px] xl:min-w-[50px] text-center rounded-md font-medium whitespace-nowrap transition-colors duration-200 cursor-pointer ${
                      currency === 'EUR'
                        ? 'text-[var(--accent-teal)] font-semibold'
                        : 'text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    € EUR
                  </button>
                </div>
              </>
            )}
          </div>

          <div className="dash-header-actions order-2 sm:order-3 ml-auto inline-flex items-center gap-1.5 shrink-0">
            <button
              id="theme-toggle-btn"
              type="button"
              onClick={toggleColorScheme}
              title="Toggle light or dark theme"
              className="h-8 w-8 rounded-lg glass-control hover:border-[var(--border-strong)] text-xs font-mono text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] inline-flex items-center justify-center transition-colors duration-200 select-none shrink-0 cursor-pointer"
            >
              <span className="theme-opt-dark">
                <Moon className="w-3.5 h-3.5 text-[var(--ink-secondary)]" aria-hidden="true" />
                <span className="sr-only">Switch to dark theme</span>
              </span>
              <span className="theme-opt-light">
                <Sun className="w-3.5 h-3.5 text-[var(--accent-amber)]" aria-hidden="true" />
                <span className="sr-only">Switch to light theme</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => setIsSettingsOpen(true)}
              title="Subscription plans, dashboard layout & settings"
              aria-label="Open plans and layout settings"
              className="group h-8 w-8 rounded-lg glass-control hover:border-[var(--accent-teal-border)] text-[var(--ink-secondary)] hover:text-[var(--accent-teal)] inline-flex items-center justify-center transition-colors duration-200 select-none shrink-0 cursor-pointer"
            >
              <SlidersHorizontal className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={triggerManualRescan}
              title="Force Rescan Logs"
              aria-label="Force rescan logs"
              className="group h-8 w-8 rounded-lg glass-control hover:border-[var(--accent-teal-border)] text-[var(--ink-secondary)] hover:text-[var(--accent-teal)] inline-flex items-center justify-center transition-colors duration-200 select-none shrink-0 cursor-pointer"
            >
              <RefreshCw
                className={`w-4 h-4 ${
                  isRescanning
                    ? 'animate-spin text-[var(--accent-teal)]'
                    : 'transition-transform duration-300 group-hover:rotate-90 motion-reduce:transition-none'
                }`}
              />
            </button>
          </div>
        </div>
      </header>

      <main
        data-page-switched={hasSwitchedPage ? 'true' : undefined}
        className="dash-main-stage flex-1 max-w-7xl xl:max-w-[1440px] 2xl:max-w-[1600px] w-full mx-auto px-3 sm:px-6 py-4 sm:py-6 flex flex-col gap-4 sm:gap-5"
      >
        {lastChangedFile && (
          <div
            style={{ order: -2 }}
            className="glass-panel rounded-xl px-3.5 py-2 flex items-center justify-between text-xs font-mono text-[var(--accent-teal)] border-[var(--accent-teal-border)] animate-burn-expand"
          >
            <span className="truncate">
              ● Live update received from: <span className="text-[var(--ink-primary)] font-medium">{lastChangedFile}</span>
            </span>
            <button
              type="button"
              onClick={() => setLastChangedFile(null)}
              className="text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] ml-4 transition-colors cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {activePage === 'context' ? (
          <ContextUsagePage
            snapshot={snapshot}
            toolFilter={toolFilter}
            layout={userSettings.contextLayout}
            onOpenSettings={() => setIsSettingsOpen(true)}
            onRestoreDefaultLayout={() =>
              void saveSettings({
                ...userSettings,
                contextLayout: { order: DEFAULT_CONTEXT_SECTION_ORDER, hidden: [] },
              })
            }
          />
        ) : (
          <>
        {activeTrackingCutoffs.length > 0 && (
          <div
            style={{ order: -1 }}
            className="glass-panel rounded-xl px-3.5 py-2.5 flex flex-col gap-2 text-xs font-mono text-[var(--accent-amber)] border-[var(--accent-amber-border)] animate-burn-expand"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Clock className="w-3.5 h-3.5 text-[var(--accent-amber)] shrink-0" />
                <span className="truncate text-[var(--ink-secondary)]">
                  Tracking reset active:{' '}
                  {activeTrackingCutoffs.map((c, idx) => (
                    <span key={c.key}>
                      {idx > 0 ? ' · ' : ''}
                      <span className="text-[var(--ink-primary)] font-semibold">{c.label}</span> from {c.display}
                    </span>
                  ))}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    isBannerRestoreOpen
                      ? setIsBannerRestoreOpen(false)
                      : openBannerRestoreFromDate()
                  }
                  className={`px-2 py-0.5 rounded-md border text-[11px] transition-colors cursor-pointer ${
                    isBannerRestoreOpen
                      ? 'border-[var(--accent-amber)] bg-[var(--accent-amber-soft)] text-[var(--accent-amber)] font-semibold'
                      : 'border-[var(--accent-amber-border)] bg-[var(--accent-amber-soft)] text-[var(--accent-amber)]'
                  }`}
                >
                  Restore from date
                </button>
                <button
                  type="button"
                  onClick={restoreVisibleTrackingCutoffs}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md glass-control hover:border-[var(--border-strong)] text-[11px] text-[var(--ink-primary)] transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  From beginning
                </button>
                <button
                  type="button"
                  onClick={() => setIsSettingsOpen(true)}
                  className="px-2 py-0.5 rounded-md glass-control hover:border-[var(--border-strong)] text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                >
                  Settings
                </button>
              </div>
            </div>

            {isBannerRestoreOpen && (
              <div className="pt-2 border-t border-[var(--border-hairline)] flex flex-wrap items-center gap-2">
                {activeTrackingCutoffs.length > 1 && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setBannerRestoreTarget('all')}
                      className={`px-2 py-1 rounded-md text-[10.5px] border transition-colors cursor-pointer ${
                        effectiveBannerRestoreTarget === 'all'
                          ? 'bg-[var(--accent-amber-soft)] border-[var(--accent-amber-border)] text-[var(--accent-amber)] font-semibold'
                          : 'glass-control text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      All ({activeTrackingCutoffs.length})
                    </button>
                    {activeTrackingCutoffs.map((c) => (
                      <button
                        key={c.key}
                        type="button"
                        onClick={() => {
                          setBannerRestoreTarget(c.key);
                          setBannerRestoreDate(toLocalDateTimeInput(c.iso));
                        }}
                        className={`px-2 py-1 rounded-md text-[10.5px] border transition-colors cursor-pointer ${
                          effectiveBannerRestoreTarget === c.key
                            ? 'bg-[var(--accent-amber-soft)] border-[var(--accent-amber-border)] text-[var(--accent-amber)] font-semibold'
                            : 'glass-control text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                )}

                <input
                  type="datetime-local"
                  step={1}
                  value={bannerRestoreDate}
                  onChange={(e) => setBannerRestoreDate(e.target.value)}
                  aria-label="Restore expenses starting from date"
                  className="glass-input h-7 px-2 rounded-md text-[11px] font-mono"
                />

                <div className="flex flex-wrap items-center gap-1">
                  {(
                    [
                      { id: 'today', label: 'Today' },
                      { id: '7d', label: '-7d' },
                      { id: '30d', label: '-30d' },
                      { id: 'month', label: 'Month start' },
                    ] as Array<{ id: 'today' | '7d' | '30d' | 'month'; label: string }>
                  ).map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => setBannerRestoreDate(getQuickRestoreLocalInput(preset.id))}
                      className="px-2 py-1 rounded-md text-[10px] glass-control hover:border-[var(--border-strong)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1.5 ml-auto">
                  <button
                    type="button"
                    disabled={!bannerRestoreDate}
                    onClick={applyBannerRestoreFromDate}
                    className="btn-primary-brand h-7 px-2.5 rounded-md font-semibold text-[11px] transition-colors disabled:opacity-40 cursor-pointer"
                  >
                    Apply
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsBannerRestoreOpen(false)}
                    className="h-7 px-2 rounded-md glass-control hover:border-[var(--border-strong)] text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {timeRange === 'month' && (
          <div
            style={{ order: -1 }}
            className="glass-panel-overflow rounded-xl px-3 sm:px-4 py-2 relative z-30 flex flex-wrap items-center justify-between gap-2 animate-burn-fade-up"
          >
            <div ref={monthMenuRef} className="relative flex flex-wrap items-center gap-1.5">
              <div className="inline-flex items-center rounded-lg glass-control p-0.5">
                <button
                  type="button"
                  onClick={() => selectMonthKey(prevMonthKey)}
                  aria-label={`Previous month (${formatMonthLabel(prevMonthKey, 'short')})`}
                  title={`Previous month (${formatMonthLabel(prevMonthKey, 'short')})`}
                  className="h-7 w-7 rounded-md hover:bg-[var(--table-hover)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] inline-flex items-center justify-center transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setIsMonthMenuOpen((prev) => !prev)}
                  aria-haspopup="listbox"
                  aria-expanded={isMonthMenuOpen}
                  aria-label="Select billing month"
                  className="h-7 px-2.5 rounded-md hover:bg-[var(--table-hover)] text-xs font-mono font-semibold text-[var(--ink-primary)] inline-flex items-center gap-1.5 transition-colors cursor-pointer select-none"
                >
                  <Calendar className="w-3.5 h-3.5 text-[var(--accent-teal)] shrink-0" />
                  <span>{formatMonthLabel(analytics.effectiveMonthKey, 'long')}</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-[var(--ink-tertiary)] transition-transform duration-150 ${
                      isMonthMenuOpen ? 'rotate-180 text-[var(--accent-teal)]' : ''
                    }`}
                  />
                </button>
                <button
                  type="button"
                  disabled={!canStepNextMonth}
                  onClick={() => selectMonthKey(nextMonthKey)}
                  aria-label={
                    canStepNextMonth
                      ? `Next month (${formatMonthLabel(nextMonthKey, 'short')})`
                      : 'Already at current month'
                  }
                  title={
                    canStepNextMonth
                      ? `Next month (${formatMonthLabel(nextMonthKey, 'short')})`
                      : 'Already at current month'
                  }
                  className="h-7 w-7 rounded-md hover:bg-[var(--table-hover)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] inline-flex items-center justify-center transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              {!isCurrentSelectedMonth && (
                <button
                  type="button"
                  onClick={() => selectMonthKey(analytics.currentMonthKey)}
                  className="h-8 px-2.5 rounded-lg bg-[var(--accent-teal-soft)] border border-[var(--accent-teal-border)] text-[var(--accent-teal)] text-[11px] font-mono font-medium hover:brightness-110 transition-all cursor-pointer"
                >
                  Back to current month
                </button>
              )}

              {isMonthMenuOpen && (
                <div
                  role="listbox"
                  aria-label="Billing months"
                  className="absolute top-full left-0 mt-1.5 z-40 min-w-[270px] max-h-72 overflow-y-auto rounded-xl glass-popover p-1 space-y-0.5 animate-burn-expand"
                >
                  {analytics.monthlyHistory.map((m) => {
                    const isSelected = m.monthKey === analytics.effectiveMonthKey;
                    return (
                      <button
                        key={m.monthKey}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => selectMonthKey(m.monthKey)}
                        className={`w-full px-2.5 py-1.5 rounded-lg text-left text-xs font-mono tabular flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-[var(--accent-teal-soft)] text-[var(--accent-teal)] border border-[var(--accent-teal-border)] font-semibold'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--table-hover)] hover:text-[var(--ink-primary)] border border-transparent'
                        }`}
                      >
                        <span className="inline-flex items-center gap-1.5 shrink-0">
                          {isSelected ? (
                            <Check className="w-3 h-3 text-[var(--accent-teal)] shrink-0" />
                          ) : (
                            <span className="w-3 shrink-0" />
                          )}
                          <span>{m.label}</span>
                        </span>
                        <span className="text-[11px] text-[var(--ink-tertiary)] truncate">
                          <span className="text-[var(--ink-primary)] font-medium">
                            {formatMoney(m.costUSD, currency)}
                          </span>
                          {' · '}
                          {formatTokens(m.tokens)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="text-[11px] font-mono tabular text-[var(--ink-tertiary)] flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>
                Plan <span className="text-[var(--ink-primary)] font-medium">{formatDisplayCurrencyAmount(displayedSub, currency)}/mo</span>
              </span>
              <span>·</span>
              <span>
                {formatMonthLabel(analytics.effectiveMonthKey, 'short')}{' '}
                <span className="text-[var(--accent-teal)] font-semibold">
                  {formatMoney(analytics.totalCostUSD, currency)}
                </span>{' '}
                <span>({displayedSub > 0 ? `${subMultiplier}x` : 'PAYG'})</span>
              </span>
              <span>·</span>
              <span className="text-[var(--ink-secondary)]">{formatTokens(analytics.totalTokens)} tok</span>
            </div>
          </div>
        )}

        {!hiddenSections.has('kpis') && (
        <section
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-stretch animate-burn-fade-up"
          style={{ order: getSectionOrderIndex('kpis') }}
        >
          <div className="glass-panel glass-interactive rounded-2xl p-5 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-3">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-tertiary)] truncate">
                API Spend · {periodBadgeLabel}
              </span>
              <div className="p-2 rounded-xl bg-[var(--accent-teal-soft)] border border-[var(--accent-teal-border)] text-[var(--accent-teal)] shrink-0">
                <DollarSign className="w-4 h-4" />
              </div>
            </div>

            <div className="mb-4">
              <div className="flex flex-wrap items-baseline gap-2">
                <div className="text-3xl font-bold font-mono tabular tracking-tight text-[var(--ink-primary)]">
                  {formatMoney(analytics.totalCostUSD, currency)}
                </div>
                {analytics.deltas && (
                  <DeltaPill deltaPct={analytics.deltas.costPct} label={analytics.deltas.label} />
                )}
              </div>
              {(toolFilter === 'all' ||
                (analytics.deletedCostUSD > 0 && userSettings.includeDeletedInTotals)) && (
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--ink-tertiary)]">
                  {toolFilter === 'all' && (
                    <>
                      <span className="text-[var(--tool-antigravity)] font-mono tabular font-medium whitespace-nowrap">
                        AGY {formatMoney(analytics.antigravityCost, currency)}
                      </span>
                      <span className="text-[var(--tool-claude)] font-mono tabular font-medium whitespace-nowrap">
                        Claude {formatMoney(analytics.claudeCost, currency)}
                      </span>
                      <span className="text-[var(--tool-codex)] font-mono tabular font-medium whitespace-nowrap">
                        Codex {formatMoney(analytics.codexCost, currency)}
                      </span>
                    </>
                  )}
                  {analytics.deletedCostUSD > 0 && userSettings.includeDeletedInTotals && (
                    <button
                      type="button"
                      onClick={() => setIsDeletedModalOpen(true)}
                      title="View deleted chats included in total API spend"
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--accent-rose-soft)] text-[var(--accent-rose)] border border-[var(--accent-rose-border)] hover:brightness-110 font-mono text-[10px] transition-all cursor-pointer"
                    >
                      <Trash2 className="w-2.5 h-2.5" />
                      incl. {formatMoney(analytics.deletedCostUSD, currency)} deleted
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="mt-auto space-y-1.5 pt-3 border-t border-[var(--border-hairline)] min-h-[68px] flex flex-col justify-center">
              <div className="flex items-center justify-between text-xs gap-2">
                <button
                  type="button"
                  onClick={() => setIsSettingsOpen(true)}
                  title={`Includes ${taxLabel} · Customize your monthly subscription plans & dashboard layout`}
                  className="text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] underline decoration-dotted underline-offset-2 transition-colors cursor-pointer text-left truncate"
                >
                  vs {formatDisplayCurrencyAmount(displayedSub, currency)}/mo Plan
                </button>
                <span className="font-mono tabular font-semibold text-[var(--accent-teal)] shrink-0">
                  {displayedSub > 0 ? `${subMultiplier}x value` : 'Pay-as-you-go'}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[var(--track-bg)] overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-500"
                  style={{
                    width: `${Math.max(4, subPercentage)}%`,
                    background: 'linear-gradient(90deg, var(--accent-teal) 0%, var(--tool-antigravity) 100%)',
                  }}
                />
              </div>
              <div className="flex flex-wrap items-center justify-end gap-1 pt-0.5 text-[10.5px] font-mono tabular">
                <span className="text-[var(--ink-tertiary)]">
                  {timeRange === 'month' && !isCurrentSelectedMonth
                    ? `${analytics.activeDaysInPeriod} active ${analytics.activeDaysInPeriod === 1 ? 'day' : 'days'} · Avg ${formatMoney(analytics.totalCostUSD / Math.max(1, getMonthWindowBounds(analytics.effectiveMonthKey)?.daysInMonth || 30), currency)}/d`
                    : `Today ${formatMoney(analytics.projection.todayUSD, currency)}`}
                </span>
              </div>
            </div>
          </div>

          <div className="glass-panel glass-interactive rounded-2xl p-5 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-3">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-tertiary)] truncate">
                Total Tokens · {periodBadgeLabel}
              </span>
              <div className="p-2 rounded-xl bg-[var(--accent-sky-soft)] border border-[var(--accent-sky-border)] text-[var(--tool-antigravity)] shrink-0">
                <Cpu className="w-4 h-4" />
              </div>
            </div>

            <div className="mb-4">
              <div className="flex flex-wrap items-baseline gap-2">
                <div className="text-3xl font-bold font-mono tabular tracking-tight text-[var(--ink-primary)]">
                  {formatTokens(analytics.totalTokens)}
                </div>
                {analytics.deltas && (
                  <DeltaPill deltaPct={analytics.deltas.tokensPct} label={analytics.deltas.label} />
                )}
              </div>
              <div className="mt-1.5 text-xs text-[var(--ink-tertiary)] font-mono tabular">
                Across {analytics.totalTurns.toLocaleString()} LLM turns
              </div>
            </div>

            <div className="mt-auto grid grid-cols-3 gap-2 pt-3 border-t border-[var(--border-hairline)] min-h-[68px] items-center text-[11px] font-mono tabular">
              <div>
                <span className="text-[var(--ink-tertiary)] block">Input</span>
                <span className="text-[var(--ink-primary)] font-medium">{formatTokens(analytics.totalInputTokens)}</span>
              </div>
              <div>
                <span className="text-[var(--ink-tertiary)] block">Output</span>
                <span className="text-[var(--ink-primary)] font-medium">{formatTokens(analytics.totalOutputTokens)}</span>
              </div>
              <div>
                <span className="text-[var(--ink-tertiary)] block">Cached</span>
                <span className="text-[var(--tool-antigravity)] font-medium">{formatTokens(analytics.totalCacheReadTokens)}</span>
              </div>
            </div>
          </div>

          <div className="glass-panel glass-interactive rounded-2xl p-5 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-3">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-tertiary)]">
                Cache Savings
              </span>
              <div className="p-2 rounded-xl bg-[var(--accent-violet-soft)] border border-[var(--accent-violet-border)] text-[var(--tool-claude)] shrink-0">
                <Sparkles className="w-4 h-4" />
              </div>
            </div>

            <div className="mb-4">
              <div className="flex flex-wrap items-baseline gap-2">
                <div className="text-3xl font-bold font-mono tabular tracking-tight text-[var(--tool-claude)]">
                  {formatMoney(analytics.totalCacheSavingsUSD, currency)}
                </div>
                {analytics.deltas && (
                  <DeltaPill deltaPct={analytics.deltas.savingsPct} label={analytics.deltas.label} higherIsBetter />
                )}
              </div>
              <div className="mt-1.5 text-xs text-[var(--ink-tertiary)]">
                Saved via context caching
              </div>
            </div>

            <div className="mt-auto space-y-1.5 pt-3 border-t border-[var(--border-hairline)] min-h-[68px] flex flex-col justify-center">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[var(--ink-secondary)]">Cache Hit Ratio</span>
                <span className="font-mono tabular font-semibold text-[var(--tool-claude)]">
                  {analytics.cacheHitRate.toFixed(1)}%
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[var(--track-bg)] overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-500"
                  style={{
                    width: `${Math.min(100, Math.max(3, analytics.cacheHitRate))}%`,
                    background: 'linear-gradient(90deg, var(--tool-claude) 0%, var(--tool-antigravity) 100%)',
                  }}
                />
              </div>
            </div>
          </div>

          {userSettings.experimentalQuota !== false ? (
            <QuotaEstimateSection
              quotas={snapshot?.quotas}
              serverNowMs={snapshot?.serverNowMs}
              toolFilter={toolFilter}
              onSnapshotUpdated={(nextSnap) => setSnapshot(nextSnap)}
              onOpenSettings={() => setIsSettingsOpen(true)}
            />
          ) : (
            <div className="glass-panel glass-interactive rounded-2xl p-5 flex flex-col">
              <div className="flex items-center justify-between gap-2 mb-3">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-tertiary)]">
                  Sessions &amp; Projects
                </span>
                <div className="p-2 rounded-xl bg-[var(--accent-amber-soft)] border border-[var(--accent-amber-border)] text-[var(--accent-amber)] shrink-0">
                  <Layers className="w-4 h-4" />
                </div>
              </div>

              <div className="mb-4">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="text-3xl font-bold font-mono tabular tracking-tight text-[var(--ink-primary)]">
                    {analytics.totalSessionsCount}
                  </span>
                  {analytics.allDeletedSessionsCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setIsDeletedModalOpen(true)}
                      title="View deleted chats archive"
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--accent-rose-soft)] text-[var(--accent-rose)] border border-[var(--accent-rose-border)] hover:brightness-110 font-mono text-[10px] transition-all cursor-pointer"
                    >
                      <Trash2 className="w-2.5 h-2.5" />
                      +{analytics.allDeletedSessionsCount} deleted
                    </button>
                  )}
                  {analytics.deltas && (
                    <DeltaPill deltaPct={analytics.deltas.turnsPct} label={`${analytics.deltas.label} turns`} />
                  )}
                </div>
                <div className="mt-1.5 text-xs text-[var(--ink-tertiary)]">
                  Active in {analytics.workspacesCount} distinct workspaces
                </div>
              </div>

              <div className="mt-auto flex items-center justify-between pt-3 border-t border-[var(--border-hairline)] min-h-[68px] text-xs font-mono tabular">
                <span className="text-[var(--ink-secondary)]">Avg Cost / Session</span>
                <span className="text-[var(--accent-flame)] font-semibold">
                  {formatMoney(
                    analytics.totalAllSessionsCount > 0
                      ? analytics.totalCostUSD / analytics.totalAllSessionsCount
                      : 0,
                    currency
                  )}
                </span>
              </div>
            </div>
          )}
        </section>
        )}

        {!hiddenSections.has('charts') && (
        <section
          className="grid grid-cols-1 lg:grid-cols-3 gap-5 animate-burn-fade-up"
          style={{ order: getSectionOrderIndex('charts'), animationDelay: '50ms' }}
        >
          <div className="lg:col-span-2 glass-panel rounded-2xl p-5 flex flex-col">
            <div className="flex flex-wrap items-start justify-between gap-2 mb-4">
              <div>
                <h2 className="text-sm font-semibold text-[var(--ink-primary)] flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-[var(--accent-teal)]" />
                  Daily API Burn ({dailyChartMetric === 'cost' ? currency : 'Tokens'}) · {periodBadgeLabel}
                </h2>
                <p className="text-xs text-[var(--ink-tertiary)] mt-0.5">
                  {toolFilter === 'all'
                    ? 'Daily equivalent API spend & token usage across Antigravity, Claude Code & Codex CLI'
                    : `Daily spend & tokens for ${
                        toolFilter === 'antigravity'
                          ? 'Antigravity CLI'
                          : toolFilter === 'claude'
                            ? 'Claude Code'
                            : 'Codex CLI'
                      }`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 sm:gap-3 text-xs font-mono">
                {timeRange === 'month' && (
                  <div className="inline-flex items-center rounded-lg glass-control p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => selectMonthKey(prevMonthKey)}
                      aria-label={`Previous month (${formatMonthLabel(prevMonthKey, 'short')})`}
                      className="h-6 w-6 rounded hover:bg-[var(--table-hover)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] inline-flex items-center justify-center transition-colors cursor-pointer"
                    >
                      <ChevronLeft className="w-3 h-3" />
                    </button>
                    <span className="px-1.5 text-[var(--ink-primary)] font-medium whitespace-nowrap">
                      {formatMonthLabel(analytics.effectiveMonthKey, 'short')}
                    </span>
                    <button
                      type="button"
                      disabled={!canStepNextMonth}
                      onClick={() => selectMonthKey(nextMonthKey)}
                      aria-label={`Next month (${formatMonthLabel(nextMonthKey, 'short')})`}
                      className="h-6 w-6 rounded hover:bg-[var(--table-hover)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] inline-flex items-center justify-center transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                    >
                      <ChevronRight className="w-3 h-3" />
                    </button>
                  </div>
                )}

                <div
                  className="inline-flex items-center rounded-lg glass-control p-0.5 text-[11px]"
                  role="group"
                  aria-label="Daily chart metric"
                >
                  <button
                    type="button"
                    onClick={() => setDailyChartMetric('cost')}
                    className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                      dailyChartMetric === 'cost'
                        ? 'bg-[var(--accent-teal-soft)] text-[var(--accent-teal)] font-semibold border border-[var(--accent-teal-border)]'
                        : 'text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] border border-transparent'
                    }`}
                  >
                    Cost
                  </button>
                  <button
                    type="button"
                    onClick={() => setDailyChartMetric('tokens')}
                    className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                      dailyChartMetric === 'tokens'
                        ? 'bg-[var(--accent-sky-soft)] text-[var(--tool-antigravity)] font-semibold border border-[var(--accent-sky-border)]'
                        : 'text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] border border-transparent'
                    }`}
                  >
                    Tokens
                  </button>
                </div>

                {(toolFilter === 'all' || toolFilter === 'antigravity') && (
                  <span className="flex items-center gap-1.5 text-[var(--tool-antigravity)] font-medium">
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: 'var(--tool-antigravity)' }} /> Antigravity
                  </span>
                )}
                {(toolFilter === 'all' || toolFilter === 'claude') && (
                  <span className="flex items-center gap-1.5 text-[var(--tool-claude)] font-medium">
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: 'var(--tool-claude)' }} /> Claude Code
                  </span>
                )}
                {(toolFilter === 'all' || toolFilter === 'codex') && (
                  <span className="flex items-center gap-1.5 text-[var(--tool-codex)] font-medium">
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: 'var(--tool-codex)' }} /> Codex CLI
                  </span>
                )}
              </div>
            </div>

            <div className="h-64 w-full">
              {analytics.timelineData.length === 0 ? (
                <div className="h-full flex items-center justify-center text-xs text-[var(--ink-tertiary)] font-mono">
                  No activity recorded for {periodBadgeLabel}.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={analytics.timelineData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="colorAgy" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="var(--tool-antigravity)" stopOpacity={0.32} />
                        <stop offset="95%" stopColor="var(--tool-antigravity)" stopOpacity={0.0} />
                      </linearGradient>
                      <linearGradient id="colorClaude" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="var(--tool-claude)" stopOpacity={0.3} />
                        <stop offset="95%" stopColor="var(--tool-claude)" stopOpacity={0.0} />
                      </linearGradient>
                      <linearGradient id="colorCodex" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="var(--tool-codex)" stopOpacity={0.3} />
                        <stop offset="95%" stopColor="var(--tool-codex)" stopOpacity={0.0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                    <XAxis
                      dataKey="date"
                      stroke="var(--ink-tertiary)"
                      tick={{ fill: 'var(--ink-tertiary)', fontSize: 11 }}
                      tickFormatter={formatShortDayTick}
                      minTickGap={16}
                      tickLine={false}
                      axisLine={false}
                    />
                    <YAxis
                      stroke="var(--ink-tertiary)"
                      tick={{ fill: 'var(--ink-tertiary)', fontSize: 11 }}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(v) =>
                        dailyChartMetric === 'cost'
                          ? `${currencySymbol}${(Number(v) * rateMultiplier).toFixed(0)}`
                          : formatTokens(Number(v))
                      }
                    />
                    <Tooltip
                      content={({ active, payload }) => {
                        const row = payload?.[0]?.payload as (typeof analytics.timelineData)[number] | undefined;
                        if (!active || !row) return null;
                        return (
                          <div
                            className="rounded-xl border px-3 py-2 text-[11px] font-mono tabular space-y-1.5"
                            style={{
                              backgroundColor: 'var(--bg-tooltip)',
                              borderColor: 'var(--border-strong)',
                              color: 'var(--ink-primary)',
                              boxShadow: '0 12px 28px -8px var(--header-shadow)',
                            }}
                          >
                            <div className="flex items-center justify-between gap-4 border-b border-[var(--border-hairline)] pb-1">
                              <span className="font-semibold">{row.date}</span>
                              <span className="text-[var(--ink-secondary)]">
                                <span className="text-[var(--accent-teal)] font-semibold">
                                  {formatMoney(row.totalUSD, currency)}
                                </span>
                                {' · '}
                                {formatTokens(row.tokens)} tok
                              </span>
                            </div>
                            <div className="space-y-0.5">
                              {(toolFilter === 'all' || toolFilter === 'antigravity') && (
                                <div className="flex items-center justify-between gap-4">
                                  <span style={{ color: 'var(--tool-antigravity)' }}>Antigravity CLI</span>
                                  <span>
                                    <span className="font-semibold">{formatMoney(row.antigravityUSD, currency)}</span>
                                    <span className="text-[var(--ink-tertiary)]"> · {formatTokens(row.antigravityTokens)}</span>
                                  </span>
                                </div>
                              )}
                              {(toolFilter === 'all' || toolFilter === 'claude') && (
                                <div className="flex items-center justify-between gap-4">
                                  <span style={{ color: 'var(--tool-claude)' }}>Claude Code</span>
                                  <span>
                                    <span className="font-semibold">{formatMoney(row.claudeUSD, currency)}</span>
                                    <span className="text-[var(--ink-tertiary)]"> · {formatTokens(row.claudeTokens)}</span>
                                  </span>
                                </div>
                              )}
                              {(toolFilter === 'all' || toolFilter === 'codex') && (
                                <div className="flex items-center justify-between gap-4">
                                  <span style={{ color: 'var(--tool-codex)' }}>Codex CLI</span>
                                  <span>
                                    <span className="font-semibold">{formatMoney(row.codexUSD, currency)}</span>
                                    <span className="text-[var(--ink-tertiary)]"> · {formatTokens(row.codexTokens)}</span>
                                  </span>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      }}
                    />
                    {(toolFilter === 'all' || toolFilter === 'antigravity') && (
                      <Area
                        type="monotone"
                        dataKey={dailyChartMetric === 'cost' ? 'antigravityUSD' : 'antigravityTokens'}
                        stroke="var(--tool-antigravity)"
                        strokeWidth={2}
                        fillOpacity={1}
                        fill="url(#colorAgy)"
                      />
                    )}
                    {(toolFilter === 'all' || toolFilter === 'claude') && (
                      <Area
                        type="monotone"
                        dataKey={dailyChartMetric === 'cost' ? 'claudeUSD' : 'claudeTokens'}
                        stroke="var(--tool-claude)"
                        strokeWidth={2}
                        fillOpacity={1}
                        fill="url(#colorClaude)"
                      />
                    )}
                    {(toolFilter === 'all' || toolFilter === 'codex') && (
                      <Area
                        type="monotone"
                        dataKey={dailyChartMetric === 'cost' ? 'codexUSD' : 'codexTokens'}
                        stroke="var(--tool-codex)"
                        strokeWidth={2}
                        fillOpacity={1}
                        fill="url(#colorCodex)"
                      />
                    )}
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          <div className="glass-panel rounded-2xl p-5 flex flex-col">
            <div className="mb-4">
              <h2 className="text-sm font-semibold text-[var(--ink-primary)] flex items-center gap-2">
                <Database className="w-4 h-4 text-[var(--tool-antigravity)]" />
                Cost by Model ({currency}) · {periodBadgeLabel}
              </h2>
              <p className="text-xs text-[var(--ink-tertiary)] mt-0.5">
                Distribution across Gemini, Claude &amp; Codex models
              </p>
            </div>

            <div className="h-64 w-full overflow-y-auto overflow-x-hidden pr-1">
              {analytics.modelData.length === 0 ? (
                <div className="h-full flex items-center justify-center text-xs text-[var(--ink-tertiary)] font-mono">
                  No model usage recorded for {periodBadgeLabel}.
                </div>
              ) : (
                <div style={{ height: Math.max(256, analytics.modelData.length * 36), width: '100%' }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={analytics.modelData}
                      layout="vertical"
                      margin={{ top: 4, right: 16, left: 8, bottom: 4 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" horizontal={false} />
                      <XAxis
                        type="number"
                        stroke="var(--ink-tertiary)"
                        tick={{ fill: 'var(--ink-tertiary)', fontSize: 11 }}
                        tickLine={false}
                        axisLine={false}
                        tickFormatter={(v) => `${currencySymbol}${(Number(v) * rateMultiplier).toFixed(0)}`}
                      />
                      <YAxis
                        type="category"
                        dataKey="model"
                        interval={0}
                        stroke="var(--ink-secondary)"
                        tick={{ fill: 'var(--ink-secondary)', fontSize: 11 }}
                        width={115}
                        tickLine={false}
                        axisLine={false}
                      />
                      <Tooltip
                        cursor={{ fill: 'var(--chart-cursor)' }}
                        contentStyle={{
                          backgroundColor: 'var(--bg-tooltip)',
                          borderColor: 'var(--border-strong)',
                          borderRadius: '0.75rem',
                          fontSize: '12px',
                          fontFamily: '"JetBrains Mono", monospace',
                          color: 'var(--ink-primary)',
                          boxShadow: '0 12px 28px -8px var(--header-shadow)',
                        }}
                        labelStyle={{ color: 'var(--ink-primary)', fontWeight: 600, marginBottom: '2px' }}
                        itemStyle={{ color: 'var(--accent-teal)' }}
                        formatter={(val: number) => [formatMoney(Number(val), currency), 'API Spend']}
                      />
                      <Bar dataKey="costUSD" radius={[0, 6, 6, 0]} barSize={20} minPointSize={3}>
                        {analytics.modelData.map((_, idx) => (
                          <Cell key={idx} fill={MODEL_COLORS[idx % MODEL_COLORS.length]} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </div>
        </section>
        )}

        {!hiddenSections.has('modelUsage') && (
        <section
          className="glass-panel rounded-2xl overflow-hidden animate-burn-fade-up"
          style={{ order: getSectionOrderIndex('modelUsage'), animationDelay: '90ms' }}
        >
          {canCollapseModels ? (
            <button
              type="button"
              onClick={toggleModelUsageExpanded}
              aria-expanded={isModelUsageExpanded}
              title={isModelUsageExpanded ? 'Collapse extra models' : `Show all ${sortedModels.length} models`}
              className={`w-full px-5 py-4 flex flex-wrap items-center justify-between gap-3 text-left hover:bg-[var(--table-hover)] transition-colors cursor-pointer select-none group ${
                isModelUsageExpanded ? 'bg-[var(--bg-elevated)]' : ''
              }`}
            >
              {modelUsageHeaderContent}
            </button>
          ) : (
            <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
              {modelUsageHeaderContent}
            </div>
          )}

          <div className="px-5 pb-5 pt-4 border-t border-[var(--border-hairline)]">
            {sortedModels.length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--ink-tertiary)] font-mono">
                No model token data available.
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {topModels.map((m, idx) => renderModelCard(m, idx))}
                </div>

                {canCollapseModels && (
                  <>
                    <div
                      aria-hidden={isModelUsageExpanded}
                      className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${
                        isModelUsageExpanded
                          ? 'grid-rows-[0fr] opacity-0 pointer-events-none'
                          : 'grid-rows-[1fr] opacity-100'
                      }`}
                    >
                      <div className="overflow-hidden min-h-0">
                        <button
                          type="button"
                          onClick={toggleModelUsageExpanded}
                          className="mt-3 w-full py-2 px-3 rounded-xl border border-dashed border-[var(--border-hairline)] bg-[var(--bg-subcard)] hover:bg-[var(--table-hover)] hover:border-[var(--border-strong)] text-xs font-mono text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] flex items-center justify-center gap-2 transition-colors cursor-pointer select-none"
                        >
                          <span>
                            +{extraModels.length} more {extraModels.length === 1 ? 'model' : 'models'} collapsed · Click to view all {sortedModels.length}
                          </span>
                          <ChevronRight className="w-3.5 h-3.5 text-[var(--ink-tertiary)]" />
                        </button>
                      </div>
                    </div>

                    <div
                      aria-hidden={!isModelUsageExpanded}
                      className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${
                        isModelUsageExpanded
                          ? 'grid-rows-[1fr] opacity-100'
                          : 'grid-rows-[0fr] opacity-0 pointer-events-none'
                      }`}
                    >
                      <div className="overflow-hidden min-h-0">
                        <div className="pt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
                          {extraModels.map((m, idx) => renderModelCard(m, idx + 2))}
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </section>
        )}

        {!hiddenSections.has('heatmapWorkspaces') && (
          <div style={{ order: getSectionOrderIndex('heatmapWorkspaces') }}>
            <HeatmapAndWorkspaces
              heatmapDays={analytics.heatmapDays}
              topWorkspaces={analytics.topWorkspaces}
              currency={currency}
              onSelectWorkspace={(wsName) => setSearchQuery(wsName)}
            />
          </div>
        )}

        {!hiddenSections.has('sessions') && (
        <section
          className="glass-panel-overflow rounded-2xl min-w-0 max-w-full animate-burn-fade-up"
          style={{ order: getSectionOrderIndex('sessions'), animationDelay: '130ms' }}
        >
          <div className="relative z-20 p-4 sm:p-5 border-b border-[var(--border-hairline)] rounded-t-2xl flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[var(--ink-primary)] flex items-center gap-2">
                <Activity className="w-4 h-4 text-[var(--accent-teal)]" />
                Live Sessions &amp; Workspaces · {periodBadgeLabel}
              </h2>
              <div className="text-xs text-[var(--ink-tertiary)] mt-0.5 flex flex-wrap items-center gap-1.5">
                <span>
                  {timeRange === 'all'
                    ? `Real-time telemetry grouped by workspace (${tableData.workspaces.length} workspaces · ${tableData.chatsCount} chats)`
                    : `All workspaces shown · Usage for ${periodBadgeLabel} (${tableData.activeWorkspacesCount}/${tableData.workspaces.length} active · ${tableData.chatsCount} chats)`}
                </span>
                {hasTableFilters && (
                  <>
                    <span className="px-1.5 py-0.5 rounded bg-[var(--accent-teal-soft)] text-[var(--accent-teal)] border border-[var(--accent-teal-border)] text-[10px] font-mono">
                      filtered
                    </span>
                    <button
                      type="button"
                      onClick={resetTableFilters}
                      className="text-[10px] font-mono text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] underline underline-offset-2 cursor-pointer"
                    >
                      Reset filters
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <div className="relative flex-1 min-w-[180px] sm:w-56">
                <Search className="w-3.5 h-3.5 text-[var(--ink-tertiary)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter workspace, chat, model..."
                  className="glass-input w-full h-8 pl-8 pr-7 rounded-lg text-xs font-mono transition-colors"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <FilterDropdown
                value={activeModelFilter}
                options={[
                  { value: 'all', label: 'All models' },
                  ...analytics.tableAvailableModels.map((modelName) => ({
                    value: modelName,
                    label: modelName,
                  })),
                ]}
                onChange={(nextModel) => setTableModelFilter(nextModel)}
                ariaLabel="Filter by model"
                title="Filter workspaces and chats by model"
                maxWidthClass="max-w-[180px]"
                menuAlign="left"
              />

              <div className="inline-flex items-stretch h-8 rounded-lg glass-control hover:border-[var(--border-strong)] focus-within:border-[var(--accent-teal)] transition-colors shrink-0">
                <FilterDropdown
                  value={sortBy}
                  options={SORT_OPTIONS}
                  onChange={(nextField) => {
                    setSortBy(nextField);
                    setSortDir(TEXT_SORT_FIELDS.has(nextField) ? 'asc' : 'desc');
                  }}
                  ariaLabel="Sort workspaces by"
                  title="Sort workspaces and chats"
                  prefixLabel="Sort:"
                  attachedLeft
                  maxWidthClass="max-w-[190px]"
                />
                <button
                  type="button"
                  onClick={() => setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
                  aria-label={`Sort direction ${sortDir === 'desc' ? 'descending' : 'ascending'}`}
                  title={sortDir === 'desc' ? 'Descending (click for ascending)' : 'Ascending (click for descending)'}
                  className="h-full w-8 border-l border-[var(--border-hairline)] hover:bg-[var(--table-hover)] rounded-r-lg text-[var(--accent-teal)] flex items-center justify-center transition-colors cursor-pointer select-none"
                >
                  {sortDir === 'asc' ? (
                    <ArrowUp className="w-3.5 h-3.5" />
                  ) : (
                    <ArrowDown className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setIsDeletedModalOpen(true)}
                  title="Inspect all deleted chats and their preserved API cost"
                  className={`h-8 px-2.5 rounded-lg border text-xs font-mono flex items-center gap-1.5 transition-colors cursor-pointer select-none ${
                    analytics.allDeletedSessionsCount > 0
                      ? 'bg-[var(--accent-rose-soft)] border-[var(--accent-rose-border)] text-[var(--accent-rose)] hover:brightness-110'
                      : 'glass-control text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Deleted</span>
                  <span
                    className={`px-1 rounded text-[10px] tabular ${
                      analytics.allDeletedSessionsCount > 0
                        ? 'bg-[var(--accent-rose-soft)] text-[var(--accent-rose)] font-semibold'
                        : 'bg-[var(--track-bg)] text-[var(--ink-secondary)]'
                    }`}
                  >
                    {analytics.allDeletedSessionsCount}
                  </span>
                  {analytics.allDeletedCostUSD > 0 && (
                    <span className="text-[10px] text-[var(--accent-teal)] font-semibold hidden sm:inline tabular">
                      {formatMoney(analytics.allDeletedCostUSD, currency)}
                    </span>
                  )}
                </button>
                {(['csv', 'json'] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    disabled={
                      tableData.workspaces.length === 0 &&
                      !(userSettings.includeDeletedInTotals && analytics.allTrackedDeletedCount > 0)
                    }
                    onClick={() => exportReport(fmt)}
                    title={`Export ${hasTableFilters ? 'filtered & sorted' : 'sorted'} report (${tableData.workspaces.length} workspaces, ${currency}) as ${fmt.toUpperCase()}`}
                    className="h-8 px-2.5 rounded-lg glass-control hover:border-[var(--border-strong)] hover:bg-[var(--table-hover)] text-xs font-mono text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] flex items-center gap-1.5 transition-colors cursor-pointer select-none disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Download className="w-3.5 h-3.5 text-[var(--accent-teal)]" />
                    <span>{fmt.toUpperCase()}</span>
                    {hasTableFilters && (
                      <span className="text-[10px] text-[var(--accent-teal)] tabular">
                        ({tableData.workspaces.length})
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div
            tabIndex={0}
            role="region"
            aria-label="Live Sessions and Workspaces"
            className="burn-ws-table-wrap table-scroll w-full max-w-full overflow-x-auto rounded-b-2xl [container-type:inline-size]"
          >
            <table className="burn-ws-table w-full text-left border-collapse min-w-[1020px] xl:min-w-0">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[10px] xl:text-[11px] font-mono uppercase text-[var(--ink-tertiary)] bg-[var(--table-head)]">
                  <th className="py-2.5 px-2 w-7 sm:w-8 text-center"></th>
                  {renderSortTh('Tool', 'tool', 'left', 'py-2.5 px-2 xl:px-3')}
                  {renderSortTh('Workspace Folder', 'workspaceName', 'left', 'py-2.5 px-2 xl:px-3')}
                  {renderSortTh('Primary Model', 'primaryModelLabel', 'left', 'py-2.5 px-2 xl:px-3')}
                  {renderSortTh('Turns', 'turns', 'right', 'py-2.5 px-2 xl:px-2.5')}
                  {renderSortTh('Input / Output', 'ioTokens', 'right', 'py-2.5 px-2 xl:px-2.5')}
                  {renderSortTh('Cache Read', 'cacheReadTokens', 'right', 'py-2.5 px-2 xl:px-2.5')}
                  {renderSortTh('Total Tokens', 'totalTokens', 'right', 'py-2.5 px-2 xl:px-2.5')}
                  {renderSortTh('Cache Saved', 'cacheSavingsUSD', 'right', 'py-2.5 px-2 xl:px-2.5')}
                  {renderSortTh('API Cost', 'costUSD', 'right', 'py-2.5 px-2 xl:px-3')}
                  {renderSortTh('Created', 'startedAt', 'right', 'py-2.5 px-2 xl:px-2.5')}
                  {renderSortTh('Last Modified', 'lastActiveAt', 'right', 'py-2.5 px-2 xl:px-3')}
                </tr>
              </thead>
              {tableData.workspaces.slice(0, 60).map((ws) => {
                const isExpanded = expandedWorkspaces.has(ws.workspaceKey);

                return (
                  <tbody
                    key={ws.workspaceKey}
                    className="text-xs border-b border-[var(--border-hairline)] last:border-b-0"
                  >
                    <tr
                      onClick={() => toggleSetKey(setExpandedWorkspaces, ws.workspaceKey)}
                      className={`ws-summary-row hover:bg-[var(--table-hover)] transition-colors group cursor-pointer ${
                        isExpanded ? 'bg-[var(--table-hover)]' : ''
                      }`}
                    >
                      <td className="py-2.5 px-2 text-center">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleSetKey(setExpandedWorkspaces, ws.workspaceKey);
                          }}
                          className="p-1 rounded hover:bg-[var(--table-hover)] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] active:scale-95 transition select-none"
                          title={isExpanded ? 'Collapse workspace chats' : 'Expand workspace chats'}
                        >
                          <ChevronRight
                            className={`w-3.5 h-3.5 transition-transform duration-200 ease-burn-out motion-reduce:transition-none ${
                              isExpanded ? 'rotate-90 text-[var(--accent-teal)]' : ''
                            }`}
                          />
                        </button>
                      </td>

                      <td className="py-2.5 px-2 xl:px-3 whitespace-nowrap">
                        <div className="flex flex-wrap items-center gap-1">
                          {(() => {
                            const agySurfaces = getWorkspaceAntigravitySurfaces(ws.chats);
                            const badgeItems: Array<{
                              key: string;
                              source: ToolSource;
                              surface?: SessionSurface;
                            }> = [];
                            for (const src of ws.sources) {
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
                              <ToolBadge
                                key={b.key}
                                source={b.source}
                                surface={b.surface}
                                compact={badgeItems.length > 1}
                              />
                            ));
                          })()}
                        </div>
                      </td>

                      <th scope="row" className="py-2.5 px-2 xl:px-3 font-normal text-left">
                        <div className="flex items-center gap-1.5 min-w-0 font-medium text-[var(--ink-primary)]">
                          <FolderGit2 className="w-3.5 h-3.5 text-[var(--ink-tertiary)] shrink-0" />
                          <span
                            className="truncate max-w-full md:max-w-[160px] lg:max-w-[180px] xl:max-w-[220px]"
                            title={ws.workspace}
                          >
                            {ws.workspaceName}
                          </span>
                        </div>
                        <div className="text-[10.5px] text-[var(--ink-tertiary)] font-mono flex items-center gap-1.5 mt-0.5">
                          <span>
                            {ws.chats.length} {ws.chats.length === 1 ? 'chat' : 'chats'}
                          </span>
                          <span className="opacity-70 hidden xl:inline truncate max-w-[160px]" title={ws.workspace}>
                            · {ws.workspace}
                          </span>
                        </div>
                      </th>

                      <td className="py-2.5 px-2 xl:px-3 whitespace-nowrap font-mono text-[11px] xl:text-xs text-[var(--ink-secondary)]">
                        <div className="inline-flex items-center gap-1.5 min-w-0 max-w-full">
                          <span className="truncate">{ws.primaryModelLabel}</span>
                          {ws.distinctModels.length > 1 && (
                            <span
                              className="px-1.5 py-0.5 rounded glass-control text-[var(--ink-tertiary)] text-[10px] shrink-0"
                              title={ws.distinctModels.join(', ')}
                            >
                              +{ws.distinctModels.length - 1}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-2.5 px-2 xl:px-2.5 whitespace-nowrap text-right font-mono tabular text-[var(--ink-secondary)] text-[11px] xl:text-xs">
                        {ws.turns}
                      </td>

                      <td className="py-2.5 px-2 xl:px-2.5 whitespace-nowrap text-right font-mono tabular text-[var(--ink-tertiary)] text-[11px] xl:text-xs">
                        <span className="inline-flex items-baseline">
                          <span className="text-[var(--ink-primary)]">{formatTokens(ws.inputTokens)}</span>
                          <span className="mx-0.5">/</span>
                          <span className="text-[var(--ink-secondary)]">{formatTokens(ws.outputTokens)}</span>
                        </span>
                      </td>

                      <td className="py-2.5 px-2 xl:px-2.5 whitespace-nowrap text-right font-mono tabular text-[var(--tool-antigravity)] text-[11px] xl:text-xs">
                        {formatTokens(ws.cacheReadTokens)}
                      </td>

                      <td className="py-2.5 px-2 xl:px-2.5 whitespace-nowrap text-right font-mono tabular font-medium text-[var(--ink-primary)] text-[11px] xl:text-xs">
                        {formatTokens(ws.totalTokens)}
                      </td>

                      <td
                        className={`py-2.5 px-2 xl:px-2.5 whitespace-nowrap text-right font-mono tabular text-[11px] xl:text-xs ${
                          ws.cacheSavingsUSD > 0
                            ? 'text-[var(--tool-claude)]'
                            : 'text-[var(--ink-tertiary)]'
                        }`}
                      >
                        {formatMoney(ws.cacheSavingsUSD, currency)}
                      </td>

                      <td
                        className={`py-2.5 px-2 xl:px-3 whitespace-nowrap text-right font-mono tabular text-[11px] xl:text-xs ${
                          ws.costUSD > 0
                            ? 'font-semibold text-[var(--accent-teal)]'
                            : 'text-[var(--ink-tertiary)]'
                        }`}
                      >
                        {formatMoney(ws.costUSD, currency)}
                      </td>

                      <td className="py-2.5 px-2 xl:px-2.5 whitespace-nowrap text-right font-mono tabular text-[11px] xl:text-xs">
                        <div className="leading-tight">
                          <div className="text-[var(--ink-primary)]">{formatPreciseDateTime(ws.startedAt).date}</div>
                          <div className="text-[10px] text-[var(--ink-tertiary)]">{formatPreciseDateTime(ws.startedAt).time}</div>
                        </div>
                      </td>

                      <td className="py-2.5 px-2 xl:px-3 whitespace-nowrap text-right font-mono tabular text-[11px] xl:text-xs">
                        <div className="leading-tight">
                          <div className="text-[var(--ink-primary)]">{formatPreciseDateTime(ws.lastActiveAt).date}</div>
                          <div
                            className="text-[10px] text-[var(--accent-teal)] flex items-center justify-end gap-1"
                            title={formatRelativeTime(ws.lastActiveAt)}
                          >
                            <span>{formatPreciseDateTime(ws.lastActiveAt).time}</span>
                            <span className="text-[var(--ink-tertiary)] hidden xl:inline">
                              ({formatRelativeTime(ws.lastActiveAt)})
                            </span>
                          </div>
                        </div>
                      </td>
                    </tr>

                    <tr
                      aria-hidden={!isExpanded}
                      className={`ws-detail-row ${
                        isExpanded
                          ? 'bg-[var(--bg-subcard)] border-t border-[var(--border-hairline)]'
                          : 'pointer-events-none'
                      }`}
                    >
                      <td colSpan={12} className="p-0">
                        <div
                          className={`ws-detail-sticky sticky left-0 w-[100cqi] max-w-full box-border grid grid-cols-[minmax(0,1fr)] transition-[grid-template-rows,opacity] duration-[240ms] ease-burn-out motion-reduce:transition-none ${
                            isExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
                          }`}
                        >
                          <div className="overflow-hidden min-h-0 min-w-0 text-xs leading-normal">
                            <div className="px-2 py-2.5 sm:px-4 sm:py-3.5 min-w-0">
                              <div
                                className={`glass-subcard rounded-xl p-2.5 sm:p-4 space-y-3 min-w-0 transition-[transform,opacity] duration-[220ms] ease-burn-out motion-reduce:transition-none ${
                                  isExpanded
                                    ? 'opacity-100 translate-y-0 scale-100'
                                    : 'opacity-0 -translate-y-1.5 scale-[0.992]'
                                }`}
                              >
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                <div className="flex flex-wrap items-center gap-2 min-w-0">
                                  <span className="font-semibold text-[var(--ink-primary)] flex items-center gap-2">
                                    <MessageSquare className="w-4 h-4 text-[var(--accent-teal)]" />
                                    Workspace Chats ({ws.chats.length})
                                  </span>
                                  <span className="text-[11px] font-mono text-[var(--ink-tertiary)] break-all sm:break-normal min-w-0">{ws.workspace}</span>
                                </div>
                                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular text-[var(--ink-tertiary)]">
                                  <span>
                                    Created:{' '}
                                    <span className="text-[var(--ink-primary)]">
                                      {formatPreciseDateTime(ws.startedAt).date}{' '}
                                      {formatPreciseDateTime(ws.startedAt).time}
                                    </span>
                                  </span>
                                  <span>•</span>
                                  <span>
                                    Last modified:{' '}
                                    <span className="text-[var(--accent-teal)] font-medium">
                                      {formatPreciseDateTime(ws.lastActiveAt).date}{' '}
                                      {formatPreciseDateTime(ws.lastActiveAt).time}
                                    </span>
                                  </span>
                                </div>
                              </div>

                              <div className="space-y-2.5">
                                {ws.chats.map((chat, chatIdx) => {
                                  const chatKey = `${chat.source}:${chat.sessionId}`;
                                  const isChatExpanded = expandedChats.has(chatKey);
                                  const isEmptyCreatedChat =
                                    chat.turns === 0 &&
                                    (chat.primaryModel === 'none' || chat.primaryModelLabel === '—');
                                  const hasCustomChatTitle =
                                    Boolean(chat.sessionTitle) && chat.sessionTitle !== chat.sessionId;
                                  const chatModels = getSessionModelBreakdown(chat.turnHistory);
                                  const groupedChatModels = groupChatModelsForDisplay(chatModels);
                                  const subagentSummary = getSessionSubagentBreakdown(chat.turnHistory);
                                  const allTimeChatSubagents =
                                    analytics.allTimeSubagentsByChatKey.get(chatKey) || [];
                                  const activeSubIds = new Set(
                                    subagentSummary.subagents.map((s) => s.subagentId)
                                  );
                                  const outOfRangeSubagents =
                                    timeRange === 'all'
                                      ? []
                                      : allTimeChatSubagents.filter(
                                          (s) => !activeSubIds.has(s.subagentId)
                                        );
                                  const created = formatPreciseDateTime(chat.startedAt);
                                  const modified = formatPreciseDateTime(chat.lastActiveAt);
                                  const safeChatDomId = `${chat.source}-${chat.sessionId}`.replace(/[^a-zA-Z0-9_-]/g, '_');
                                  const modelsHeadingId = `chat-models-${safeChatDomId}`;
                                  const subagentsHeadingId = `chat-subagents-${safeChatDomId}`;

                                  return (
                                    <div
                                      key={chatKey}
                                      className={`glass-control rounded-xl overflow-hidden min-w-0 transition-colors duration-150 hover:border-[var(--border-strong)] ${
                                        isExpanded ? 'animate-burn-chat-card' : ''
                                      }`}
                                      style={
                                        isExpanded
                                          ? { animationDelay: `${Math.min(chatIdx * 28, 140)}ms` }
                                          : undefined
                                      }
                                    >
                                      <div
                                        onClick={() => toggleSetKey(setExpandedChats, chatKey)}
                                        className="p-2.5 sm:p-3 hover:bg-[var(--table-hover)] transition-colors cursor-pointer space-y-2"
                                      >
                                        <div className="flex flex-wrap items-center justify-between gap-3">
                                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                                            <button
                                              type="button"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                toggleSetKey(setExpandedChats, chatKey);
                                              }}
                                              className="p-0.5 rounded hover:bg-[var(--table-hover)] text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)] active:scale-95 transition shrink-0 select-none"
                                              title={
                                                isChatExpanded
                                                  ? 'Hide detailed model & subagent metrics'
                                                  : 'Show detailed model & subagent metrics'
                                              }
                                            >
                                              <ChevronRight
                                                className={`w-3.5 h-3.5 transition-transform duration-200 ease-burn-out motion-reduce:transition-none ${
                                                  isChatExpanded ? 'rotate-90 text-[var(--accent-teal)]' : ''
                                                }`}
                                              />
                                            </button>

                                            <ToolBadge source={chat.source} surface={chat.surface} compact />

                                            <span
                                              className="text-xs font-medium text-[var(--ink-primary)] min-w-0 flex-1 sm:flex-initial truncate max-w-full sm:max-w-[380px] lg:max-w-[480px]"
                                              title={`${chat.sessionTitle || chat.sessionId} (${chat.sessionId})`}
                                            >
                                              {isEmptyCreatedChat && !hasCustomChatTitle ? (
                                                <>
                                                  <span className="text-[var(--ink-secondary)]">Untitled chat</span>{' '}
                                                  <span className="font-mono text-[11px] text-[var(--ink-tertiary)]">
                                                    ({chat.sessionId.slice(0, 8)})
                                                  </span>
                                                </>
                                              ) : (
                                                chat.sessionTitle || chat.sessionId
                                              )}
                                            </span>

                                            {chat.forkedFromId && (
                                              <span
                                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[var(--accent-teal-soft)] border border-[var(--accent-teal-border)] text-[10px] font-mono text-[var(--accent-teal)] shrink-0"
                                                title={`Forked from ${chat.forkedFromId}`}
                                              >
                                                <GitFork className="w-2.5 h-2.5 shrink-0" />
                                                Fork
                                              </span>
                                            )}

                                            {isEmptyCreatedChat && (
                                              <span
                                                className="inline-flex items-center px-1.5 py-0.5 rounded-md glass-subcard text-[10px] font-mono text-[var(--ink-tertiary)] shrink-0"
                                                title="Chat created with 0 turns so far"
                                              >
                                                Empty
                                              </span>
                                            )}

                                            {(() => {
                                              const regularSubs = subagentSummary.subagents.filter(
                                                (s) => s.subagentName !== '/btw'
                                              );
                                              const btwEntry = subagentSummary.subagents.find(
                                                (s) => s.subagentName === '/btw'
                                              );
                                              const outRegularSubs = outOfRangeSubagents.filter(
                                                (s) => s.subagentName !== '/btw'
                                              );
                                              const outBtwEntry = outOfRangeSubagents.find(
                                                (s) => s.subagentName === '/btw'
                                              );
                                              const outParts: string[] = [];
                                              if (outRegularSubs.length > 0) {
                                                outParts.push(
                                                  `${outRegularSubs.length} ${outRegularSubs.length === 1 ? 'subagent' : 'subagents'}`
                                                );
                                              }
                                              if (outBtwEntry) {
                                                const btwCount = outBtwEntry.runs?.length || 1;
                                                outParts.push(btwCount > 1 ? `${btwCount} /btw` : '/btw');
                                              }
                                              const outTooltipNames = outOfRangeSubagents
                                                .map((s) => {
                                                  const runTitle = s.runs?.[0]?.title;
                                                  const label =
                                                    s.subagentName !== '/btw' &&
                                                    runTitle &&
                                                    runTitle !== s.subagentName
                                                      ? `${s.subagentName} (${runTitle})`
                                                      : s.subagentName;
                                                  const lastTs = s.runs?.[0]?.lastActiveAt;
                                                  const dateStr = lastTs ? formatPreciseDateTime(lastTs).date : '';
                                                  return dateStr && dateStr !== '—' ? `${label} · ${dateStr}` : label;
                                                })
                                                .join(', ');
                                              return (
                                                <>
                                                  {regularSubs.length > 0 && (
                                                    <span
                                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[var(--accent-violet-soft)] border border-[var(--accent-violet-border)] text-[10px] font-mono text-[var(--accent-violet)] shrink-0"
                                                      title={`Includes ${regularSubs.length} rolled-up subagent tool(s): ${regularSubs.map((s) => s.subagentName).join(', ')}`}
                                                    >
                                                      <Bot className="w-2.5 h-2.5 shrink-0" />
                                                      +{regularSubs.length}{' '}
                                                      {regularSubs.length === 1 ? 'subagent' : 'subagents'}
                                                    </span>
                                                  )}
                                                  {btwEntry && (
                                                    <button
                                                      type="button"
                                                      onClick={(e) => {
                                                        e.stopPropagation();
                                                        toggleSetKey(setExpandedBtwRows, `${chatKey}::/btw`);
                                                      }}
                                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[var(--accent-sky-soft)] hover:brightness-110 active:scale-95 border border-[var(--accent-sky-border)] text-[10px] font-mono text-[var(--accent-sky)] shrink-0 transition-all cursor-pointer"
                                                      title={`Click to show /btw titles (${btwEntry.runs?.length || 1} side-chat${(btwEntry.runs?.length || 1) === 1 ? '' : 's'} · ${btwEntry.turns}t · ${formatTokens(btwEntry.totalTokens)} tok · ${formatMoney(btwEntry.costUSD, currency)})`}
                                                    >
                                                      <MessageSquare className="w-2.5 h-2.5 shrink-0" />
                                                      +{(btwEntry.runs?.length || 0) > 1 ? `${btwEntry.runs!.length} ` : ''}/btw
                                                      <ChevronRight
                                                        className={`w-2.5 h-2.5 transition-transform duration-150 ease-burn-out motion-reduce:transition-none ${
                                                          expandedBtwRows.has(`${chatKey}::/btw`) ? 'rotate-90' : ''
                                                        }`}
                                                      />
                                                    </button>
                                                  )}
                                                  {outParts.length > 0 && (
                                                    <button
                                                      type="button"
                                                      onClick={(e) => {
                                                        e.stopPropagation();
                                                        setTimeRange('all');
                                                      }}
                                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-dashed border-[var(--border-strong)] bg-[var(--bg-elevated)] hover:border-[var(--accent-violet-border)] hover:text-[var(--accent-violet)] text-[10px] font-mono text-[var(--ink-tertiary)] shrink-0 transition-colors cursor-pointer"
                                                      title={`Ran outside ${periodBadgeLabel}: ${outTooltipNames}. Click to switch to ALL time.`}
                                                    >
                                                      <Bot className="w-2.5 h-2.5 shrink-0 opacity-75" />
                                                      {outParts.join(' · ')} (outside {periodBadgeLabel})
                                                    </button>
                                                  )}
                                                </>
                                              );
                                            })()}

                                            <span className="text-[10.5px] font-mono tabular text-[var(--ink-tertiary)]">
                                              {created.date} {created.time} →{' '}
                                              <span className="text-[var(--accent-teal)]">
                                                {modified.date} {modified.time}
                                              </span>{' '}
                                              <span>({formatRelativeTime(chat.lastActiveAt)})</span>
                                            </span>
                                          </div>

                                          <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono tabular">
                                            <span className="text-[var(--ink-tertiary)]">
                                              Turns <strong className="text-[var(--ink-primary)]">{chat.turns}</strong>
                                            </span>
                                            <span className="text-[var(--ink-tertiary)]">
                                              In/Out{' '}
                                              <span className="text-[var(--ink-primary)]">{formatTokens(chat.inputTokens)}</span>
                                              <span className="mx-0.5">/</span>
                                              <span className="text-[var(--ink-secondary)]">{formatTokens(chat.outputTokens)}</span>
                                            </span>
                                            <span className="text-[var(--tool-antigravity)]">
                                              Cache {formatTokens(chat.cacheReadTokens)}
                                            </span>
                                            <span className="text-[var(--ink-primary)] font-medium">
                                              Total {formatTokens(chat.totalTokens)}
                                            </span>
                                            <span className="text-[var(--tool-claude)]">
                                              Saved {formatMoney(chat.cacheSavingsUSD, currency)}
                                            </span>
                                            <span className="text-[var(--accent-teal)] font-semibold">
                                              {formatMoney(chat.costUSD, currency)}
                                            </span>
                                          </div>
                                        </div>

                                        {(() => {
                                          if (groupedChatModels.length === 0) {
                                            return (
                                              <div className="flex flex-wrap items-center gap-1.5 pl-0 sm:pl-6 text-[10.5px] font-mono text-[var(--ink-tertiary)]">
                                                <Cpu className="w-3 h-3 text-[var(--ink-tertiary)]" />
                                                {isEmptyCreatedChat ? (
                                                  <span>Created · 0 turns yet</span>
                                                ) : (
                                                  <>
                                                    <span>{chat.primaryModelLabel}</span>
                                                    <span>·</span>
                                                    <span>No usage in {periodBadgeLabel}</span>
                                                  </>
                                                )}
                                              </div>
                                            );
                                          }
                                          const previewGroups = groupedChatModels.slice(0, 3);
                                          const extraGroups = groupedChatModels.slice(3);
                                          return (
                                            <div className="flex flex-wrap items-center gap-1.5 pl-0 sm:pl-6">
                                              <span className="inline-flex items-center gap-1 text-[10.5px] font-mono text-[var(--ink-tertiary)] mr-1">
                                                <Cpu className="w-3 h-3 text-[var(--accent-teal)]" />
                                                Models ({groupedChatModels.length}):
                                              </span>
                                              {previewGroups.map((g) => {
                                                const costShare =
                                                  chat.costUSD > 0 ? (g.costUSD / chat.costUSD) * 100 : 0;
                                                const modelRate = resolveDisplayRateAt(
                                                  g.normalizedModel,
                                                  g.modelLabel,
                                                  snapshot?.pricing,
                                                  analytics.periodRefIso
                                                );
                                                const variantTooltip =
                                                  g.variants.length > 1
                                                    ? ` · Tiers: ${g.variants.map((v) => `${v.effort || v.item.modelLabel} (${v.item.turns}t, ${formatMoney(v.item.costUSD, currency)})`).join(', ')}`
                                                    : '';
                                                const orchTooltip = g.orchestratorRoles
                                                  ? ` · Planner: ${g.orchestratorRoles.planner.turns}t ${formatTokens(g.orchestratorRoles.planner.totalTokens)} ${formatMoney(g.orchestratorRoles.planner.costUSD, currency)} · Executor: ${g.orchestratorRoles.executor.turns}t ${formatTokens(g.orchestratorRoles.executor.totalTokens)} ${formatMoney(g.orchestratorRoles.executor.costUSD, currency)}`
                                                  : '';
                                                return (
                                                  <span
                                                    key={g.groupKey}
                                                    className="inline-flex flex-wrap items-center gap-1.5 max-w-full px-2 py-0.5 rounded-md glass-subcard text-[10.5px] font-mono tabular text-[var(--ink-secondary)]"
                                                    title={`Input: ${formatTokens(g.inputTokens)} · Cache Read: ${formatTokens(g.cacheReadTokens)} · Output: ${formatTokens(g.outputTokens)} · Total: ${formatTokens(g.totalTokens)} · Saved: ${formatMoney(g.cacheSavingsUSD, currency)}${variantTooltip}${orchTooltip}`}
                                                  >
                                                    <span
                                                      className="size-1.5 rounded-full shrink-0"
                                                      style={{ backgroundColor: g.dotColor }}
                                                    />
                                                    <span className="text-[var(--ink-primary)] font-medium">
                                                      {g.baseName}
                                                    </span>
                                                    {g.orchestratorRoles ? (
                                                      <span
                                                        className="text-[var(--accent-teal)] text-[9.5px] font-semibold"
                                                        title={`${g.orchestratorRoles.planner.turns} Planner turns · ${g.orchestratorRoles.executor.turns} Executor turns`}
                                                      >
                                                        {g.orchestratorRoles.planner.turns}P/{g.orchestratorRoles.executor.turns}E
                                                      </span>
                                                    ) : g.variants.length === 1 && g.variants[0].effort ? (
                                                      <span className="px-1 py-0 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[9.5px] uppercase text-[var(--ink-secondary)]">
                                                        {g.variants[0].effort}
                                                      </span>
                                                    ) : g.variants.length > 1 ? (
                                                      <span className="px-1 py-0 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[9.5px] text-[var(--ink-secondary)]">
                                                        {g.variants.length} tiers
                                                      </span>
                                                    ) : null}
                                                    {isPromoActive(modelRate, analytics.periodRefIso) && (
                                                      <span
                                                        className="px-1 py-0 rounded text-[9px] font-semibold bg-[var(--accent-amber-soft)] text-[var(--accent-amber)] border border-[var(--accent-amber-border)]"
                                                        title={modelRate?.promoNote || 'Active promotional rate'}
                                                      >
                                                        PROMO
                                                      </span>
                                                    )}
                                                    <span className="text-[var(--ink-tertiary)]">
                                                      · {g.turns}t
                                                    </span>
                                                    <span className="text-[var(--accent-teal)] font-semibold">
                                                      · {formatMoney(g.costUSD, currency)}
                                                    </span>
                                                    <span className="text-[var(--ink-tertiary)]">
                                                      ({costShare.toFixed(0)}%)
                                                    </span>
                                                  </span>
                                                );
                                              })}
                                              {extraGroups.length > 0 && (
                                                <span
                                                  className="px-2 py-0.5 rounded-md glass-control text-[10px] font-mono tabular text-[var(--ink-secondary)]"
                                                  title={extraGroups
                                                    .map(
                                                      (g) =>
                                                        `${g.baseName}: ${g.turns}t · ${formatMoney(g.costUSD, currency)}`
                                                    )
                                                    .join(' · ')}
                                                >
                                                  +{extraGroups.length} more
                                                </span>
                                              )}
                                            </div>
                                          );
                                        })()}

                                        {subagentSummary.subagents.length > 0 && (() => {
                                          const btwSub = subagentSummary.subagents.find(
                                            (s) => s.subagentName === '/btw'
                                          );
                                          const btwRowKey = `${chatKey}::/btw`;
                                          const isBtwExpanded = expandedBtwRows.has(btwRowKey);
                                          return (
                                            <div className="space-y-1.5 pl-0 sm:pl-6">
                                              <div className="flex flex-wrap items-center gap-1.5">
                                                <span className="inline-flex items-center gap-1 text-[10.5px] font-mono text-[var(--accent-violet)] mr-1">
                                                  <Bot className="w-3 h-3" />
                                                  {btwSub
                                                    ? subagentSummary.subagents.every((s) => s.subagentName === '/btw')
                                                      ? 'Side Chats:'
                                                      : `Subagents & /btw (${subagentSummary.subagents.length}):`
                                                    : `Subagents (${subagentSummary.subagents.length}):`}
                                                </span>
                                                {subagentSummary.subagents.map((sub) => {
                                                  const isBtw = sub.subagentName === '/btw';
                                                  const costShare =
                                                    chat.costUSD > 0 ? (sub.costUSD / chat.costUSD) * 100 : 0;
                                                  const primarySubModel = sub.models[0]?.modelLabel || '';
                                                  const extraSubModels = Math.max(0, sub.models.length - 1);
                                                  const modelsTooltip = sub.models
                                                    .map(
                                                      (m) =>
                                                        `${m.modelLabel} (${m.turns}t, ${formatMoney(m.costUSD, currency)})`
                                                    )
                                                    .join(' · ');
                                                  const runCount = sub.runs?.length || 0;
                                                  if (isBtw && runCount > 0) {
                                                    return (
                                                      <button
                                                        key={sub.subagentId}
                                                        type="button"
                                                        onClick={(e) => {
                                                          e.stopPropagation();
                                                          toggleSetKey(setExpandedBtwRows, btwRowKey);
                                                        }}
                                                        className="inline-flex flex-wrap items-center gap-1.5 max-w-full px-2 py-0.5 rounded-md text-[10.5px] font-mono tabular bg-[var(--accent-sky-soft)] hover:brightness-110 border border-[var(--accent-sky-border)] text-[var(--ink-primary)] transition-all cursor-pointer"
                                                        title={`Click to ${isBtwExpanded ? 'hide' : 'show'} /btw titles · Input: ${formatTokens(sub.inputTokens)} · Cache Read: ${formatTokens(sub.cacheReadTokens)} · Output: ${formatTokens(sub.outputTokens)} · Saved: ${formatMoney(sub.cacheSavingsUSD, currency)}${modelsTooltip ? ` · Models: ${modelsTooltip}` : ''}`}
                                                      >
                                                        <ChevronRight
                                                          className={`w-3 h-3 text-[var(--accent-sky)] shrink-0 transition-transform duration-150 ${
                                                            isBtwExpanded ? 'rotate-90' : ''
                                                          }`}
                                                        />
                                                        <span className="font-semibold text-[var(--accent-sky)]">
                                                          {sub.subagentName}
                                                          {runCount > 1 ? ` (${runCount})` : ''}
                                                        </span>
                                                        {primarySubModel && (
                                                          <span className="text-[var(--ink-secondary)]">
                                                            [{primarySubModel}
                                                            {extraSubModels > 0 ? ` +${extraSubModels}` : ''}]
                                                          </span>
                                                        )}
                                                        <span className="text-[var(--ink-tertiary)]">· {sub.turns}t</span>
                                                        <span className="text-[var(--ink-secondary)]">
                                                          · {formatTokens(sub.totalTokens)}
                                                        </span>
                                                        <span className="text-[var(--accent-teal)] font-semibold">
                                                          · {formatMoney(sub.costUSD, currency)}
                                                        </span>
                                                        <span className="text-[var(--ink-tertiary)]">({costShare.toFixed(0)}%)</span>
                                                      </button>
                                                    );
                                                  }
                                                  const runTitle =
                                                    !isBtw &&
                                                    sub.runs?.[0]?.title &&
                                                    sub.runs[0].title !== sub.subagentName
                                                      ? sub.runs[0].title
                                                      : '';
                                                  return (
                                                    <span
                                                      key={sub.subagentId}
                                                      className={`inline-flex flex-wrap items-center gap-1.5 max-w-full px-2 py-0.5 rounded-md text-[10.5px] font-mono tabular border ${
                                                        isBtw
                                                          ? 'bg-[var(--accent-sky-soft)] border-[var(--accent-sky-border)] text-[var(--ink-primary)]'
                                                          : 'bg-[var(--accent-violet-soft)] border-[var(--accent-violet-border)] text-[var(--ink-primary)]'
                                                      }`}
                                                      title={`${isBtw ? 'Side-chat /btw (preserved after Esc)' : `Subagent: ${sub.subagentName}${runTitle ? ` — ${runTitle}` : ''} (${sub.subagentId})`} · Input: ${formatTokens(sub.inputTokens)} · Cache Read: ${formatTokens(sub.cacheReadTokens)} · Output: ${formatTokens(sub.outputTokens)} · Saved: ${formatMoney(sub.cacheSavingsUSD, currency)}${modelsTooltip ? ` · Models: ${modelsTooltip}` : ''}`}
                                                    >
                                                      <span
                                                        className="h-1.5 w-1.5 rounded-full shrink-0"
                                                        style={{ backgroundColor: isBtw ? 'var(--accent-sky)' : 'var(--accent-violet)' }}
                                                      />
                                                      <span
                                                        className="font-semibold"
                                                        style={{ color: isBtw ? 'var(--accent-sky)' : 'var(--accent-violet)' }}
                                                      >
                                                        {sub.subagentName}
                                                      </span>
                                                      {runTitle && (
                                                        <span className="text-[var(--ink-primary)]">
                                                          · {runTitle}
                                                        </span>
                                                      )}
                                                      {primarySubModel && (
                                                        <span className="text-[var(--ink-secondary)]">
                                                          [{primarySubModel}
                                                          {extraSubModels > 0 ? ` +${extraSubModels}` : ''}]
                                                        </span>
                                                      )}
                                                      <span className="text-[var(--ink-tertiary)]">· {sub.turns}t</span>
                                                      <span className="text-[var(--ink-secondary)]">
                                                        · {formatTokens(sub.totalTokens)}
                                                      </span>
                                                      <span className="text-[var(--accent-teal)] font-semibold">
                                                        · {formatMoney(sub.costUSD, currency)}
                                                      </span>
                                                      <span className="text-[var(--ink-tertiary)]">({costShare.toFixed(0)}%)</span>
                                                    </span>
                                                  );
                                                })}
                                              </div>

                                              {btwSub && btwSub.runs && btwSub.runs.length > 0 && (
                                                <div
                                                  aria-hidden={!isBtwExpanded}
                                                  onClick={(e) => e.stopPropagation()}
                                                  className={`grid grid-cols-[minmax(0,1fr)] transition-[grid-template-rows,opacity] duration-200 ease-burn-out motion-reduce:transition-none ${
                                                    isBtwExpanded
                                                      ? 'grid-rows-[1fr] opacity-100'
                                                      : 'grid-rows-[0fr] opacity-0 pointer-events-none'
                                                  }`}
                                                >
                                                  <div className="overflow-hidden min-h-0">
                                                    <div
                                                      className={`rounded-lg bg-[var(--accent-sky-soft)] border border-[var(--accent-sky-border)] px-2.5 py-2 space-y-1.5 cursor-default transition-transform duration-200 ease-burn-out motion-reduce:transition-none ${
                                                        isBtwExpanded ? 'translate-y-0' : '-translate-y-1'
                                                      }`}
                                                    >
                                                      <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--accent-sky)] font-semibold flex items-center gap-1.5">
                                                        <MessageSquare className="w-3 h-3" />
                                                        <span>/btw Side Chats ({btwSub.runs.length})</span>
                                                      </div>
                                                      <div className="divide-y divide-[var(--border-hairline)]">
                                                        {btwSub.runs.map((run) => {
                                                          const runDt = formatPreciseDateTime(run.lastActiveAt || run.startedAt);
                                                          const runModel = run.models[0]?.modelLabel || '';
                                                          return (
                                                            <div
                                                              key={run.runId}
                                                              className="py-1 first:pt-0.5 last:pb-0 flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-mono tabular"
                                                            >
                                                              <div className="flex items-center gap-1.5 min-w-0">
                                                                <span className="text-[var(--accent-sky)] shrink-0">↳</span>
                                                                <span
                                                                  className="text-[var(--ink-primary)] font-medium truncate max-w-[260px] sm:max-w-[440px]"
                                                                  title={run.title}
                                                                >
                                                                  {run.title}
                                                                </span>
                                                                {runDt.date !== '—' && (
                                                                  <span className="text-[10px] text-[var(--ink-tertiary)] shrink-0">
                                                                    ({runDt.date} {runDt.time})
                                                                  </span>
                                                                )}
                                                              </div>
                                                              <div className="flex items-center gap-2 shrink-0 text-[10px]">
                                                                {runModel && (
                                                                  <span className="text-[var(--ink-secondary)]">[{runModel}]</span>
                                                                )}
                                                                <span className="text-[var(--ink-tertiary)]">{run.turns}t</span>
                                                                <span className="text-[var(--ink-secondary)]">
                                                                  {formatTokens(run.totalTokens)}
                                                                </span>
                                                                <span className="text-[var(--accent-teal)] font-semibold">
                                                                  {formatMoney(run.costUSD, currency)}
                                                                </span>
                                                              </div>
                                                            </div>
                                                          );
                                                        })}
                                                      </div>
                                                    </div>
                                                  </div>
                                                </div>
                                              )}
                                            </div>
                                          );
                                        })()}
                                      </div>

                                      <div
                                        aria-hidden={!isChatExpanded}
                                        className={`grid grid-cols-[minmax(0,1fr)] transition-[grid-template-rows,opacity] duration-[230ms] ease-burn-out motion-reduce:transition-none ${
                                          isChatExpanded
                                            ? 'grid-rows-[1fr] opacity-100'
                                            : 'grid-rows-[0fr] opacity-0 pointer-events-none'
                                        }`}
                                      >
                                        <div className="overflow-hidden min-h-0 min-w-0">
                                          <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-subcard)] p-2.5 sm:p-3.5 space-y-3 min-w-0">
                                            <div
                                              className={`rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] overflow-hidden min-w-0 max-w-full transition-[transform,opacity] duration-200 ease-burn-out motion-reduce:transition-none ${
                                                isChatExpanded
                                                  ? 'opacity-100 translate-y-0'
                                                  : 'opacity-0 translate-y-1'
                                              }`}
                                            >
                                              <div className="px-3 py-2 border-b border-[var(--border-hairline)] bg-[var(--table-head)] flex flex-wrap items-center justify-between gap-2">
                                                <span
                                                  id={modelsHeadingId}
                                                  className="inline-flex items-center gap-1.5 text-[10.5px] font-mono uppercase tracking-wider text-[var(--accent-teal)] font-semibold"
                                                >
                                                  <Cpu className="w-3.5 h-3.5 shrink-0" />
                                                  <span>
                                                    Models Breakdown ({groupedChatModels.length}
                                                    {chatModels.length > groupedChatModels.length
                                                      ? ` · ${chatModels.length} tiers`
                                                      : ''}
                                                    )
                                                  </span>
                                                </span>
                                                <span className="text-[10.5px] font-mono tabular text-[var(--ink-tertiary)]">
                                                  Sorted by API spend · {chat.turns} turns
                                                </span>
                                              </div>

                                              <div
                                                tabIndex={0}
                                                role="region"
                                                aria-labelledby={modelsHeadingId}
                                                className="burn-detail-table-wrap table-scroll w-full min-w-0 max-w-full overflow-x-auto md:max-h-80 md:overflow-y-auto [container-type:inline-size]"
                                              >
                                                <table className="burn-detail-table w-full min-w-[680px] text-left border-separate border-spacing-0 text-xs">
                                                  <thead className="sticky top-0 z-[2]">
                                                    <tr>
                                                      <th
                                                        scope="col"
                                                        className="sticky top-0 left-0 z-[3] sticky-head-cell sticky-col-fade bg-[var(--bg-tooltip)] border-b border-[var(--border-hairline)] py-2 px-2.5 text-[10px] font-mono uppercase text-[var(--ink-tertiary)] text-left whitespace-nowrap"
                                                      >
                                                        Model
                                                      </th>
                                                      <th
                                                        scope="col"
                                                        className="sticky top-0 z-[2] sticky-head-cell bg-[var(--bg-tooltip)] border-b border-[var(--border-hairline)] py-2 px-2.5 text-right text-[10px] font-mono uppercase text-[var(--ink-tertiary)] whitespace-nowrap"
                                                      >
                                                        Turns
                                                      </th>
                                                      <th
                                                        scope="col"
                                                        className="sticky top-0 z-[2] sticky-head-cell bg-[var(--bg-tooltip)] border-b border-[var(--border-hairline)] py-2 px-2.5 text-right text-[10px] font-mono uppercase text-[var(--ink-tertiary)] whitespace-nowrap"
                                                      >
                                                        Input
                                                      </th>
                                                      <th
                                                        scope="col"
                                                        className="sticky top-0 z-[2] sticky-head-cell bg-[var(--bg-tooltip)] border-b border-[var(--border-hairline)] py-2 px-2.5 text-right text-[10px] font-mono uppercase text-[var(--ink-tertiary)] whitespace-nowrap"
                                                      >
                                                        Cache Read
                                                      </th>
                                                      <th
                                                        scope="col"
                                                        className="sticky top-0 z-[2] sticky-head-cell bg-[var(--bg-tooltip)] border-b border-[var(--border-hairline)] py-2 px-2.5 text-right text-[10px] font-mono uppercase text-[var(--ink-tertiary)] whitespace-nowrap"
                                                      >
                                                        Output
                                                      </th>
                                                      <th
                                                        scope="col"
                                                        className="sticky top-0 z-[2] sticky-head-cell bg-[var(--bg-tooltip)] border-b border-[var(--border-hairline)] py-2 px-2.5 text-right text-[10px] font-mono uppercase text-[var(--ink-tertiary)] whitespace-nowrap"
                                                      >
                                                        Total Tok
                                                      </th>
                                                      <th
                                                        scope="col"
                                                        className="sticky top-0 z-[2] sticky-head-cell bg-[var(--bg-tooltip)] border-b border-[var(--border-hairline)] py-2 px-2.5 text-right text-[10px] font-mono uppercase text-[var(--ink-tertiary)] whitespace-nowrap"
                                                      >
                                                        Saved
                                                      </th>
                                                      <th
                                                        scope="col"
                                                        className="sticky top-0 z-[2] sticky-head-cell bg-[var(--bg-tooltip)] border-b border-[var(--border-hairline)] py-2 px-2.5 text-right text-[10px] font-mono uppercase text-[var(--ink-tertiary)] whitespace-nowrap"
                                                      >
                                                        API Cost
                                                      </th>
                                                      <th
                                                        scope="col"
                                                        className="sticky top-0 z-[2] sticky-head-cell bg-[var(--bg-tooltip)] border-b border-[var(--border-hairline)] py-2 px-2.5 text-right text-[10px] font-mono uppercase text-[var(--ink-tertiary)] whitespace-nowrap"
                                                      >
                                                        Share
                                                      </th>
                                                    </tr>
                                                  </thead>
                                                  <tbody className="tabular-nums">
                                                    {groupedChatModels.length === 0 && (
                                                      <tr>
                                                        <td
                                                          colSpan={9}
                                                          className="py-4 px-3 text-center text-[11px] font-mono text-[var(--ink-tertiary)]"
                                                        >
                                                          {isEmptyCreatedChat
                                                            ? 'Empty chat — created with 0 turns (no model usage yet).'
                                                            : `No model usage recorded in ${periodBadgeLabel} (primary model: ${chat.primaryModelLabel}).`}
                                                        </td>
                                                      </tr>
                                                    )}
                                                    {groupedChatModels.map((g, idx) => {
                                                      const costShare =
                                                        chat.costUSD > 0 ? (g.costUSD / chat.costUSD) * 100 : 0;
                                                      const modelRate = resolveDisplayRateAt(
                                                        g.normalizedModel,
                                                        g.modelLabel,
                                                        snapshot?.pricing,
                                                        analytics.periodRefIso
                                                      );
                                                      const rowKey = `${chatKey}::${g.groupKey}`;
                                                      const canExpandGroup =
                                                        Boolean(g.orchestratorRoles) || g.variants.length > 1;
                                                      const defaultOpen =
                                                        Boolean(g.orchestratorRoles) &&
                                                        groupedChatModels.length <= 2;
                                                      const isGroupExpanded =
                                                        canExpandGroup &&
                                                        (toggledChatModelGroups.has(rowKey)
                                                          ? !defaultOpen
                                                          : defaultOpen);

                                                      return (
                                                        <React.Fragment key={rowKey}>
                                                          <tr
                                                            onClick={
                                                              canExpandGroup
                                                                ? () =>
                                                                    toggleSetKey(setToggledChatModelGroups, rowKey)
                                                                : undefined
                                                            }
                                                            className={`group/mrow hover:bg-[var(--table-hover)] transition-colors ${
                                                              canExpandGroup ? 'cursor-pointer select-none' : ''
                                                            }`}
                                                          >
                                                            <th
                                                              scope="row"
                                                              className="sticky left-0 z-[1] sticky-col-fade bg-[var(--bg-tooltip)] max-w-[220px] lg:max-w-[280px] xl:max-w-[340px] py-2 px-2.5 font-mono font-normal text-left whitespace-nowrap border-b border-[var(--border-hairline)]"
                                                            >
                                                              <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 min-w-0 max-w-full">
                                                                <span className="w-4 text-[10px] text-[var(--ink-tertiary)] tabular-nums shrink-0">
                                                                  {idx + 1}.
                                                                </span>
                                                                {canExpandGroup ? (
                                                                  <ChevronRight
                                                                    className={`w-3 h-3 text-[var(--ink-tertiary)] shrink-0 transition-transform duration-150 ease-burn-out motion-reduce:transition-none ${
                                                                      isGroupExpanded
                                                                        ? 'rotate-90 text-[var(--accent-teal)]'
                                                                        : ''
                                                                    }`}
                                                                  />
                                                                ) : (
                                                                  <span className="w-3 shrink-0" />
                                                                )}
                                                                <span
                                                                  className="size-1.5 rounded-full shrink-0"
                                                                  style={{ backgroundColor: g.dotColor }}
                                                                />
                                                                <span
                                                                  className="font-medium text-[var(--ink-primary)] truncate"
                                                                  title={g.baseName}
                                                                >
                                                                  {g.baseName}
                                                                </span>
                                                                {g.orchestratorRoles ? (
                                                                  <span
                                                                    className="px-1.5 py-0 rounded text-[9.5px] bg-[var(--accent-teal-soft)] border border-[var(--accent-teal-border)] text-[var(--accent-teal)] font-medium shrink-0"
                                                                    title={`${g.orchestratorRoles.planner.turns} Planner turns · ${g.orchestratorRoles.executor.turns} Executor turns`}
                                                                  >
                                                                    {g.orchestratorRoles.planner.turns}P /{' '}
                                                                    {g.orchestratorRoles.executor.turns}E
                                                                  </span>
                                                                ) : g.variants.length === 1 && g.variants[0].effort ? (
                                                                  <span className="px-1.5 py-0 rounded text-[9.5px] uppercase bg-[var(--bg-subcard)] border border-[var(--border-hairline)] text-[var(--ink-secondary)] shrink-0">
                                                                    {g.variants[0].effort}
                                                                  </span>
                                                                ) : g.variants.length > 1 ? (
                                                                  <span className="inline-flex items-center gap-1 shrink-0">
                                                                    {g.variants.map((v) => (
                                                                      <span
                                                                        key={v.item.modelLabel}
                                                                        className="px-1.5 py-0 rounded text-[9.5px] uppercase bg-[var(--bg-subcard)] border border-[var(--border-hairline)] text-[var(--ink-secondary)]"
                                                                      >
                                                                        {v.effort || v.item.modelLabel}
                                                                      </span>
                                                                    ))}
                                                                  </span>
                                                                ) : null}
                                                                {isPromoActive(modelRate, analytics.periodRefIso) && (
                                                                  <span
                                                                    className="px-1.5 py-0 rounded text-[9px] font-mono font-semibold bg-[var(--accent-amber-soft)] text-[var(--accent-amber)] border border-[var(--accent-amber-border)] shrink-0"
                                                                    title={
                                                                      modelRate?.promoNote || 'Active promotional rate'
                                                                    }
                                                                  >
                                                                    PROMO
                                                                  </span>
                                                                )}
                                                              </div>
                                                            </th>
                                                            <td className="py-2 px-2.5 text-right font-mono tabular text-[11px] text-[var(--ink-secondary)] border-b border-[var(--border-hairline)]">
                                                              {g.turns}
                                                            </td>
                                                            <td className="py-2 px-2.5 text-right font-mono tabular text-[11px] text-[var(--ink-tertiary)] border-b border-[var(--border-hairline)]">
                                                              {formatTokens(g.inputTokens)}
                                                            </td>
                                                            <td className="py-2 px-2.5 text-right font-mono tabular text-[11px] text-[var(--tool-antigravity)] border-b border-[var(--border-hairline)]">
                                                              {formatTokens(g.cacheReadTokens)}
                                                            </td>
                                                            <td className="py-2 px-2.5 text-right font-mono tabular text-[11px] text-[var(--ink-secondary)] border-b border-[var(--border-hairline)]">
                                                              {formatTokens(g.outputTokens)}
                                                            </td>
                                                            <td className="py-2 px-2.5 text-right font-mono tabular text-[11px] font-medium text-[var(--ink-primary)] border-b border-[var(--border-hairline)]">
                                                              {formatTokens(g.totalTokens)}
                                                            </td>
                                                            <td className="py-2 px-2.5 text-right font-mono tabular text-[11px] text-[var(--tool-claude)] border-b border-[var(--border-hairline)]">
                                                              {formatMoney(g.cacheSavingsUSD, currency)}
                                                            </td>
                                                            <td className="py-2 px-2.5 text-right font-mono tabular text-[11px] font-semibold text-[var(--accent-teal)] border-b border-[var(--border-hairline)]">
                                                              {formatMoney(g.costUSD, currency)}
                                                            </td>
                                                            <td className="py-2 px-2.5 text-right font-mono tabular text-[11px] border-b border-[var(--border-hairline)] whitespace-nowrap">
                                                              <CostShareBarCell sharePct={costShare} barColor={g.dotColor} />
                                                            </td>
                                                          </tr>

                                                          {isGroupExpanded &&
                                                            g.orchestratorRoles &&
                                                            ([
                                                              {
                                                                key: 'planner',
                                                                label: 'Planner',
                                                                data: g.orchestratorRoles.planner,
                                                                fallbackModel: getOrchestratorPhysicalFallbackKeys(
                                                                  g.normalizedModel
                                                                ).plannerFallbackName,
                                                                tone: 'text-[var(--tool-antigravity)]',
                                                                barColor: 'var(--tool-antigravity)',
                                                              },
                                                              {
                                                                key: 'executor',
                                                                label: 'Executor',
                                                                data: g.orchestratorRoles.executor,
                                                                fallbackModel: 'Gemini 4 Hydrogen',
                                                                tone: 'text-[var(--accent-amber)]',
                                                                barColor: 'var(--accent-amber)',
                                                              },
                                                            ] as const).map((roleItem, roleIdx) => {
                                                              const roleShare =
                                                                chat.costUSD > 0
                                                                  ? (roleItem.data.costUSD / chat.costUSD) * 100
                                                                  : 0;
                                                              const physName =
                                                                roleItem.data.models.length > 0
                                                                  ? roleItem.data.models.join(', ')
                                                                  : roleItem.fallbackModel;
                                                              const roleDelay = `${Math.min(roleIdx * 35, 105)}ms`;
                                                              return (
                                                                <tr
                                                                  key={`${rowKey}:${roleItem.key}`}
                                                                  style={{ animationDelay: roleDelay }}
                                                                  className="burn-detail-subrow animate-burn-subrow bg-[var(--bg-subcard)]/50 text-[10.5px] hover:bg-[var(--table-hover)]"
                                                                >
                                                                  <th
                                                                    scope="row"
                                                                    className="sticky left-0 z-[1] sticky-col-fade bg-[var(--bg-tooltip)] max-w-[220px] lg:max-w-[280px] xl:max-w-[340px] py-1.5 pl-10 pr-2.5 font-mono font-normal text-left whitespace-nowrap border-b border-[var(--border-hairline)] text-[10.5px]"
                                                                  >
                                                                    <div
                                                                      style={{ animationDelay: roleDelay }}
                                                                      className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 min-w-0 max-w-full animate-burn-subrow-inner"
                                                                    >
                                                                      <span className="text-[var(--ink-tertiary)] shrink-0">↳</span>
                                                                      <span className={`font-semibold shrink-0 ${roleItem.tone}`}>
                                                                        {roleItem.label}
                                                                      </span>
                                                                      <span
                                                                        className="text-[var(--ink-tertiary)] truncate"
                                                                        title={physName}
                                                                      >
                                                                        ({physName})
                                                                      </span>
                                                                    </div>
                                                                  </th>
                                                                  <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--ink-tertiary)] border-b border-[var(--border-hairline)]">
                                                                    {roleItem.data.turns}
                                                                  </td>
                                                                  <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--ink-tertiary)] border-b border-[var(--border-hairline)]">
                                                                    {formatTokens(roleItem.data.inputTokens)}
                                                                  </td>
                                                                  <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--tool-antigravity)] opacity-85 border-b border-[var(--border-hairline)]">
                                                                    {formatTokens(roleItem.data.cacheReadTokens)}
                                                                  </td>
                                                                  <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--ink-tertiary)] border-b border-[var(--border-hairline)]">
                                                                    {formatTokens(roleItem.data.outputTokens)}
                                                                  </td>
                                                                  <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--ink-secondary)] border-b border-[var(--border-hairline)]">
                                                                    {formatTokens(roleItem.data.totalTokens)}
                                                                  </td>
                                                                  <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--tool-claude)] opacity-85 border-b border-[var(--border-hairline)]">
                                                                    {formatMoney(roleItem.data.cacheSavingsUSD, currency)}
                                                                  </td>
                                                                  <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--accent-teal)] border-b border-[var(--border-hairline)]">
                                                                    {formatMoney(roleItem.data.costUSD, currency)}
                                                                  </td>
                                                                  <td className="py-1.5 px-2.5 text-right font-mono tabular border-b border-[var(--border-hairline)] whitespace-nowrap">
                                                                    <CostShareBarCell
                                                                      sharePct={roleShare}
                                                                      barColor={roleItem.barColor}
                                                                      muted
                                                                    />
                                                                  </td>
                                                                </tr>
                                                              );
                                                            })}

                                                          {isGroupExpanded &&
                                                            !g.orchestratorRoles &&
                                                            g.variants.length > 1 &&
                                                            g.variants.map((v, vIdx) => {
                                                              const vShare =
                                                                chat.costUSD > 0
                                                                  ? (v.item.costUSD / chat.costUSD) * 100
                                                                  : 0;
                                                              const vDelay = `${Math.min(vIdx * 35, 140)}ms`;
                                                              return (
                                                                <tr
                                                                  key={`${rowKey}::${v.item.modelLabel}`}
                                                                  style={{ animationDelay: vDelay }}
                                                                  className="burn-detail-subrow animate-burn-subrow bg-[var(--bg-subcard)]/50 text-[10.5px] hover:bg-[var(--table-hover)]"
                                                                >
                                                                  <th
                                                                    scope="row"
                                                                    className="sticky left-0 z-[1] sticky-col-fade bg-[var(--bg-tooltip)] max-w-[220px] lg:max-w-[280px] xl:max-w-[340px] py-1.5 pl-10 pr-2.5 font-mono font-normal text-left whitespace-nowrap border-b border-[var(--border-hairline)] text-[10.5px]"
                                                                  >
                                                                    <div
                                                                      style={{ animationDelay: vDelay }}
                                                                      className="inline-flex items-center gap-1.5 animate-burn-subrow-inner"
                                                                    >
                                                                      <span className="text-[var(--ink-tertiary)]">↳</span>
                                                                      <span className="px-1.5 py-0 rounded text-[9.5px] uppercase bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[var(--ink-secondary)] font-medium">
                                                                        {v.effort || v.item.modelLabel}
                                                                      </span>
                                                                    </div>
                                                                  </th>
                                                                  <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--ink-tertiary)] border-b border-[var(--border-hairline)]">
                                                                    {v.item.turns}
                                                                  </td>
                                                                  <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--ink-tertiary)] border-b border-[var(--border-hairline)]">
                                                                    {formatTokens(v.item.inputTokens)}
                                                                  </td>
                                                                  <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--tool-antigravity)] opacity-85 border-b border-[var(--border-hairline)]">
                                                                    {formatTokens(v.item.cacheReadTokens)}
                                                                  </td>
                                                                  <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--ink-tertiary)] border-b border-[var(--border-hairline)]">
                                                                    {formatTokens(v.item.outputTokens)}
                                                                  </td>
                                                                  <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--ink-secondary)] border-b border-[var(--border-hairline)]">
                                                                    {formatTokens(v.item.totalTokens)}
                                                                  </td>
                                                                  <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--tool-claude)] opacity-85 border-b border-[var(--border-hairline)]">
                                                                    {formatMoney(v.item.cacheSavingsUSD, currency)}
                                                                  </td>
                                                                  <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--accent-teal)] border-b border-[var(--border-hairline)]">
                                                                    {formatMoney(v.item.costUSD, currency)}
                                                                  </td>
                                                                  <td className="py-1.5 px-2.5 text-right font-mono tabular border-b border-[var(--border-hairline)] whitespace-nowrap">
                                                                    <CostShareBarCell
                                                                      sharePct={vShare}
                                                                      barColor={g.dotColor}
                                                                      muted
                                                                    />
                                                                  </td>
                                                                </tr>
                                                              );
                                                            })}
                                                        </React.Fragment>
                                                      );
                                                    })}
                                                  </tbody>
                                                  {groupedChatModels.length > 1 && (
                                                    <tfoot>
                                                      <tr className="burn-detail-tfoot-row bg-[var(--table-head)] font-mono tabular text-[11px]">
                                                        <th
                                                          scope="row"
                                                          className="sticky left-0 z-[1] sticky-col-fade bg-[var(--bg-tooltip)] max-w-[220px] lg:max-w-[280px] xl:max-w-[340px] py-2 px-2.5 font-mono font-semibold text-left text-[var(--ink-secondary)] whitespace-nowrap"
                                                        >
                                                          Total ({groupedChatModels.length} models)
                                                        </th>
                                                        <td className="py-2 px-2.5 text-right font-semibold text-[var(--ink-primary)]">
                                                          {chat.turns}
                                                        </td>
                                                        <td className="py-2 px-2.5 text-right text-[var(--ink-secondary)]">
                                                          {formatTokens(chat.inputTokens)}
                                                        </td>
                                                        <td className="py-2 px-2.5 text-right text-[var(--tool-antigravity)]">
                                                          {formatTokens(chat.cacheReadTokens)}
                                                        </td>
                                                        <td className="py-2 px-2.5 text-right text-[var(--ink-secondary)]">
                                                          {formatTokens(chat.outputTokens)}
                                                        </td>
                                                        <td className="py-2 px-2.5 text-right font-semibold text-[var(--ink-primary)]">
                                                          {formatTokens(chat.totalTokens)}
                                                        </td>
                                                        <td className="py-2 px-2.5 text-right font-medium text-[var(--tool-claude)]">
                                                          {formatMoney(chat.cacheSavingsUSD, currency)}
                                                        </td>
                                                        <td className="py-2 px-2.5 text-right font-semibold text-[var(--accent-teal)]">
                                                          {formatMoney(chat.costUSD, currency)}
                                                        </td>
                                                        <td className="py-2 px-2.5 text-right text-[var(--ink-secondary)]">
                                                          100.0%
                                                        </td>
                                                      </tr>
                                                    </tfoot>
                                                  )}
                                                </table>
                                              </div>
                                            </div>

                                            {subagentSummary.subagents.length > 0 && (
                                              <div
                                                className={`rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] overflow-hidden min-w-0 max-w-full transition-[transform,opacity] duration-200 delay-[40ms] ease-burn-out motion-reduce:transition-none ${
                                                  isChatExpanded
                                                    ? 'opacity-100 translate-y-0'
                                                    : 'opacity-0 translate-y-1.5'
                                                }`}
                                              >
                                                <div className="px-3 py-2 border-b border-[var(--border-hairline)] bg-[var(--table-head)] flex flex-wrap items-center justify-between gap-2">
                                                  <span
                                                    id={subagentsHeadingId}
                                                    className="inline-flex items-center gap-1.5 text-[10.5px] font-mono uppercase tracking-wider text-[var(--accent-violet)] font-semibold"
                                                  >
                                                    <Bot className="w-3.5 h-3.5 shrink-0" />
                                                    <span>Main Chat vs Subagent Tools Consumption</span>
                                                  </span>
                                                  <span className="text-[10.5px] font-mono tabular text-[var(--ink-tertiary)]">
                                                    {subagentSummary.subagents.length}{' '}
                                                    {subagentSummary.subagents.length === 1 ? 'agent' : 'agents'}
                                                  </span>
                                                </div>
                                                <div
                                                  tabIndex={0}
                                                  role="region"
                                                  aria-labelledby={subagentsHeadingId}
                                                  className="burn-detail-table-wrap table-scroll w-full min-w-0 max-w-full overflow-x-auto md:max-h-80 md:overflow-y-auto [container-type:inline-size]"
                                                >
                                                  <table className="burn-detail-table w-full min-w-[680px] text-left border-separate border-spacing-0 text-xs">
                                                    <thead className="sticky top-0 z-[2]">
                                                      <tr>
                                                        <th
                                                          scope="col"
                                                          className="sticky top-0 left-0 z-[3] sticky-head-cell sticky-col-fade bg-[var(--bg-tooltip)] border-b border-[var(--border-hairline)] py-2 px-2.5 text-[10px] font-mono uppercase text-[var(--ink-tertiary)] text-left whitespace-nowrap"
                                                        >
                                                          Agent / Tool
                                                        </th>
                                                        <th
                                                          scope="col"
                                                          className="sticky top-0 z-[2] sticky-head-cell bg-[var(--bg-tooltip)] border-b border-[var(--border-hairline)] py-2 px-2.5 text-right text-[10px] font-mono uppercase text-[var(--ink-tertiary)] whitespace-nowrap"
                                                        >
                                                          Turns
                                                        </th>
                                                        <th
                                                          scope="col"
                                                          className="sticky top-0 z-[2] sticky-head-cell bg-[var(--bg-tooltip)] border-b border-[var(--border-hairline)] py-2 px-2.5 text-right text-[10px] font-mono uppercase text-[var(--ink-tertiary)] whitespace-nowrap"
                                                        >
                                                          Input
                                                        </th>
                                                        <th
                                                          scope="col"
                                                          className="sticky top-0 z-[2] sticky-head-cell bg-[var(--bg-tooltip)] border-b border-[var(--border-hairline)] py-2 px-2.5 text-right text-[10px] font-mono uppercase text-[var(--ink-tertiary)] whitespace-nowrap"
                                                        >
                                                          Cache Read
                                                        </th>
                                                        <th
                                                          scope="col"
                                                          className="sticky top-0 z-[2] sticky-head-cell bg-[var(--bg-tooltip)] border-b border-[var(--border-hairline)] py-2 px-2.5 text-right text-[10px] font-mono uppercase text-[var(--ink-tertiary)] whitespace-nowrap"
                                                        >
                                                          Output
                                                        </th>
                                                        <th
                                                          scope="col"
                                                          className="sticky top-0 z-[2] sticky-head-cell bg-[var(--bg-tooltip)] border-b border-[var(--border-hairline)] py-2 px-2.5 text-right text-[10px] font-mono uppercase text-[var(--ink-tertiary)] whitespace-nowrap"
                                                        >
                                                          Total Tok
                                                        </th>
                                                        <th
                                                          scope="col"
                                                          className="sticky top-0 z-[2] sticky-head-cell bg-[var(--bg-tooltip)] border-b border-[var(--border-hairline)] py-2 px-2.5 text-right text-[10px] font-mono uppercase text-[var(--ink-tertiary)] whitespace-nowrap"
                                                        >
                                                          Saved
                                                        </th>
                                                        <th
                                                          scope="col"
                                                          className="sticky top-0 z-[2] sticky-head-cell bg-[var(--bg-tooltip)] border-b border-[var(--border-hairline)] py-2 px-2.5 text-right text-[10px] font-mono uppercase text-[var(--ink-tertiary)] whitespace-nowrap"
                                                        >
                                                          API Cost
                                                        </th>
                                                        <th
                                                          scope="col"
                                                          className="sticky top-0 z-[2] sticky-head-cell bg-[var(--bg-tooltip)] border-b border-[var(--border-hairline)] py-2 px-2.5 text-right text-[10px] font-mono uppercase text-[var(--ink-tertiary)] whitespace-nowrap"
                                                        >
                                                          Share
                                                        </th>
                                                      </tr>
                                                    </thead>
                                                    <tbody className="tabular-nums">
                                                      {subagentSummary.main.turns > 0 && (() => {
                                                        const mainShare =
                                                          chat.costUSD > 0
                                                            ? (subagentSummary.main.costUSD / chat.costUSD) * 100
                                                            : 0;
                                                        return (
                                                          <tr className="hover:bg-[var(--table-hover)]">
                                                            <th
                                                              scope="row"
                                                              className="sticky left-0 z-[1] sticky-col-fade bg-[var(--bg-tooltip)] max-w-[220px] lg:max-w-[280px] xl:max-w-[340px] py-2 px-2.5 font-mono font-medium text-[var(--ink-primary)] text-left whitespace-nowrap border-b border-[var(--border-hairline)]"
                                                            >
                                                              <div className="inline-flex items-center gap-1.5">
                                                                <span className="size-1.5 rounded-full bg-[var(--tool-antigravity)] shrink-0" />
                                                                <span>Main Chat</span>
                                                              </div>
                                                            </th>
                                                            <td className="py-2 px-2.5 text-right font-mono tabular text-[var(--ink-secondary)] text-[11px] border-b border-[var(--border-hairline)]">
                                                              {subagentSummary.main.turns}
                                                            </td>
                                                            <td className="py-2 px-2.5 text-right font-mono tabular text-[var(--ink-tertiary)] text-[11px] border-b border-[var(--border-hairline)]">
                                                              {formatTokens(subagentSummary.main.inputTokens)}
                                                            </td>
                                                            <td className="py-2 px-2.5 text-right font-mono tabular text-[var(--tool-antigravity)] text-[11px] border-b border-[var(--border-hairline)]">
                                                              {formatTokens(subagentSummary.main.cacheReadTokens)}
                                                            </td>
                                                            <td className="py-2 px-2.5 text-right font-mono tabular text-[var(--ink-secondary)] text-[11px] border-b border-[var(--border-hairline)]">
                                                              {formatTokens(subagentSummary.main.outputTokens)}
                                                            </td>
                                                            <td className="py-2 px-2.5 text-right font-mono tabular text-[var(--ink-primary)] font-medium text-[11px] border-b border-[var(--border-hairline)]">
                                                              {formatTokens(subagentSummary.main.totalTokens)}
                                                            </td>
                                                            <td className="py-2 px-2.5 text-right font-mono tabular text-[var(--tool-claude)] text-[11px] border-b border-[var(--border-hairline)]">
                                                              {formatMoney(subagentSummary.main.cacheSavingsUSD, currency)}
                                                            </td>
                                                            <td className="py-2 px-2.5 text-right font-mono tabular font-semibold text-[var(--accent-teal)] text-[11px] border-b border-[var(--border-hairline)]">
                                                              {formatMoney(subagentSummary.main.costUSD, currency)}
                                                            </td>
                                                            <td className="py-2 px-2.5 text-right font-mono tabular text-[11px] border-b border-[var(--border-hairline)] whitespace-nowrap">
                                                              <CostShareBarCell
                                                                sharePct={mainShare}
                                                                barColor="var(--tool-antigravity)"
                                                              />
                                                            </td>
                                                          </tr>
                                                        );
                                                      })()}
                                                      {subagentSummary.subagents.map((sub) => {
                                                        const isBtw = sub.subagentName === '/btw';
                                                        const subShare =
                                                          chat.costUSD > 0 ? (sub.costUSD / chat.costUSD) * 100 : 0;
                                                        const subRowKey = `${chatKey}::${sub.subagentId}`;
                                                        const canExpandRuns = isBtw && Boolean(sub.runs && sub.runs.length > 0);
                                                        const isSubExpanded = canExpandRuns && expandedBtwRows.has(subRowKey);
                                                        const subAccent = isBtw ? 'var(--accent-sky)' : 'var(--accent-violet)';
                                                        return (
                                                          <React.Fragment key={sub.subagentId}>
                                                            <tr
                                                              onClick={
                                                                canExpandRuns
                                                                  ? () => toggleSetKey(setExpandedBtwRows, subRowKey)
                                                                  : undefined
                                                              }
                                                              className={`hover:bg-[var(--table-hover)] ${canExpandRuns ? 'cursor-pointer' : ''}`}
                                                            >
                                                              <th
                                                                scope="row"
                                                                className="sticky left-0 z-[1] sticky-col-fade bg-[var(--bg-tooltip)] max-w-[220px] lg:max-w-[280px] xl:max-w-[340px] py-2 px-2.5 font-mono font-medium text-left whitespace-nowrap border-b border-[var(--border-hairline)]"
                                                                style={{ color: subAccent }}
                                                              >
                                                                <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 min-w-0 max-w-full">
                                                                  {canExpandRuns ? (
                                                                    <ChevronRight
                                                                      className={`w-3 h-3 shrink-0 transition-transform duration-150 ease-burn-out motion-reduce:transition-none ${
                                                                        isSubExpanded ? 'rotate-90' : ''
                                                                      }`}
                                                                    />
                                                                  ) : (
                                                                    <span className="shrink-0">↳</span>
                                                                  )}
                                                                  {isBtw ? (
                                                                    <MessageSquare className="w-3 h-3 shrink-0" />
                                                                  ) : (
                                                                    <Bot className="w-3 h-3 shrink-0" />
                                                                  )}
                                                                  <span className="shrink-0" title={sub.subagentId}>
                                                                    {sub.subagentName}
                                                                    {!isBtw &&
                                                                    sub.runs?.[0]?.title &&
                                                                    sub.runs[0].title !== sub.subagentName
                                                                      ? ` · ${sub.runs[0].title}`
                                                                      : ''}
                                                                    {canExpandRuns && sub.runs!.length > 1
                                                                      ? ` (${sub.runs!.length})`
                                                                      : ''}
                                                                  </span>
                                                                  {sub.models.length > 0 && (
                                                                    <span
                                                                      className="text-[10px] font-normal text-[var(--ink-tertiary)] truncate"
                                                                      title={sub.models.map((m) => m.modelLabel).join(', ')}
                                                                    >
                                                                      ({sub.models.map((m) => m.modelLabel).join(', ')})
                                                                    </span>
                                                                  )}
                                                                </div>
                                                              </th>
                                                              <td className="py-2 px-2.5 text-right font-mono tabular text-[var(--ink-secondary)] text-[11px] border-b border-[var(--border-hairline)]">
                                                                {sub.turns}
                                                              </td>
                                                              <td className="py-2 px-2.5 text-right font-mono tabular text-[var(--ink-tertiary)] text-[11px] border-b border-[var(--border-hairline)]">
                                                                {formatTokens(sub.inputTokens)}
                                                              </td>
                                                              <td className="py-2 px-2.5 text-right font-mono tabular text-[var(--tool-antigravity)] text-[11px] border-b border-[var(--border-hairline)]">
                                                                {formatTokens(sub.cacheReadTokens)}
                                                              </td>
                                                              <td className="py-2 px-2.5 text-right font-mono tabular text-[var(--ink-secondary)] text-[11px] border-b border-[var(--border-hairline)]">
                                                                {formatTokens(sub.outputTokens)}
                                                              </td>
                                                              <td className="py-2 px-2.5 text-right font-mono tabular text-[var(--ink-primary)] font-medium text-[11px] border-b border-[var(--border-hairline)]">
                                                                {formatTokens(sub.totalTokens)}
                                                              </td>
                                                              <td className="py-2 px-2.5 text-right font-mono tabular text-[var(--tool-claude)] text-[11px] border-b border-[var(--border-hairline)]">
                                                                {formatMoney(sub.cacheSavingsUSD, currency)}
                                                              </td>
                                                              <td className="py-2 px-2.5 text-right font-mono tabular font-semibold text-[var(--accent-teal)] text-[11px] border-b border-[var(--border-hairline)]">
                                                                {formatMoney(sub.costUSD, currency)}
                                                              </td>
                                                              <td className="py-2 px-2.5 text-right font-mono tabular text-[11px] border-b border-[var(--border-hairline)] whitespace-nowrap">
                                                                <CostShareBarCell sharePct={subShare} barColor={subAccent} />
                                                              </td>
                                                            </tr>
                                                            {isSubExpanded &&
                                                              sub.runs!.map((run, runIdx) => {
                                                                const runShare =
                                                                  chat.costUSD > 0 ? (run.costUSD / chat.costUSD) * 100 : 0;
                                                                const runDt = formatPreciseDateTime(
                                                                  run.lastActiveAt || run.startedAt
                                                                );
                                                                const runDelay = `${Math.min(runIdx * 28, 140)}ms`;
                                                                return (
                                                                  <tr
                                                                    key={`${sub.subagentId}-${run.runId}`}
                                                                    style={{ animationDelay: runDelay }}
                                                                    className="burn-detail-subrow animate-burn-subrow bg-[var(--accent-sky-soft)] hover:brightness-105"
                                                                  >
                                                                    <th
                                                                      scope="row"
                                                                      className="sticky left-0 z-[1] sticky-col-fade bg-[var(--bg-tooltip)] max-w-[220px] lg:max-w-[280px] xl:max-w-[340px] py-1.5 pl-8 pr-2.5 font-mono font-normal text-[11px] text-[var(--ink-primary)] text-left whitespace-nowrap border-b border-[var(--border-hairline)]"
                                                                    >
                                                                      <div
                                                                        style={{ animationDelay: runDelay }}
                                                                        className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 min-w-0 max-w-full animate-burn-subrow-inner"
                                                                      >
                                                                        <span className="text-[var(--accent-sky)] shrink-0">↳</span>
                                                                        <span
                                                                          className="truncate max-w-[260px] lg:max-w-[360px]"
                                                                          title={run.title}
                                                                        >
                                                                          {run.title}
                                                                        </span>
                                                                        {runDt.date !== '—' && (
                                                                          <span className="text-[10px] text-[var(--ink-tertiary)] shrink-0">
                                                                            ({runDt.date} {runDt.time})
                                                                          </span>
                                                                        )}
                                                                      </div>
                                                                    </th>
                                                                    <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--ink-secondary)] text-[11px] border-b border-[var(--border-hairline)]">
                                                                      {run.turns}
                                                                    </td>
                                                                    <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--ink-tertiary)] text-[11px] border-b border-[var(--border-hairline)]">
                                                                      {formatTokens(run.inputTokens)}
                                                                    </td>
                                                                    <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--tool-antigravity)] text-[11px] border-b border-[var(--border-hairline)]">
                                                                      {formatTokens(run.cacheReadTokens)}
                                                                    </td>
                                                                    <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--ink-secondary)] text-[11px] border-b border-[var(--border-hairline)]">
                                                                      {formatTokens(run.outputTokens)}
                                                                    </td>
                                                                    <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--ink-primary)] text-[11px] border-b border-[var(--border-hairline)]">
                                                                      {formatTokens(run.totalTokens)}
                                                                    </td>
                                                                    <td className="py-1.5 px-2.5 text-right font-mono tabular text-[var(--tool-claude)] text-[11px] border-b border-[var(--border-hairline)]">
                                                                      {formatMoney(run.cacheSavingsUSD, currency)}
                                                                    </td>
                                                                    <td className="py-1.5 px-2.5 text-right font-mono tabular font-semibold text-[var(--accent-teal)] text-[11px] border-b border-[var(--border-hairline)]">
                                                                      {formatMoney(run.costUSD, currency)}
                                                                    </td>
                                                                    <td className="py-1.5 px-2.5 text-right font-mono tabular text-[11px] border-b border-[var(--border-hairline)] whitespace-nowrap">
                                                                      <CostShareBarCell
                                                                        sharePct={runShare}
                                                                        barColor="var(--accent-sky)"
                                                                        muted
                                                                      />
                                                                    </td>
                                                                  </tr>
                                                                );
                                                              })}
                                                          </React.Fragment>
                                                        );
                                                      })}
                                                    </tbody>
                                                  </table>
                                                </div>
                                              </div>
                                            )}
                                            {subagentSummary.subagents.length === 0 &&
                                              outOfRangeSubagents.length > 0 && (
                                                <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                                                  <div className="flex flex-wrap items-center gap-1.5 min-w-0 text-[var(--ink-secondary)]">
                                                    <Bot className="w-3.5 h-3.5 text-[var(--accent-violet)] shrink-0" />
                                                    <span>
                                                      Subagents in this chat ran outside{' '}
                                                      <strong className="text-[var(--ink-primary)]">
                                                        {periodBadgeLabel}
                                                      </strong>
                                                      :
                                                    </span>
                                                    <span className="text-[var(--ink-tertiary)] truncate">
                                                      {outOfRangeSubagents
                                                        .map((s) => {
                                                          const runTitle = s.runs?.[0]?.title;
                                                          const count = s.runs?.length || 1;
                                                          if (s.subagentName === '/btw') {
                                                            return count > 1 ? `/btw (${count})` : '/btw';
                                                          }
                                                          return runTitle && runTitle !== s.subagentName
                                                            ? `${s.subagentName} · ${runTitle}`
                                                            : s.subagentName;
                                                        })
                                                        .join(', ')}
                                                    </span>
                                                  </div>
                                                  <button
                                                    type="button"
                                                    onClick={(e) => {
                                                      e.stopPropagation();
                                                      setTimeRange('all');
                                                    }}
                                                    className="px-2 py-0.5 rounded-md bg-[var(--accent-violet-soft)] hover:brightness-110 border border-[var(--accent-violet-border)] text-[10.5px] text-[var(--accent-violet)] font-medium shrink-0 cursor-pointer transition-all"
                                                  >
                                                    View in ALL
                                                  </button>
                                                </div>
                                              )}
                                          </div>
                                        </div>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          </div>
                        </div>
                        </div>
                      </td>
                    </tr>
                  </tbody>
                );
              })}

              {tableData.workspaces.length === 0 && (
                <tbody className="text-xs">
                  <tr className="ws-empty-row">
                    <td colSpan={12} className="py-10 text-center text-[var(--ink-tertiary)] font-mono">
                      No matching workspaces or chats found.
                    </td>
                  </tr>
                </tbody>
              )}
            </table>
          </div>
        </section>
        )}

        {visibleSectionCount === 0 ? (
          <div className="glass-panel rounded-2xl p-10 text-center space-y-3 animate-burn-fade-up">
            <LayoutGrid className="w-7 h-7 text-[var(--ink-tertiary)] mx-auto" />
            <p className="text-sm font-semibold text-[var(--ink-primary)]">All dashboard sections are currently hidden</p>
            <p className="text-xs text-[var(--ink-tertiary)]">
              Re-enable sections or restore the default order from Settings.
            </p>
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() =>
                  void saveSettings({
                    ...userSettings,
                    layout: { order: DEFAULT_SECTION_ORDER, hidden: [] },
                  })
                }
                className="btn-primary-brand h-8 px-3.5 rounded-lg font-semibold text-xs font-mono transition-colors cursor-pointer"
              >
                Restore Default Layout
              </button>
              <button
                type="button"
                onClick={() => setIsSettingsOpen(true)}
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
              onClick={() => setIsSettingsOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg glass-control hover:border-[var(--border-strong)] text-[11px] font-mono text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <LayoutGrid className="w-3.5 h-3.5 text-[var(--tool-antigravity)]" />
              <span>
                {hiddenSections.size} {hiddenSections.size === 1 ? 'section' : 'sections'} hidden · Customize layout
              </span>
            </button>
          </div>
        ) : null}
          </>
        )}
      </main>

      <DeletedChatsModal
        isOpen={isDeletedModalOpen}
        onClose={() => setIsDeletedModalOpen(false)}
        deletedSessions={analytics.allDeletedSessions}
        trackedDeletedCount={analytics.allTrackedDeletedCount}
        legacyDeletedCount={analytics.allLegacyDeletedCount}
        deletedCostUSD={analytics.allDeletedCostUSD}
        deletedTokens={analytics.allDeletedTokens}
        deletedCacheSavingsUSD={analytics.allDeletedCacheSavingsUSD}
        dismissedLegacyCount={snapshot.dismissedLegacyCount || 0}
        includeDeletedInTotals={userSettings.includeDeletedInTotals}
        hooksStatus={snapshot.hooksStatus}
        currency={currency}
        hideLegacyDeleted={hideLegacyDeleted}
        onToggleHideLegacy={toggleHideLegacyDeleted}
        onToggleIncludeInTotals={toggleIncludeDeletedInTotals}
        onDismissLegacy={dismissLegacyChats}
        onRestoreLegacy={restoreDismissedLegacy}
        dismissingLegacyKeys={dismissingLegacyKeys}
        isClearingLegacyBulk={isClearingLegacyBulk}
        isRestoringLegacy={isRestoringLegacy}
      />

      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        settings={userSettings}
        activePage={activePage}
        hooksStatus={snapshot.hooksStatus}
        currency={currency}
        onSave={saveSettings}
        onSnapshotUpdated={(nextSnapshot) => {
          setSnapshot(nextSnapshot);
          setLastSyncTime(new Date().toLocaleTimeString());
        }}
      />
    </div>
  );
}
