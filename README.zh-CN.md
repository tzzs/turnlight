# Turnlight

[English](README.md)

在 Windows 桌面查看 Codex CLI 和 Claude Code 的本地 Hook 状态。它展示最近观测到的事件，不保证 Agent 仍在运行，也不等于任务成功。

通过 Theme 选择发车牌（显示项目明细）、午夜潮汐、日晷、夜间网格或流带（仅显示本地时间和汇总数量）。时钟主题不显示项目名或智能体操作。Pause motion 可暂停背景，系统的减少动态效果设置也会禁用动画。主题和动效选择仅保存在本机。

## 在 Windows 试用

需要 Node.js 22.12 或更新版本和 npm。在本目录打开 PowerShell：

```powershell
npm.cmd ci
npm.cmd start -- --demo
# 关闭演示窗口后，可按真实 Hook 事件启动：
npm.cmd start
```

演示模式不读取真实事件，也不发通知。首次运行或打包可能下载锁定版本的官方 Electron。最小化会继续监听；关闭 Turnlight 只停止界面和轮询，不会关闭 Agent。本工具不安装开机启动项或后台服务，未验证 macOS。

## 接入本地 Harness

使用支持 Hook 的较新版本。在当前目录生成配置预览：

```powershell
node .\hooks\config.cjs codex
node .\hooks\config.cjs claude
```

预览只打印 JSON，不修改设置。先审查其中命令，再把所需条目**合并**到现有配置的 `hooks` 对象中，不覆盖其他设置，也不要重复添加：

- **Codex CLI：** `$CODEX_HOME/hooks.json`（通常是 `~/.codex/hooks.json`）。在 `/hooks` 中检查并批准信任。参见 [Codex Hook 参考](https://developers.openai.com/codex/hooks)。
- **Claude Code：** `~/.claude/settings.json`。需要支持命令 `args` 和失败继续运行 `onFailure` 的版本，确认工作区信任和 Hook 命令。参见 [Claude Code Hook 参考](https://code.claude.com/docs/en/hooks)。

重启 Harness 后，用一次无副作用的回合测试。当前已用合成原生格式输入验证转发器，尚未在此 Windows 上验证真实 Harness 的信任或审批流程。预览写入的是绝对路径，请保留检出或解包目录；取消接入时只移除自己添加的条目。

## 状态、通知和本地数据

- **运行中**表示近期看到回合活动，**需关注**表示收到显式等待或权限事件。活动或等待记录太旧时标为**过期**，不是完成或审批。
- **结束**只表示收到终止事件，不代表任务成功。明确的失败和中断保留区别，无法从缺失事件推断状态。
- 开启 Windows 通知后，可收到新出现的等待和回合结束提醒；启动时不重播旧状态，演示不会发通知，也不会自动批准权限。系统通知设置可能屏蔽弹窗。
- 本地转发器仅将来源、时间、状态依据、项目目录末级名称和范围限定的摘要 ID 写到 `%LOCALAPPDATA%\Turnlight\events`，不保存或传输提示词、终端输出、完整工作路径或原始会话 ID。界面只读取最近 24 小时的事件；写入新事件时可清理过期文件，未运行 Hook 时旧数据可能仍在磁盘上。请使用支持硬链接的本地卷，如 NTFS。

## 测试和本地打包

```powershell
npm.cmd test
npm.cmd run package:win -- --check
npm.cmd run package:win
```

打包会打印 `dist\` 下未签名、未安装的 x64 `Turnlight.exe` 路径。运行时保留完整目录，没有安装器，不签名、不发布。在解包目录可用 `node .\resources\app\hooks\config.cjs codex`（或 `claude`）预览接入配置。即使使用已打包的界面，转发器仍需要 PATH 上的 Node。

## 许可证

[MIT](LICENSE)
