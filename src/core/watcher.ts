import chokidar, { type FSWatcher } from 'chokidar';
import fs from 'node:fs';
import path from 'node:path';
import { getWatchRoots, scanAllLogs, toRelativeHomePath } from './parser.js';
import { defaultQuotaEngine } from './quota/engine.js';
import { getQuotaStatePath } from './quota/store.js';
import type { BurnrateSnapshot, ToolSource } from './types.js';

export interface LogWatcherHandle {
  watcher: FSWatcher;
  close: () => Promise<void>;
}

function stableQuotasFingerprint(quotas: BurnrateSnapshot['quotas']): string {
  if (!quotas) return 'null';
  const normalized: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(quotas)) {
    if (!v) continue;
    // Exclude volatile timestamps so placeholder/unchanged snapshots never trigger spurious SSE updates
    const {
      serverNowMs: _ignoreNow,
      fetchedAtMs: _ignoreFetched,
      sourceUpdatedAtMs: _ignoreSourceUpdated,
      ...rest
    } = v;
    normalized[k] = rest;
  }
  return JSON.stringify(normalized);
}

function computeSnapshotFingerprint(snapshot: BurnrateSnapshot): string {
  const activePart = snapshot.sessions
    .map(
      (s) =>
        `${s.source}:${s.sessionId}:${s.turns}:${s.totalTokens}:${Number(s.costUSD || 0).toFixed(4)}:${s.primaryModel}:${s.sessionTitle}:${s.workspace}:${s.forkedFromId || ''}`
    )
    .join('|');
  const deletedPart = (snapshot.deletedSessions || [])
    .map(
      (s) =>
        `${s.source}:${s.sessionId}:${s.turns}:${s.totalTokens}:${Number(s.costUSD || 0).toFixed(4)}:${s.deletedAt || ''}`
    )
    .join('|');
  const settingsPart = JSON.stringify(snapshot.settings || null);
  const hooksPart = JSON.stringify(snapshot.hooksStatus || null);
  const quotaPart = stableQuotasFingerprint(snapshot.quotas);
  return `${snapshot.sessions.length}#${(snapshot.deletedSessions || []).length}#${activePart}##${deletedPart}##${settingsPart}##${hooksPart}##${quotaPart}`;
}

function isRelevantWatchEvent(filePath: string, eventType: string): boolean {
  const norm = filePath.replace(/\\/g, '/').toLowerCase();
  if (norm.endsWith('/transcript_full.jsonl') || norm.includes('/chunks/')) {
    return false;
  }
  if (eventType === 'unlinkDir') {
    return (
      norm.includes('/brain/') ||
      norm.includes('/projects/') ||
      norm.includes('/sessions/') ||
      norm.endsWith('/brain') ||
      norm.endsWith('/projects') ||
      norm.endsWith('/sessions')
    );
  }
  if (norm.endsWith('.jsonl')) {
    return true;
  }
  if (norm.includes('/conversations/') && (norm.endsWith('.db') || norm.endsWith('.pb'))) {
    return eventType === 'unlink' || eventType === 'add';
  }
  if (
    norm.endsWith('/conversation_summaries.db') ||
    norm.endsWith('/conversation_summaries.db-wal') ||
    norm.endsWith('/quota-state.json') ||
    (norm.includes('/.codex/') && (norm.endsWith('.sqlite') || norm.endsWith('.sqlite-wal')))
  ) {
    return true;
  }
  return false;
}

const IGNORED_SEGMENT_RE =
  /(?:^|\/)(?:node_modules|\.git|\.user_uploaded|cache|paste-cache|downloads|chunks|steps|tasks|builtin|mcp|plugin_data|sidecar_data|scratch|crashes|daemon|annotations|bin|lib|presence|plugins|file-history|debug|todos|shell-snapshots|ide|statsig|session-env|backups|skills|config|implicit|browser_recordings|code_tracker|knowledge)(?:\/|$)/i;

const RELEVANT_EXTENSIONS = new Set(['.jsonl', '.db', '.db-wal', '.pb', '.json', '.sqlite', '.sqlite-wal']);

function isIgnoredWatchPath(testPath: string, watchTargets: string[], stats?: fs.Stats): boolean {
  const norm = testPath.replace(/\\/g, '/');
  const lower = norm.toLowerCase();
  for (const root of watchTargets) {
    const normRoot = root.replace(/\\/g, '/').replace(/\/+$/, '');
    const lowerRoot = normRoot.toLowerCase();
    if (lower === lowerRoot) return false;
    if (lower.startsWith(`${lowerRoot}/`)) {
      const rel = lower.slice(lowerRoot.length + 1);
      if (IGNORED_SEGMENT_RE.test(rel)) return true;
      if (rel.endsWith('/transcript_full.jsonl') || rel === 'transcript_full.jsonl') return true;
      const base = path.posix.basename(rel);
      if (base.endsWith('.db-wal') || base.endsWith('.sqlite-wal')) return false;
      const ext = path.posix.extname(base);
      if (ext && !RELEVANT_EXTENSIONS.has(ext) && !base.startsWith('.')) {
        if (stats) {
          return !stats.isDirectory();
        }
        try {
          if (!fs.statSync(testPath).isDirectory()) return true;
        } catch {
          // If file vanished mid-event, let chokidar process unlink normally
        }
      }
      return false;
    }
  }
  return false;
}

export function startLogWatcher(
  onUpdate: (snapshot: BurnrateSnapshot, changedPath: string) => void,
  initialSnapshot?: BurnrateSnapshot
): LogWatcherHandle {
  const { geminiDir, claudeDir, codexDir } = getWatchRoots();
  const quotaStateDir = path.dirname(getQuotaStatePath());
  try {
    fs.mkdirSync(quotaStateDir, { recursive: true });
  } catch {
    // ignore if readonly or invalid env path
  }
  const claudeProjectsDir = path.join(claudeDir, 'projects');
  const claudeHistoryFile = path.join(claudeDir, 'history.jsonl');
  const claudeTargets = fs.existsSync(claudeProjectsDir)
    ? [claudeProjectsDir, ...(fs.existsSync(claudeHistoryFile) ? [claudeHistoryFile] : [])]
    : [claudeDir];
  const watchTargets = [
    geminiDir,
    ...claudeTargets,
    codexDir,
    quotaStateDir,
  ].filter((dir) => fs.existsSync(dir));

  let debounceTimer: NodeJS.Timeout | null = null;
  let lastChangedPath = '';
  let lastFingerprint = '';
  try {
    lastFingerprint = computeSnapshotFingerprint(initialSnapshot || scanAllLogs(false));
  } catch {
    lastFingerprint = '';
  }

  const runScanAndNotify = (changedLabel: string, onlyIfChanged: boolean) => {
    try {
      const snapshot = scanAllLogs(false);
      const nextFingerprint = computeSnapshotFingerprint(snapshot);
      if (onlyIfChanged && nextFingerprint === lastFingerprint) {
        return;
      }
      lastFingerprint = nextFingerprint;
      onUpdate(snapshot, changedLabel);
    } catch {
      // Ignore transient read errors while files are being written or removed
    }
  };

  const detectChangedProvider = (filePath: string): ToolSource | null => {
    const norm = filePath.replace(/\\/g, '/').toLowerCase();
    if (norm.includes('/.gemini/')) return 'antigravity';
    if (norm.includes('/.claude/')) return 'claude';
    if (norm.includes('/.codex/')) return 'codex';
    return null;
  };

  const triggerUpdate = (eventType: string) => (filePath: string) => {
    if (!isRelevantWatchEvent(filePath, eventType)) return;

    const norm = filePath.replace(/\\/g, '/').toLowerCase();
    // Only real session transcript writes count as AI activity (ignore history.jsonl & SQLite WAL churn from agy itself)
    if (eventType === 'add' || eventType === 'change') {
      const changedTool = detectChangedProvider(filePath);
      if (changedTool === 'antigravity' && norm.endsWith('/transcript.jsonl')) {
        defaultQuotaEngine.notifyActivity('antigravity');
      } else if (changedTool === 'codex' && norm.includes('/sessions/') && norm.endsWith('.jsonl')) {
        defaultQuotaEngine.notifyActivity('codex');
      }
    }

    lastChangedPath = toRelativeHomePath(filePath);
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      runScanAndNotify(lastChangedPath, true);
    }, 180);
  };

  const watcher = chokidar.watch(watchTargets, {
    ignoreInitial: true,
    persistent: true,
    ignorePermissionErrors: true,
    ignored: (testPath: string, stats?: fs.Stats) =>
      isIgnoredWatchPath(testPath, watchTargets, stats),
    awaitWriteFinish: {
      stabilityThreshold: 100,
      pollInterval: 50,
    },
  });

  watcher.on('add', triggerUpdate('add'));
  watcher.on('change', triggerUpdate('change'));
  watcher.on('unlink', triggerUpdate('unlink'));
  watcher.on('unlinkDir', triggerUpdate('unlinkDir'));

  // Lightweight periodic safety net for Windows fs.watch missed directory/DB deletion events
  const reconcileInterval = setInterval(() => {
    runScanAndNotify('sync', true);
  }, 15000);
  reconcileInterval.unref?.();

  return {
    watcher,
    close: async () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      clearInterval(reconcileInterval);
      await watcher.close();
    },
  };
}
