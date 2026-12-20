// Recognises mcode TUI chrome in visible pane text for transitions that fire no hook.
// Combines anchors from erkieh/herdr-minimax-code (Herdr PR #2883) and mcode 0.8.9 UI strings.

const DIALOG_CHROME = [
  'enter confirm',
  'esc deny',
  'esc cancel',
  'keep answering',
  'use plan mode?',
  'approval required',
  'ask ─',
  'frozen runtime snapshot',
];

// Shown while a turn runs: "⠧ Running 4s · ... · Esc stop"
const RUN_FOOTER = /esc stop|(?:running|loading)\s+\d/i;

// Shown while background agents/tasks outlive a turn:
// "◐ Tasks · 2 agents active · 1 background active · /tasks details"
const ACTIVE_TASKS = /tasks\s*·[^\n]*\b\d+\s+(?:agents?|background)\s+active/i;

const FOOTER_LINES = 8;
const TASKS_LINES = 14;
const DIALOG_LINES = 24;

const bottom = (screen, lines) => String(screen || '').split(/\r?\n/).slice(-lines).join('\n');

export const showsDialog = (screen) => {
  const text = bottom(screen, DIALOG_LINES).toLowerCase();
  return DIALOG_CHROME.some((chrome) => text.includes(chrome));
};

export const showsRunFooter = (screen) => RUN_FOOTER.test(bottom(screen, FOOTER_LINES));

export const showsActiveTasks = (screen) => ACTIVE_TASKS.test(bottom(screen, TASKS_LINES));
