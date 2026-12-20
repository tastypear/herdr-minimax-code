# herdr-minimax-code

跨平台的 [Herdr](https://herdr.dev) 插件，把 [MiniMax Code](https://github.com/MiniMax-AI/minimax-code)（`mcode`）会话状态实时汇报给 Herdr 侧边栏。**纯 Node.js 实现，零 `.ps1`、零 `.cmd`、零 shell 脚本。**

## 特性

- **Windows / macOS / Linux 跨平台**：一套纯 Node.js 代码，无平台包装脚本。
- **支持同 `cwd` 多开多个 `mcode`**：严格按**进程树祖先 PID** 匹配 pane 的 `shell_pid` / 前台进程 PID，绝不按 `cwd` 猜测。
- **兼容 `agent-shim`（Remote Linux）**：向 `hooks.json` 写入绝对 `node` 路径和脚本路径，并使用未被劫持的 `os.platform()` / `os.homedir()`，即便在 `process.platform`、`HOME`、`cwd` 和 MSYS 格式 `PATH` 被虚拟化的环境下也能稳定走本地。
- **无状态盲区**：用短命后台屏幕 watcher 补全不触发 hook 的状态变化（按 `Esc` 中断回合、回合结束后仍在跑的后台 agent/task、`ask_user` / 审批 / Plan 模式弹窗）。
- **安全可逆**：只往 `~/.minimax/hooks.json` 幂等合并本插件自己的条目，绝不覆盖用户已有的其他 hook；遇到损坏的 JSON 会拒绝写入；显式卸载后启动同步不会强行装回。

## 环境要求

- [Herdr](https://herdr.dev) `0.9.2` 或更高版本
- [MiniMax Code](https://github.com/MiniMax-AI/minimax-code)（已在 Windows + `0.8.9` 上实测）
- `PATH` 上可用的 Node.js `20+`

## 安装

```sh
herdr plugin install tastypear/herdr-minimax-code
```

安装时 Herdr 会先展示 `[[build]]` 命令（`node scripts/plugin.mjs install-hook`）供确认；确认后自动把运行时脚本拷贝到稳定目录 `~/.minimax/herdr-mcode`，并合并写入 `~/.minimax/hooks.json`。

本地开发：

```sh
git clone https://github.com/tastypear/herdr-minimax-code.git
cd herdr-minimax-code
herdr plugin link .
herdr plugin action invoke tastypear.minimax-code.install-hook
```

> `herdr plugin link` 不会自动跑 `[[build]]`，所以 link 后需要手动执行一次 `install-hook`。

## 动作菜单

| Action ID | 说明 |
| --- | --- |
| `install-hook` | 安装或更新受管运行时到 `~/.minimax/herdr-mcode` 并合并 `~/.minimax/hooks.json` |
| `uninstall-hook` | 仅移除本插件在 `hooks.json` 中的条目并清理受管目录 |
| `status` | 查看安装状态、版本号、路径和调试日志开关 |
| `toggle-debug` | 开/关调试日志（默认关闭） |
| `start` | 在当前 pane 旁分屏并启动 `mcode` |

## 调试日志

默认不写日志。可通过 `toggle-debug` action 开启，或在以下目录创建空文件 `debug`：

```
~/.minimax/v2/hook-data/user/herdr-mcode/debug
```

日志以 JSONL 追加到同目录 `debug.log`（不包含 prompt、tool_input、tool_output）。

## 卸载

1. `herdr plugin action invoke tastypear.minimax-code.uninstall-hook`
2. `herdr plugin uninstall tastypear.minimax-code`

## 当前验证状态

- **Windows**：已在 `mcode 0.8.9` + `herdr 0.9.5` + Node `24` 上验证通过。
- **Linux / macOS**：已实现对应的 `ps -axo pid=,ppid=`、POSIX `herdr`、`0o600` 权限逻辑，但**尚未在真实 Linux/macOS 主机上实测**，欢迎提 issue / PR。

## 开发测试

```sh
npm test
```

## 授权

[MIT](LICENSE)
