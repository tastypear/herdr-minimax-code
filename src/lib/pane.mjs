// Finds the Herdr pane owning an mcode process by process-tree ancestry.
// Never matches by cwd, so multiple mcode instances in the exact same directory stay isolated.

/** Parses POSIX `ps -axo pid=,ppid=` output into child pid -> parent pid. */
export function parsePsOutput(output) {
  const parents = new Map();
  for (const line of String(output || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    const pid = Number.parseInt(parts[0], 10);
    const ppid = Number.parseInt(parts[1], 10);
    if (Number.isFinite(pid) && pid > 0) parents.set(pid, Number.isFinite(ppid) ? ppid : 0);
  }
  return parents;
}

/** Parses Windows `wmic process get ProcessId,ParentProcessId /format:csv` output. */
export function parseWmicCsv(output) {
  const parents = new Map();
  for (const line of String(output || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(',');
    if (parts.length < 3) continue;
    // CSV header is Node,ParentProcessId,ProcessId (alphabetical order in WMIC).
    const ppid = Number.parseInt(parts[1], 10);
    const pid = Number.parseInt(parts[2], 10);
    if (Number.isFinite(pid) && pid > 0) parents.set(pid, Number.isFinite(ppid) ? ppid : 0);
  }
  return parents;
}

/** Parses `pid,ppid` lines (PowerShell CIM fallback). */
export function parsePidPairs(output) {
  const parents = new Map();
  for (const line of String(output || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [pidStr, ppidStr] = trimmed.split(',');
    const pid = Number.parseInt(pidStr, 10);
    const ppid = Number.parseInt(ppidStr, 10);
    if (Number.isFinite(pid) && pid > 0) parents.set(pid, Number.isFinite(ppid) ? ppid : 0);
  }
  return parents;
}

/** Walks up from `startPid` using parent map, returning ordered chain [startPid, parent, ...]. */
export function ancestorChainOf(startPid, parents) {
  const chain = [];
  const seen = new Set();
  let cur = Number(startPid);
  for (let depth = 0; depth < 64 && Number.isFinite(cur) && cur > 1 && !seen.has(cur); depth += 1) {
    seen.add(cur);
    chain.push(cur);
    const next = parents.get(cur);
    if (!Number.isFinite(next) || next === cur) break;
    cur = next;
  }
  return chain;
}

export function ancestorsOf(startPid, parents) {
  return new Set(ancestorChainOf(startPid, parents));
}

function paneHostsAncestors(procInfo, ancestors) {
  if (!procInfo || !ancestors || ancestors.size === 0) return false;
  const candidates = [];
  if (Number.isFinite(procInfo.shell_pid)) candidates.push(procInfo.shell_pid);
  if (Array.isArray(procInfo.foreground_processes)) {
    for (const proc of procInfo.foreground_processes) {
      if (Number.isFinite(proc?.pid)) candidates.push(proc.pid);
    }
  }
  return candidates.some((pid) => ancestors.has(pid));
}

/**
 * Given the ordered ancestor chain [hookPpid, ..., shellPid, ...] and the matched shellPid,
 * returns the direct child of shellPid along that chain (which is the mcode process itself).
 */
export function inferAgentPid(chain, shellPid) {
  if (!Array.isArray(chain) || !Number.isFinite(shellPid)) return undefined;
  const idx = chain.indexOf(shellPid);
  if (idx > 0) return chain[idx - 1];
  return chain[0];
}

/**
 * Resolves the Herdr pane hosting `chain` (ordered ancestor PIDs, nearest first).
 * Checks cached `hint` first, then scans all panes.
 */
export function findPane({ herdr, chain, hint }) {
  const ancestors = chain instanceof Set ? chain : new Set(chain || []);
  const ordered = Array.isArray(chain) ? chain : [...ancestors];
  if (ancestors.size === 0) return undefined;

  const checkPane = (pane) => {
    try {
      const info = herdr.paneProcessInfo(pane);
      if (paneHostsAncestors(info, ancestors)) {
        const shellPid = Number.isFinite(info?.shell_pid) ? info.shell_pid : undefined;
        return {
          pane,
          shellPid,
          agentPid: inferAgentPid(ordered, shellPid),
        };
      }
    } catch {
      // Pane may have closed.
    }
    return undefined;
  };

  if (hint) {
    const verified = checkPane(hint);
    if (verified) return verified;
  }

  let paneIds = [];
  try {
    paneIds = herdr.listPaneIds();
  } catch {
    return undefined;
  }
  for (const pane of paneIds) {
    if (pane === hint) continue;
    const hit = checkPane(pane);
    if (hit) return hit;
  }
  return undefined;
}
