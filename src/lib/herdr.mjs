// Herdr CLI protocol helpers: resume argv validation, CLI args, and JSON client.

export const SOURCE = 'minimax-code';
export const AGENT = 'mcode';

// Herdr documented resume argv limits (breaks whole report if violated).
const MAX_RESUME_ARGS = 64;
const MAX_RESUME_BYTES = 8 * 1024;
const APOSTROPHE_RE = /'/u;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/u;
const MODEL_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

/**
 * Validates that resume argv satisfies Herdr rules: bare command name on PATH,
 * no apostrophes or control chars, bounded count and byte length.
 */
export function isValidResumeArgv(argv) {
  if (!Array.isArray(argv) || argv.length === 0 || argv.length > MAX_RESUME_ARGS) return false;
  const cmd = argv[0];
  if (typeof cmd !== 'string' || !cmd || cmd !== cmd.trim()) return false;
  if (cmd.includes('/') || cmd.includes('\\')) return false;
  for (const arg of argv) {
    if (typeof arg !== 'string') return false;
    if (APOSTROPHE_RE.test(arg) || CONTROL_CHAR_RE.test(arg)) return false;
  }
  return Buffer.byteLength(argv.join(' '), 'utf8') <= MAX_RESUME_BYTES;
}

export function resumeCommand(sessionId, model) {
  if (typeof sessionId !== 'string' || !sessionId) return [];
  const argv = ['mcode', '--session', sessionId];
  if (typeof model === 'string' && MODEL_RE.test(model)) {
    argv.push('--model', model);
  }
  return isValidResumeArgv(argv) ? argv : [];
}

/** Monotonic microsecond sequence number, guarded against clock skew by persisted last value. */
export function nextSeq(store) {
  const nowUs = Math.floor((performance.timeOrigin + performance.now()) * 1000);
  let last = 0;
  if (store) {
    const raw = store.read('last-seq');
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) last = Math.floor(parsed);
  }
  const seq = nowUs > last ? nowUs : last + 1;
  if (store) store.write('last-seq', String(seq));
  return seq;
}

const identity = (seq) => ['--source', SOURCE, '--agent', AGENT, '--seq', String(seq)];

export function reportArgs(pane, { state, message, sessionId, model }, seq) {
  const args = ['pane', 'report-agent', pane, ...identity(seq), '--state', state];
  if (message) args.push('--message', message);
  if (sessionId) {
    args.push('--agent-session-id', sessionId);
    const resume = resumeCommand(sessionId, model);
    if (resume.length > 0) args.push('--', ...resume);
  }
  return args;
}

export const releaseArgs = (pane, seq) => ['pane', 'release-agent', pane, ...identity(seq)];

export function createHerdrClient(exec, store) {
  const json = (args) => JSON.parse(exec(args)).result;
  return {
    listPaneIds: () => {
      const panes = json(['pane', 'list'])?.panes;
      if (!Array.isArray(panes)) return [];
      // Order focused panes first purely as a latency hint; ownership is still verified strictly by PID ancestry.
      const focused = panes.filter((p) => p?.focused).map((p) => p?.pane_id);
      const rest = panes.filter((p) => !p?.focused).map((p) => p?.pane_id);
      return [...focused, ...rest].filter((id) => typeof id === 'string');
    },
    paneProcessInfo: (pane) => json(['pane', 'process-info', '--pane', pane])?.process_info ?? null,
    agentStatus: (pane) => json(['pane', 'get', pane])?.pane?.agent_status,
    agentOwner: (pane) => json(['pane', 'get', pane])?.pane?.agent,
    readScreen: (pane, lines = 30) => exec(['pane', 'read', pane, '--source', 'visible', '--lines', String(lines)]),
    report: (pane, report) => exec(reportArgs(pane, report, nextSeq(store))),
    release: (pane) => exec(releaseArgs(pane, nextSeq(store))),
  };
}
