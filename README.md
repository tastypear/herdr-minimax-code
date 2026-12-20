# herdr-minimax-code

Cross-platform [Herdr](https://herdr.dev) plugin that reports [MiniMax Code](https://github.com/MiniMax-AI/minimax-code) (`mcode`) lifecycle state to Herdr panes — pure Node.js, **no `.ps1`, `.cmd`, or shell scripts**.

## Why another plugin?

- **Windows, macOS, and Linux** — one Node.js codebase with zero shell wrappers.
- **Multiple `mcode` instances in the same `cwd`** — resolves the owning pane strictly by **process-tree ancestry** (matching the pane's `shell_pid` / foreground PIDs), never by `cwd`.
- **Compatible with `agent-shim` (Remote Linux)** — writes absolute `node` + script paths into `hooks.json` and uses unpatched `os.platform()` / `os.homedir()`, so it works even when `process.platform`, `HOME`, `cwd`, and `PATH` (MSYS form) are virtualized.
- **No blind spots** — lightweight background screen watchers fill in transitions that fire no hook: `Esc` interrupting a turn, background agents/tasks continuing after `Stop`, and approval / question / plan-mode dialogs.
- **Safe with existing hooks** — merges into `~/.minimax/hooks.json` without touching your other hooks, refuses to overwrite invalid JSON, and respects explicit uninstall.

## Requirements

- [Herdr](https://herdr.dev) `0.9.2` or newer
- [MiniMax Code](https://github.com/MiniMax-AI/minimax-code) (tested with `0.8.9` on Windows)
- Node.js `20+` on `PATH`

## Install

```sh
herdr plugin install tastypear/herdr-minimax-code
```

During install, Herdr previews the `[[build]]` command (`node scripts/plugin.mjs install-hook`). Once confirmed, it copies the runtime files to `~/.minimax/herdr-mcode` and merges hook entries into `~/.minimax/hooks.json`.

For local development:

```sh
git clone https://github.com/tastypear/herdr-minimax-code.git
cd herdr-minimax-code
herdr plugin link .
herdr plugin action invoke tastypear.minimax-code.install-hook
```

> `herdr plugin link` does not run `[[build]]`, so invoke `install-hook` once after linking.

## Actions

Available in Herdr's action menu (or via `herdr plugin action invoke tastypear.minimax-code.<id>`):

| Action | Description |
| --- | --- |
| `install-hook` | Copy runtime files to `~/.minimax/herdr-mcode` and merge entries into `~/.minimax/hooks.json` |
| `uninstall-hook` | Remove only this plugin's entries from `~/.minimax/hooks.json` and delete the managed runtime copy |
| `status` | Print installation state, versions, paths, and debug status |
| `toggle-debug` | Enable or disable opt-in JSONL debug logging |
| `start` | Split a new pane beside the active pane and launch `mcode` |

## What gets reported

| In `mcode` | In Herdr |
| --- | --- |
| Session starts | `idle` (with `mcode --session <id>` resume command) |
| Prompt submitted / tool / subagent / compact | `working` |
| Permission dialog (`PermissionRequest`) | `blocked` (`Approval needed: <tool>`) |
| Question / plan-mode / approval dialog after `Stop` | `blocked` (via screen watcher) |
| Turn finishes or interrupted with `Esc` | `idle` once no background agents/tasks remain |
| `SessionEnd` with `clear`, `resume`, `resume_other`, `idle_timeout`, `archive`, or subagent | No change (pane kept) |
| `mcode` exits | Pane released |

## Debugging

Debug logging is off by default. Enable it with the `toggle-debug` action or by creating an empty file:

```
~/.minimax/v2/hook-data/user/herdr-mcode/debug
```

Entries are appended as JSONL to `debug.log` in the same directory (prompts, tool inputs, and tool outputs are stripped).

## Uninstall

1. Run `herdr plugin action invoke tastypear.minimax-code.uninstall-hook` (removes only this plugin's entries from `~/.minimax/hooks.json` and cleans `~/.minimax/herdr-mcode`).
2. Run `herdr plugin uninstall tastypear.minimax-code` (or `unlink` for a local clone).

## Notes & Status

- **Verified on Windows** (`mcode 0.8.9`, `herdr 0.9.5`, Node `24`).
- **Linux / macOS** code paths (`ps -axo pid=,ppid=`, POSIX `herdr`, `0o600` hook file permissions) are implemented but **not yet tested on real Linux/macOS hosts**. Issues and PRs are welcome!
- Because `mcode` creates its session lazily, the pane appears in Herdr after your first prompt.
- Custom `mcode` data directories via `MINIMAX_DATA_DIR` or `MAVIS_DATA_DIR` are respected.

## Development

```sh
npm test
```

## License

[MIT](LICENSE)
