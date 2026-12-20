// Cross-platform Herdr plugin CLI for herdr-minimax-code (pure Node.js, zero .ps1/.cmd/bash).
//
// Commands:
//   node scripts/plugin.mjs install-hook    Copy src/ -> <dataDir>/herdr-mcode and merge entries into <dataDir>/hooks.json
//   node scripts/plugin.mjs sync            Idempotent startup sync: update only if installed version differs (skips after explicit uninstall)
//   node scripts/plugin.mjs uninstall-hook  Remove only this plugin's entries from hooks.json and remove managed copy
//   node scripts/plugin.mjs status          Show installation status, paths, and versions
//   node scripts/plugin.mjs toggle-debug    Toggle opt-in debug flag file
//   node scripts/plugin.mjs start           Split a new pane beside the active pane and run `mcode`

import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(SCRIPT_DIR, '..');
const SRC_DIR = path.join(PLUGIN_ROOT, 'src');
const PKG = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, 'package.json'), 'utf8'));
const PLUGIN_VERSION = PKG.version;

export const HOOK_NAME = 'Herdr agent state (herdr-minimax-code)';
export const HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'SubagentStart',
  'SubagentStop',
  'PreCompact',
  'PostCompact',
  'Stop',
  'SessionEnd',
];

// Matches both our current managed name and earlier manual installs referencing herdr-mcode/herdr-report.mjs.
export function isOurHandler(handler) {
  if (!handler || typeof handler !== 'object') return false;
  if (handler.name === HOOK_NAME) return true;
  if (typeof handler.command === 'string') {
    const norm = handler.command.replace(/\\/g, '/');
    if (/\/herdr-mcode\/herdr-report\.mjs(?:["'\s]|$)/i.test(norm)) return true;
  }
  return false;
}

export function resolvePaths(env = process.env) {
  const custom = env.MINIMAX_DATA_DIR?.trim() || env.MAVIS_DATA_DIR?.trim();
  const dataDir = custom || path.join(os.homedir(), '.minimax');
  const runtimeDir = path.join(dataDir, 'herdr-mcode');
  const reportScript = path.join(runtimeDir, 'herdr-report.mjs');
  const hooksFile = path.join(dataDir, 'hooks.json');
  const stateDir = path.join(dataDir, 'v2', 'hook-data', 'user', 'herdr-mcode');
  return {
    dataDir,
    runtimeDir,
    reportScript,
    versionFile: path.join(runtimeDir, 'version.json'),
    hooksFile,
    stateDir,
    debugFlag: path.join(stateDir, 'debug'),
    debugLog: path.join(stateDir, 'debug.log'),
    uninstalledFlag: path.join(stateDir, 'uninstalled'),
  };
}

export function buildHookCommand(nodeExec = process.execPath, reportScript) {
  return `"${nodeExec}" "${reportScript}"`;
}

function writeAtomic(target, content, mode) {
  mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    writeFileSync(tmp, content, 'utf8');
    if (mode !== undefined && os.platform() !== 'win32') {
      try { chmodSync(tmp, mode); } catch { /* ignore */ }
    }
    renameSync(tmp, target);
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

function readHooksJson(hooksFile) {
  if (!existsSync(hooksFile)) return { exists: false, doc: { enabled: true, hooks: {} } };
  const raw = readFileSync(hooksFile, 'utf8').replace(/^\uFEFF/, '');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Refusing to overwrite invalid JSON in ${hooksFile}: ${err.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Refusing to overwrite non-object JSON in ${hooksFile}`);
  }
  return { exists: true, doc: parsed };
}

export function mergeHooksDoc(existingDoc, command) {
  const doc = { ...existingDoc };
  doc.enabled = true;
  const hooks = doc.hooks && typeof doc.hooks === 'object' && !Array.isArray(doc.hooks)
    ? { ...doc.hooks }
    : {};

  const entry = {
    type: 'command',
    name: HOOK_NAME,
    command,
    timeout: 5,
  };

  for (const event of HOOK_EVENTS) {
    const groups = Array.isArray(hooks[event]) ? hooks[event] : [];
    const cleaned = [];
    for (const group of groups) {
      if (!group || typeof group !== 'object' || !Array.isArray(group.hooks)) {
        cleaned.push(group);
        continue;
      }
      const kept = group.hooks.filter((h) => !isOurHandler(h));
      if (kept.length > 0) cleaned.push({ ...group, hooks: kept });
    }
    cleaned.push({ hooks: [entry] });
    hooks[event] = cleaned;
  }

  doc.hooks = hooks;
  return doc;
}

export function stripHooksDoc(existingDoc) {
  const doc = { ...existingDoc };
  if (!doc.hooks || typeof doc.hooks !== 'object' || Array.isArray(doc.hooks)) {
    return { doc, removed: 0 };
  }
  const hooks = { ...doc.hooks };
  let removed = 0;

  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    const cleaned = [];
    for (const group of groups) {
      if (!group || typeof group !== 'object' || !Array.isArray(group.hooks)) {
        cleaned.push(group);
        continue;
      }
      const kept = group.hooks.filter((h) => {
        if (isOurHandler(h)) {
          removed += 1;
          return false;
        }
        return true;
      });
      if (kept.length > 0) cleaned.push({ ...group, hooks: kept });
    }
    if (cleaned.length > 0) hooks[event] = cleaned;
    else delete hooks[event];
  }

  doc.hooks = hooks;
  return { doc, removed };
}

export function installHook({ env = process.env, nodeExec = process.execPath, srcDir = SRC_DIR, version = PLUGIN_VERSION } = {}) {
  const paths = resolvePaths(env);
  const { doc: existing } = readHooksJson(paths.hooksFile);

  // Copy runtime files atomically into <dataDir>/herdr-mcode (no symlinks; safe across herdr plugin updates).
  const staging = `${paths.runtimeDir}.tmp-${process.pid}`;
  try {
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    cpSync(srcDir, staging, { recursive: true, force: true });
    writeFileSync(
      path.join(staging, 'version.json'),
      JSON.stringify({ plugin: 'herdr-minimax-code', version, installedAt: new Date().toISOString() }, null, 2) + '\n',
      'utf8'
    );
    mkdirSync(path.dirname(paths.runtimeDir), { recursive: true });
    if (existsSync(paths.runtimeDir)) {
      const backup = `${paths.runtimeDir}.old-${process.pid}`;
      rmSync(backup, { recursive: true, force: true });
      renameSync(paths.runtimeDir, backup);
      try {
        renameSync(staging, paths.runtimeDir);
      } catch (err) {
        // Restore previous directory if the swap fails.
        try { renameSync(backup, paths.runtimeDir); } catch { /* ignore */ }
        throw err;
      }
      rmSync(backup, { recursive: true, force: true });
    } else {
      renameSync(staging, paths.runtimeDir);
    }
  } finally {
    try { rmSync(staging, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  const command = buildHookCommand(nodeExec, paths.reportScript);
  const merged = mergeHooksDoc(existing, command);
  writeAtomic(paths.hooksFile, JSON.stringify(merged, null, 2) + '\n', 0o600);

  // Clear explicit uninstall marker so future startup syncs keep the runtime fresh.
  try { rmSync(paths.uninstalledFlag, { force: true }); } catch { /* ignore */ }

  return { paths, command, version };
}

export function readInstalledVersion(paths) {
  if (!existsSync(paths.versionFile)) return null;
  try {
    const j = JSON.parse(readFileSync(paths.versionFile, 'utf8'));
    return typeof j?.version === 'string' ? j.version : null;
  } catch {
    return null;
  }
}

export function hooksHasOurEntry(paths) {
  if (!existsSync(paths.hooksFile)) return false;
  try {
    const { doc } = readHooksJson(paths.hooksFile);
    if (doc.enabled !== true) return false;
    const groups = doc.hooks?.SessionStart;
    if (!Array.isArray(groups)) return false;
    return groups.some((g) => Array.isArray(g?.hooks) && g.hooks.some(isOurHandler));
  } catch {
    return false;
  }
}

export function syncHook(opts = {}) {
  const paths = resolvePaths(opts.env);
  if (existsSync(paths.uninstalledFlag)) {
    return { action: 'skipped', reason: 'explicitly uninstalled' };
  }
  const installedVersion = readInstalledVersion(paths);
  const targetVersion = opts.version ?? PLUGIN_VERSION;
  const hasEntry = hooksHasOurEntry(paths);
  if (installedVersion === targetVersion && existsSync(paths.reportScript) && hasEntry) {
    return { action: 'up-to-date', version: installedVersion };
  }
  const res = installHook(opts);
  return { action: 'installed', version: res.version, command: res.command };
}

export function uninstallHook({ env = process.env } = {}) {
  const paths = resolvePaths(env);
  let removed = 0;
  if (existsSync(paths.hooksFile)) {
    const { doc } = readHooksJson(paths.hooksFile);
    const stripped = stripHooksDoc(doc);
    removed = stripped.removed;
    writeAtomic(paths.hooksFile, JSON.stringify(stripped.doc, null, 2) + '\n', 0o600);
  }

  // Fail closed: only remove runtimeDir if it looks like our managed directory.
  if (existsSync(paths.runtimeDir)) {
    const looksOurs = existsSync(paths.reportScript) || existsSync(paths.versionFile);
    if (!looksOurs) {
      throw new Error(`Refusing to remove ${paths.runtimeDir}: missing herdr-report.mjs and version.json`);
    }
    rmSync(paths.runtimeDir, { recursive: true, force: true });
  }

  mkdirSync(paths.stateDir, { recursive: true });
  writeFileSync(paths.uninstalledFlag, new Date().toISOString() + '\n', 'utf8');
  return { paths, removed };
}

function toggleDebug() {
  const paths = resolvePaths();
  mkdirSync(paths.stateDir, { recursive: true });
  if (existsSync(paths.debugFlag)) {
    rmSync(paths.debugFlag, { force: true });
    console.log(`Debug logging disabled. Existing log (if any): ${paths.debugLog}`);
  } else {
    writeFileSync(paths.debugFlag, '', 'utf8');
    console.log(`Debug logging enabled. Output: ${paths.debugLog}`);
  }
}

function showStatus() {
  const paths = resolvePaths();
  const installedVersion = readInstalledVersion(paths);
  const hookRegistered = hooksHasOurEntry(paths);
  const debugEnabled = existsSync(paths.debugFlag);
  const explicitlyUninstalled = existsSync(paths.uninstalledFlag);
  console.log(JSON.stringify({
    plugin: 'herdr-minimax-code',
    pluginVersion: PLUGIN_VERSION,
    installedVersion,
    runtimeDir: paths.runtimeDir,
    runtimePresent: existsSync(paths.reportScript),
    hooksFile: paths.hooksFile,
    hookRegistered,
    explicitlyUninstalled,
    debugEnabled,
    debugLog: paths.debugLog,
    nodeExec: process.execPath,
    platform: os.platform(),
  }, null, 2));
}

function startPane() {
  const herdr = process.env.HERDR_BIN_PATH || 'herdr';
  let cwd;
  let targetPane;
  try {
    const ctx = JSON.parse(process.env.HERDR_PLUGIN_CONTEXT_JSON || '{}');
    cwd = ctx.focused_pane_cwd || ctx.workspace_cwd || ctx.pane?.cwd || ctx.worktree?.path || undefined;
    targetPane = ctx.focused_pane_id || process.env.HERDR_PANE_ID || undefined;
  } catch {
    targetPane = process.env.HERDR_PANE_ID || undefined;
  }
  const splitArgs = ['pane', 'split', '--direction', 'right'];
  if (targetPane) splitArgs.push('--pane', targetPane);
  if (cwd) splitArgs.push('--cwd', cwd);
  const splitOut = execFileSync(herdr, splitArgs, { encoding: 'utf8', windowsHide: true });
  const paneId = JSON.parse(splitOut)?.result?.pane?.pane_id;
  if (!paneId) throw new Error('herdr pane split did not return a pane_id');
  execFileSync(herdr, ['pane', 'run', paneId, 'mcode'], { encoding: 'utf8', windowsHide: true });
  console.log(`Started mcode in pane ${paneId}`);
}

function main(args) {
  const cmd = args[0] || 'status';
  switch (cmd) {
    case 'install-hook': {
      const res = installHook();
      console.log(`Installed herdr-minimax-code v${res.version} hook into ${res.paths.hooksFile}`);
      console.log(`Command: ${res.command}`);
      console.log('New mcode sessions and existing sessions (from the next turn) will report state to Herdr.');
      return;
    }
    case 'sync': {
      const res = syncHook();
      console.log(`sync: ${res.action}${res.version ? ` (v${res.version})` : ''}${res.reason ? ` - ${res.reason}` : ''}`);
      return;
    }
    case 'uninstall-hook': {
      const res = uninstallHook();
      console.log(`Removed ${res.removed} hook entries from ${res.paths.hooksFile} and cleaned ${res.paths.runtimeDir}`);
      return;
    }
    case 'toggle-debug':
      toggleDebug();
      return;
    case 'status':
      showStatus();
      return;
    case 'start':
      startPane();
      return;
    default:
      console.error(`Unknown command: ${cmd}`);
      process.exitCode = 1;
  }
}

// Run CLI only when invoked directly, not when imported by tests.
const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(String(err?.message ?? err));
    process.exitCode = 1;
  }
}
