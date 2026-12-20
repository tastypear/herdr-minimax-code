// MiniMax Code (mcode) -> Herdr lifecycle reporter (pure Node.js, zero .ps1/.cmd).
//
// Modes:
//   node herdr-report.mjs                         hook entry: reads stdin JSON, resolves ancestor chain only when needed, spawns detached --dispatch
//   node herdr-report.mjs --dispatch <b64>        reports state to Herdr and spawns screen watcher if needed
//   node herdr-report.mjs --watch-turn <pane>     watches Esc stop / background tasks / dialogs until turn settles
//   node herdr-report.mjs --watch-dialog <pane>   watches post-Stop ask_user / approval / plan dialogs
//
// Never writes to stdout (mcode parses hook stdout as a decision) and swallows all errors.
// Opt-in debug log: create empty file "<stateDir>/debug" to log JSONL to "<stateDir>/debug.log".

import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { createHerdrClient, nextSeq, releaseArgs, reportArgs } from './lib/herdr.mjs';
import { compactPayload, planForHook, untilTasksFinish } from './lib/hooks.mjs';
import {
  claim,
  createDebugLog,
  createHerdrExec,
  createStore,
  processIsAlive,
  readParentMap,
  resolveHerdrBin,
  resolveStateDir,
  spawnDetached,
} from './lib/io.mjs';
import { watchDialog, watchTurn } from './lib/monitors.mjs';
import { ancestorChainOf, findPane } from './lib/pane.mjs';
import { showsActiveTasks } from './lib/screen.mjs';

const SCRIPT = fileURLToPath(import.meta.url);
const STATE_DIR = resolveStateDir();
const store = createStore(STATE_DIR);
const debug = createDebugLog(STATE_DIR, { pid: process.pid, role: process.argv[2] ?? 'hook' });
const herdrBin = resolveHerdrBin();
const execHerdr = createHerdrExec(herdrBin);
const herdr = createHerdrClient((args) => {
  if (args[1] === 'report-agent' || args[1] === 'release-agent') debug({ herdr: args });
  return execHerdr(args);
}, store);

const BUSY_STATUSES = new Set(['working', 'blocked']);

function readCachedPane(sessionId) {
  if (!sessionId) return null;
  const raw = store.read(`session.${sessionId}.json`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed?.pane === 'string') return parsed;
  } catch {
    // ignore corrupt cache
  }
  return null;
}

function cachePane(sessionId, entry, prev) {
  if (!sessionId || !entry?.pane) return;
  if (
    entry.pane !== prev?.pane ||
    entry.shellPid !== prev?.shellPid ||
    entry.agentPid !== prev?.agentPid
  ) {
    store.write(`session.${sessionId}.json`, JSON.stringify(entry));
  }
}

function statusOf(pane) {
  try {
    return herdr.agentStatus(pane);
  } catch {
    return undefined;
  }
}

function tasksActive(pane) {
  try {
    return showsActiveTasks(herdr.readScreen(pane, 30));
  } catch {
    return false;
  }
}

async function handleDispatch(b64) {
  const { event, chain } = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
  debug({ event, chainLen: Array.isArray(chain) ? chain.length : 0 });

  let plan = planForHook(event);
  if (!plan) return;

  const cached = readCachedPane(event.session_id);
  let resolved = null;

  // Resolve against the captured ancestor chain when present (SessionStart or cache miss).
  if (Array.isArray(chain) && chain.length > 0) {
    resolved = findPane({ herdr, chain, hint: cached?.pane });
    if (resolved) cachePane(event.session_id, resolved, cached);
  }

  const pane = resolved?.pane ?? cached?.pane;
  const agentPid = resolved?.agentPid ?? cached?.agentPid;

  if (!pane) return debug({ skipped: 'no owning Herdr pane found' });

  if (plan.kind === 'release') {
    if (plan.verifyExit && Number.isFinite(agentPid) && agentPid > 0) {
      await sleep(300);
      if (processIsAlive(agentPid)) {
        return debug({ skipped: 'mcode process still alive on SessionEnd', reason: event.reason, pane, agentPid });
      }
    }
    const seq = nextSeq(store);
    const args = releaseArgs(pane, seq);
    debug({ herdr: args });
    spawnDetached(herdrBin, args);
    if (event.session_id) store.remove(`session.${event.session_id}.json`);
    return;
  }

  // SessionStart can also fire on compaction/restart mid-work; never downgrade a busy pane.
  if (event.hook_event_name === 'SessionStart' && BUSY_STATUSES.has(statusOf(pane))) {
    return debug({ skipped: 'pane already busy', pane });
  }

  if (event.hook_event_name === 'Stop' && tasksActive(pane)) {
    plan = untilTasksFinish(plan);
  }

  const seq = nextSeq(store);
  const args = reportArgs(pane, plan, seq);
  debug({ herdr: args });
  spawnDetached(herdrBin, args);
  if (plan.followUp) {
    spawnDetached(process.execPath, [SCRIPT, `--${plan.followUp}`, pane]);
  }
}

function handleHook() {
  const raw = readFileSync(0, 'utf8');
  if (!raw.trim()) return;
  const event = compactPayload(JSON.parse(raw));
  const plan = planForHook(event);
  if (!plan) return;

  const cached = readCachedPane(event.session_id);
  // Capture the live ancestor chain BEFORE exiting the cmd.exe shim, but only when needed:
  // SessionStart (in case a session resumed in a new pane) or cache miss (first event for this session).
  const needChain =
    event.hook_event_name === 'SessionStart' ||
    !cached?.pane ||
    (plan.kind === 'release' && plan.verifyExit && !Number.isFinite(cached?.agentPid));

  let chain;
  if (needChain) {
    try {
      chain = ancestorChainOf(process.ppid, readParentMap());
    } catch (error) {
      debug({ error: `readParentMap failed: ${String(error?.message ?? error)}` });
    }
  }

  const b64 = Buffer.from(JSON.stringify({ event, chain }), 'utf8').toString('base64url');
  spawnDetached(process.execPath, [SCRIPT, '--dispatch', b64]);
}

async function main([mode, arg1]) {
  switch (mode) {
    case '--dispatch':
      if (arg1) await handleDispatch(arg1);
      return;
    case '--watch-turn':
      if (arg1 && claim(store, `${arg1}.watch`)) await watchTurn({ herdr, pane: arg1, sleep });
      else debug({ skipped: 'another watcher holds the pane', pane: arg1 });
      return;
    case '--watch-dialog':
      if (arg1) await watchDialog({ herdr, pane: arg1, sleep });
      return;
    default:
      handleHook();
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  debug({ error: String(error?.stack ?? error) });
}
