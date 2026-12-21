# Turnlight

[中文](README.zh-CN.md)

A local Windows dashboard for Codex CLI and Claude Code hook activity. It shows recent evidence, not a guarantee that an agent is still running or that a turn succeeded.

Use **Theme** for Departure Board (project detail) or Midnight Tide, Solar Dial, Night Grid, and Ribbon Current (clock and aggregate counts only). Clock themes omit project names and agent actions. **Pause motion** freezes the background; system reduced-motion also disables the animation. The theme and motion choice are saved on this device.

## Try it on Windows

Requires Node.js 22.12+ and npm. From this directory in PowerShell:

```powershell
npm.cmd ci
npm.cmd start -- --demo
# For real hook events, close the demo, then:
npm.cmd start
```

Demo mode never reads a real event feed and disables notifications. The first launch or packaging run may download the pinned official Electron binary. Minimize to keep listening; closing Turnlight stops its UI and polling, not your agent. Nothing is installed as a startup task or background service. macOS is not verified.

## Connect your local harness

With a recent hook-compatible Codex CLI or Claude Code, generate a preview from this checkout:

```powershell
node .\hooks\config.cjs codex
node .\hooks\config.cjs claude
```

The preview prints JSON and never modifies settings. Read the commands and **merge** only the appropriate entries under your existing `hooks` object, avoiding duplicates:

- **Codex CLI:** `$CODEX_HOME/hooks.json` (usually `~/.codex/hooks.json`). Review and trust the new hooks in `/hooks`. See the [Codex hook reference](https://developers.openai.com/codex/hooks).
- **Claude Code:** `~/.claude/settings.json`. Use a version that supports command `args` and fail-open `onFailure`. Review workspace trust and the hook commands. See the [Claude Code hook reference](https://code.claude.com/docs/en/hooks).

Restart the harness and try a harmless local turn. The relay is verified with synthetic native-shaped input; real harness opt-in/approval behavior has not been verified on this Windows installation. Keep the checkout or unpacked app at the reviewed path, since the preview embeds absolute paths. To disconnect, remove only the entries you added.

## Status, notifications and local data

- **Running**: recent turn activity was observed. **Needs attention**: an explicit wait/permission event was observed. An old active or wait record becomes **Stale**, not completion or approval.
- **Ended** is an observed terminal event, not success. Explicit failure/interruption remains distinct. Unsupported or missing events cannot be inferred.
- With Windows notifications enabled, Turnlight can show new attention and turn-end notifications. It does not replay the initial feed, notify from demo data, or approve permissions. Windows notification settings may suppress toasts.
- The relay writes minimized local metadata to `%LOCALAPPDATA%\Turnlight\events`: source, time, state inputs, project basename and scoped digests. It does not persist or send prompt text, terminal output, full working paths or original session IDs. The viewer reads the last 24 hours; writing new events can prune expired files, so old metadata may remain on disk when no hooks run. Use a local volume that supports hard links, such as NTFS.

## Tests and local packaging

```powershell
npm.cmd test
npm.cmd run package:win -- --check
npm.cmd run package:win
```

Packaging prints the path to an unsigned, unpacked x64 `Turnlight.exe` under `dist\`. Keep its whole folder together; there is no installer, signing or publishing. From the unpacked folder, use `node .\resources\app\hooks\config.cjs codex` (or `claude`) to preview hook wiring. Node on PATH is required for the relay even when the viewer is packaged.

## License

[MIT](LICENSE)
