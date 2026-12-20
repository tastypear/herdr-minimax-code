// Side effects: herdr binary resolution, cross-platform process table, detached spawn,
// atomic state storage, and opt-in JSONL debug logging.
// Uses os.platform() (unpatched) and os.homedir() (reads USERPROFILE on Windows),
// so it stays rock-solid even when mcode runs under agent-shim.

import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parsePidPairs, parsePsOutput, parseWmicCsv } from './pane.mjs';

const HERDR_TIMEOUT_MS = 2000;
const PROC_TIMEOUT_MS = 5000;
const REAL_PLATFORM = os.platform();
const IS_WINDOWS = REAL_PLATFORM === 'win32';

export function resolveDataDir(env = process.env) {
  const custom = env.MINIMAX_DATA_DIR?.trim() || env.MAVIS_DATA_DIR?.trim();
  if (custom) return custom;
  return path.join(os.homedir(), '.minimax');
}

export function resolveStateDir(env = process.env) {
  if (env.MINIMAX_HOOKS_DATA && env.MINIMAX_HOOKS_DATA.trim()) {
    return path.join(env.MINIMAX_HOOKS_DATA, 'herdr-mcode');
  }
  return path.join(resolveDataDir(env), 'v2', 'hook-data', 'user', 'herdr-mcode');
}

export function resolveHerdrBin(env = process.env) {
  const candidates = [];
  if (env.HERDR_BIN_PATH) candidates.push(env.HERDR_BIN_PATH);
  if (IS_WINDOWS) {
    const home = env.USERPROFILE || os.homedir();
    candidates.push(path.join(home, '.herdr', 'packages', 'standalone', 'current', 'herdr.exe'));
    if (env.LOCALAPPDATA) {
      candidates.push(path.join(env.LOCALAPPDATA, 'Programs', 'Herdr', 'bin', 'herdr.exe'));
    }
    candidates.push('herdr.exe', 'herdr');
  } else {
    candidates.push('herdr');
  }
  for (const cand of candidates) {
    if (cand.includes('/') || cand.includes('\\')) {
      if (existsSync(cand)) return cand;
    } else {
      return cand;
    }
  }
  return IS_WINDOWS ? 'herdr.exe' : 'herdr';
}

function cleanChildEnv() {
  const allow = IS_WINDOWS
    ? ['PATH', 'PATHEXT', 'SystemRoot', 'windir', 'ComSpec', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HERDR_SOCKET_PATH', 'HERDR_CONFIG_PATH']
    : ['PATH', 'HOME', 'USER', 'LANG', 'TMPDIR', 'HERDR_SOCKET_PATH', 'HERDR_CONFIG_PATH'];
  const env = {};
  for (const key of allow) {
    const val = process.env[key];
    if (typeof val === 'string' && val.length > 0) env[key] = val;
  }
  return env;
}

export function createHerdrExec(herdrBin = resolveHerdrBin()) {
  const env = cleanChildEnv();
  return (args) => execFileSync(herdrBin, args, {
    encoding: 'utf8',
    timeout: HERDR_TIMEOUT_MS,
    windowsHide: true,
    env,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

/** Reads the OS process parent map (child pid -> parent pid) without relying on PATH in agent-shim. */
export function readParentMap() {
  if (!IS_WINDOWS) {
    const out = execFileSync('ps', ['-axo', 'pid=,ppid='], {
      encoding: 'utf8',
      timeout: PROC_TIMEOUT_MS,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return parsePsOutput(out);
  }

  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const env = cleanChildEnv();

  // Primary: WMIC (~2x faster than PowerShell cold start on Windows 10).
  const wmic = path.join(sysRoot, 'System32', 'wbem', 'WMIC.exe');
  if (existsSync(wmic)) {
    try {
      const out = execFileSync(wmic, ['process', 'get', 'ProcessId,ParentProcessId', '/format:csv'], {
        encoding: 'utf8',
        timeout: PROC_TIMEOUT_MS,
        windowsHide: true,
        env,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const map = parseWmicCsv(out);
      if (map.size > 0) return map;
    } catch {
      // fall through to CIM
    }
  }

  // Fallback: PowerShell CIM (covers Windows 11 builds where WMIC is removed).
  const ps = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const out = execFileSync(ps, [
    '-NoProfile', '-NonInteractive', '-Command',
    'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId | ForEach-Object { "$($_.ProcessId),$($_.ParentProcessId)" }',
  ], {
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
    env,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return parsePidPairs(out);
}

/** Fire and forget in a detached, hidden process so mcode hooks return immediately. */
export function spawnDetached(command, args) {
  const child = spawn(command, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: cleanChildEnv(),
  });
  child.on('error', () => {});
  child.unref();
}

export function processIsAlive(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function createStore(dir) {
  const fileFor = (key) => path.join(dir, String(key).replace(/[^\w.-]/g, '_'));
  return {
    read(key) {
      if (!dir) return undefined;
      try {
        return readFileSync(fileFor(key), 'utf8');
      } catch {
        return undefined;
      }
    },
    write(key, value) {
      if (!dir) return;
      let tmp;
      try {
        mkdirSync(dir, { recursive: true });
        const target = fileFor(key);
        tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
        writeFileSync(tmp, String(value), 'utf8');
        renameSync(tmp, target);
        tmp = undefined;
      } catch {
        // best effort
      } finally {
        if (tmp) {
          try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
        }
      }
    },
    remove(key) {
      if (!dir) return;
      try { rmSync(fileFor(key), { force: true }); } catch { /* ignore */ }
    },
  };
}

/** Opt-in JSONL logger: active only when `<stateDir>/debug` file exists. */
export function createDebugLog(dir, fields = {}) {
  if (!dir || !existsSync(path.join(dir, 'debug'))) return () => {};
  return (entry) => {
    try {
      mkdirSync(dir, { recursive: true });
      appendFileSync(path.join(dir, 'debug.log'), `${JSON.stringify({ time: new Date().toISOString(), ...fields, ...entry })}\n`);
    } catch {
      // never break the hook
    }
  };
}

/** Single-instance watcher claim per pane. */
export function claim(store, key, { pid = process.pid, isAlive = processIsAlive } = {}) {
  const holder = Number(store.read(key));
  if (holder && holder !== pid && isAlive(holder)) return false;
  store.write(key, String(pid));
  return true;
}
