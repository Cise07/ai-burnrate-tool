import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getPackageRoot } from './pricing.js';
import { loadUserSettings } from './settings.js';
import type { HooksStatus } from './types.js';

const AGY_HOOK_NAME = 'ai-burnrate-ledger';
const BURNRATE_HOOK_MARKER = '--sync-ledger';
const BURNRATE_STATUSLINE_MARKER = '--claude-statusline';

function resolveHooksHomeDir(): string | null {
  if (process.env.BURNRATE_DISABLE_HOOKS === '1' || process.env.BURNRATE_DISABLE_HOOKS === 'true') {
    return null;
  }
  if (process.env.BURNRATE_HOOKS_HOME) {
    return path.resolve(process.env.BURNRATE_HOOKS_HOME);
  }
  // Never mutate real user home tool configs during isolated test sandboxes
  if (process.env.BURNRATE_GEMINI_DIR || process.env.BURNRATE_CLAUDE_DIR || process.env.BURNRATE_CODEX_DIR) {
    return null;
  }
  return os.homedir();
}

function quoteCliEntryForShell(cliEntry: string): string {
  const normalized = cliEntry.replace(/\\/g, '/');
  if (process.platform === 'win32') {
    return normalized.replace(/"/g, '');
  }
  return normalized.replace(/(["$`\\])/g, '\\$1');
}

export function getSyncLedgerCommand(): string {
  const cliEntry = quoteCliEntryForShell(path.join(getPackageRoot(), 'dist', 'cli', 'index.js'));
  return `node "${cliEntry}" --sync-ledger`;
}

export function getClaudeStatuslineCommand(): string {
  const cliEntry = quoteCliEntryForShell(path.join(getPackageRoot(), 'dist', 'cli', 'index.js'));
  return `node "${cliEntry}" --claude-statusline`;
}

function isBurnrateStatuslineCommand(command: unknown): boolean {
  return typeof command === 'string' && command.includes(BURNRATE_STATUSLINE_MARKER);
}

function writeJsonAtomic(filePath: string, data: unknown): boolean {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const serialized = JSON.stringify(data, null, 2) + '\n';
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmpPath, serialized, 'utf-8');
      fs.renameSync(tmpPath, filePath);
    } catch {
      fs.writeFileSync(filePath, serialized, 'utf-8');
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    }
    return true;
  } catch {
    return false;
  }
}

function isBurnrateHookCommand(cmd: unknown): boolean {
  return typeof cmd === 'string' && cmd.includes(BURNRATE_HOOK_MARKER) && cmd.toLowerCase().includes('burnrate');
}

function installAntigravityHook(homeDir: string, command: string): boolean {
  const geminiDir = path.join(homeDir, '.gemini');
  if (!fs.existsSync(geminiDir)) return false;

  const hooksPath = path.join(geminiDir, 'config', 'hooks.json');
  let hooksObj: Record<string, any> = {};
  if (fs.existsSync(hooksPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(hooksPath, 'utf-8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        hooksObj = parsed;
      }
    } catch {
      return false;
    }
  }

  const desiredSpec = {
    enabled: true,
    Stop: [
      {
        type: 'command',
        command,
        timeout: 5,
      },
    ],
  };

  const existing = hooksObj[AGY_HOOK_NAME];
  if (existing && JSON.stringify(existing) === JSON.stringify(desiredSpec)) {
    return true;
  }

  hooksObj[AGY_HOOK_NAME] = desiredSpec;
  return writeJsonAtomic(hooksPath, hooksObj);
}

function resolveCodexDir(homeDir: string): string {
  if (!process.env.BURNRATE_HOOKS_HOME && process.env.CODEX_HOME) {
    return path.resolve(process.env.CODEX_HOME);
  }
  return path.join(homeDir, '.codex');
}

function installClaudeStyleHookEvents(
  hooksSection: Record<string, any>,
  command: string,
  eventTimeouts: ReadonlyArray<{ event: string; timeout: number }>
): { hooksSection: Record<string, any>; changed: boolean } {
  const nextSection = { ...hooksSection };
  let changed = false;

  for (const { event, timeout } of eventTimeouts) {
    const existingList = Array.isArray(nextSection[event]) ? [...nextSection[event]] : [];
    const filtered = existingList.filter((entry) => {
      if (!entry || typeof entry !== 'object') return true;
      if (isBurnrateHookCommand(entry.command)) return false;
      if (Array.isArray(entry.hooks) && entry.hooks.some((h: any) => isBurnrateHookCommand(h?.command))) {
        return false;
      }
      return true;
    });

    const desiredEntry = {
      hooks: [
        {
          type: 'command',
          command,
          timeout,
        },
      ],
    };

    const nextList = [...filtered, desiredEntry];
    if (JSON.stringify(existingList) !== JSON.stringify(nextList)) {
      nextSection[event] = nextList;
      changed = true;
    }
  }

  return { hooksSection: nextSection, changed };
}

function cleanClaudeStyleHookEvents(
  hooksSection: Record<string, any>,
  eventNames: readonly string[]
): boolean {
  let changed = false;
  for (const eventName of eventNames) {
    const list = hooksSection[eventName];
    if (!Array.isArray(list)) continue;
    const cleaned = list.filter((entry: any) => {
      if (!entry || typeof entry !== 'object') return true;
      if (isBurnrateHookCommand(entry.command)) return false;
      if (Array.isArray(entry.hooks) && entry.hooks.some((h: any) => isBurnrateHookCommand(h?.command))) {
        return false;
      }
      return true;
    });
    if (cleaned.length !== list.length) {
      changed = true;
      if (cleaned.length > 0) {
        hooksSection[eventName] = cleaned;
      } else {
        delete hooksSection[eventName];
      }
    }
  }
  return changed;
}

function hasBurnrateStopHook(hooksSection: any): boolean {
  const stopList = hooksSection?.Stop;
  return Boolean(
    Array.isArray(stopList) &&
      stopList.some(
        (entry: any) =>
          isBurnrateHookCommand(entry?.command) ||
          (Array.isArray(entry?.hooks) && entry.hooks.some((h: any) => isBurnrateHookCommand(h?.command)))
      )
  );
}

const CLAUDE_HOOK_EVENTS = [
  { event: 'Stop', timeout: 5 },
  { event: 'SubagentStop', timeout: 5 },
  { event: 'SessionEnd', timeout: 5 },
] as const;

// Codex CLI clamps SessionEnd timeout to 3s max (SESSION_END_MAX_TIMEOUT_SEC = 3)
const CODEX_HOOK_EVENTS = [
  { event: 'Stop', timeout: 5 },
  { event: 'SubagentStop', timeout: 5 },
  { event: 'SessionEnd', timeout: 3 },
] as const;

function installClaudeHook(homeDir: string, command: string): boolean {
  const claudeDir = path.join(homeDir, '.claude');
  if (!fs.existsSync(claudeDir)) return false;

  const settingsPath = path.join(claudeDir, 'settings.json');
  let settingsObj: Record<string, any> = {};
  if (fs.existsSync(settingsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        settingsObj = parsed;
      }
    } catch {
      return false;
    }
  }

  const existingHooks =
    settingsObj.hooks && typeof settingsObj.hooks === 'object' && !Array.isArray(settingsObj.hooks)
      ? settingsObj.hooks
      : {};

  const { hooksSection, changed: hooksChanged } = installClaudeStyleHookEvents(existingHooks, command, CLAUDE_HOOK_EVENTS);
  let changed = hooksChanged;
  if (hooksChanged) {
    settingsObj.hooks = hooksSection;
  }

  const quotaEnabled = loadUserSettings().experimentalQuota !== false;
  const statuslineCommand = getClaudeStatuslineCommand();
  const existingStatusLine = settingsObj.statusLine;
  const isBurnrateOwnedStatusLine =
    Boolean(existingStatusLine) &&
    typeof existingStatusLine === 'object' &&
    !Array.isArray(existingStatusLine) &&
    isBurnrateStatuslineCommand(existingStatusLine.command);

  if (quotaEnabled) {
    const canManageStatusLine =
      existingStatusLine === undefined || existingStatusLine === null || isBurnrateOwnedStatusLine;
    if (
      canManageStatusLine &&
      (!existingStatusLine ||
        existingStatusLine.type !== 'command' ||
        existingStatusLine.command !== statuslineCommand)
    ) {
      settingsObj.statusLine = { type: 'command', command: statuslineCommand };
      changed = true;
    }
  } else if (isBurnrateOwnedStatusLine) {
    delete settingsObj.statusLine;
    changed = true;
  }

  if (!changed) return true;
  return writeJsonAtomic(settingsPath, settingsObj);
}

function installCodexHook(homeDir: string, command: string): boolean {
  const codexDir = resolveCodexDir(homeDir);
  if (!fs.existsSync(codexDir)) return false;

  const hooksPath = path.join(codexDir, 'hooks.json');
  let hooksFileObj: Record<string, any> = {};
  if (fs.existsSync(hooksPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(hooksPath, 'utf-8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        // Codex HooksFile uses #[serde(deny_unknown_fields)] — preserve only valid keys (description, hooks)
        if (typeof parsed.description === 'string') {
          hooksFileObj.description = parsed.description;
        }
        if (parsed.hooks && typeof parsed.hooks === 'object' && !Array.isArray(parsed.hooks)) {
          hooksFileObj.hooks = parsed.hooks;
        }
      }
    } catch {
      return false;
    }
  }

  const existingHooks =
    hooksFileObj.hooks && typeof hooksFileObj.hooks === 'object' ? hooksFileObj.hooks : {};
  const { hooksSection, changed } = installClaudeStyleHookEvents(existingHooks, command, CODEX_HOOK_EVENTS);
  if (!changed && fs.existsSync(hooksPath)) return true;

  hooksFileObj.hooks = hooksSection;
  return writeJsonAtomic(hooksPath, hooksFileObj);
}

export function installAutoArchiveHooks(): HooksStatus {
  const homeDir = resolveHooksHomeDir();
  if (!homeDir) return { antigravity: false, claude: false, codex: false };

  const command = getSyncLedgerCommand();
  return {
    antigravity: installAntigravityHook(homeDir, command),
    claude: installClaudeHook(homeDir, command),
    codex: installCodexHook(homeDir, command),
  };
}

export function uninstallAutoArchiveHooks(): void {
  const homeDir = resolveHooksHomeDir();
  if (!homeDir) return;

  // 1. Clean Antigravity hooks.json
  const agyHooksPath = path.join(homeDir, '.gemini', 'config', 'hooks.json');
  if (fs.existsSync(agyHooksPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(agyHooksPath, 'utf-8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && AGY_HOOK_NAME in parsed) {
        delete parsed[AGY_HOOK_NAME];
        writeJsonAtomic(agyHooksPath, parsed);
      }
    } catch {
      // ignore
    }
  }

  // 2. Clean Claude settings.json
  const claudeSettingsPath = path.join(homeDir, '.claude', 'settings.json');
  if (fs.existsSync(claudeSettingsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(claudeSettingsPath, 'utf-8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        let changed = false;
        if (parsed.hooks && typeof parsed.hooks === 'object') {
          if (cleanClaudeStyleHookEvents(parsed.hooks, ['Stop', 'SubagentStop', 'SessionEnd'])) {
            changed = true;
          }
          if (Object.keys(parsed.hooks).length === 0) {
            delete parsed.hooks;
          }
        }
        if (
          parsed.statusLine &&
          typeof parsed.statusLine === 'object' &&
          !Array.isArray(parsed.statusLine) &&
          isBurnrateStatuslineCommand(parsed.statusLine.command)
        ) {
          delete parsed.statusLine;
          changed = true;
        }
        if (changed) {
          writeJsonAtomic(claudeSettingsPath, parsed);
        }
      }
    } catch {
      // ignore
    }
  }

  // 3. Clean Codex hooks.json
  const codexHooksPath = path.join(resolveCodexDir(homeDir), 'hooks.json');
  if (fs.existsSync(codexHooksPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(codexHooksPath, 'utf-8'));
      if (parsed && typeof parsed === 'object' && parsed.hooks && typeof parsed.hooks === 'object') {
        const changed = cleanClaudeStyleHookEvents(parsed.hooks, ['Stop', 'SubagentStop', 'SessionEnd']);
        if (changed) {
          if (Object.keys(parsed.hooks).length === 0 && !parsed.description) {
            fs.unlinkSync(codexHooksPath);
          } else {
            writeJsonAtomic(codexHooksPath, parsed);
          }
        }
      }
    } catch {
      // ignore
    }
  }
}

export function getHooksStatus(): HooksStatus {
  const homeDir = resolveHooksHomeDir();
  if (!homeDir) return { antigravity: false, claude: false, codex: false };

  let antigravity = false;
  const agyHooksPath = path.join(homeDir, '.gemini', 'config', 'hooks.json');
  if (fs.existsSync(agyHooksPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(agyHooksPath, 'utf-8'));
      const spec = parsed?.[AGY_HOOK_NAME];
      antigravity = Boolean(
        spec &&
          spec.enabled !== false &&
          Array.isArray(spec.Stop) &&
          spec.Stop.some((h: any) => isBurnrateHookCommand(h?.command))
      );
    } catch {
      antigravity = false;
    }
  }

  let claude = false;
  const claudeSettingsPath = path.join(homeDir, '.claude', 'settings.json');
  if (fs.existsSync(claudeSettingsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(claudeSettingsPath, 'utf-8'));
      claude = hasBurnrateStopHook(parsed?.hooks);
    } catch {
      claude = false;
    }
  }

  let codex = false;
  const codexHooksPath = path.join(resolveCodexDir(homeDir), 'hooks.json');
  if (fs.existsSync(codexHooksPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(codexHooksPath, 'utf-8'));
      codex = hasBurnrateStopHook(parsed?.hooks);
    } catch {
      codex = false;
    }
  }

  return { antigravity, claude, codex };
}
