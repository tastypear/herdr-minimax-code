// Screen watchers for transitions that fire no mcode hook:
// - Esc interrupting a turn (no Stop event)
// - Background agents/tasks finishing after Stop
// - ask_user / plan-mode / approval dialogs appearing after Stop or cancelled without a hook
// Every watcher yields immediately once a real hook moves the pane to a different state.

import { showsActiveTasks, showsDialog, showsRunFooter } from './screen.mjs';

export const POLL_MS = 1000;
const MISSES_TO_SETTLE = 2;
const SETTLED_STATUSES = new Set(['idle', 'done']);
const MAX_WATCH_MS = 4 * 60 * 60 * 1000; // safety ceiling: 4h

const isBusy = (screen) => showsRunFooter(screen) || (showsActiveTasks(screen) && !showsDialog(screen));

function safeStatus(herdr, pane) {
  try {
    return herdr.agentStatus(pane);
  } catch {
    return undefined;
  }
}

function safeScreen(herdr, pane) {
  try {
    return herdr.readScreen(pane, 30);
  } catch {
    return '';
  }
}

function safeReport(herdr, pane, report) {
  try {
    herdr.report(pane, report);
  } catch {
    // best effort
  }
}

export async function watchTurn({ herdr, pane, sleep, now = Date.now }) {
  const deadline = now() + MAX_WATCH_MS;
  let screen = '';
  for (let misses = 0; misses < MISSES_TO_SETTLE; ) {
    if (now() > deadline) return;
    await sleep(POLL_MS);
    if (safeStatus(herdr, pane) !== 'working') return;
    screen = safeScreen(herdr, pane);
    misses = isBusy(screen) ? 0 : misses + 1;
  }
  if (safeStatus(herdr, pane) !== 'working') return;
  if (!showsDialog(screen)) return safeReport(herdr, pane, { state: 'idle' });
  safeReport(herdr, pane, { state: 'blocked' });
  if ((await untilDialogCloses({ herdr, pane, sleep, now, deadline })) === 'working') {
    await watchTurn({ herdr, pane, sleep, now });
  }
}

export async function watchDialog({ herdr, pane, sleep, now = Date.now }) {
  const deadline = now() + MAX_WATCH_MS;
  await sleep(POLL_MS);
  if (!SETTLED_STATUSES.has(safeStatus(herdr, pane))) return;
  if (!showsDialog(safeScreen(herdr, pane))) return;
  safeReport(herdr, pane, { state: 'blocked' });
  await untilDialogCloses({ herdr, pane, sleep, now, deadline });
}

async function untilDialogCloses({ herdr, pane, sleep, now, deadline }) {
  let screen = '';
  for (let misses = 0; misses < MISSES_TO_SETTLE; ) {
    if (now() > deadline) return undefined;
    await sleep(POLL_MS);
    const status = safeStatus(herdr, pane);
    if (status !== 'blocked') return status;
    screen = safeScreen(herdr, pane);
    misses = showsDialog(screen) ? 0 : misses + 1;
  }
  if (!showsActiveTasks(screen)) {
    safeReport(herdr, pane, { state: 'idle' });
    return 'idle';
  }
  safeReport(herdr, pane, { state: 'working' });
  await watchTurn({ herdr, pane, sleep, now });
  return undefined;
}
