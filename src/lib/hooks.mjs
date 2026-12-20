// Translates MiniMax Code (mcode) hook events into Herdr state reports.

const STATE_BY_EVENT = {
  SessionStart: 'idle',
  UserPromptSubmit: 'working',
  PreToolUse: 'working',
  PostToolUse: 'working',
  PermissionRequest: 'blocked',
  SubagentStart: 'working',
  SubagentStop: 'working',
  PreCompact: 'working',
  PostCompact: 'working',
  Stop: 'idle',
};

// mcode keeps running after these SessionEnd reasons; never release the pane for them.
const SESSION_SWAP_REASONS = new Set(['clear', 'resume', 'resume_other', 'idle_timeout', 'archive']);

/** Keeps only the minimal fields we need (never prompts, tool inputs, or tool outputs). */
export function compactPayload(input) {
  if (!input || typeof input !== 'object') return {};
  const out = {};
  for (const key of ['hook_event_name', 'session_id', 'agent_id', 'agent_type', 'tool_name', 'reason', 'source', 'model']) {
    if (typeof input[key] === 'string' && input[key].length > 0) out[key] = input[key];
  }
  return out;
}

/**
 * Decides what a hook event means for Herdr.
 * Returns null when no report is needed.
 */
export function planForHook(input) {
  if (!input || typeof input !== 'object') return null;
  const event = input.hook_event_name;
  if (typeof event !== 'string') return null;

  if (event === 'SessionEnd') {
    if (input.agent_id) return null;
    if (SESSION_SWAP_REASONS.has(input.reason)) return null;
    // For ambiguous reasons (e.g. 'other'), verify the mcode parent process actually exited before releasing.
    return { kind: 'release', verifyExit: input.reason === 'other' || !input.reason };
  }

  const state = STATE_BY_EVENT[event];
  if (!state) return null;

  const plan = { kind: 'report', state };

  if (event === 'PermissionRequest') {
    plan.message = input.tool_name ? `Approval needed: ${input.tool_name}` : 'Approval needed';
  } else if (event === 'PreCompact') {
    plan.message = 'Compacting context';
  }

  // Subagent hooks carry child session ids; keep the main session id for resume.
  if (input.session_id && !input.agent_id) {
    plan.sessionId = input.session_id;
    if (input.model) plan.model = input.model;
  }

  if (state === 'working') plan.followUp = 'watch-turn';
  if (event === 'Stop') plan.followUp = 'watch-dialog';
  return plan;
}

/** Stop fired while background agents/tasks still run: stay working until watch-turn settles. */
export const untilTasksFinish = (plan) => ({ ...plan, state: 'working', followUp: 'watch-turn' });
