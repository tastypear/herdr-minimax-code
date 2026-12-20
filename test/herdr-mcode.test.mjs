import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isValidResumeArgv, nextSeq, reportArgs, releaseArgs, resumeCommand } from '../src/lib/herdr.mjs';
import { compactPayload, planForHook, untilTasksFinish } from '../src/lib/hooks.mjs';
import { createStore } from '../src/lib/io.mjs';
import { watchDialog, watchTurn } from '../src/lib/monitors.mjs';
import { ancestorChainOf, findPane, inferAgentPid, parsePidPairs, parsePsOutput, parseWmicCsv } from '../src/lib/pane.mjs';
import { showsActiveTasks, showsDialog, showsRunFooter } from '../src/lib/screen.mjs';

test('parseWmicCsv parses alphabetical Node,ParentProcessId,ProcessId rows', () => {
  const csv = [
    'Node,ParentProcessId,ProcessId',
    'HOST,100,200',
    'HOST,200,300',
    'HOST,300,400',
    '',
  ].join('\r\n');
  const map = parseWmicCsv(csv);
  assert.equal(map.get(200), 100);
  assert.equal(map.get(300), 200);
  assert.equal(map.get(400), 300);
  assert.deepEqual(ancestorChainOf(400, map), [400, 300, 200, 100]);
});

test('parsePidPairs and parsePsOutput build parent maps', () => {
  assert.equal(parsePidPairs('400,300\n300,200\n').get(400), 300);
  assert.equal(parsePsOutput('  400 300\n  300 200\n').get(300), 200);
});

test('findPane distinguishes two panes sharing the exact same cwd by process ancestry', () => {
  const procInfos = {
    'w1:pA': { shell_pid: 1111, foreground_processes: [{ pid: 2222 }] },
    'w1:pB': { shell_pid: 3333, foreground_processes: [{ pid: 4444 }] },
  };
  const herdr = {
    listPaneIds: () => ['w1:pA', 'w1:pB'],
    paneProcessInfo: (pane) => procInfos[pane],
  };
  // Hook spawned by mcode(4444) under pwsh(3333) via cmd(5555)
  const hit = findPane({ herdr, chain: [5555, 4444, 3333, 999] });
  assert.deepEqual(hit, { pane: 'w1:pB', shellPid: 3333, agentPid: 4444 });
  assert.equal(inferAgentPid([5555, 4444, 3333, 999], 3333), 4444);
});

test('findPane returns undefined when no pane hosts the process tree', () => {
  const herdr = {
    listPaneIds: () => ['w1:pA'],
    paneProcessInfo: () => ({ shell_pid: 1111, foreground_processes: [] }),
  };
  assert.equal(findPane({ herdr, chain: [9999, 8888, 7777] }), undefined);
});

test('planForHook maps events and guards SessionEnd swaps', () => {
  assert.deepEqual(planForHook({ hook_event_name: 'SessionStart', session_id: 's1' }), {
    kind: 'report', state: 'idle', sessionId: 's1',
  });
  assert.equal(planForHook({ hook_event_name: 'UserPromptSubmit', session_id: 's1' }).state, 'working');
  assert.equal(planForHook({ hook_event_name: 'PreToolUse', session_id: 's1' }).followUp, 'watch-turn');
  assert.deepEqual(planForHook({ hook_event_name: 'PermissionRequest', session_id: 's1', tool_name: 'bash' }), {
    kind: 'report', state: 'blocked', message: 'Approval needed: bash', sessionId: 's1',
  });
  assert.equal(planForHook({ hook_event_name: 'Stop', session_id: 's1' }).followUp, 'watch-dialog');
  assert.equal(planForHook({ hook_event_name: 'SessionEnd', reason: 'clear' }), null);
  assert.equal(planForHook({ hook_event_name: 'SessionEnd', reason: 'resume_other' }), null);
  assert.equal(planForHook({ hook_event_name: 'SessionEnd', reason: 'resume' }), null);
  assert.equal(planForHook({ hook_event_name: 'SessionEnd', reason: 'idle_timeout' }), null);
  assert.equal(planForHook({ hook_event_name: 'SessionEnd', reason: 'archive' }), null);
  assert.equal(planForHook({ hook_event_name: 'SessionEnd', agent_id: 'sub1', reason: 'other' }), null);
  assert.deepEqual(planForHook({ hook_event_name: 'SessionEnd', reason: 'other' }), {
    kind: 'release', verifyExit: true,
  });
  assert.deepEqual(planForHook({ hook_event_name: 'SessionEnd', reason: 'logout' }), {
    kind: 'release', verifyExit: false,
  });
  // Subagent hook should not overwrite main session id for resume.
  assert.equal(planForHook({ hook_event_name: 'PreToolUse', session_id: 'child', agent_id: 'a1' }).sessionId, undefined);
  assert.equal(untilTasksFinish({ kind: 'report', state: 'idle', followUp: 'watch-dialog' }).state, 'working');
});

test('compactPayload strips prompts and tool payloads', () => {
  const c = compactPayload({
    hook_event_name: 'PreToolUse',
    session_id: 'mvs_1',
    tool_name: 'bash',
    prompt: 'secret',
    tool_input: { command: 'echo secret' },
    tool_response: { output: 'secret' },
  });
  assert.deepEqual(c, { hook_event_name: 'PreToolUse', session_id: 'mvs_1', tool_name: 'bash' });
});

test('resumeCommand and reportArgs validate Herdr argv rules', () => {
  assert.deepEqual(resumeCommand('mvs_123', 'minimax/M2.5'), ['mcode', '--session', 'mvs_123', '--model', 'minimax/M2.5']);
  assert.deepEqual(resumeCommand('mvs_123', 'bad model name'), ['mcode', '--session', 'mvs_123']);
  assert.equal(isValidResumeArgv(['mcode', '--session', "bad'id"]), false);
  assert.equal(isValidResumeArgv(['/bin/mcode', '--session', 'ok']), false);
  const args = reportArgs('w5:pC', { state: 'working', sessionId: 'mvs_1', model: 'p/m' }, 42);
  assert.deepEqual(args, [
    'pane', 'report-agent', 'w5:pC',
    '--source', 'minimax-code', '--agent', 'mcode', '--seq', '42',
    '--state', 'working',
    '--agent-session-id', 'mvs_1',
    '--', 'mcode', '--session', 'mvs_1', '--model', 'p/m',
  ]);
  assert.deepEqual(releaseArgs('w5:pC', 43), [
    'pane', 'release-agent', 'w5:pC',
    '--source', 'minimax-code', '--agent', 'mcode', '--seq', '43',
  ]);
});

test('nextSeq is strictly monotonic across calls with store', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'herdr-mcode-seq-'));
  try {
    const store = createStore(dir);
    const a = nextSeq(store);
    const b = nextSeq(store);
    const c = nextSeq(store);
    assert.ok(a < b && b < c);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('screen matchers recognise mcode 0.8.9 footer, tasks, and dialogs', () => {
  assert.equal(showsRunFooter('⠧ Running 8min54s · ⚡ 43 tok/s · Esc stop\n›'), true);
  assert.equal(showsRunFooter('idle prompt\n›'), false);
  assert.equal(showsActiveTasks('◐ Tasks · 2 agents active · 1 background active · /tasks details\n›'), true);
  assert.equal(showsActiveTasks('no tasks running\n›'), false);
  assert.equal(showsDialog('◆ Approval required\n↑↓ select · Enter confirm · Esc deny'), true);
  assert.equal(showsDialog('╭─ Ask ──────\nEsc cancel'), true);
  assert.equal(showsDialog('Use Plan mode?'), true);
  assert.equal(showsDialog('regular reply text'), false);
});

test('watchTurn settles to idle after Esc stop and yields to hook state changes', async () => {
  const reports = [];
  const screens = ['⠧ Running 2s · Esc stop', 'idle prompt', 'idle prompt'];
  let idx = 0;
  await watchTurn({
    pane: 'w1:p1',
    sleep: async () => {},
    herdr: {
      agentStatus: () => 'working',
      readScreen: () => screens[Math.min(idx++, screens.length - 1)],
      report: (pane, r) => reports.push({ pane, ...r }),
    },
  });
  assert.deepEqual(reports, [{ pane: 'w1:p1', state: 'idle' }]);

  // If a hook already changed state to done, watcher exits without reporting.
  const reports2 = [];
  await watchTurn({
    pane: 'w1:p1',
    sleep: async () => {},
    herdr: {
      agentStatus: () => 'done',
      readScreen: () => 'idle prompt',
      report: (pane, r) => reports2.push({ pane, ...r }),
    },
  });
  assert.deepEqual(reports2, []);
});

test('watchDialog reports blocked then idle when dialog closes', async () => {
  const reports = [];
  let status = 'done';
  const screens = ['╭─ Ask ────\nEsc cancel', 'idle prompt', 'idle prompt'];
  let idx = 0;
  await watchDialog({
    pane: 'w1:p1',
    sleep: async () => {},
    herdr: {
      agentStatus: () => status,
      readScreen: () => screens[Math.min(idx++, screens.length - 1)],
      report: (pane, r) => { reports.push({ pane, ...r }); status = r.state; },
    },
  });
  assert.deepEqual(reports, [
    { pane: 'w1:p1', state: 'blocked' },
    { pane: 'w1:p1', state: 'idle' },
  ]);
});

test('hook entry produces empty stdout and exits 0 on invalid JSON or unknown events', () => {
  const script = fileURLToPath(new URL('../src/herdr-report.mjs', import.meta.url));
  for (const stdin of ['', 'not-json', JSON.stringify({ hook_event_name: 'UnknownEvent' })]) {
    const r = spawnSync(process.execPath, [script], { input: stdin, encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  }
});
